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
            desktop.MainWindow = window;

            app.WindowActive = () => window.IsVisible && window.IsActive;
            app.ShowWindow = () => Bring(window);
            app.OpenWorkspace = (route, title) =>
                new Window { Title = title, Icon = window.Icon, Width = 1100, Height = 760, MinWidth = 640, MinHeight = 480, DataContext = shell, Content = new WebPane { FixedRoute = route } }.Show();
            app.ShowServers = () => { Bring(window); window.ShowServers(); };
            app.InstallUpdate = offer =>
            {
                Updater.Install(offer);
                _quitting = true;
                desktop.Shutdown();
            };

            window.Closing += (_, e) =>
            {
                if (_quitting) return;
                e.Cancel = true;
                window.Hide();
                if (store.TrayExplained) return;
                store.TrayExplained = true;
                OsIntegration.Notify("Cluster is still running", "It's in the tray. Quit from the tray menu.", "cluster://open/dashboard");
            };
            var updateItem = AddTray(desktop, window, shell);
            if (Updater.ForCurrentInstall(Path.Combine(AppStore.Folder, "Updates")) is { } updater)
                _ = KeepCurrentAsync(updater, shell, updateItem);

            if (Program.Instance is { } instance)
                instance.Received += args => Dispatcher.UIThread.Post(() =>
                {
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
            };
            _ = shell.StartAsync();
        }
        base.OnFrameworkInitializationCompleted();
    }

    /// <summary>Checks for a newer Cluster a minute after start, then every six hours.</summary>
    static async Task KeepCurrentAsync(Updater updater, ShellViewModel shell, NativeMenuItem trayItem)
    {
        await Task.Delay(TimeSpan.FromMinutes(1));
        while (true)
        {
            try
            {
                if (await updater.CheckAsync() is { } offer)
                    Dispatcher.UIThread.Post(() =>
                    {
                        shell.Update = offer;
                        trayItem.Header = $"Restart to update to {offer.Version}";
                        trayItem.IsVisible = true;
                    });
            }
            catch (Exception e) when (e is UpdateException or HttpRequestException or IOException or TaskCanceledException) { }
            await Task.Delay(TimeSpan.FromHours(6));
        }
    }

    NativeMenuItem AddTray(IClassicDesktopStyleApplicationLifetime desktop, Window window, ShellViewModel shell)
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
        quit.Click += (_, _) => { _quitting = true; desktop.Shutdown(); };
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
        return update;
    }

    static void Bring(Window window)
    {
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
