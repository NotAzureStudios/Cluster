#if WINDOWS
using System.Runtime.InteropServices;
using System.Security;
using Cluster.Desktop.Core;
using Microsoft.Win32;
using Windows.Data.Xml.Dom;
using Windows.UI.Notifications;

namespace Cluster.Desktop.Platform.Windows;

/// <summary>
/// cluster:// links and notifications, registered for the current Windows user only.
/// Notifications open their link when clicked, which comes back to the running app
/// through the single-instance pipe, so no COM activator is needed.
/// </summary>
static class WindowsIntegration
{
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    static extern int SetCurrentProcessExplicitAppUserModelID(string appId);

    public static void Register(string iconPath)
    {
        var exe = Environment.ProcessPath ?? Path.Combine(AppContext.BaseDirectory, "Cluster.exe");
        using (var protocol = Registry.CurrentUser.CreateSubKey(@"Software\Classes\cluster"))
        {
            protocol.SetValue("", "URL:Cluster");
            protocol.SetValue("URL Protocol", "");
            using (var icon = protocol.CreateSubKey("DefaultIcon")) icon.SetValue("", $"\"{exe}\",0");
            using var command = protocol.CreateSubKey(@"shell\open\command");
            command.SetValue("", $"\"{exe}\" \"%1\"");
        }
        using (var app = Registry.CurrentUser.CreateSubKey($@"Software\Classes\AppUserModelId\{OsIntegration.AppId}"))
        {
            app.SetValue("DisplayName", "Cluster");
            if (File.Exists(iconPath)) app.SetValue("IconUri", iconPath);
        }
        SetCurrentProcessExplicitAppUserModelID(OsIntegration.AppId);
        WindowsStartup.FollowThisCopy();
    }

    const string Press = "press:";
    const int MaxShown = 64;
    /// <summary>Windows only reports a button to a notification the app still holds.</summary>
    static readonly Queue<ToastNotification> Shown = new();

    public static bool Notify(string title, string? body, string link, IReadOnlyList<NotificationButton> buttons, Action<string, string?> pressed)
    {
        var typed = buttons.FirstOrDefault(button => button.Placeholder is not null);
        // A lone reply sits beside the box; with other buttons around it, the box stands above them all.
        var beside = typed is not null && buttons.Count(button => button.Id != "later") == 1 ? " hint-inputId=\"text\"" : "";
        var input = typed is null ? "" : $"<input id=\"text\" type=\"text\" placeHolderContent=\"{Xml(typed.Placeholder!)}\"/>";
        var actions = string.Concat(buttons.Select(button =>
            $"<action activationType=\"foreground\" content=\"{Xml(button.Label)}\" arguments=\"{Press}{Xml(button.Id)}\"{(button == typed ? beside : "")}/>"));
        var text = body is { Length: > 0 } ? $"<text>{Xml(body)}</text>" : "";
        var xml = new XmlDocument();
        xml.LoadXml($"<toast activationType=\"protocol\" launch=\"{Xml(link)}\"><visual><binding template=\"ToastGeneric\"><text>{Xml(title)}</text>{text}</binding></visual>{(actions.Length > 0 ? $"<actions>{input}{actions}</actions>" : "")}</toast>");
        var toast = new ToastNotification(xml);
        toast.Activated += (_, e) =>
        {
            if (e is not ToastActivatedEventArgs { Arguments: { } arguments } activated || !arguments.StartsWith(Press, StringComparison.Ordinal)) return;
            string? written = null;
            if (OperatingSystem.IsWindowsVersionAtLeast(10, 0, 19041) && activated.UserInput.TryGetValue("text", out var value)) written = value as string;
            pressed(arguments[Press.Length..], written);
        };
        lock (Shown)
        {
            Shown.Enqueue(toast);
            while (Shown.Count > MaxShown) Shown.Dequeue();
        }
        ToastNotificationManager.CreateToastNotifier(OsIntegration.AppId).Show(toast);
        return true;
    }

    public static void ClearNotifications() => ToastNotificationManager.History.Clear(OsIntegration.AppId);

    static string Xml(string value) => SecurityElement.Escape(value) ?? "";
}

/// <summary>Opening Cluster in the tray at sign-in, for this Windows user only.</summary>
static class WindowsStartup
{
    const string Name = "ClusterDesktop";
    const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    // Where Task Manager and Settings keep their own on/off for the same entry.
    const string ApprovedKey = @"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";

    static string Command => $"\"{Environment.ProcessPath}\" --hidden";

    public static bool On
    {
        get
        {
            using var run = Registry.CurrentUser.OpenSubKey(RunKey);
            if (run?.GetValue(Name) is not string) return false;
            using var approved = Registry.CurrentUser.OpenSubKey(ApprovedKey);
            return approved?.GetValue(Name) is not byte[] { Length: > 0 } state || (state[0] & 1) == 0;
        }
        set
        {
            using var run = Registry.CurrentUser.CreateSubKey(RunKey);
            using var approved = Registry.CurrentUser.CreateSubKey(ApprovedKey);
            approved.DeleteValue(Name, throwOnMissingValue: false);
            if (value) run.SetValue(Name, Command); else run.DeleteValue(Name, throwOnMissingValue: false);
        }
    }

    /// <summary>A moved or reinstalled Cluster takes its startup entry along.</summary>
    public static void FollowThisCopy()
    {
        using var run = Registry.CurrentUser.OpenSubKey(RunKey, writable: true);
        if (run?.GetValue(Name) is string saved && saved != Command) run.SetValue(Name, Command);
    }
}

/// <summary>The picture and progress on the taskbar button (ITaskbarList3), called directly because the app is built without COM support.</summary>
static unsafe class TaskbarButton
{
    static readonly Guid TaskbarList = new("56FDF344-FD6D-11d0-958A-006097C9A090");
    static readonly Guid TaskbarList3 = new("EA1AFB91-9E28-4B86-90E9-9E9F8A5EEFAF");
    const int HrInit = 3, SetProgressValue = 9, SetProgressState = 10, SetOverlayIcon = 18;
    const int NoProgress = 0, Indeterminate = 1, Normal = 2;

    [DllImport("ole32.dll")]
    static extern int CoCreateInstance(in Guid type, IntPtr outer, uint context, in Guid wanted, out IntPtr instance);
    [DllImport("user32.dll")]
    static extern IntPtr CreateIconFromResourceEx(byte[] data, uint size, bool icon, uint version, int width, int height, uint flags);
    [DllImport("user32.dll")]
    static extern bool DestroyIcon(IntPtr icon);

    static IntPtr _list;

    static bool Open()
    {
        if (_list != IntPtr.Zero) return true;
        if (CoCreateInstance(TaskbarList, IntPtr.Zero, 1, TaskbarList3, out _list) < 0) { _list = IntPtr.Zero; return false; }
        ((delegate* unmanaged[Stdcall]<IntPtr, int>)(*(void***)_list)[HrInit])(_list);
        return true;
    }

    public static void SetProgress(IntPtr window, bool working, int? percent)
    {
        if (window == IntPtr.Zero || !Open()) return;
        ((delegate* unmanaged[Stdcall]<IntPtr, IntPtr, int, int>)(*(void***)_list)[SetProgressState])(_list, window, !working ? NoProgress : percent is null ? Indeterminate : Normal);
        if (working && percent is { } done) ((delegate* unmanaged[Stdcall]<IntPtr, IntPtr, ulong, ulong, int>)(*(void***)_list)[SetProgressValue])(_list, window, (ulong)Math.Clamp(done, 0, 100), 100);
    }

    public static void SetBadge(IntPtr window, byte[]? png, string description)
    {
        if (window == IntPtr.Zero || !Open()) return;
        var icon = png is null ? IntPtr.Zero : CreateIconFromResourceEx(png, (uint)png.Length, true, 0x00030000, 0, 0, 0);
        fixed (char* text = description)
            ((delegate* unmanaged[Stdcall]<IntPtr, IntPtr, IntPtr, char*, int>)(*(void***)_list)[SetOverlayIcon])(_list, window, icon, text);
        // The taskbar keeps its own copy.
        if (icon != IntPtr.Zero) DestroyIcon(icon);
    }
}

/// <summary>
/// Ctrl+Alt+Space, Ctrl+Alt+K and Ctrl+Alt+N on a thread of their own: Windows posts the
/// key presses to the thread that registered them, so it needs its own message loop.
/// </summary>
sealed class WindowsShortcuts : IGlobalShortcuts
{
    const uint WmHotkey = 0x0312, WmQuit = 0x0012, ModAlt = 0x1, ModControl = 0x2, ModNoRepeat = 0x4000;
    static readonly (int Id, uint Key)[] Keys = [(1, 0x20), (2, 'K'), (3, 'N')];

    [StructLayout(LayoutKind.Sequential)]
    struct Msg { public IntPtr Hwnd; public uint Message; public IntPtr WParam; public IntPtr LParam; public uint Time; public int X; public int Y; public uint Private; }

    [DllImport("user32.dll", SetLastError = true)] static extern bool RegisterHotKey(IntPtr hWnd, int id, uint modifiers, uint key);
    [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr hWnd, int id);
    [DllImport("user32.dll")] static extern int GetMessage(out Msg msg, IntPtr hWnd, uint min, uint max);
    [DllImport("user32.dll")] static extern bool PostThreadMessage(uint threadId, uint msg, IntPtr wParam, IntPtr lParam);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();

    Thread? _thread;
    uint _threadId;

    public bool Registered { get; private set; }
    public string? Error { get; private set; }
    public event Action<string>? Pressed;

    public void Start()
    {
        if (_thread is not null) return;
        using var ready = new ManualResetEventSlim();
        _thread = new Thread(() => Run(ready)) { IsBackground = true, Name = "Cluster shortcuts" };
        _thread.Start();
        ready.Wait(TimeSpan.FromSeconds(2));
    }

    void Run(ManualResetEventSlim ready)
    {
        _threadId = GetCurrentThreadId();
        var taken = new List<string>();
        for (var i = 0; i < Keys.Length; i++)
            if (!RegisterHotKey(IntPtr.Zero, Keys[i].Id, ModControl | ModAlt | ModNoRepeat, Keys[i].Key)) taken.Add(IGlobalShortcuts.Bindings[i].Keys);
        Registered = taken.Count < Keys.Length;
        Error = taken.Count == 0 ? null : $"Another app is using {string.Join(", ", taken)}.";
        ready.Set();
        while (GetMessage(out var msg, IntPtr.Zero, 0, 0) > 0)
        {
            if (msg.Message != WmHotkey) continue;
            var index = Array.FindIndex(Keys, k => k.Id == (int)msg.WParam);
            if (index >= 0) Pressed?.Invoke(IGlobalShortcuts.Bindings[index].Command);
        }
        foreach (var (id, _) in Keys) UnregisterHotKey(IntPtr.Zero, id);
    }

    public void Stop()
    {
        if (_thread is null) return;
        PostThreadMessage(_threadId, WmQuit, IntPtr.Zero, IntPtr.Zero);
        _thread.Join(TimeSpan.FromSeconds(1));
        _thread = null;
        Registered = false;
        Error = null;
    }

    public void Dispose() => Stop();
}
#endif
