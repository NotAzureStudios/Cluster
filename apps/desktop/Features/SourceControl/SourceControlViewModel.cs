using System.Collections.ObjectModel;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using Cluster.Desktop.Core;

namespace Cluster.Desktop.Features.SourceControl;

public sealed partial class FileItem(FileChange change) : ObservableObject
{
    public FileChange Change { get; } = change;
    [ObservableProperty] bool _included = true;
    public string StateLetter => Change.State switch { "added" => "A", "untracked" => "N", "deleted" => "D", "renamed" => "R", "conflicted" => "!", _ => "M" };
    public bool IsAdded => Change.State is "added" or "untracked";
    public bool IsDeleted => Change.State == "deleted";
    public bool IsConflicted => Change.State == "conflicted";
    public string GroupIcon => Change.Group switch { "Assets" => "cube", "Code" => "file-code", _ => "file" };
    public string? LockText => Change.Lock?.Ownership switch { "ours" => "Locked by you", "theirs" => $"Locked by {Change.Lock.Owner}", _ => null };
}

public sealed record DiffLine(string Text, string Kind);

/// <summary>One repository: its changes, history and locks.</summary>
public sealed partial class SourceControlViewModel : ObservableObject
{
    readonly WorkstationClient _engine;
    readonly Action<GitOperation?> _job;

    public SourceControlViewModel(WorkstationClient engine, RepoRef repo, Action<GitOperation?> job)
    {
        _engine = engine;
        Repo = repo;
        _job = job;
        Unreal = new UnrealPlugins(engine, repo.Id, RefreshAsync);
    }

    public RepoRef Repo { get; }
    /// <summary>Cluster's Unreal plugin in this repository's Unreal projects.</summary>
    public UnrealPlugins Unreal { get; }
    public ObservableCollection<FileItem> Files { get; } = [];
    public ObservableCollection<DiffLine> Diff { get; } = [];
    public ObservableCollection<Commit> Commits { get; } = [];
    public ObservableCollection<FileLock> Locks { get; } = [];
    public ObservableCollection<Branch> Branches { get; } = [];

    [ObservableProperty] RepoStatus? _status;
    [ObservableProperty] [NotifyPropertyChangedFor(nameof(SelectedIsAsset), nameof(SelectedHasDiff))] FileItem? _selected;
    [ObservableProperty] [NotifyCanExecuteChangedFor(nameof(CommitChangesCommand))] string _message = "";
    [ObservableProperty] [NotifyCanExecuteChangedFor(nameof(CommitChangesCommand), nameof(SyncCommand), nameof(PushCommand))] bool _busy;
    [ObservableProperty] string? _error;
    [ObservableProperty] string? _notice;
    [ObservableProperty] [NotifyCanExecuteChangedFor(nameof(CreateBranchCommand))] string _newBranch = "";
    /// <summary>Set when the server refused a push to a protected branch.</summary>
    [ObservableProperty] bool _needsBranch;

    public bool SelectedIsAsset => Selected?.Change.Binary == true;
    public bool SelectedHasDiff => Selected is not null && !SelectedIsAsset;
    public int IncludedCount => Files.Count(f => f.Included);
    public string CommitLabel => IncludedCount == 1 ? "Commit 1 file & push" : $"Commit {IncludedCount} files & push";
    public bool HasChanges => Files.Count > 0;
    public bool NoChanges => Files.Count == 0;
    public bool NoLocks => Locks.Count == 0;
    public string ChangeCount => Files.Count.ToString();
    public string BranchText => Status is null ? "" : Status.Detached ? "Detached" : Status.Branch;
    public string AheadBehind => Status is null || Status.Upstream is null ? "Not published" : (Status.Ahead, Status.Behind) switch
    {
        (0, 0) => "Up to date",
        (var a, 0) => $"{a} to push",
        (0, var b) => $"{b} to pull",
        var (a, b) => $"{a} to push · {b} to pull",
    };

    int _refreshes;

    /// <summary>Reloads everything; when refreshes overlap only the newest one lands.</summary>
    public async Task RefreshAsync()
    {
        var mine = ++_refreshes;
        _ = Unreal.LoadAsync();
        try
        {
            var status = await _engine.StatusAsync(Repo.Id);
            var changes = await _engine.ChangesAsync(Repo.Id);
            var commits = await _engine.HistoryAsync(Repo.Id);
            var branches = await _engine.BranchesAsync(Repo.Id);
            List<FileLock> locks;
            // A repository without an LFS lock server still works; it just has no locks.
            try { locks = await _engine.LocksAsync(Repo.Id); } catch (WorkstationException) { locks = []; }
            if (mine != _refreshes) return;

            Status = status;
            OnPropertyChanged(nameof(BranchText));
            OnPropertyChanged(nameof(AheadBehind));
            var previous = Files.ToDictionary(f => f.Change.Path, f => f.Included);
            var selected = Selected?.Change.Path;
            Files.Clear();
            foreach (var change in changes.OrderBy(c => c.Group switch { "Assets" => 0, "Code" => 1, _ => 2 }).ThenBy(c => c.Path, StringComparer.OrdinalIgnoreCase))
            {
                var item = new FileItem(change) { Included = previous.GetValueOrDefault(change.Path, true) };
                item.PropertyChanged += (_, _) => CountsChanged();
                Files.Add(item);
            }
            Selected = Files.FirstOrDefault(f => f.Change.Path == selected) ?? Files.FirstOrDefault();
            CountsChanged();
            Locks.Clear();
            foreach (var l in locks.OrderBy(l => l.Mine ? 0 : 1).ThenBy(l => l.Path)) Locks.Add(l);
            OnPropertyChanged(nameof(NoLocks));
            Commits.Clear();
            foreach (var commit in commits) Commits.Add(commit);
            Branches.Clear();
            foreach (var branch in branches.OrderByDescending(b => b.Current).ThenBy(b => b.Name)) Branches.Add(branch);
        }
        catch (WorkstationException e) { if (mine == _refreshes) Error = e.Message; }
    }

    void CountsChanged()
    {
        OnPropertyChanged(nameof(IncludedCount));
        OnPropertyChanged(nameof(CommitLabel));
        OnPropertyChanged(nameof(HasChanges));
        OnPropertyChanged(nameof(NoChanges));
        OnPropertyChanged(nameof(ChangeCount));
        CommitChangesCommand.NotifyCanExecuteChanged();
    }

    async partial void OnSelectedChanged(FileItem? value)
    {
        Diff.Clear();
        if (value is null || value.Change.Binary) return;
        try
        {
            var patch = value.Change.Tracked ? await _engine.DiffAsync(Repo.Id, value.Change.Path, value.Change.Staged) : "";
            if (Selected != value) return;
            foreach (var line in patch.Split('\n').SkipWhile(l => !l.StartsWith("@@", StringComparison.Ordinal)))
                Diff.Add(new DiffLine(line, line.StartsWith('+') ? "added" : line.StartsWith('-') ? "removed" : line.StartsWith("@@", StringComparison.Ordinal) ? "hunk" : "context"));
            if (Diff.Count == 0) Diff.Add(new DiffLine(value.Change.Tracked ? "No text changes." : "New file.", "hunk"));
        }
        catch (WorkstationException e) { Diff.Add(new DiffLine(e.Message, "hunk")); }
    }

    bool CanCommit() => !Busy && Message.Trim().Length > 0 && IncludedCount > 0;

    [RelayCommand(CanExecute = nameof(CanCommit))]
    async Task CommitChanges()
    {
        var blocked = Files.Where(f => f.Included && f.Change.LockedByOthers).Select(f => f.Change.Name).ToList();
        if (blocked.Count > 0)
        {
            Error = $"Locked by someone else: {string.Join(", ", blocked)}. Leave them out or ask for the lock.";
            return;
        }
        await RunJob(() => _engine.CommitAndPushAsync(Repo.Id, Message.Trim(), Files.Where(f => f.Included).Select(f => f.Change.Path)), done =>
        {
            Message = "";
            Notice = done.Result?["pushFailed"]?.GetValue<bool>() == true ? "Committed. Push failed; it'll go up with the next sync." : "Committed and pushed.";
        });
    }

    bool CanSync() => !Busy;

    /// <summary>Gets the latest: fetch, then rebase local commits on top, like Unreal teams do.</summary>
    [RelayCommand(CanExecute = nameof(CanSync))]
    Task Sync() => RunJob(() => _engine.SyncAsync(Repo.Id, "rebase"), _ => Notice = "Up to date.");

    [RelayCommand(CanExecute = nameof(CanSync))]
    Task Push() => RunJob(() => _engine.SyncAsync(Repo.Id, "push"), _ => Notice = "Pushed.");

    [RelayCommand]
    async Task SwitchBranch(Branch? branch)
    {
        if (branch is null || branch.Current) return;
        await Guard(() => _engine.SwitchBranchAsync(Repo.Id, branch.Name, create: false));
    }

    bool CanCreateBranch() => System.Text.RegularExpressions.Regex.IsMatch(NewBranch.Trim(), @"^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$") && !NewBranch.Contains("..", StringComparison.Ordinal);

    /// <summary>Starts a branch from where you are and switches to it; your changes come along.</summary>
    [RelayCommand(CanExecute = nameof(CanCreateBranch))]
    async Task CreateBranch()
    {
        var name = NewBranch.Trim();
        await Guard(() => _engine.SwitchBranchAsync(Repo.Id, name, create: true));
        if (Error is null)
        {
            NewBranch = "";
            NeedsBranch = false;
            Notice = $"On {name}. Push it, then merge it through a review in Cluster.";
        }
    }

    [RelayCommand]
    async Task Discard(FileItem? item)
    {
        if (item is null) return;
        await Guard(() => _engine.RevertAsync(Repo.Id, [item.Change.Path]));
    }

    [RelayCommand]
    async Task Lock(FileItem? item)
    {
        if (item is null) return;
        await Guard(() => _engine.LockAsync(Repo.Id, item.Change.Path));
    }

    [RelayCommand]
    async Task Release(FileLock? fileLock)
    {
        if (fileLock is null) return;
        await Guard(() => _engine.UnlockAsync(Repo.Id, fileLock.Path));
    }

    [RelayCommand]
    void IncludeAll()
    {
        var include = Files.Any(f => !f.Included);
        foreach (var f in Files) f.Included = include;
    }

    async Task Guard(Func<Task> action)
    {
        Error = null;
        try { await action(); }
        catch (WorkstationException e) { Error = e.Message; }
        await RefreshAsync();
    }

    async Task RunJob(Func<Task<GitOperation>> start, Action<GitOperation> done)
    {
        Busy = true;
        Error = null;
        Notice = null;
        try
        {
            var finished = await _engine.WaitAsync(Repo.Id, await start(), _job);
            done(finished);
        }
        catch (WorkstationException e)
        {
            Error = e.Message;
            NeedsBranch = e.Message.Contains("protected branch", StringComparison.OrdinalIgnoreCase);
        }
        finally
        {
            _job(null);
            Busy = false;
            await RefreshAsync();
        }
    }
}
