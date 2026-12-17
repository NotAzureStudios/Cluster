using System.Text.Json;

namespace Cluster.Desktop.Core.Library;

/// <summary>What this computer last saw of one Library item; Written is the file's last-write time (ticks) when it was last in sync.</summary>
public sealed record MirrorItem(string Id, string Path, int Revision, bool IsFolder, long Written = 0);

/// <summary>The Library as last mirrored, saved between runs.</summary>
public sealed class MirrorState
{
    public Dictionary<string, MirrorItem> Items { get; set; } = [];

    public static MirrorState Load(string path)
    {
        try { return File.Exists(path) ? JsonSerializer.Deserialize(File.ReadAllText(path), Json.Shared.GetTypeInfo<MirrorState>()) ?? new() : new(); }
        catch (JsonException) { return new(); }
    }

    public void Save(string path)
    {
        Directory.CreateDirectory(System.IO.Path.GetDirectoryName(path)!);
        var temp = path + ".tmp";
        File.WriteAllText(temp, JsonSerializer.Serialize(this, Json.Shared.GetTypeInfo<MirrorState>()));
        File.Move(temp, path, overwrite: true);
    }

    /// <summary>The item at a path ("Art/Hero.png"), compared the way Windows compares names.</summary>
    public MirrorItem? At(string path) => Items.Values.FirstOrDefault(i => string.Equals(i.Path, path, StringComparison.OrdinalIgnoreCase));
}

public abstract record MirrorChange;
/// <summary>A new item on the server: create it here.</summary>
public sealed record AddLocal(LibraryEntry Entry) : MirrorChange;
/// <summary>Renamed or moved on the server.</summary>
public sealed record MoveLocal(LibraryEntry Entry, string From) : MirrorChange;
/// <summary>A file with new contents on the server.</summary>
public sealed record RefreshLocal(LibraryEntry Entry) : MirrorChange;
/// <summary>Gone from the server (deleted, trashed, or no longer shared with you).</summary>
public sealed record RemoveLocal(MirrorItem Item) : MirrorChange;

/// <summary>
/// Works out how to bring this computer's copy in line with the server. Order matters:
/// folders are created and moved parents-first, items are removed children-first, so
/// every step finds the folder it needs.
/// </summary>
public static class LibraryMirror
{
    public static IReadOnlyList<MirrorChange> Plan(IReadOnlyDictionary<string, MirrorItem> local, IEnumerable<LibraryEntry> remote)
    {
        var byId = remote.ToDictionary(e => e.Id);
        var changes = new List<MirrorChange>();

        // Moves: when a folder moves, everything inside moves with it, so a child whose
        // new path is just its parent's move needs nothing of its own.
        var moves = byId.Values
            .Where(e => local.TryGetValue(e.Id, out var seen) && !string.Equals(seen.Path, e.RelativePath, StringComparison.Ordinal))
            .OrderBy(e => Depth(local[e.Id].Path)).ToList();
        var moved = new List<(string From, string To)>();
        foreach (var entry in moves)
        {
            var from = local[entry.Id].Path;
            var effective = moved.Aggregate(from, (path, m) => path.StartsWith(m.From + "/", StringComparison.OrdinalIgnoreCase) ? m.To + path[m.From.Length..] : path);
            if (string.Equals(effective, entry.RelativePath, StringComparison.Ordinal)) continue;
            changes.Add(new MoveLocal(entry, effective));
            if (entry.IsFolder) moved.Add((from, entry.RelativePath));
        }

        changes.AddRange(byId.Values.Where(e => !local.ContainsKey(e.Id)).OrderBy(e => Depth(e.RelativePath)).ThenBy(e => e.IsFolder ? 0 : 1).Select(e => new AddLocal(e)));
        changes.AddRange(byId.Values.Where(e => !e.IsFolder && local.TryGetValue(e.Id, out var seen) && seen.Revision != e.Revision).Select(e => new RefreshLocal(e)));
        changes.AddRange(local.Values.Where(i => !byId.ContainsKey(i.Id)).OrderByDescending(i => Depth(i.Path)).Select(i => new RemoveLocal(i)));
        return changes;
    }

    static int Depth(string path) => path.Count(c => c == '/');

    /// <summary>Names Windows won't create, or that only hold local scratch files.</summary>
    public static bool IsScratch(string name) =>
        name.StartsWith("~$", StringComparison.Ordinal) || name.StartsWith(".~lock.", StringComparison.Ordinal)
        || name.EndsWith(".tmp", StringComparison.OrdinalIgnoreCase) || name.EndsWith(".crdownload", StringComparison.OrdinalIgnoreCase)
        || name.Equals("desktop.ini", StringComparison.OrdinalIgnoreCase) || name.Equals("Thumbs.db", StringComparison.OrdinalIgnoreCase);

    /// <summary>"Hero.png" → "Hero (conflicted copy from Alex).png": where your edit goes when someone else saved first.</summary>
    public static string ConflictName(string name, string who)
    {
        var extension = System.IO.Path.GetExtension(name);
        return $"{System.IO.Path.GetFileNameWithoutExtension(name)} (conflicted copy from {who}){extension}";
    }
}
