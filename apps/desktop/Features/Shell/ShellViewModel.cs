using System.Collections.ObjectModel;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using Cluster.Desktop.Core;
using Cluster.Desktop.Core.Library;
using Cluster.Desktop.Core.Transfers;
using Cluster.Desktop.Features.SignIn;
using Cluster.Desktop.Features.SourceControl;

namespace Cluster.Desktop.Features.Shell;

public sealed record RepoItem(Workspace Workspace, RepoRef Repo)
{
    public string Name => Repo.Name;
    public string Location => Workspace.RootName;
}

public enum Page { Changes, History, Locks, Reviews }

/// <summary>A sidebar entry: a native screen, or a web screen shown by its route.</summary>
public sealed partial class Section(string id, string label, string icon, string? route, string? flag = null, bool adminOnly = false) : ObservableObject
{
    public string Id { get; } = id;
    public string Label { get; } = label;
    public string Icon { get; } = icon;
    /// <summary>The web app route (its #hash); null for a native screen.</summary>
    public string? Route { get; } = route;
    /// <summary>The studio setting that turns this tool on, if it can be turned off.</summary>
    public string? Flag { get; } = flag;
    public bool AdminOnly { get; } = adminOnly;
    [ObservableProperty] bool _selected;
    [ObservableProperty] bool _visible = true;
}

public sealed record SectionGroup(string? Title, IReadOnlyList<Section> Sections);

/// <summary>A server you've signed in to on this computer.</summary>
public sealed record ServerItem(string Url, string Name, bool Current)
{
    public string Host => Uri.TryCreate(Url, UriKind.Absolute, out var uri) ? uri.Host : Url;
}

public sealed partial class ShellViewModel : ObservableObject, IDisposable
{
    readonly AppStore _store;
    readonly WorkstationHost _host;
    WorkstationClient? _engine;

    public ShellViewModel(DesktopApp app, WorkstationHost host)
    {
        App = app;
        _store = app.Store;
        _host = host;
        SignIn = new SignInViewModel(_store, (client, user) => { Offline = false; return OnSignedInAsync(client, user); }, ReturnToServer);
    }

    /// <summary>Every server you've signed in to here; switching keeps each one signed in.</summary>
    public ObservableCollection<ServerItem> Servers { get; } = [];

    void RefreshServers()
    {
        Servers.Clear();
        var current = Server?.BaseUrl.ToString();
        foreach (var server in _store.Servers) Servers.Add(new ServerItem(server.Url, server.Name, server.Url == current));
    }

    /// <summary>Back from "Add server" to the server you were on.</summary>
    void ReturnToServer()
    {
        if (Server is null || User is null) return;
        NeedsSignIn = false;
        Ready = true;
    }

    [RelayCommand]
    async Task SwitchServer(ServerItem item)
    {
        if (item.Current || _store.Servers.FirstOrDefault(s => s.Url == item.Url) is not { } saved) return;
        if (await ResumeAsync(saved)) return;
        SignIn.Start(saved.Url, canCancel: Server is not null);
        Ready = false;
        NeedsSignIn = true;
    }

    [RelayCommand]
    void AddServer()
    {
        SignIn.Start(null, canCancel: Server is not null);
        Ready = false;
        NeedsSignIn = true;
    }

    /// <summary>Signs out of a server and removes everything this computer kept for it.</summary>
    [RelayCommand]
    async Task RemoveServer(ServerItem item)
    {
        if (item.Current)
        {
            await SignOut();
            _store.Forget(item.Url);
            RefreshServers();
            if (_store.LastServer is { } next && await ResumeAsync(next)) return;
            SignIn.Start(null, canCancel: false);
            return;
        }
        if (_store.Session(item.Url) is { } session && ServerClient.ParseAddress(item.Url) is { } url)
        {
            using var client = new ServerClient(url, _store.DeviceId);
            client.ImportSession(session);
            if (_store.GitToken(item.Url) is { } token) await client.RevokeGitTokenAsync(token.Id);
            await client.SignOutAsync();
            if (_engine is not null)
            {
                try { await _engine.SetCredentialsAsync(url, "", null); } catch (WorkstationException) { }
            }
        }
        _store.Forget(item.Url);
        try { Directory.Delete(AppStore.ProfileFolder(item.Url), recursive: true); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
        RefreshServers();
    }

    /// <summary>
    /// Picks up a saved session; false if the server wants you to sign in again. A server
    /// that can't be reached opens as you left it.
    /// </summary>
    async Task<bool> ResumeAsync(AppStore.Server server)
    {
        if (_store.Session(server.Url) is not { } session || ServerClient.ParseAddress(server.Url) is not { } url) return false;
        var client = new ServerClient(url, _store.DeviceId);
        client.ImportSession(session);
        try
        {
            if (await client.CurrentUserAsync() is { } user)
            {
                Offline = false;
                _store.Remember(server);
                await OnSignedInAsync(client, user);
                return true;
            }
        }
        catch (ApiException e) when (e.Retryable && _store.LastUser(server.Url) is not null)
        {
            _store.Remember(server);
            Offline = true;
            await OnSignedInAsync(client, _store.LastUser(server.Url)!);
            return true;
        }
        catch (ApiException) { }
        client.Dispose();
        return false;
    }

    public DesktopApp App { get; }
    public SignInViewModel SignIn { get; }

    /// <summary>The signed-in server's data name on this computer, for the web screens' requests.</summary>
    public string ProfileId => Server is null ? "" : AppStore.ProfileId(Server.BaseUrl.ToString());
    /// <summary>Changes on every sign-in, so requests from a page of the previous session are refused.</summary>
    public string BrokerEpoch { get; private set; } = Guid.NewGuid().ToString("N");
    public WorkstationClient? Engine => _engine;

    /// <summary>This server's uploads and downloads; null while signed out.</summary>
    public TransferQueue? Transfers { get; private set; }
    /// <summary>Raised from any thread when a transfer changes.</summary>
    public event Action? TransfersChanged;

    async Task UseTransfersAsync(ServerClient? client)
    {
        if (Transfers is { } old) { Transfers = null; await old.DisposeAsync(); }
        if (client is not null)
        {
            var queue = new TransferQueue(client, Path.Combine(AppStore.ProfileFolder(client.BaseUrl.ToString()), "transfers.json"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads"));
            queue.Changed += () => TransfersChanged?.Invoke();
            Transfers = queue;
        }
        TransfersChanged?.Invoke();
    }

    /// <summary>A cluster:// link for the web screens to open.</summary>
    public event Action<string>? LinkOpened;
    /// <summary>A shortcut's command for the web screens: "command-palette" or "quick-create".</summary>
    public event Action<string>? CommandRequested;
    string? _pendingLink;

    /// <summary>Opens a link in the web screens, once you're signed in.</summary>
    public void OpenLink(string link)
    {
        if (link.StartsWith("cluster://sign-in", StringComparison.OrdinalIgnoreCase))
        {
            if (DeepLink.SignInCode(link) is { } code) _ = SignIn.CompleteAsync(code);
            return;
        }
        if (!Ready || LinkOpened is null) { _pendingLink = link; return; }
        ShowWebScreen();
        LinkOpened.Invoke(link);
    }

    /// <summary>The link that arrived before the web screens were ready.</summary>
    public string? TakePendingLink()
    {
        var link = _pendingLink;
        _pendingLink = null;
        return link;
    }

    public void RunCommand(string command)
    {
        if (!Ready) return;
        ShowWebScreen();
        CommandRequested?.Invoke(command);
    }

    void ShowWebScreen()
    {
        if (Current?.Route is null) Go(Groups[0].Sections[0]);
    }

    /// <summary>The same tools, in the same order, as the web app's sidebar.</summary>
    public IReadOnlyList<SectionGroup> Groups { get; } =
    [
        new(null, [
            new("home", "Home", "home", "dashboard"), new("mywork", "My Work", "list-check", "mywork"), new("chat", "Chat", "message-circle", "chat"),
            new("people", "People", "users", "people"), new("projects", "Projects", "stack-2", "projects"),
        ]),
        new("WORK", [new("boards", "Boards", "layout-kanban", "board"), new("whiteboards", "Whiteboards", "chalkboard", "whiteboard"), new("source", "Source control", "git-branch", null)]),
        new("PLAN", [new("calendar", "Calendar", "calendar", "calendar", "calendarEnabled"), new("timeline", "Timeline", "timeline", "timeline", "timelineEnabled"), new("scheduler", "Scheduler", "clock", "scheduler", "schedulerEnabled")]),
        new("LIBRARY", [new("library", "Library", "books", "library", "libraryEnabled"), new("packets", "Packets", "packages", "packets", "packetsEnabled"), new("inventory", "Inventory", "box", "inventory"),
            new("channels", "Channels", "video", "channels")]),
    ];

    public Section AdminSection { get; } = new("admin", "Admin", "settings", "admin", adminOnly: true);

    // In the title bar, and in the menu on your name.
    public Section TicketsSection { get; } = new("tickets", "Tickets", "ticket", "tickets");
    public Section RecordsSection { get; } = new("records", "My records", "id-badge-2", "myRecords");
    public Section DownloadsSection { get; } = new("downloads", "Downloads", "download", "downloads");
    public Section SettingsSection { get; } = new("settings", "Settings", "settings", "settings");

    IEnumerable<Section> AllSections => [.. Groups.SelectMany(g => g.Sections), AdminSection, TicketsSection, RecordsSection, DownloadsSection, SettingsSection];
    public ObservableCollection<RepoItem> Repos { get; } = [];
    public IReadOnlyList<Page> Pages { get; } = [Page.Changes, Page.History, Page.Locks, Page.Reviews];

    [ObservableProperty] [NotifyPropertyChangedFor(nameof(SignedIn), nameof(Loading))] bool _ready;
    [ObservableProperty] [NotifyPropertyChangedFor(nameof(Loading))] bool _needsSignIn;
    [ObservableProperty] User? _user;
    [ObservableProperty] [NotifyPropertyChangedFor(nameof(ServerLine))] string? _serverName;
    /// <summary>The server can't be reached: screens show the last copy, and changes wait.</summary>
    [ObservableProperty] [NotifyPropertyChangedFor(nameof(ServerLine))] bool _offline;
    public string? ServerLine => Offline ? "Offline" : ServerName;
    [ObservableProperty] RepoItem? _selectedRepo;
    [ObservableProperty] SourceControlViewModel? _repo;
    [ObservableProperty] [NotifyPropertyChangedFor(nameof(ShowChanges), nameof(ShowHistory), nameof(ShowLocks), nameof(ShowReviews))] Page _page = Page.Changes;
    [ObservableProperty] [NotifyPropertyChangedFor(nameof(ShowWeb), nameof(ShowSourceControl), nameof(Title))] Section? _current;
    /// <summary>The signed-in server, for the web screens.</summary>
    [ObservableProperty] ServerClient? _server;
    /// <summary>Your picture for the sidebar; the initial shows until it loads, or if you have none.</summary>
    [ObservableProperty] Avalonia.Media.Imaging.Bitmap? _userPicture;
    Avatars? _avatars;
    /// <summary>People's pictures and the studio's people, for this server.</summary>
    public Avatars? Avatars => _avatars;
    public People? People { get; private set; }
    [ObservableProperty] string? _engineError;
    /// <summary>A newer Cluster, downloaded and checked; null when current.</summary>
    [ObservableProperty] [NotifyPropertyChangedFor(nameof(UpdateText), nameof(HasUpdate))] UpdateOffer? _update;
    public bool HasUpdate => Update is not null;
    public string UpdateText => Update is null ? "" : $"Cluster {Update.Version} is ready";

    [RelayCommand]
    void RestartToUpdate()
    {
        if (Update is { } offer) App.InstallUpdate(offer);
    }
    [ObservableProperty] [NotifyPropertyChangedFor(nameof(JobRunning))] GitOperation? _job;
    [ObservableProperty] string _cloneUrl = "";
    [ObservableProperty] bool _adding;
    [ObservableProperty] string _cloneHint = "https://cluster.example/git/project.git";
    [ObservableProperty] string _libraryStatus = "Off";
    [ObservableProperty] [NotifyPropertyChangedFor(nameof(LibraryIcon))] bool _libraryOn;
    [ObservableProperty] string _libraryLetter = NoLetter;
    [ObservableProperty] IReadOnlyList<string> _letterChoices = [NoLetter];
    ILibraryDrive? _drive;
    char? _mappedLetter;
    bool _loadingLibrary;
    const string NoLetter = "None";

    public bool SignedIn => Ready;
    public bool ShowWeb => Current?.Route is not null;
    /// <summary>A folder is being dragged over Source control.</summary>
    [ObservableProperty] bool _dropping;
    public bool CanDropFolders => ShowSourceControl && !NeedsSignIn && _engine is not null;
    public bool ShowSourceControl => Current?.Id == "source";
    public string Title => Current?.Label ?? "";
    public string DeviceId => _store.DeviceId;
    public bool Loading => !Ready && !NeedsSignIn;
    public bool ShowChanges => Page == Page.Changes;
    public bool ShowHistory => Page == Page.History;
    public bool ShowLocks => Page == Page.Locks;
    public bool ShowReviews => Page == Page.Reviews;
    public bool JobRunning => Job is not null;
    public bool HasRepos => Repos.Count > 0;
    public bool LibrarySupported => LibraryDrive.Supported;
    public string LibraryIcon => LibraryOn ? "cloud-check" : "cloud-off";
    public string JobText => Job?.ProgressMessage ?? Job?.Message ?? Job?.Stage ?? "Working";

    /// <summary>Folder picker, supplied by the window.</summary>
    public Func<Task<string?>>? PickFolder { get; set; }

    public async Task StartAsync()
    {
        if (_store.LastServer is { } server && await ResumeAsync(server)) return;
        NeedsSignIn = true;
    }

    async Task OnSignedInAsync(ServerClient client, User user)
    {
        // Leaving one server for another: its Library stops syncing, its session stays saved.
        if (Server is not null && Server != client) await StopLibraryAsync();
        Server?.Dispose();
        BrokerEpoch = Guid.NewGuid().ToString("N");
        Server = client;
        client.SignedOut += () => Avalonia.Threading.Dispatcher.UIThread.Post(() => { Ready = false; NeedsSignIn = true; });
        await UseTransfersAsync(client);
        await EnterAsync(user, client.BaseUrl.Host);
        _ = WatchConnectionAsync(client);
        if (!Offline)
        {
            _store.SetLastUser(client.BaseUrl.ToString(), user);
            await ApplyStudioToolsAsync(client);
            await SignInGitAsync(client);
        }
        await StartLibraryAsync();
        _ = KeepGitSignedInAsync(client);
    }

    /// <summary>Notices the server going away and coming back, for the Offline mark and what waited for it.</summary>
    async Task WatchConnectionAsync(ServerClient client)
    {
        while (true)
        {
            await Task.Delay(TimeSpan.FromSeconds(Offline ? 10 : 30));
            if (Server != client) return;
            if (!Ready) continue;
            try
            {
                if (!Offline) { await client.GetAsync("/api/meta/compatibility"); continue; }
                // A session that ended meanwhile raises SignedOut here.
                if (await client.CurrentUserAsync() is not { } user) { Ready = false; NeedsSignIn = true; Offline = false; continue; }
                if (Server != client) return;
                Offline = false;
                User = user;
                _store.SetLastUser(client.BaseUrl.ToString(), user);
                _ = LoadUserPictureAsync(user);
                await ApplyStudioToolsAsync(client);
                await SignInGitAsync(client);
                if (_drive is not null) await _drive.SyncAsync();
            }
            catch (ApiException e) { Offline = e.Retryable && Server == client; }
        }
    }

    /// <summary>Re-checks this computer's Git token twice a day while Cluster stays open on this server.</summary>
    async Task KeepGitSignedInAsync(ServerClient client)
    {
        while (true)
        {
            await Task.Delay(TimeSpan.FromHours(12));
            if (Server != client) return;
            await SignInGitAsync(client);
        }
    }

    async Task LoadUserPictureAsync(User user)
    {
        var picture = await (_avatars?.GetAsync(user.AvatarUrl) ?? Task.FromResult<Avalonia.Media.Imaging.Bitmap?>(null));
        if (User?.Id == user.Id) UserPicture = picture;
    }

    /// <summary>Puts the Library in Explorer, with the drive letter you picked.</summary>
    async Task StartLibraryAsync()
    {
        if (Server is null || !LibraryDrive.Supported) return;
        var (on, letter) = _store.LibraryDrive(Server.BaseUrl.ToString());
        LetterChoices = [NoLetter, .. LibraryDrive.FreeLetters().Concat(letter is { } saved ? [saved] : []).Distinct().Order().Select(c => $"{c}:")];
        _loadingLibrary = true;
        LibraryLetter = letter is { } current ? $"{current}:" : NoLetter;
        LibraryOn = on;
        _loadingLibrary = false;
        if (!on) { LibraryStatus = "Off"; return; }
        _drive = LibraryDrive.Create(Server, User?.Name ?? "this PC");
        if (_drive is null) return;
        _drive.Status += status => Avalonia.Threading.Dispatcher.UIThread.Post(() => LibraryStatus = status);
        try
        {
            await _drive.StartAsync();
            if (letter is { } l && LibraryDrive.MapLetter(l, _drive.Root)) _mappedLetter = l;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or System.Runtime.InteropServices.COMException)
        {
            LibraryStatus = "Couldn't add the Library to File Explorer";
            await StopLibraryAsync();
        }
    }

    async Task StopLibraryAsync(bool remove = false)
    {
        if (_drive is null) return;
        if (_mappedLetter is { } letter) LibraryDrive.UnmapLetter(letter, _drive.Root);
        _mappedLetter = null;
        if (remove) await _drive.RemoveAsync(); else await _drive.DisposeAsync();
        _drive = null;
        LibraryStatus = "Off";
    }

    partial void OnLibraryOnChanged(bool value)
    {
        if (Server is null || _loadingLibrary) return;
        _store.SetLibraryDrive(Server.BaseUrl.ToString(), value, LetterOf(LibraryLetter));
        _ = value ? StartLibraryAsync() : StopLibraryAsync(remove: true);
    }

    partial void OnLibraryLetterChanged(string value)
    {
        if (Server is null || _loadingLibrary) return;
        _store.SetLibraryDrive(Server.BaseUrl.ToString(), LibraryOn, LetterOf(value));
        if (_drive is null) return;
        if (_mappedLetter is { } old) LibraryDrive.UnmapLetter(old, _drive.Root);
        _mappedLetter = LetterOf(value) is { } letter && LibraryDrive.MapLetter(letter, _drive.Root) ? letter : null;
    }

    static char? LetterOf(string choice) => choice.Length == 2 && choice[1] == ':' ? choice[0] : null;

    [RelayCommand]
    void OpenLibrary()
    {
        if (_drive is null) return;
        var target = _mappedLetter is { } letter ? $"{letter}:\\" : $"\"{_drive.Root}\"";
        System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("explorer.exe", target) { UseShellExecute = true });
    }

    [RelayCommand] Task SyncLibrary() => _drive?.SyncAsync() ?? Task.CompletedTask;

    /// <summary>Hides tools the studio turned off, and Admin for non-admins.</summary>
    async Task ApplyStudioToolsAsync(ServerClient client)
    {
        try
        {
            var settings = (await client.GetAsync("/api/bootstrap"))?["settings"];
            foreach (var section in AllSections)
                section.Visible = (!section.AdminOnly || User?.IsAdmin == true)
                    && (section.Flag is null || settings?[section.Flag]?.GetValue<bool>() != false);
        }
        catch (ApiException) { }
    }

    /// <summary>
    /// Gives the Git engine this computer's token for the server, creating one the first
    /// time, so clone, push and locks on Cluster-hosted repositories just work.
    /// </summary>
    async Task SignInGitAsync(ServerClient client)
    {
        if (_engine is null) return;
        var url = client.BaseUrl.ToString();
        try
        {
            var access = await client.GitAccessAsync();
            if (access.BaseUrl.Length > 0) CloneHint = access.BaseUrl.TrimEnd('/') + "/project.git";
            var token = _store.GitToken(url);
            // A token that's gone, or expires within a month, is replaced before Git notices.
            var live = token is { } saved && access.Tokens.TryGetValue(saved.Id, out var expires) && (expires is null || expires > DateTimeOffset.UtcNow.AddDays(30));
            if (!live)
            {
                var old = token;
                token = await client.CreateGitTokenAsync($"Cluster desktop on {Environment.MachineName}");
                _store.SetGitToken(url, token);
                if (old is { } previous && access.Tokens.ContainsKey(previous.Id)) await client.RevokeGitTokenAsync(previous.Id);
            }
            await _engine.SetCredentialsAsync(client.BaseUrl, access.Username, token.Value.Token);
        }
        catch (Exception e) when (e is ApiException or WorkstationException) { EngineError = $"Git isn't signed in to this server: {e.Message}"; }
    }

    internal async Task EnterAsync(User user, string serverName)
    {
        User = user;
        _avatars = Server is { } server ? new Avatars(server) : null;
        People = Server is { } studio ? new People(studio) : null;
        UserPicture = null;
        _ = LoadUserPictureAsync(user);
        ServerName = serverName;
        RefreshServers();
        NeedsSignIn = false;
        Ready = true;
        AdminSection.Visible = user.IsAdmin == true;
        Go(Current ?? Groups[0].Sections[0]);
        await ConnectEngineAsync();
    }

    async Task ConnectEngineAsync()
    {
        EngineError = null;
        try
        {
            _engine ??= await _host.ConnectAsync();
            await LoadReposAsync();
        }
        catch (WorkstationException e) { EngineError = e.Message; }
    }

    async Task LoadReposAsync(string? select = null)
    {
        if (_engine is null) return;
        var keep = select ?? SelectedRepo?.Repo.Id;
        Repos.Clear();
        foreach (var workspace in await _engine.WorkspacesAsync())
            foreach (var repo in workspace.Repositories.Where(r => r.Trusted))
                Repos.Add(new RepoItem(workspace, repo));
        OnPropertyChanged(nameof(HasRepos));
        SelectedRepo = Repos.FirstOrDefault(r => r.Repo.Id == keep) ?? Repos.FirstOrDefault();
    }

    partial void OnSelectedRepoChanged(RepoItem? value)
    {
        Repo = value is null || _engine is null ? null : new SourceControlViewModel(_engine, value.Repo, job => Avalonia.Threading.Dispatcher.UIThread.Post(() => Job = job), Server, OpenLink);
        _ = Repo?.RefreshAsync();
    }

    partial void OnJobChanged(GitOperation? value)
    {
        OnPropertyChanged(nameof(JobText));
        App.ReportProgress("git", value is { Finished: false }, value?.Percent is > 0 and var percent ? percent : null);
    }

    [RelayCommand] void ShowPage(Page page) => Page = page;

    [RelayCommand]
    void Go(Section section)
    {
        Select(section);
        // Also when it's already selected: the page may have moved on inside it.
        if (section.Route is { } route) RouteRequested?.Invoke(route);
    }

    void Select(Section section)
    {
        foreach (var each in AllSections) each.Selected = each == section;
        Current = section;
    }

    /// <summary>Asks the web screens to open a route.</summary>
    public event Action<string>? RouteRequested;

    /// <summary>The web screens moved by themselves, so the sidebar and title follow.</summary>
    public void FollowRoute(string route, string title)
    {
        if (Current is { Route: null }) return;
        var tool = route.Split('/', '?')[0];
        if (tool == "project") tool = "projects";
        // Contacts are a tab in People.
        if (tool == "contacts") tool = "people";
        Select(AllSections.FirstOrDefault(s => s.Route == tool) ?? new Section("page", title, "", route));
    }

    [RelayCommand]
    async Task Refresh()
    {
        if (Repo is null) return;
        Repo.Error = null;
        Repo.Notice = null;
        await Repo.RefreshAsync();
    }

    [RelayCommand] void DismissError() => EngineError = null;
    [RelayCommand] void ShowAdd() => Adding = !Adding;

    [RelayCommand]
    async Task AddFolder()
    {
        if (PickFolder is not null && await PickFolder() is { } folder) await AddFoldersAsync([folder]);
    }

    /// <summary>Adds folders; every Git repository inside them shows up in the sidebar. A file stands for the folder it's in, such as a project's .uproject.</summary>
    public async Task AddFoldersAsync(IEnumerable<string> paths)
    {
        if (_engine is not { } engine) return;
        var folders = paths.Select(p => File.Exists(p) ? Path.GetDirectoryName(p) : p).OfType<string>().Select(Path.TrimEndingDirectorySeparator).Distinct().ToList();
        if (folders.Count == 0) return;
        await Guard(async () =>
        {
            string? select = null;
            var empty = new List<string>();
            foreach (var folder in folders)
            {
                var name = Path.GetFileName(folder);
                var before = await engine.WorkspacesAsync();
                var workspace = await engine.AddWorkspaceAsync(folder);
                // Dropping one that's already here only selects it.
                if (workspace.Repositories.FirstOrDefault(r => r.Trusted && r.Name == name) is { } known) { select = known.Id; continue; }
                workspace = await engine.AttachFoundRepositoriesAsync(workspace);
                if ((workspace.Repositories.FirstOrDefault(r => r.Name == name) ?? workspace.Repositories.LastOrDefault()) is { } added) select = added.Id;
                else
                {
                    empty.Add(name);
                    if (before.All(w => w.Id != workspace.Id)) await engine.RemoveWorkspaceAsync(workspace);
                }
            }
            Adding = Adding && select is null;
            await LoadReposAsync(select);
            if (empty.Count > 0) throw new WorkstationException("NO_REPOSITORY", $"No Git repository in {string.Join(", ", empty)}.");
        });
    }

    [RelayCommand]
    async Task Clone()
    {
        if (_engine is null || PickFolder is null || CloneUrl.Trim().Length == 0 || await PickFolder() is not { } folder) return;
        var name = Path.GetFileNameWithoutExtension(CloneUrl.Trim().TrimEnd('/'));
        await Guard(async () =>
        {
            var workspace = await _engine.AddWorkspaceAsync(folder);
            var done = await _engine.WaitAsync(null, await _engine.CloneAsync(workspace, CloneUrl.Trim(), name), job => Avalonia.Threading.Dispatcher.UIThread.Post(() => Job = job));
            Job = null;
            CloneUrl = "";
            Adding = false;
            await LoadReposAsync(done.Result?["repositoryId"]?.GetValue<string>());
        });
    }

    [RelayCommand]
    async Task SignOut()
    {
        if (Server is not null)
        {
            var url = Server.BaseUrl.ToString();
            if (_store.GitToken(url) is { } token) await Server.RevokeGitTokenAsync(token.Id);
            _store.SetGitToken(url, null);
            if (_engine is not null)
            {
                try { await _engine.SetCredentialsAsync(Server.BaseUrl, "", null); } catch (WorkstationException) { }
            }
            await StopLibraryAsync();
            await UseTransfersAsync(null);
            await Server.SignOutAsync();
            _store.SetSession(url, null);
        }
        Ready = false;
        SignIn.Start(Server?.BaseUrl.ToString(), canCancel: false);
        NeedsSignIn = true;
    }

    async Task Guard(Func<Task> action)
    {
        EngineError = null;
        try { await action(); }
        catch (WorkstationException e) { EngineError = e.Message; Job = null; }
    }

    public void Dispose()
    {
        Transfers?.DisposeAsync().AsTask().Wait(TimeSpan.FromSeconds(2));
        _engine?.Dispose();
        Server?.Dispose();
    }
}
