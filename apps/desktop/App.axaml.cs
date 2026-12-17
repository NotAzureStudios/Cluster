using Avalonia;
using Avalonia.Controls.ApplicationLifetimes;
using Avalonia.Markup.Xaml;
using Cluster.Desktop.Core;
using Cluster.Desktop.Features.Shell;

namespace Cluster.Desktop;

public partial class App : Application
{
    public override void Initialize() => AvaloniaXamlLoader.Load(this);

    public override void OnFrameworkInitializationCompleted()
    {
        if (ApplicationLifetime is IClassicDesktopStyleApplicationLifetime desktop)
        {
            var shell = new ShellViewModel(AppStore.Open(), WorkstationHost.ForCurrentInstall());
            desktop.MainWindow = new MainWindow { DataContext = shell };
            desktop.ShutdownRequested += (_, _) => shell.Dispose();
            _ = shell.StartAsync();
        }
        base.OnFrameworkInitializationCompleted();
    }
}
