using System.ComponentModel;
using System.Text.Json;
using Avalonia.Controls;
using Avalonia.Platform;
using Cluster.Desktop.Core;
using Cluster.Desktop.Features.Shell;

namespace Cluster.Desktop.Features.Web;

/// <summary>
/// The web app's screens inside the desktop app: one web view, signed in with the
/// desktop session, its own sidebar hidden, and window.clusterDesktop answered by the
/// app. Switching tools changes the route in place, so screens open without reloading.
/// Pages from anywhere but the server open in your browser instead.
/// </summary>
public partial class WebPane : UserControl, IWebHost
{
    ShellViewModel? _shell;
    NativeBridge? _bridge;
    NativeWebView? _web;
    string? _profile;
    Uri? _loadedFor;
    bool _ready;
    bool _onServer;
    TaskCompletionSource? _navigation;

    public WebPane()
    {
        InitializeComponent();
        DataContextChanged += (_, _) =>
        {
            if (_shell is not null)
            {
                _shell.PropertyChanged -= OnShellChanged;
                _shell.LinkOpened -= OnLink;
                _shell.CommandRequested -= OnCommand;
                _shell.RouteRequested -= OnRoute;
                _shell.TransfersChanged -= OnTransfers;
            }
            _bridge?.Closed();
            _shell = DataContext as ShellViewModel;
            _bridge = _shell is null ? null : new NativeBridge(_shell.App, _shell, this);
            if (_shell is not null)
            {
                _shell.PropertyChanged += OnShellChanged;
                _shell.TransfersChanged += OnTransfers;
                if (FixedRoute is null)
                {
                    _shell.LinkOpened += OnLink;
                    _shell.CommandRequested += OnCommand;
                    _shell.RouteRequested += OnRoute;
                }
            }
            UseProfile();
        };
    }

    protected override void OnDetachedFromVisualTree(Avalonia.VisualTreeAttachmentEventArgs e)
    {
        base.OnDetachedFromVisualTree(e);
        _bridge?.Closed();
    }

    NativeWebView Web => _web ?? throw new InvalidOperationException("No web view yet.");

    /// <summary>
    /// One web view per server, each with its own data folder, so sessions and site data
    /// never mix between servers. Switching servers swaps the web view.
    /// </summary>
    void UseProfile()
    {
        var profile = _shell?.Server is { } server ? AppStore.ProfileFolder(server.BaseUrl.ToString()) : null;
        if (profile == _profile && _web is not null) { _ = LoadAsync(); return; }
        if (_web is not null) Host.Children.Remove(_web);
        _bridge?.Closed();
        _web = null;
        _ready = false;
        _loadedFor = null;
        _profile = profile;
        if (profile is null) return;
        var web = new NativeWebView();
        Wire(web, Path.Combine(profile, "WebView"));
        _web = web;
        Host.Children.Insert(0, web);
    }

    void Wire(NativeWebView web, string dataFolder)
    {
        web.EnvironmentRequested += (_, e) =>
        {
            if (e is WindowsWebView2EnvironmentRequestedEventArgs webView2) webView2.UserDataFolder = dataFolder;
        };
        web.AdapterCreated += (_, _) => { if (_web == web) { _ready = true; _ = LoadAsync(); } };
        web.NavigationStarted += (_, e) =>
        {
            _onServer = e.Request is { } url && OnServer(url);
            if (_onServer || e.Request is null || e.Request.Scheme == "about") return;
            e.Cancel = true;
            OpenOutside(e.Request);
        };
        web.NavigationCompleted += (_, _) => { if (_web == web) _navigation?.TrySetResult(); };
        web.NewWindowRequested += (_, e) =>
        {
            e.Handled = true;
            if (e.Request is not { } url) return;
            var route = url.Fragment.TrimStart('#');
            if (OnServer(url) && DeepLink.SafeRoute(route)) _shell?.App.OpenWorkspace(route, "Cluster");
            else OpenOutside(url);
        };
        web.WebMessageReceived += async (_, e) =>
        {
            if (_web != web || _bridge is null || !_onServer) return;
            if (await _bridge.HandleAsync(e.Body) is { } reply) await web.InvokeScript($"window.__clusterNativeDeliver && window.__clusterNativeDeliver({reply})");
        };
    }

    /// <summary>For a screen in its own window: always this route, whatever the sidebar shows.</summary>
    public string? FixedRoute { get; init; }

    public TopLevel? Window => TopLevel.GetTopLevel(this);
    public void Back() => _web?.GoBack();
    public void Forward() => _web?.GoForward();
    public void Reload() => _web?.Refresh();

    bool OnServer(Uri url) =>
        _shell?.Server?.BaseUrl is { } server && Uri.Compare(url, server, UriComponents.SchemeAndServer, UriFormat.Unescaped, StringComparison.OrdinalIgnoreCase) == 0;

    static void OpenOutside(Uri url)
    {
        if (url.Scheme is not ("https" or "http" or "mailto")) return;
        System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(url.AbsoluteUri) { UseShellExecute = true });
    }

    void OnShellChanged(object? sender, PropertyChangedEventArgs e)
    {
        if (e.PropertyName == nameof(ShellViewModel.Server)) UseProfile();
        else if (e.PropertyName == nameof(ShellViewModel.Offline) && _shell is { Offline: false } && _loadedFor is not null)
            // Nothing was kept on this computer yet, so the page never opened.
            _ = _web?.InvokeScript("document.getElementById('root') || location.reload()");
    }

    void OnRoute(string route)
    {
        if (_loadedFor is not null) _ = _web?.InvokeScript($"location.hash = {Js(route)}");
    }

    public void Follow(string route, string title)
    {
        if (FixedRoute is null) _shell?.FollowRoute(route, title);
    }

    /// <summary>Hands a link to the web app, or holds it until the app is listening.</summary>
    void OnLink(string link) => _ = _web?.InvokeScript(
        $"(function(u){{if(window.__clusterDeepLinkReady)window.dispatchEvent(new CustomEvent('cluster:desktop-deep-link',{{detail:u}}));else(window.__clusterPendingDeepLinks=window.__clusterPendingDeepLinks||[]).push(u)}})({Js(link)})");

    /// <summary>Transfers change on a background thread; the page hears about it on the UI thread.</summary>
    void OnTransfers() => Avalonia.Threading.Dispatcher.UIThread.Post(() =>
    {
        if (_bridge is null || _loadedFor is null || !_onServer) return;
        _ = _web?.InvokeScript($"window.__clusterNativeEventDeliver && window.__clusterNativeEventDeliver({_bridge.TransferEvent()})");
    });

    /// <summary>Windows reports a press on its own thread; the page acts on it as the signed-in person.</summary>
    public void NotificationPressed(string subject, string action, string? text) => Avalonia.Threading.Dispatcher.UIThread.Post(() =>
    {
        var detail = new System.Text.Json.Nodes.JsonObject { ["subject"] = subject, ["action"] = action, ["text"] = text }.ToJsonString();
        if (_loadedFor is not null) _ = _web?.InvokeScript($"window.dispatchEvent(new CustomEvent('cluster:desktop-notification-action',{{detail:{detail}}}))");
    });

    void OnCommand(string command) => _ = _web?.InvokeScript($"window.dispatchEvent(new CustomEvent('cluster-native-command',{{detail:{{command:{Js(command)}}}}}))");

    /// <summary>Hands the desktop session to the web view, then opens the web app.</summary>
    async Task LoadAsync()
    {
        if (!_ready || _web is null || _shell?.Server is not { } server || _loadedFor == server.BaseUrl) return;
        _loadedFor = server.BaseUrl;
        Status.Text = "";
        if (Web.TryGetCookieManager() is { } cookies)
            foreach (var cookie in server.Cookies) cookies.AddOrUpdateCookie(cookie);

        // The server ties a session to one device; the web app must use this app's device ID.
        // Offline, the web app kept on this computer already has it.
        if (!_shell.Offline)
        {
            await NavigateAsync(new Uri(server.BaseUrl, "api/meta/compatibility"));
            await Web.InvokeScript($"localStorage.setItem('cluster-installation-device-id', {Js(_shell.DeviceId)})");
        }

        var route = FixedRoute ?? _shell.Current?.Route ?? "dashboard";
        await NavigateAsync(new Uri(server.BaseUrl, $"?embed=desktop&clusterDesktop=1#{route}"));
        if (FixedRoute is not null) return;
        if (_shell.TakePendingLink() is { } link) OnLink(link);
        _shell.App.ReportWebOpened();
    }

    async Task NavigateAsync(Uri url)
    {
        _navigation = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        Web.Navigate(url);
        await Task.WhenAny(_navigation.Task, Task.Delay(TimeSpan.FromSeconds(20)));
    }

    static string Js(string value) => JsonSerializer.Serialize(value, Json.Shared.GetTypeInfo<string>());
}
