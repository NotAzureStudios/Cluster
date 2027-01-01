using Avalonia;
using Avalonia.Controls;
using Avalonia.Controls.ApplicationLifetimes;
using Avalonia.Markup.Xaml;
using Avalonia.Platform;
using Avalonia.Threading;
using Cluster.Desktop.Core;
using Cluster.Desktop.Features.Shell;
using Cluster.Desktop.Features.Web;

namespace Cluster.Desktop;

public partial class App : Application
{
    bool _quitting;
    /// <summary>Ends the off-screen start, if Cluster opened in the tray.</summary>
    Action? _settle;

    public override void Initialize() => AvaloniaXamlLoader.Load(this);

    public override void OnFrameworkInitializationCompleted()
    {
        if (ApplicationLifetime is IClassicDesktopStyleApplicationLifetime desktop)
        {
            // Closing the window keeps Cluster in the tray; Quit in the tray ends it.
            desktop.ShutdownMode = ShutdownMode.OnExplicitShutdown;
            var store = AppStore.Open();
            var app = new DesktopApp(store, OsIntegration.CreateShortcuts(), Program.Crashes);
            // A crash on the UI thread is written down before Cluster closes.
            Dispatcher.UIThread.UnhandledException += (_, e) => Program.Crashes?.Write(e.Exception, "ui");
            OsIntegration.Register(SaveIcon());
            var shell = new ShellViewModel(app, WorkstationHost.ForCurrentInstall());
            var window = new MainWindow { DataContext = shell };
            WindowPlacement.Restore(window, store.Window);
            if (Program.StartHidden) StartInTray(window, app); else desktop.MainWindow = window;
            var quit = () =>
            {
                _quitting = true;
                WindowPlacement.Save(window, store);
                desktop.Shutdown();
            };

            app.WindowActive = () => window.IsVisible && window.IsActive;
            app.ShowWindow = () => Bring(window);
            app.OpenWorkspace = (route, title) =>
                new Window { Title = title, Icon = window.Icon, Width = 1100, Height = 760, MinWidth = 640, MinHeight = 480, DataContext = shell, Content = new WebPane { FixedRoute = route } }.Show();
            app.ShowServers = () => { Bring(window); window.ShowServers(); };
            app.InstallUpdate = offer =>
            {
                Updater.Install(offer);
                quit();
            };

            window.Closing += (_, e) =>
            {
                if (_quitting) return;
                e.Cancel = true;
                if (store.QuitOnClose) { Dispatcher.UIThread.Post(quit); return; }
                WindowPlacement.Save(window, store);
                window.Hide();
                if (store.TrayExplained) return;
                store.TrayExplained = true;
                OsIntegration.Notify("Cluster is still running", "It's in the tray. Quit from the tray menu.", "cluster://open/dashboard");
            };
            var (tray, updateItem) = AddTray(quit, window, shell);
            var taskbar = new TaskbarStatus(window, tray);
            app.UnreadChanged += () => Dispatcher.UIThread.Post(() => taskbar.ShowUnread(app.Unread));
            app.ProgressChanged += () => Dispatcher.UIThread.Post(() => taskbar.ShowProgress(app.Progress.Working, app.Progress.Percent));
            app.Updates = new AppUpdates(Updater.ForCurrentInstall(Path.Combine(AppStore.Folder, "Updates")));
            app.Updates.Ready += offer => Dispatcher.UIThread.Post(() =>
            {
                shell.Update = offer;
                updateItem.Header = $"Restart to update to {offer.Version}";
                updateItem.IsVisible = true;
            });
            _ = app.Updates.KeepCurrentAsync();

            if (Program.Instance is { } instance)
                instance.Received += args => Dispatcher.UIThread.Post(() =>
                {
                    // Windows opening it at sign-in while it's already running isn't someone asking for it.
                    if (args.Contains(Program.HiddenArgument)) return;
                    Bring(window);
                    if (DeepLink.Find(args) is { } link) shell.OpenLink(link);
                });
            if (Program.StartupLink is { } startup) shell.OpenLink(startup);

            if (app.Shortcuts is { } shortcuts)
            {
                shortcuts.Pressed += command => Dispatcher.UIThread.Post(() =>
                {
                    Bring(window);
                    if (command != "show") shell.RunCommand(command);
                });
                if (store.ShortcutsOn) shortcuts.Start();
            }

            desktop.ShutdownRequested += (_, _) =>
            {
                app.Shortcuts?.Dispose();
                shell.Dispose();
                OsIntegration.ClearNotifications();
            };
            _ = shell.StartAsync();
        }
        base.OnFrameworkInitializationCompleted();
    }

    /// <summary>
    /// Opens Cluster without showing it. The web screens only run in a window that has been
    /// opened, and they bring the notifications, so it opens off-screen until they're up.
    /// </summary>
    void StartInTray(Window window, DesktopApp app)
    {
        var (position, inTaskbar) = (window.Position, window.ShowInTaskbar);
        var state = window.WindowState;
        var placed = window.WindowStartupLocation == WindowStartupLocation.Manual;
        window.WindowStartupLocation = WindowStartupLocation.Manual;
        window.WindowState = WindowState.Normal;
        window.Position = new PixelPoint(-20_000, -20_000);
        window.ShowInTaskbar = false;
        window.ShowActivated = false;
        _settle = () =>
        {
            _settle = null;
            window.Hide();
            window.Position = placed ? position : Middle(window);
            window.WindowState = state;
            window.ShowInTaskbar = inTaskbar;
            window.ShowActivated = true;
        };
        var settle = () => Dispatcher.UIThread.Post(() => _settle?.Invoke());
        app.WebOpened += settle;
        // Signed out, or the server is slow: don't stay off-screen.
        DispatcherTimer.RunOnce(settle, TimeSpan.FromSeconds(30));
        window.Show();
    }

    static PixelPoint Middle(Window window)
    {
        if (window.Screens.Primary is not { } screen) return default;
        var size = PixelSize.FromSize(window.ClientSize, screen.Scaling);
        return screen.WorkingArea.CenterRect(new PixelRect(size)).Position;
    }

    (TrayIcon Tray, NativeMenuItem Update) AddTray(Action quitApp, Window window, ShellViewModel shell)
    {
        var update = new NativeMenuItem("Restart to update") { IsVisible = false };
        update.Click += (_, _) => shell.RestartToUpdateCommand.Execute(null);
        var open = new NativeMenuItem("Open Cluster");
        open.Click += (_, _) => Bring(window);
        var servers = new NativeMenuItem("Servers…");
        servers.Click += (_, _) => { Bring(window); ((MainWindow)window).ShowServers(); };
        var create = new NativeMenuItem("Quick create");
        create.Click += (_, _) => { Bring(window); shell.RunCommand("quick-create"); };
        var quit = new NativeMenuItem("Quit Cluster");
        quit.Click += (_, _) => quitApp();
        var menu = new NativeMenu();
        menu.Items.Add(open);
        menu.Items.Add(create);
        menu.Items.Add(servers);
        menu.Items.Add(update);
        menu.Items.Add(new NativeMenuItemSeparator());
        menu.Items.Add(quit);
        var tray = new TrayIcon { Icon = window.Icon, ToolTipText = "Cluster", Menu = menu };
        tray.Clicked += (_, _) => Bring(window);
        TrayIcon.SetIcons(this, new TrayIcons { tray });
        return (tray, update);
    }

    void Bring(Window window)
    {
        _settle?.Invoke();
        window.Show();
        if (window.WindowState == WindowState.Minimized) window.WindowState = WindowState.Normal;
        window.Activate();
    }

    /// <summary>Notifications show Cluster's icon from a file, so the app keeps a copy beside its settings.</summary>
    static string SaveIcon()
    {
        var path = Path.Combine(AppStore.Folder, "cluster.png");
        try
        {
            using var source = AssetLoader.Open(new Uri("avares://Cluster/Assets/cluster.png"));
            if (File.Exists(path) && new FileInfo(path).Length == source.Length) return path;
            Directory.CreateDirectory(AppStore.Folder);
            using var target = File.Create(path);
            source.CopyTo(target);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
        return path;
    }
}
