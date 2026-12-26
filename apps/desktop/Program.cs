using Avalonia;
using Cluster.Desktop.Core;

namespace Cluster.Desktop;

public static class Program
{
    /// <summary>This app's claim to be the one running Cluster; null in tools that host the app.</summary>
    internal static SingleInstance? Instance { get; private set; }
    /// <summary>The cluster:// link Cluster was opened with, if any.</summary>
    internal static string? StartupLink { get; private set; }
    /// <summary>Opened by Windows at sign-in: stay in the tray.</summary>
    internal const string HiddenArgument = "--hidden";
    internal static bool StartHidden { get; private set; }
    internal static CrashReports? Crashes { get; private set; }

    [STAThread]
    public static int Main(string[] args)
    {
        Instance = SingleInstance.Claim(args);
        if (Instance is null) return 0;
        StartupLink = DeepLink.Find(args);
        StartHidden = args.Contains(HiddenArgument) && StartupLink is null;
        Crashes = CrashReports.Start(Path.Combine(AppStore.Folder, "Crashes"));
        try
        {
            var code = BuildApp().StartWithClassicDesktopLifetime(args);
            Crashes.CleanExit();
            return code;
        }
        catch (Exception e)
        {
            Crashes.Write(e, "fatal");
            throw;
        }
        finally { Instance.Dispose(); }
    }

    public static AppBuilder BuildApp() => AppBuilder.Configure<App>().UsePlatformDetect().LogToTrace();
}
