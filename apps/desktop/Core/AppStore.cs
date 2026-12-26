using System.Runtime.InteropServices;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Cluster.Desktop.Core;

/// <summary>Saved servers, this install's device ID and each server's session.</summary>
public sealed partial class AppStore
{
    public sealed record Server(string Url, string Name);
    /// <summary>Where the window was, in screen pixels, and its size when not maximized.</summary>
    public sealed record WindowPlace(int X, int Y, double Width, double Height, bool Maximized);

    internal sealed class State
    {
        public string DeviceId { get; set; } = Guid.NewGuid().ToString("D");
        public List<Server> Servers { get; set; } = [];
        public string? LastServer { get; set; }
        /// <summary>Session cookies by server URL, protected for this Windows user.</summary>
        public Dictionary<string, string> Sessions { get; set; } = [];
        /// <summary>Who you were on each server, so Cluster opens when it can't be reached.</summary>
        public Dictionary<string, User> Users { get; set; } = [];
        /// <summary>This computer's Git token for each server ("id token"), protected the same way.</summary>
        public Dictionary<string, string> GitTokens { get; set; } = [];
        /// <summary>Per server: whether the Library is on this PC, and its drive letter ("" for none).</summary>
        public Dictionary<string, string> LibraryDrives { get; set; } = [];
        public bool NotificationsOff { get; set; }
        public bool ShortcutsOff { get; set; }
        /// <summary>Whether you've been told that closing the window keeps Cluster in the tray.</summary>
        public bool TrayExplained { get; set; }
        public bool QuitOnClose { get; set; }
        public WindowPlace? Window { get; set; }
    }

    readonly string _path;
    readonly State _state;

    AppStore(string path, State state) { _path = path; _state = state; }

    public static string Folder { get; } = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Cluster");

    public static AppStore Open(string? folder = null)
    {
        var path = Path.Combine(folder ?? Folder, "desktop.json");
        State? state = null;
        try { if (File.Exists(path)) state = JsonSerializer.Deserialize(File.ReadAllText(path), StoreJson.Default.State); }
        catch (JsonException) { }
        var store = new AppStore(path, state ?? new State());
        if (state is null) store.Save();
        return store;
    }

    public string DeviceId => _state.DeviceId;

    /// <summary>A stable, path-free name for one server's data on this computer.</summary>
    public static string ProfileId(string serverUrl) =>
        Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(serverUrl.TrimEnd('/').ToLowerInvariant())))[..16];

    public bool NotificationsOn { get => !_state.NotificationsOff; set { _state.NotificationsOff = !value; Save(); } }
    public bool ShortcutsOn { get => !_state.ShortcutsOff; set { _state.ShortcutsOff = !value; Save(); } }
    public bool TrayExplained { get => _state.TrayExplained; set { _state.TrayExplained = value; Save(); } }
    /// <summary>Whether closing the window ends Cluster instead of keeping it in the tray.</summary>
    public bool QuitOnClose { get => _state.QuitOnClose; set { _state.QuitOnClose = value; Save(); } }
    public WindowPlace? Window { get => _state.Window; set { if (_state.Window == value) return; _state.Window = value; Save(); } }
    public IReadOnlyList<Server> Servers => _state.Servers;
    public Server? LastServer => _state.Servers.FirstOrDefault(s => s.Url == _state.LastServer) ?? _state.Servers.FirstOrDefault();

    /// <summary>This server's own folder: its web screens' data lives here, apart from other servers'.</summary>
    public static string ProfileFolder(string serverUrl) => Path.Combine(Folder, "Profiles", ProfileId(serverUrl));

    /// <summary>Forgets a server: its session, Git token and drive setting go with it.</summary>
    public void Forget(string serverUrl)
    {
        _state.Servers.RemoveAll(s => s.Url == serverUrl);
        _state.Sessions.Remove(serverUrl);
        _state.Users.Remove(serverUrl);
        _state.GitTokens.Remove(serverUrl);
        _state.LibraryDrives.Remove(serverUrl);
        if (_state.LastServer == serverUrl) _state.LastServer = _state.Servers.FirstOrDefault()?.Url;
        Save();
    }

    public void Remember(Server server)
    {
        _state.Servers.RemoveAll(s => s.Url == server.Url);
        _state.Servers.Insert(0, server);
        _state.LastServer = server.Url;
        Save();
    }

    public string? Session(string serverUrl) =>
        _state.Sessions.TryGetValue(serverUrl, out var sealedValue) ? Secret.Unprotect(sealedValue) : null;

    public void SetSession(string serverUrl, string? cookies)
    {
        if (string.IsNullOrEmpty(cookies)) { _state.Sessions.Remove(serverUrl); _state.Users.Remove(serverUrl); }
        else _state.Sessions[serverUrl] = Secret.Protect(cookies);
        Save();
    }

    /// <summary>Who was signed in here last; gone once you sign out.</summary>
    public User? LastUser(string serverUrl) => _state.Users.GetValueOrDefault(serverUrl);

    public void SetLastUser(string serverUrl, User user)
    {
        if (_state.Users.GetValueOrDefault(serverUrl) == user) return;
        _state.Users[serverUrl] = user;
        Save();
    }

    public (string Id, string Token)? GitToken(string serverUrl)
    {
        if (!_state.GitTokens.TryGetValue(serverUrl, out var sealedValue) || Secret.Unprotect(sealedValue) is not { } value) return null;
        var parts = value.Split(' ', 2);
        return parts.Length == 2 ? (parts[0], parts[1]) : null;
    }

    public void SetGitToken(string serverUrl, (string Id, string Token)? token)
    {
        if (token is null) _state.GitTokens.Remove(serverUrl);
        else _state.GitTokens[serverUrl] = Secret.Protect($"{token.Value.Id} {token.Value.Token}");
        Save();
    }

    /// <summary>The Library is on this PC unless you turned it off; Letter is null for no drive letter.</summary>
    public (bool On, char? Letter) LibraryDrive(string serverUrl) =>
        _state.LibraryDrives.TryGetValue(serverUrl, out var value)
            ? (value != "off", value.Length == 1 ? value[0] : null)
            : (true, null);

    public void SetLibraryDrive(string serverUrl, bool on, char? letter)
    {
        _state.LibraryDrives[serverUrl] = !on ? "off" : letter is { } l ? l.ToString() : "";
        Save();
    }

    void Save()
    {
        Directory.CreateDirectory(Path.GetDirectoryName(_path)!);
        var temp = _path + ".tmp";
        File.WriteAllText(temp, JsonSerializer.Serialize(_state, StoreJson.Default.State));
        if (!OperatingSystem.IsWindows()) File.SetUnixFileMode(temp, UnixFileMode.UserRead | UnixFileMode.UserWrite);
        File.Move(temp, _path, overwrite: true);
    }

    [JsonSourceGenerationOptions(WriteIndented = true, PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
    [JsonSerializable(typeof(State))]
    sealed partial class StoreJson : JsonSerializerContext;
}

/// <summary>
/// Seals session cookies with Windows DPAPI for the current user. Elsewhere (development
/// builds) the store file is readable by its owner only.
/// </summary>
static class Secret
{
    public static string Protect(string value)
    {
        if (!OperatingSystem.IsWindows()) return "plain:" + value;
        return "dpapi:" + Convert.ToBase64String(Dpapi.Run(System.Text.Encoding.UTF8.GetBytes(value), protect: true));
    }

    public static string? Unprotect(string value)
    {
        try
        {
            if (value.StartsWith("plain:", StringComparison.Ordinal)) return OperatingSystem.IsWindows() ? null : value[6..];
            if (value.StartsWith("dpapi:", StringComparison.Ordinal) && OperatingSystem.IsWindows())
                return System.Text.Encoding.UTF8.GetString(Dpapi.Run(Convert.FromBase64String(value[6..]), protect: false));
        }
        catch (Exception e) when (e is FormatException or ExternalException) { }
        return null;
    }

    static class Dpapi
    {
        [StructLayout(LayoutKind.Sequential)]
        struct Blob { public int Size; public IntPtr Data; }

        [DllImport("crypt32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        static extern bool CryptProtectData(ref Blob input, string? description, IntPtr entropy, IntPtr reserved, IntPtr prompt, int flags, out Blob output);

        [DllImport("crypt32.dll", SetLastError = true)]
        static extern bool CryptUnprotectData(ref Blob input, IntPtr description, IntPtr entropy, IntPtr reserved, IntPtr prompt, int flags, out Blob output);

        [DllImport("kernel32.dll")]
        static extern IntPtr LocalFree(IntPtr memory);

        public static byte[] Run(byte[] data, bool protect)
        {
            var input = new Blob { Size = data.Length, Data = Marshal.AllocHGlobal(data.Length) };
            try
            {
                Marshal.Copy(data, 0, input.Data, data.Length);
                const int uiForbidden = 0x1;
                var ok = protect
                    ? CryptProtectData(ref input, "Cluster", IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, uiForbidden, out var output)
                    : CryptUnprotectData(ref input, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, uiForbidden, out output);
                if (!ok) throw new ExternalException("DPAPI failed", Marshal.GetLastWin32Error());
                try
                {
                    var result = new byte[output.Size];
                    Marshal.Copy(output.Data, result, 0, output.Size);
                    return result;
                }
                finally { LocalFree(output.Data); }
            }
            finally { Marshal.FreeHGlobal(input.Data); }
        }
    }
}
