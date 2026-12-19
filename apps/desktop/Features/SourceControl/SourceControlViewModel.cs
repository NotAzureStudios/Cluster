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
    /// <summary>Text you can fix by hand; assets can only keep one side.</summary>
    public bool CanMarkResolved => IsConflicted && !Change.Binary;
    public bool CanDiscard => !IsConflicted;
    public string GroupIcon => Change.Group switch { "Assets" => "cube", "Code" => "file-code", _ => "file" };
    public string? LockText => Change.Lock?.Ownership switch { "ours" => "Locked by you", "theirs" => $"Locked by {Change.Lock.Owner}", _ => null };
}

public sealed record DiffLine(string Text, string Kind);

/// <summary>One repository: its changes, history and locks.</summary>
public sealed partial class SourceControlViewModel : ObservableObject
{
    readonly WorkstationClient _engine;
    readonly Action<GitOperation?> _job;
    readonly Reviews? _reviews;
    readonly Uri? _server;
    readonly Action<string> _openLink;

    public SourceControlViewModel(WorkstationClient engine, RepoRef repo, Action<GitOperation?> job, ServerClient? server = null, Action<string>? openLink = null)
    {
        _engine = engine;
        Repo = repo;
        _job = job;
        _reviews = server is null ? null : new Reviews(server);
        _server = server?.BaseUrl;
        _openLink = openLink ?? (_ => { });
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
    /// <summary>Open reviews of this repository, the ones asked of you first.</summary>
    public ObservableCollection<Review> RepoReviews { get; } = [];
    List<Remote> Remotes { get; set; } = [];

    [ObservableProperty] RepoStatus? _status;
    /// <summary>The Cluster project this clone pushes to; null for repositories hosted elsewhere.</summary>
    [ObservableProperty] [NotifyPropertyChangedFor(nameof(CanReview), nameof(ReviewsUnavailable))] RepoLink? _link;
    [ObservableProperty] [NotifyPropertyChangedFor(nameof(HasSelectedReview))] Review? _selectedReview;
    [ObservableProperty] string _reviewComment = "";
    [ObservableProperty] string _reviewTitle = "";
    [ObservableProperty] [NotifyPropertyChangedFor(nameof(InOperation), nameof(OperationText), nameof(ConflictText))]
    [NotifyCanExecuteChangedFor(nameof(CommitChangesCommand), nameof(ContinueOperationCommand))] Recovery? _recovery;
    [ObservableProperty] [NotifyPropertyChangedFor(nameof(SelectedIsAsset), nameof(SelectedHasDiff))] FileItem? _selected;
    [ObservableProperty] [NotifyCanExecuteChangedFor(nameof(CommitChangesCommand))] string _message = "";
    [ObservableProperty] [NotifyCanExecuteChangedFor(nameof(CommitChangesCommand), nameof(SyncCommand), nameof(PushCommand))] bool _busy;
    [ObservableProperty] string? _error;
    [ObservableProperty] string? _notice;
    [ObservableProperty] [NotifyCanExecuteChangedFor(nameof(CreateBranchCommand))] string _newBranch = "";
    /// <summary>Set when the server refused a push to a protected branch.</summary>
    [ObservableProperty] bool _needsBranch;

    public bool SelectedIsAsset => Selected?.Change.Binary == true;
    public bool InOperation => Recovery?.InProgress == true;
    public bool CanReview => Link is not null;
    public bool ReviewsUnavailable => Link is null;
    public bool HasSelectedReview => SelectedReview is not null;
    public bool NoReviews => RepoReviews.Count == 0;
    public string StartReviewLabel => Status is null || Status.Detached ? "Open review" : $"Open review of {Status.Branch}";
    public string OperationText => Recovery?.Operation switch
    {
        "merge" => "Merging", "rebase" => "Getting the latest", "cherry-pick" => "Copying a commit", "revert" => "Undoing a commit", _ => "",
    };
    public string ConflictText => Recovery?.ConflictCount switch
    {
        null or 0 => "Conflicts resolved. Continue to finish.",
        1 => "1 file conflicts. Keep yours or take theirs.",
        var n => $"{n} files conflict. Keep yours or take theirs on each.",
    };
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
            var details = await _engine.DetailsAsync(Repo.Id);
            var (branches, recovery) = (details.Branches, details.Recovery);
            Remotes = details.Remotes;
            List<FileLock> locks;
            // A repository without an LFS lock server still works; it just has no locks.
            try { locks = await _engine.LocksAsync(Repo.Id); } catch (WorkstationException) { locks = []; }
            if (mine != _refreshes) return;

            Status = status;
            Recovery = recovery;
            OnPropertyChanged(nameof(StartReviewLabel));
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
            _ = LoadReviewsAsync();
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

    bool CanCommit() => !Busy && !InOperation && Message.Trim().Length > 0 && IncludedCount > 0;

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
    Task KeepMine(FileItem? item) => Resolve(item, "conflict.mine");

    [RelayCommand]
    Task TakeTheirs(FileItem? item) => Resolve(item, "conflict.theirs");

    /// <summary>For text you fixed by hand: marks it done.</summary>
    [RelayCommand]
    Task MarkResolved(FileItem? item) => Resolve(item, "conflict.resolved");

    Task Resolve(FileItem? item, string action) =>
        item is null ? Task.CompletedTask : Guard(() => _engine.ResolveConflictAsync(Repo.Id, item.Change.Path, action));

    [RelayCommand]
    async Task OpenFile(FileItem? item)
    {
        if (item is null) return;
        try { await _engine.OpenAsync(Repo.Id, item.Change.Path, reveal: false); }
        catch (WorkstationException e) { Error = e.Message; }
    }

    [RelayCommand]
    async Task RevealFile(FileItem? item)
    {
        if (item is null) return;
        try { await _engine.OpenAsync(Repo.Id, item.Change.Path, reveal: true); }
        catch (WorkstationException e) { Error = e.Message; }
    }

    bool CanContinue() => Recovery?.CanContinue == true;

    [RelayCommand(CanExecute = nameof(CanContinue))]
    async Task ContinueOperation()
    {
        var operation = Recovery!.Operation;
        await Guard(() => _engine.FinishOperationAsync(Repo.Id, operation, abort: false));
        if (Error is null) Notice = operation == "rebase" ? "Up to date. Push when you're ready." : "Done.";
    }

    /// <summary>Goes back to how things were before the merge or rebase started.</summary>
    [RelayCommand]
    async Task AbortOperation()
    {
        if (Recovery is not { } recovery) return;
        await Guard(() => _engine.FinishOperationAsync(Repo.Id, recovery.Operation, abort: true));
        if (Error is null) Notice = "Stopped. Nothing changed.";
    }

    async Task LoadReviewsAsync()
    {
        if (_reviews is null || _server is null) return;
        try
        {
            if (Link is null)
            {
                var key = Remotes.OrderBy(r => r.Name == "origin" ? 0 : 1).Select(r => Reviews.RemoteKey(r.Url, _server)).FirstOrDefault(k => k is not null);
                if (key is not null) Link = await _reviews.ResolveAsync(key);
            }
            if (Link is not { } link) return;
            var open = (await _reviews.OpenAsync()).Where(r => r.RepositoryId == link.RepositoryId).OrderByDescending(r => r.RequestedForMe).ToList();
            var selected = SelectedReview?.Id;
            RepoReviews.Clear();
            foreach (var review in open) RepoReviews.Add(review);
            SelectedReview = RepoReviews.FirstOrDefault(r => r.Id == selected) ?? RepoReviews.FirstOrDefault();
            OnPropertyChanged(nameof(NoReviews));
        }
        catch (ApiException e) { Error = e.Message; }
    }

    [RelayCommand] Task Approve() => Decide("approved", "Approved.");
    [RelayCommand] Task RequestChanges() => Decide("changes_requested", "Changes requested.");
    [RelayCommand] Task CommentOnReview() => Decide("commented", "Comment posted.");

    async Task Decide(string decision, string done)
    {
        if (_reviews is null || SelectedReview is not { } review) return;
        var comment = ReviewComment.Trim();
        if (decision != "approved" && comment.Length == 0) { Error = "Say what needs to change."; return; }
        Error = null;
        try
        {
            await _reviews.DecideAsync(review, decision, comment.Length == 0 ? null : comment);
            ReviewComment = "";
            Notice = done;
        }
        catch (ApiException e) { Error = e.Message; }
        await LoadReviewsAsync();
    }

    [RelayCommand]
    void OpenReviewInCluster(Review? review)
    {
        if (review is not null) _openLink(review.Link);
    }

    /// <summary>Asks for a review of your pushed branch going into the project's main branch.</summary>
    [RelayCommand]
    async Task StartReview()
    {
        if (_reviews is null || Link is not { } link || Status is not { } status) return;
        Error = null;
        if (status.Detached || status.Branch == link.DefaultBranch) { Error = $"Switch to your branch first; reviews merge into {link.DefaultBranch}."; return; }
        if (status.Upstream is null || status.Ahead > 0) { Error = "Push your branch first."; return; }
        var title = ReviewTitle.Trim().Length > 0 ? ReviewTitle.Trim() : Commits.FirstOrDefault()?.Summary ?? status.Branch;
        try
        {
            var id = await _reviews.StartAsync(link, status.Branch, title, null);
            ReviewTitle = "";
            Notice = "Review opened.";
            await LoadReviewsAsync();
            SelectedReview = RepoReviews.FirstOrDefault(r => r.Id == id) ?? SelectedReview;
        }
        catch (ApiException e) { Error = e.Message; }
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
