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
    }

    public static bool Notify(string title, string? body, string link)
    {
        var xml = new XmlDocument();
        var text = body is { Length: > 0 } ? $"<text>{SecurityElement.Escape(body)}</text>" : "";
        xml.LoadXml($"<toast activationType=\"protocol\" launch=\"{SecurityElement.Escape(link)}\"><visual><binding template=\"ToastGeneric\"><text>{SecurityElement.Escape(title)}</text>{text}</binding></visual></toast>");
        ToastNotificationManager.CreateToastNotifier(OsIntegration.AppId).Show(new ToastNotification(xml));
        return true;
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
