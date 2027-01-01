namespace Cluster.Desktop.Core;

/// <summary>A button on a notification. One with a placeholder sends what was typed in the notification's box.</summary>
public sealed record NotificationButton(string Id, string Label, string? Placeholder);

/// <summary>
/// What the operating system does for Cluster: open cluster:// links in it, show its
/// notifications, and the system-wide shortcuts. Windows has all three; elsewhere
/// (development builds) they're off.
/// </summary>
public static class OsIntegration
{
    public const string AppId = "NotAzureStudios.Cluster.Desktop";

    public static bool NotificationsSupported =>
#if WINDOWS
        OperatingSystem.IsWindowsVersionAtLeast(10, 0, 17763);
#else
        false;
#endif

    /// <summary>Makes this copy of Cluster the one that opens cluster:// links and owns its notifications.</summary>
    public static void Register(string iconPath)
    {
#if WINDOWS
        try { Platform.Windows.WindowsIntegration.Register(iconPath); }
        catch (Exception e) when (e is UnauthorizedAccessException or IOException or System.Security.SecurityException) { }
#endif
    }

    /// <summary>Shows a notification; clicking it opens the link in Cluster, and its buttons report back while Cluster runs.</summary>
    public static bool Notify(string title, string? body, string link, IReadOnlyList<NotificationButton>? buttons = null, Action<string, string?>? pressed = null)
    {
#if WINDOWS
        if (!NotificationsSupported) return false;
        try { return Platform.Windows.WindowsIntegration.Notify(title, body, link, buttons ?? [], pressed ?? ((_, _) => { })); }
        catch (Exception e) when (e is System.Runtime.InteropServices.COMException or UnauthorizedAccessException or ArgumentException) { return false; }
#else
        return false;
#endif
    }

    /// <summary>Takes Cluster's notifications off the screen and out of the notification centre: once it quits, their buttons do nothing.</summary>
    public static void ClearNotifications()
    {
#if WINDOWS
        if (!NotificationsSupported) return;
        try { Platform.Windows.WindowsIntegration.ClearNotifications(); }
        catch (Exception e) when (e is System.Runtime.InteropServices.COMException or UnauthorizedAccessException or ArgumentException) { }
#endif
    }

    public static bool CanStartWithWindows => OperatingSystem.IsWindows();

    /// <summary>Whether Cluster opens in the tray when you sign in to Windows. Task Manager's own switch counts too.</summary>
    public static bool StartsWithWindows
    {
#if WINDOWS
        get => Platform.Windows.WindowsStartup.On;
        set => Platform.Windows.WindowsStartup.On = value;
#else
        get => false;
        set { }
#endif
    }

    /// <summary>Puts a small picture on the window's taskbar button, or takes it off.</summary>
    public static void SetTaskbarBadge(IntPtr window, byte[]? png, string description)
    {
#if WINDOWS
        Platform.Windows.TaskbarButton.SetBadge(window, png, description);
#endif
    }

    /// <summary>Fills the window's taskbar button as work gets done; without a percentage it only shows that something is happening.</summary>
    public static void SetTaskbarProgress(IntPtr window, bool working, int? percent)
    {
#if WINDOWS
        Platform.Windows.TaskbarButton.SetProgress(window, working, percent);
#endif
    }

    public static IGlobalShortcuts? CreateShortcuts() =>
#if WINDOWS
        new Platform.Windows.WindowsShortcuts();
#else
        null;
#endif
}

/// <summary>System-wide shortcuts that work while another app is in front.</summary>
public interface IGlobalShortcuts : IDisposable
{
    /// <summary>Command and keys, in the order people see them.</summary>
    static readonly (string Command, string Keys)[] Bindings = [("show", "Ctrl+Alt+Space"), ("command-palette", "Ctrl+Alt+K"), ("quick-create", "Ctrl+Alt+N")];

    bool Registered { get; }
    /// <summary>Why some shortcuts aren't working, usually another app holding the same keys.</summary>
    string? Error { get; }
    event Action<string>? Pressed;
    void Start();
    void Stop();
}
