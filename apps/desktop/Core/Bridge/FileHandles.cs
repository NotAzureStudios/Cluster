using System.Security.Cryptography;
using System.Text.Json.Nodes;

namespace Cluster.Desktop.Core.Bridge;

/// <summary>
/// Files and folders you picked, handed to the web app as short-lived handles instead of
/// paths. The web app can only act on what you chose, and never learns where it lives.
/// </summary>
public sealed class FileHandles
{
    public sealed record Entry(string Path, bool Directory, bool Writable, DateTimeOffset Expires);

    public static readonly TimeSpan Lifetime = TimeSpan.FromMinutes(30);
    const int MaxHandles = 512;
    readonly Dictionary<string, Entry> _items = new(StringComparer.Ordinal);
    readonly Func<DateTimeOffset> _now;

    public FileHandles(Func<DateTimeOffset>? now = null) => _now = now ?? (() => DateTimeOffset.UtcNow);

    /// <summary>A handle for a path, in the shape the web app expects (ClusterNativeLocalHandle).</summary>
    public JsonObject Issue(string path, bool directory, bool writable = false)
    {
        Prune();
        if (_items.Count >= MaxHandles) _items.Remove(_items.MinBy(i => i.Value.Expires).Key);
        var handle = "fh-" + Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(16));
        var entry = new Entry(path, directory, writable, _now() + Lifetime);
        _items[handle] = entry;
        var result = new JsonObject
        {
            ["handle"] = handle,
            ["name"] = System.IO.Path.GetFileName(path.TrimEnd('/', '\\')) is { Length: > 0 } name ? name : path,
            ["kind"] = directory ? "directory" : "file",
            ["expiresAt"] = entry.Expires.ToString("O"),
        };
        if (!directory && !writable && File.Exists(path))
        {
            result["sizeBytes"] = new FileInfo(path).Length;
            result["mimeType"] = Mime.For(path);
        }
        if (writable) result["writableDestination"] = true;
        return result;
    }

    /// <summary>The picked item behind a handle; refused if unknown, expired or the wrong kind.</summary>
    public Entry Resolve(string? handle, bool? directory = null)
    {
        Prune();
        if (handle is null || !_items.TryGetValue(handle, out var entry))
            throw new BridgeException("HANDLE_INVALID", "That file is no longer available. Choose it again.");
        if (directory is { } wantDirectory && entry.Directory != wantDirectory)
            throw new BridgeException("HANDLE_KIND", wantDirectory ? "Choose a folder." : "Choose a file.");
        return entry;
    }

    public void Clear() => _items.Clear();

    void Prune()
    {
        var now = _now();
        foreach (var expired in _items.Where(i => i.Value.Expires <= now).Select(i => i.Key).ToList()) _items.Remove(expired);
    }
}

public static class Mime
{
    static readonly Dictionary<string, string> Types = new(StringComparer.OrdinalIgnoreCase)
    {
        [".png"] = "image/png", [".jpg"] = "image/jpeg", [".jpeg"] = "image/jpeg", [".gif"] = "image/gif", [".webp"] = "image/webp", [".svg"] = "image/svg+xml",
        [".mp4"] = "video/mp4", [".mov"] = "video/quicktime", [".webm"] = "video/webm", [".mkv"] = "video/x-matroska",
        [".mp3"] = "audio/mpeg", [".wav"] = "audio/wav", [".ogg"] = "audio/ogg", [".flac"] = "audio/flac",
        [".pdf"] = "application/pdf", [".zip"] = "application/zip", [".json"] = "application/json", [".txt"] = "text/plain", [".md"] = "text/markdown",
        [".csv"] = "text/csv", [".glb"] = "model/gltf-binary", [".gltf"] = "model/gltf+json", [".fbx"] = "application/octet-stream",
    };

    public static string For(string path) => Types.TryGetValue(Path.GetExtension(path), out var type) ? type : "application/octet-stream";
}
