using Avalonia;
using Cluster.Desktop.Core;

namespace Cluster.Desktop;

public static class Program
{
    /// <summary>This app's claim to be the one running Cluster; null in tools that host the app.</summary>
    internal static SingleInstance? Instance { get; private set; }
    /// <summary>The cluster:// link Cluster was opened with, if any.</summary>
    internal static string? StartupLink { get; private set; }

    [STAThread]
    public static int Main(string[] args)
    {
        Instance = SingleInstance.Claim(args);
        if (Instance is null) return 0;
        StartupLink = DeepLink.Find(args);
        try { return BuildApp().StartWithClassicDesktopLifetime(args); }
        finally { Instance.Dispose(); }
    }

    public static AppBuilder BuildApp() => AppBuilder.Configure<App>().UsePlatformDetect().LogToTrace();
}
