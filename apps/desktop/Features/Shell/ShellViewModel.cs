using System.Collections.ObjectModel;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using Cluster.Desktop.Core;
using Cluster.Desktop.Features.SignIn;
using Cluster.Desktop.Features.SourceControl;

namespace Cluster.Desktop.Features.Shell;

public sealed record RepoItem(Workspace Workspace, RepoRef Repo)
{
    public string Name => Repo.Name;
    public string Location => Workspace.RootName;
}

public enum Page { Changes, History, Locks }

public sealed partial class ShellViewModel : ObservableObject, IDisposable
{
    readonly AppStore _store;
    readonly WorkstationHost _host;
    WorkstationClient? _engine;

    public ShellViewModel(AppStore store, WorkstationHost host)
    {
        _store = store;
        _host = host;
        SignIn = new SignInViewModel(store, OnSignedInAsync);
    }

    public SignInViewModel SignIn { get; }
    public ObservableCollection<RepoItem> Repos { get; } = [];
    public IReadOnlyList<Page> Pages { get; } = [Page.Changes, Page.History, Page.Locks];

    [ObservableProperty] [NotifyPropertyChangedFor(nameof(SignedIn), nameof(Loading))] bool _ready;
    [ObservableProperty] [NotifyPropertyChangedFor(nameof(Loading))] bool _needsSignIn;
    [ObservableProperty] User? _user;
    [ObservableProperty] string? _serverName;
    [ObservableProperty] RepoItem? _selectedRepo;
    [ObservableProperty] SourceControlViewModel? _repo;
    [ObservableProperty] [NotifyPropertyChangedFor(nameof(ShowChanges), nameof(ShowHistory), nameof(ShowLocks))] Page _page = Page.Changes;
    [ObservableProperty] string? _engineError;
    [ObservableProperty] [NotifyPropertyChangedFor(nameof(JobRunning))] GitOperation? _job;
    [ObservableProperty] string _cloneUrl = "";
    [ObservableProperty] bool _adding;
    [ObservableProperty] string _cloneHint = "https://cluster.example/git/project.git";

    public bool SignedIn => Ready;
    public bool Loading => !Ready && !NeedsSignIn;
    public bool ShowChanges => Page == Page.Changes;
    public bool ShowHistory => Page == Page.History;
    public bool ShowLocks => Page == Page.Locks;
    public bool JobRunning => Job is not null;
    public bool HasRepos => Repos.Count > 0;
    public string JobText => Job?.ProgressMessage ?? Job?.Message ?? Job?.Stage ?? "Working";

    /// <summary>Folder picker, supplied by the window.</summary>
    public Func<Task<string?>>? PickFolder { get; set; }

    public async Task StartAsync()
    {
        var server = _store.LastServer;
        var session = server is null ? null : _store.Session(server.Url);
        if (server is not null && session is not null && ServerClient.ParseAddress(server.Url) is { } url)
        {
            var client = new ServerClient(url, _store.DeviceId);
            client.ImportSession(session);
            try
            {
                if (await client.CurrentUserAsync() is { } user) { await OnSignedInAsync(client, user); return; }
            }
            catch (ApiException) { }
            client.Dispose();
        }
        NeedsSignIn = true;
    }

    ServerClient? _server;

    async Task OnSignedInAsync(ServerClient client, User user)
    {
        _server?.Dispose();
        _server = client;
        client.SignedOut += () => Avalonia.Threading.Dispatcher.UIThread.Post(() => { Ready = false; NeedsSignIn = true; });
        await EnterAsync(user, client.BaseUrl.Host);
        await SignInGitAsync(client);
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
            if (token is null || !access.TokenIds.Contains(token.Value.Id))
            {
                token = await client.CreateGitTokenAsync($"Cluster desktop on {Environment.MachineName}");
                _store.SetGitToken(url, token);
            }
            await _engine.SetCredentialsAsync(client.BaseUrl, access.Username, token.Value.Token);
        }
        catch (Exception e) when (e is ApiException or WorkstationException) { EngineError = $"Git isn't signed in to this server: {e.Message}"; }
    }

    internal async Task EnterAsync(User user, string serverName)
    {
        User = user;
        ServerName = serverName;
        NeedsSignIn = false;
        Ready = true;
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
        Repo = value is null || _engine is null ? null : new SourceControlViewModel(_engine, value.Repo, job => Avalonia.Threading.Dispatcher.UIThread.Post(() => Job = job));
        _ = Repo?.RefreshAsync();
    }

    partial void OnJobChanged(GitOperation? value) => OnPropertyChanged(nameof(JobText));

    [RelayCommand] void Go(Page page) => Page = page;

    [RelayCommand]
    async Task Refresh()
    {
        if (Repo is null) return;
        Repo.Error = null;
        Repo.Notice = null;
        await Repo.RefreshAsync();
    }

    [RelayCommand] void ShowAdd() => Adding = !Adding;

    /// <summary>Adds a folder; every Git repository inside it shows up in the sidebar.</summary>
    [RelayCommand]
    async Task AddFolder()
    {
        if (_engine is null || PickFolder is null || await PickFolder() is not { } folder) return;
        await Guard(async () =>
        {
            var workspace = await _engine.AttachFoundRepositoriesAsync(await _engine.AddWorkspaceAsync(folder));
            Adding = false;
            await LoadReposAsync(workspace.Repositories.LastOrDefault()?.Id);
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
        if (_server is not null)
        {
            var url = _server.BaseUrl.ToString();
            if (_store.GitToken(url) is { } token) await _server.RevokeGitTokenAsync(token.Id);
            _store.SetGitToken(url, null);
            if (_engine is not null)
            {
                try { await _engine.SetCredentialsAsync(_server.BaseUrl, "", null); } catch (WorkstationException) { }
            }
            await _server.SignOutAsync();
            _store.SetSession(url, null);
        }
        Ready = false;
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
        _engine?.Dispose();
        _server?.Dispose();
    }
}
