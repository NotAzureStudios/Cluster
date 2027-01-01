#if WINDOWS
using System.Diagnostics;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json.Nodes;
using Cluster.Desktop.Core;
using Microsoft.Win32;

/// <summary>
/// The built app itself, on real Windows, against a stand-in server: it starts in the tray,
/// opens the web screens, answers them, and comes and goes the way Windows expects.
/// Writes to this account's Cluster settings, so it's for build machines only.
/// </summary>
static class AppCheck
{
    // Asks the app what the real web app asks, and reports each answer.
    const string Page = """
        <!doctype html><title>Cluster</title><div id="root">Cluster</div><script>
        const waiting = new Map(); let n = 0, runtime = {};
        window.__clusterNativeDeliver = r => { waiting.get(r.id)?.(r); waiting.delete(r.id); };
        const ask = (capability, payload = {}) => new Promise(done => {
          const id = "check-" + ++n; waiting.set(id, done);
          setTimeout(() => done({ ok: false, error: "no answer" }), 10000);
          window.invokeCSharpAction(JSON.stringify({ schema: 1, id, capability, payload, profileId: runtime.profileId, brokerEpoch: runtime.brokerEpoch }));
        });
        const tell = (step, value) => fetch("/check/" + step, { method: "POST", body: JSON.stringify(value) });
        (async () => {
          const info = await ask("runtime.info"); runtime = info.result || {};
          await tell("runtime", info);
          await tell("settings", await ask("app.settings"));
          await tell("badge", await ask("app.badge", { count: 7 }));
          await tell("progress", await ask("app.progress", { working: true, percent: 40 }));
          await tell("route", await ask("app.route", { route: "projects", title: "Projects" }));
          await tell("startup-on", await ask("app.settings.set", { startWithWindows: true }));
          await tell("startup-off", await ask("app.settings.set", { startWithWindows: false }));
          await fetch("/check/wait-close");
          await tell("quit", await ask("app.settings.set", { quitOnClose: true }));
        })().catch(e => tell("failed", { error: String(e) }));
        </script>
        """;

    public static async Task RunAsync(string exe, Action<string, bool> check)
    {
        var port = Random.Shared.Next(20000, 40000);
        var url = $"http://127.0.0.1:{port}/";
        using var server = new StubServer(url, Page);
        var store = AppStore.Open();
        store.Remember(new(url, "Check"));
        store.SetSession(url, "cluster_session=check");

        using var app = Process.Start(new ProcessStartInfo(exe, "--hidden"))!;
        try
        {
            check("the app starts and stays running", !app.WaitForExit(3000));
            check("the web screens open and reach the app", await server.Heard("runtime", 90) is { } runtime && Ok(runtime));
            check("the app's settings can be read", await server.Heard("settings", 20) is { } settings && Ok(settings) && settings["result"]?["startWithWindows"] is not null);
            check("the unread count is taken", await server.Heard("badge", 20) is { } badge && Ok(badge));
            check("the page's progress is taken", await server.Heard("progress", 20) is { } progress && Ok(progress));
            check("the sidebar hears where the screen went", await server.Heard("route", 20) is { } route && Ok(route));
            await server.Heard("startup-off", 20);
            check("Start with Windows registers this copy, in the tray", server.StartupWhenOn is { } command && command.Contains(exe, StringComparison.OrdinalIgnoreCase) && command.EndsWith("--hidden"));
            check("turning it off removes it", StubServer.StartupCommand() is null);
            check("starting in the tray shows no window", await Until(() => Visible(app) == IntPtr.Zero, 45));

            using (var again = Process.Start(new ProcessStartInfo(exe, "--hidden"))!) again.WaitForExit(20000);
            await Task.Delay(1500);
            check("Windows starting it twice shows nothing", Visible(app) == IntPtr.Zero);
            using (var again = Process.Start(exe)) check("opening it again hands over and ends", again.WaitForExit(20000));
            check("and brings the window up", await Until(() => Visible(app) != IntPtr.Zero, 20));

            PostMessage(Visible(app), 0x0010, 0, 0);
            check("closing the window keeps it in the tray", await Until(() => Visible(app) == IntPtr.Zero, 20) && !app.HasExited);
            check("where the window was is kept", AppStore.Open().Window is { Width: > 100 });

            using (var again = Process.Start(exe)) again.WaitForExit(20000);
            await Until(() => Visible(app) != IntPtr.Zero, 20);
            server.LetClose();
            await server.Heard("quit", 20);
            PostMessage(Visible(app), 0x0010, 0, 0);
            check("with Keep running off, closing ends it", app.WaitForExit(20000));
            check("nothing crashed", !Directory.Exists(Path.Combine(AppStore.Folder, "Crashes")) || !Directory.EnumerateFiles(Path.Combine(AppStore.Folder, "Crashes"), "*.txt").Any());
        }
        finally
        {
            if (!app.HasExited) app.Kill(entireProcessTree: true);
            foreach (var line in server.Log) Console.WriteLine($"  {line}");
        }
    }

    static bool Ok(JsonNode reply) => reply["ok"]?.GetValue<bool>() == true;

    static async Task<bool> Until(Func<bool> done, int seconds)
    {
        for (var end = DateTime.UtcNow.AddSeconds(seconds); DateTime.UtcNow < end; await Task.Delay(200)) if (done()) return true;
        return done();
    }

    /// <summary>The app's main window, if any of it is on a screen.</summary>
    static IntPtr Visible(Process app)
    {
        var found = IntPtr.Zero;
        EnumWindows((window, _) =>
        {
            GetWindowThreadProcessId(window, out var owner);
            if (owner != app.Id || !IsWindowVisible(window) || !GetWindowRect(window, out var at)) return true;
            if (at.Right - at.Left < 300 || at.Bottom - at.Top < 200 || at.Right < -10_000) return true;
            found = window;
            return false;
        }, 0);
        return found;
    }

    delegate bool WindowSeen(IntPtr window, nint state);
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")] static extern bool EnumWindows(WindowSeen seen, nint state);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out int process);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Rect at);
    [DllImport("user32.dll", EntryPoint = "PostMessageW")] static extern bool PostMessage(IntPtr window, uint message, nint w, nint l);

    sealed class StubServer : IDisposable
    {
        readonly HttpListener _listener = new();
        readonly string _page;
        readonly System.Collections.Concurrent.ConcurrentDictionary<string, JsonNode> _heard = [];
        readonly TaskCompletionSource _close = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public System.Collections.Concurrent.ConcurrentQueue<string> Log { get; } = [];
        public string? StartupWhenOn { get; private set; }

        public StubServer(string prefix, string page)
        {
            _page = page;
            _listener.Prefixes.Add(prefix);
            _listener.Start();
            _ = Task.Run(LoopAsync);
        }

        public static string? StartupCommand()
        {
            using var run = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run");
            return run?.GetValue("ClusterDesktop") as string;
        }

        public void LetClose() => _close.TrySetResult();

        public async Task<JsonNode?> Heard(string step, int seconds)
        {
            await Until(() => _heard.ContainsKey(step) || _heard.ContainsKey("failed"), seconds);
            return _heard.GetValueOrDefault(step);
        }

        async Task LoopAsync()
        {
            while (_listener.IsListening)
            {
                HttpListenerContext context;
                try { context = await _listener.GetContextAsync(); } catch (Exception e) when (e is HttpListenerException or ObjectDisposedException) { return; }
                // One request waits for the test, so each gets its own task.
                _ = Task.Run(async () =>
                {
                    try { await HandleAsync(context); context.Response.Close(); }
                    catch (Exception e) { Log.Enqueue($"stub: {e.Message}"); }
                });
            }
        }

        async Task HandleAsync(HttpListenerContext context)
        {
            var path = context.Request.Url!.AbsolutePath;
            var body = await new StreamReader(context.Request.InputStream).ReadToEndAsync();
            Log.Enqueue($"{context.Request.HttpMethod} {path} {(path.StartsWith("/check/") ? body : "")}");
            if (path == "/") { await SendAsync(context, "text/html", _page); return; }
            if (path == "/check/wait-close") await _close.Task;
            else if (path.StartsWith("/check/"))
            {
                if (path == "/check/startup-on") StartupWhenOn = StartupCommand();
                _heard[path["/check/".Length..]] = JsonNode.Parse(body)!;
            }
            else if (path == "/api/me") { await SendAsync(context, "application/json", """{"user":{"id":"u1","username":"alex","displayName":"Alex","isAdmin":true}}"""); return; }
            else if (path == "/api/auth/csrf") { await SendAsync(context, "application/json", """{"token":"check"}"""); return; }
            else if (path is not ("/api/meta/compatibility" or "/api/bootstrap")) context.Response.StatusCode = 404;
            await SendAsync(context, "application/json", "{}");
        }

        static Task SendAsync(HttpListenerContext context, string type, string text)
        {
            context.Response.ContentType = type;
            return context.Response.OutputStream.WriteAsync(Encoding.UTF8.GetBytes(text)).AsTask();
        }

        public void Dispose() => _listener.Close();
    }
}
#endif
