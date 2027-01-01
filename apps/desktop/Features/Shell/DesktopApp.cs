using Cluster.Desktop.Core;

namespace Cluster.Desktop.Features.Shell;

/// <summary>What the whole app shares: saved settings, notifications, shortcuts and its windows.</summary>
public sealed class DesktopApp(AppStore store, IGlobalShortcuts? shortcuts, CrashReports? crashes = null)
{
    const int MaxSeenTags = 256;
    readonly HashSet<string> _seenTags = new(StringComparer.Ordinal);
    readonly Queue<string> _tagOrder = new();

    public AppStore Store { get; } = store;
    public IGlobalShortcuts? Shortcuts { get; } = shortcuts;
    public CrashReports? Crashes { get; } = crashes;

    /// <summary>Supplied by the app once its window exists.</summary>
    public Func<bool> WindowActive { get; set; } = () => false;
    public Action ShowWindow { get; set; } = () => { };
    public Action<string, string> OpenWorkspace { get; set; } = (_, _) => { };
    public Action ShowServers { get; set; } = () => { };
    /// <summary>Installs a downloaded update: runs its installer and quits so it can replace Cluster.</summary>
    public Action<UpdateOffer> InstallUpdate { get; set; } = _ => { };
    public AppUpdates Updates { get; set; } = new(null);

    /// <summary>The web screens are open, so notifications and the unread count are arriving.</summary>
    public event Action? WebOpened;
    public void ReportWebOpened() => WebOpened?.Invoke();

    /// <summary>Unread notifications, shown on the taskbar and tray icons.</summary>
    public int Unread
    {
        get;
        set
        {
            if (field == value) return;
            field = value;
            UnreadChanged?.Invoke();
        }
    }
    public event Action? UnreadChanged;

    readonly Dictionary<object, int?> _work = [];

    /// <summary>What's being worked on, by who's doing it: 0–100, or null when there's no telling how far along it is.</summary>
    public void ReportProgress(object source, bool working, int? percent)
    {
        lock (_work)
        {
            if (working) _work[source] = percent;
            else if (!_work.Remove(source)) return;
        }
        ProgressChanged?.Invoke();
    }

    /// <summary>All of it together, shown on the taskbar button.</summary>
    public (bool Working, int? Percent) Progress
    {
        get { lock (_work) return (_work.Count > 0, _work.Values.Any(p => p is not null) ? (int)_work.Values.Average(p => p)! : null); }
    }
    public event Action? ProgressChanged;

    public bool ShortcutsOn
    {
        get => Store.ShortcutsOn && Shortcuts is not null;
        set
        {
            Store.ShortcutsOn = value;
            if (Shortcuts is null) return;
            if (value) Shortcuts.Start(); else Shortcuts.Stop();
        }
    }

    /// <summary>
    /// A notification for something that happened in Cluster. Skipped while Cluster is in
    /// front (the inbox shows it) unless it's critical, and shown once per tag.
    /// </summary>
    public (bool Shown, string? Reason) Notify(string title, string? body, string? route, string? tag, string priority, IReadOnlyList<NotificationButton> buttons, Action<string, string?> pressed)
    {
        if (!OsIntegration.NotificationsSupported) return (false, "unavailable");
        if (!Store.NotificationsOn) return (false, "disabled");
        if (tag is not null && !FirstSeen(tag)) return (false, "duplicate");
        if (priority != "critical" && WindowActive()) return (false, "foreground");
        var link = route is not null && DeepLink.SafeRoute(route) ? DeepLink.ForRoute(route) : "cluster://open/dashboard";
        return (OsIntegration.Notify(title, body, link, buttons, pressed), null);
    }

    bool FirstSeen(string tag)
    {
        if (!_seenTags.Add(tag)) return false;
        _tagOrder.Enqueue(tag);
        while (_tagOrder.Count > MaxSeenTags) _seenTags.Remove(_tagOrder.Dequeue());
        return true;
    }
}
