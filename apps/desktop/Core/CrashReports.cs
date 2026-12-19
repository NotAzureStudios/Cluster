using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;

namespace Cluster.Desktop.Core;

/// <summary>
/// What happened when Cluster crashed. Every crash writes a report; a run that never ends
/// cleanly counts toward a crash streak, so a crash at start-up shows on the next start.
/// Reports hold the error and app details only: no sessions, tokens or file contents.
/// </summary>
public sealed class CrashReports
{
    const int Kept = 20;
    readonly string _folder;
    readonly string _marker;

    CrashReports(string folder, string sessionId, int streak)
    {
        _folder = folder;
        _marker = Path.Combine(folder, "running");
        SessionId = sessionId;
        CrashStreak = streak;
    }

    public string SessionId { get; }
    /// <summary>How many runs in a row ended without closing cleanly, this one excluded.</summary>
    public int CrashStreak { get; }

    public static CrashReports Start(string folder)
    {
        Directory.CreateDirectory(folder);
        var marker = Path.Combine(folder, "running");
        var streak = 0;
        try { if (File.Exists(marker)) streak = int.TryParse(File.ReadAllText(marker).Split(' ').LastOrDefault(), out var previous) ? previous + 1 : 1; }
        catch (IOException) { }
        var reports = new CrashReports(folder, Guid.NewGuid().ToString("N"), streak);
        try { File.WriteAllText(marker, $"{reports.SessionId} {streak}"); } catch (IOException) { }
        AppDomain.CurrentDomain.UnhandledException += (_, e) => reports.Write(e.ExceptionObject as Exception, "unhandled");
        TaskScheduler.UnobservedTaskException += (_, e) => { reports.Write(e.Exception, "background"); e.SetObserved(); };
        return reports;
    }

    /// <summary>Cluster closed normally: the streak resets.</summary>
    public void CleanExit()
    {
        try { File.Delete(_marker); } catch (IOException) { }
    }

    public string? Write(Exception? error, string kind)
    {
        if (error is null) return null;
        try
        {
            var path = Path.Combine(_folder, $"crash-{DateTime.UtcNow:yyyyMMdd-HHmmss-fff}.txt");
            File.WriteAllText(path, $"{About()}\nKind: {kind}\nTime: {DateTimeOffset.UtcNow:O}\n\n{error}\n");
            foreach (var old in Reports().Skip(Kept)) old.Delete();
            return path;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return null; }
    }

    public IEnumerable<FileInfo> Reports() =>
        Directory.Exists(_folder) ? new DirectoryInfo(_folder).GetFiles("crash-*.txt").OrderByDescending(f => f.Name) : [];

    /// <summary>A report to send to whoever looks after Cluster: app details and the last few crashes.</summary>
    public (string Text, string Sha256) Summary()
    {
        var crashes = new JsonArray();
        foreach (var report in Reports().Take(5))
        {
            string text;
            try { text = File.ReadAllText(report.FullName); } catch (IOException) { continue; }
            crashes.Add(new JsonObject { ["file"] = report.Name, ["at"] = report.LastWriteTimeUtc.ToString("O"), ["report"] = text.Length > 16_000 ? text[..16_000] : text });
        }
        var summary = new JsonObject
        {
            ["schema"] = 1, ["generatedAt"] = DateTimeOffset.UtcNow.ToString("O"), ["version"] = Version, ["platform"] = Platform,
            ["cpuArchitecture"] = RuntimeInformation.ProcessArchitecture.ToString().ToLowerInvariant(), ["os"] = RuntimeInformation.OSDescription,
            ["runtime"] = RuntimeInformation.FrameworkDescription, ["sessionId"] = SessionId, ["crashStreak"] = CrashStreak, ["recentCrashes"] = crashes,
        };
        var json = summary.ToJsonString(new System.Text.Json.JsonSerializerOptions { WriteIndented = true });
        return (json, Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(json))));
    }

    public static string Version => typeof(CrashReports).Assembly.GetName().Version?.ToString(3) ?? "0.0.0";
    public static string Platform => OperatingSystem.IsWindows() ? "windows" : OperatingSystem.IsMacOS() ? "macos" : "linux";

    static string About() => $"Cluster {Version} on {RuntimeInformation.OSDescription} ({RuntimeInformation.ProcessArchitecture}), {RuntimeInformation.FrameworkDescription}";
}
