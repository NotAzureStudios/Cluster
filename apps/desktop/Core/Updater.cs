using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.Json.Nodes;

namespace Cluster.Desktop.Core;

/// <summary>A newer Cluster, downloaded and checked, ready to install.</summary>
public sealed record UpdateOffer(string Version, string InstallerPath);

public sealed class UpdateException(string message) : Exception(message);

/// <summary>
/// Keeps Cluster current. It reads the signed desktop feed, checks the signature with the
/// update helper and the publisher's public key, downloads the installer it names, and
/// checks it against the signed size and SHA-256. Installing runs that installer quietly;
/// it waits for Cluster to close, then starts the new version.
/// </summary>
public sealed class Updater
{
    public const string FeedUrl = "https://github.com/NotAzureStudios/Cluster/raw/refs/heads/server-update-feed/cluster-desktop-stable.json";
    const int MaxManifestBytes = 256 * 1024;

    readonly HttpClient _http;
    readonly string _folder;
    readonly Version _current;
    readonly Func<string, Task<bool>> _verifySignature;
    readonly string _feed;

    public Updater(Version current, string folder, Func<string, Task<bool>> verifySignature, HttpMessageHandler? handler = null, string feed = FeedUrl)
    {
        _current = current;
        _folder = folder;
        _verifySignature = verifySignature;
        _feed = feed;
        _http = new HttpClient(handler ?? new HttpClientHandler()) { Timeout = TimeSpan.FromMinutes(20) };
        _http.DefaultRequestHeaders.UserAgent.ParseAdd($"Cluster-Desktop/{current.ToString(3)}");
    }

    /// <summary>The installed app's updater; null for development builds, which have no helper or key.</summary>
    public static Updater? ForCurrentInstall(string folder)
    {
        var helper = Path.Combine(AppContext.BaseDirectory, OperatingSystem.IsWindows() ? "cluster-update-helper.exe" : "cluster-update-helper");
        var key = Path.Combine(AppContext.BaseDirectory, "update-public-key.pem");
        var version = typeof(Updater).Assembly.GetName().Version;
        if (!File.Exists(helper) || !File.Exists(key) || version is null || version.Major == 0) return null;
        return new Updater(version, folder, manifest => HelperVerifiesAsync(helper, manifest, key));
    }

    static async Task<bool> HelperVerifiesAsync(string helper, string manifest, string key)
    {
        using var process = Process.Start(new ProcessStartInfo(helper) { ArgumentList = { "verify-manifest", "--manifest", manifest, "--public-key", key }, CreateNoWindow = true, UseShellExecute = false });
        if (process is null) return false;
        await process.WaitForExitAsync();
        return process.ExitCode == 0;
    }

    /// <summary>A newer version, downloaded and checked; null when Cluster is current.</summary>
    public async Task<UpdateOffer?> CheckAsync(CancellationToken ct = default)
    {
        Directory.CreateDirectory(_folder);
        var manifestPath = Path.Combine(_folder, "desktop-manifest.json");
        await File.WriteAllBytesAsync(manifestPath, await ReadLimitedAsync(_feed, MaxManifestBytes, ct), ct);
        if (!await _verifySignature(manifestPath)) throw new UpdateException("The update feed isn't signed by Cluster's publisher.");
        var manifest = JsonNode.Parse(await File.ReadAllTextAsync(manifestPath, ct)) as JsonObject ?? throw new UpdateException("The update feed isn't readable.");
        if (Text(manifest["product"]) != "cluster-desktop") throw new UpdateException("The update feed isn't for Cluster Desktop.");
        if (!Version.TryParse(Text(manifest["version"]), out var offered) || offered.Build < 0) throw new UpdateException("The update feed has no version.");
        if (offered <= new Version(_current.Major, _current.Minor, Math.Max(0, _current.Build))) return null;

        var arch = RuntimeInformation.ProcessArchitecture == Architecture.Arm64 ? "arm64" : "x64";
        var artifact = (manifest["artifacts"] as JsonArray ?? []).OfType<JsonObject>().FirstOrDefault(a =>
            Text(a["platform"]) == "windows" && Text(a["arch"]) == arch && Text(a["kind"]) == "installer" && Text(a["version"]) == offered.ToString(3))
            ?? throw new UpdateException("The update has no installer for this computer.");
        var sha256 = Text(artifact["sha256"])?.ToLowerInvariant() ?? "";
        var size = artifact["size"] is JsonValue s && s.TryGetValue<long>(out var bytes) ? bytes : 0;
        if (!Uri.TryCreate(Text(artifact["url"]), UriKind.Absolute, out var url) || url.Scheme != Uri.UriSchemeHttps || sha256.Length != 64 || size <= 0)
            throw new UpdateException("The update's installer details aren't valid.");

        var installer = Path.Combine(_folder, $"Cluster-Desktop-Installer-{offered.ToString(3)}.exe");
        if (File.Exists(installer) && new FileInfo(installer).Length == size && await HashAsync(installer, ct) == sha256) return new UpdateOffer(offered.ToString(3), installer);
        var part = installer + ".part";
        await using (var target = File.Create(part)) await CopyLimitedAsync(url.AbsoluteUri, size, target, ct);
        if (new FileInfo(part).Length != size || await HashAsync(part, ct) != sha256)
        {
            File.Delete(part);
            throw new UpdateException("The downloaded update didn't match its signed checksum.");
        }
        File.Move(part, installer, overwrite: true);
        foreach (var old in Directory.GetFiles(_folder, "Cluster-Desktop-Installer-*.exe").Where(f => f != installer)) TryDelete(old);
        return new UpdateOffer(offered.ToString(3), installer);
    }

    /// <summary>Runs the installer quietly; it waits for Cluster to close, then reopens it.</summary>
    public static void Install(UpdateOffer offer) =>
        Process.Start(new ProcessStartInfo(offer.InstallerPath) { ArgumentList = { "/S", "/RESTART" }, UseShellExecute = false });

    async Task<byte[]> ReadLimitedAsync(string url, long limit, CancellationToken ct)
    {
        using var buffer = new MemoryStream();
        await CopyLimitedAsync(url, limit, buffer, ct);
        return buffer.ToArray();
    }

    /// <summary>Copies a download, refusing anything larger than the limit.</summary>
    async Task CopyLimitedAsync(string url, long limit, Stream target, CancellationToken ct)
    {
        using var response = await _http.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, ct);
        if (!response.IsSuccessStatusCode) throw new UpdateException($"The update server answered {(int)response.StatusCode}.");
        if (response.Content.Headers.ContentLength > limit) throw new UpdateException("The update is larger than it should be.");
        await using var stream = await response.Content.ReadAsStreamAsync(ct);
        var chunk = new byte[1 << 16];
        long total = 0;
        int read;
        while ((read = await stream.ReadAsync(chunk, ct)) > 0)
        {
            if ((total += read) > limit) throw new UpdateException("The update is larger than it should be.");
            await target.WriteAsync(chunk.AsMemory(0, read), ct);
        }
    }

    static async Task<string> HashAsync(string path, CancellationToken ct)
    {
        await using var file = File.OpenRead(path);
        return Convert.ToHexStringLower(await SHA256.HashDataAsync(file, ct));
    }

    static void TryDelete(string path)
    {
        try { File.Delete(path); } catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
    }

    static string? Text(JsonNode? node) => node is JsonValue v && v.TryGetValue<string>(out var s) ? s : null;
}
