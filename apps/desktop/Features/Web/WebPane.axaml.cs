using System.ComponentModel;
using System.Text.Json;
using Avalonia.Controls;
using Avalonia.Platform;
using Cluster.Desktop.Core;
using Cluster.Desktop.Features.Shell;

namespace Cluster.Desktop.Features.Web;

/// <summary>
/// The web app's screens inside the desktop app: one web view, signed in with the
/// desktop session, its own sidebar hidden. Switching tools changes the route in
/// place, so screens open without reloading.
/// </summary>
public partial class WebPane : UserControl
{
    ShellViewModel? _shell;
    Uri? _loadedFor;
    bool _ready;
    TaskCompletionSource? _navigation;

    public WebPane()
    {
        InitializeComponent();
        Web.EnvironmentRequested += (_, e) =>
        {
            if (e is WindowsWebView2EnvironmentRequestedEventArgs webView2) webView2.UserDataFolder = Path.Combine(AppStore.Folder, "WebView");
        };
        Web.AdapterCreated += (_, _) => { _ready = true; _ = LoadAsync(); };
        Web.NavigationCompleted += (_, _) => _navigation?.TrySetResult();
        DataContextChanged += (_, _) =>
        {
            if (_shell is not null) _shell.PropertyChanged -= OnShellChanged;
            _shell = DataContext as ShellViewModel;
            if (_shell is not null) _shell.PropertyChanged += OnShellChanged;
            _ = LoadAsync();
        };
    }

    void OnShellChanged(object? sender, PropertyChangedEventArgs e)
    {
        if (e.PropertyName == nameof(ShellViewModel.Server)) _ = LoadAsync();
        else if (e.PropertyName == nameof(ShellViewModel.Current) && _shell?.Current?.Route is { } route && _loadedFor is not null)
            _ = Web.InvokeScript($"location.hash = {JsonSerializer.Serialize(route, Json.Shared.GetTypeInfo<string>())}");
    }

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
        var deviceId = JsonSerializer.Serialize(_shell.DeviceId, Json.Shared.GetTypeInfo<string>());
        await Web.InvokeScript($"localStorage.setItem('cluster-installation-device-id', {deviceId})");

        var route = _shell.Current?.Route ?? "dashboard";
        await NavigateAsync(new Uri(server.BaseUrl, $"?embed=desktop#{route}"));
    }

    async Task NavigateAsync(Uri url)
    {
        _navigation = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        Web.Navigate(url);
        await Task.WhenAny(_navigation.Task, Task.Delay(TimeSpan.FromSeconds(20)));
    }
}
