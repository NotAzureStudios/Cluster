namespace Cluster.Desktop.Core.Library;

/// <summary>The Library on this computer: a folder in Explorer's sidebar, and a drive letter if you want one.</summary>
public interface ILibraryDrive : IAsyncDisposable
{
    string Root { get; }
    event Action<string>? Status;
    Task StartAsync();
    Task SyncAsync();
    /// <summary>Takes it out of File Explorer. Your files stay in the folder.</summary>
    Task RemoveAsync();
}

public static class LibraryDrive
{
    public static bool Supported =>
#if WINDOWS
        Platform.Windows.CloudLibrary.Supported;
#else
        false;
#endif

    /// <summary>%USERPROFILE%\Cluster\&lt;server&gt;, next to OneDrive and Dropbox.</summary>
    public static string RootFor(Uri server) =>
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Cluster", server.Host);

    public static ILibraryDrive? Create(ServerClient server, string who)
    {
#if WINDOWS
        if (!Supported) return null;
        var state = Path.Combine(AppStore.Folder, "Library", server.BaseUrl.Host + ".json");
        return new Platform.Windows.CloudLibrary(new LibraryApi(server), RootFor(server.BaseUrl), state, who);
#else
        return null;
#endif
    }

    /// <summary>Letters you can give the Library: free ones from L down, then the rest.</summary>
    public static IReadOnlyList<char> FreeLetters()
    {
        var used = DriveInfo.GetDrives().Select(d => char.ToUpperInvariant(d.Name[0])).ToHashSet();
        return "LMNOPQRSTUVWXYZHIJK".Where(c => !used.Contains(c)).ToList();
    }

    /// <summary>Shows the folder as its own drive until sign-out; set again each start.</summary>
    public static bool MapLetter(char letter, string folder)
    {
#if WINDOWS
        return DefineDosDevice(0, $"{letter}:", folder);
#else
        return false;
#endif
    }

    public static void UnmapLetter(char letter, string folder)
    {
#if WINDOWS
        const uint removeDefinition = 0x2, exactMatchOnRemove = 0x4;
        DefineDosDevice(removeDefinition | exactMatchOnRemove, $"{letter}:", folder);
#endif
    }

#if WINDOWS
    [System.Runtime.InteropServices.DllImport("kernel32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode, SetLastError = true)]
    static extern bool DefineDosDevice(uint flags, string device, string? target);
#endif
}
