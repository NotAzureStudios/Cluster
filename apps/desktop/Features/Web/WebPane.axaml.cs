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
    Uri? _loadedFor;
    bool _ready;
    bool _onServer;
    TaskCompletionSource? _navigation;

    public WebPane()
    {
        InitializeComponent();
        Web.EnvironmentRequested += (_, e) =>
        {
            if (e is WindowsWebView2EnvironmentRequestedEventArgs webView2) webView2.UserDataFolder = Path.Combine(AppStore.Folder, "WebView");
        };
        Web.AdapterCreated += (_, _) => { _ready = true; _ = LoadAsync(); };
        Web.NavigationStarted += (_, e) =>
        {
            _onServer = e.Request is { } url && OnServer(url);
            if (_onServer || e.Request is null || e.Request.Scheme == "about") return;
            e.Cancel = true;
            OpenOutside(e.Request);
        };
        Web.NavigationCompleted += (_, _) => _navigation?.TrySetResult();
        Web.NewWindowRequested += (_, e) =>
        {
            e.Handled = true;
            if (e.Request is not { } url) return;
            var route = url.Fragment.TrimStart('#');
            if (OnServer(url) && DeepLink.SafeRoute(route)) _shell?.App.OpenWorkspace(route, "Cluster");
            else OpenOutside(url);
        };
        Web.WebMessageReceived += async (_, e) =>
        {
            if (_bridge is null || !_onServer) return;
            if (await _bridge.HandleAsync(e.Body) is { } reply) await Web.InvokeScript($"window.__clusterNativeDeliver && window.__clusterNativeDeliver({reply})");
        };
        DataContextChanged += (_, _) =>
        {
            if (_shell is not null)
            {
                _shell.PropertyChanged -= OnShellChanged;
                _shell.LinkOpened -= OnLink;
                _shell.CommandRequested -= OnCommand;
            }
            _shell = DataContext as ShellViewModel;
            _bridge = _shell is null ? null : new NativeBridge(_shell.App, _shell, this);
            if (_shell is not null)
            {
                _shell.PropertyChanged += OnShellChanged;
                if (FixedRoute is null)
                {
                    _shell.LinkOpened += OnLink;
                    _shell.CommandRequested += OnCommand;
                }
            }
            _ = LoadAsync();
        };
    }

    /// <summary>For a screen in its own window: always this route, whatever the sidebar shows.</summary>
    public string? FixedRoute { get; init; }

    public TopLevel? Window => TopLevel.GetTopLevel(this);
    public void Back() => Web.GoBack();
    public void Forward() => Web.GoForward();
    public void Reload() => Web.Refresh();

    bool OnServer(Uri url) =>
        _shell?.Server?.BaseUrl is { } server && Uri.Compare(url, server, UriComponents.SchemeAndServer, UriFormat.Unescaped, StringComparison.OrdinalIgnoreCase) == 0;

    static void OpenOutside(Uri url)
    {
        if (url.Scheme is not ("https" or "http" or "mailto")) return;
        System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(url.AbsoluteUri) { UseShellExecute = true });
    }

    void OnShellChanged(object? sender, PropertyChangedEventArgs e)
    {
        if (e.PropertyName == nameof(ShellViewModel.Server)) _ = LoadAsync();
        else if (e.PropertyName == nameof(ShellViewModel.Current) && FixedRoute is null && _shell?.Current?.Route is { } route && _loadedFor is not null)
            _ = Web.InvokeScript($"location.hash = {Js(route)}");
    }

    /// <summary>Hands a link to the web app, or holds it until the app is listening.</summary>
    void OnLink(string link) => _ = Web.InvokeScript(
        $"(function(u){{if(window.__clusterDeepLinkReady)window.dispatchEvent(new CustomEvent('cluster:desktop-deep-link',{{detail:u}}));else(window.__clusterPendingDeepLinks=window.__clusterPendingDeepLinks||[]).push(u)}})({Js(link)})");

    void OnCommand(string command) => _ = Web.InvokeScript($"window.dispatchEvent(new CustomEvent('cluster-native-command',{{detail:{{command:{Js(command)}}}}}))");

    /// <summary>Hands the desktop session to the web view, then opens the web app.</summary>
    async Task LoadAsync()
    {
        if (!_ready || _shell?.Server is not { } server || _loadedFor == server.BaseUrl) return;
        _loadedFor = server.BaseUrl;
        Status.Text = "";
        if (Web.TryGetCookieManager() is { } cookies)
            foreach (var cookie in server.Cookies) cookies.AddOrUpdateCookie(cookie);

        // The server ties a session to one device; the web app must use this app's device ID.
        await NavigateAsync(new Uri(server.BaseUrl, "api/meta/compatibility"));
        await Web.InvokeScript($"localStorage.setItem('cluster-installation-device-id', {Js(_shell.DeviceId)})");

        var route = FixedRoute ?? _shell.Current?.Route ?? "dashboard";
        await NavigateAsync(new Uri(server.BaseUrl, $"?embed=desktop&clusterDesktop=1#{route}"));
        if (FixedRoute is null && _shell.TakePendingLink() is { } link) OnLink(link);
    }

    async Task NavigateAsync(Uri url)
    {
        _navigation = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        Web.Navigate(url);
        await Task.WhenAny(_navigation.Task, Task.Delay(TimeSpan.FromSeconds(20)));
    }

    static string Js(string value) => JsonSerializer.Serialize(value, Json.Shared.GetTypeInfo<string>());
}
