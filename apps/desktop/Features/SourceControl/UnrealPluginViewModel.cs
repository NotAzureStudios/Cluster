using System.Collections.ObjectModel;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using Cluster.Desktop.Core;

namespace Cluster.Desktop.Features.SourceControl;

/// <summary>Cluster's plugin in one Unreal project: what's installed, and install, update, remove.</summary>
public sealed partial class UnrealPluginItem(WorkstationClient engine, UnrealProject project, Func<Task> reload) : ObservableObject
{
    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(StateText), nameof(CanInstall), nameof(InstallLabel), nameof(CanRemove), nameof(Managed), nameof(AutoUpdate), nameof(EngineText), nameof(NeedsAttention))]
    UnrealProject _project = project;

    [ObservableProperty] [NotifyPropertyChangedFor(nameof(StateText), nameof(CanInstall), nameof(CanRemove))] string? _working;
    [ObservableProperty] string? _error;

    public string Name => Project.Name;
    public bool Managed => Project.Plugin.Managed;
    public bool AutoUpdate
    {
        get => Project.Plugin.AutoUpdate;
        set
        {
            if (value == Project.Plugin.AutoUpdate) return;
            Project = Project with { Plugin = Project.Plugin with { AutoUpdate = value } };
            _ = SaveAutoUpdateAsync(value);
        }
    }

    // Only Blueprint-only projects need the engine found: Cluster builds the plugin with it.
    public string EngineText => Project.Engine.Found ? $"Unreal {Project.Engine.Version}"
        : Project.HasCode ? $"Unreal {Project.Engine.Association}" : $"Unreal {Project.Engine.Association} not installed";
    public bool NeedsAttention => Project.Plugin.State is "update-available" or "not-installed";
    // A copy Cluster didn't install (committed by the team, or a developer's build) is left alone.
    public bool CanInstall => Working is null && Project.Plugin.State is "not-installed" or "update-available";
    public bool CanRemove => Working is null && Managed;
    public string InstallLabel => Project.Plugin.State == "update-available" ? $"Update to {Project.Plugin.Bundled}" : "Install";

    public string StateText => Working ?? Project.Plugin.State switch
    {
        "current" => $"Plugin {Project.Plugin.Installed}",
        "update-available" => Project.EditorOpen ? $"{Project.Plugin.Bundled} ready · after Unreal closes" : $"{Project.Plugin.Bundled} ready",
        "unmanaged" => $"Plugin {Project.Plugin.Installed} · a copy in the project, not managed by Cluster",
        _ => "Plugin not installed",
    };

    [RelayCommand]
    Task Install() => Run(() => engine.InstallUnrealPluginAsync(Project));

    [RelayCommand]
    Task Remove() => Run(() => engine.RemoveUnrealPluginAsync(Project));

    /// <summary>Follows an install the engine started on its own (an automatic update).</summary>
    public async Task FollowAsync(GitOperation operation)
    {
        if (Working is not null) return;
        await Track(operation);
    }

    async Task Run(Func<Task<GitOperation>> start)
    {
        Error = null;
        try { await Track(await start()); }
        catch (WorkstationException e) { Error = e.Message; }
    }

    async Task Track(GitOperation operation)
    {
        Working = "Starting";
        try
        {
            var done = await engine.WaitAsync(null, operation, op => Working = op.ProgressMessage ?? "Working");
            if (done.State == "failed") Error = done.LastError;
        }
        catch (WorkstationException e) { Error = e.Message; }
        finally
        {
            Working = null;
            await reload();
        }
    }

    async Task SaveAutoUpdateAsync(bool on)
    {
        try { await engine.SetUnrealAutoUpdateAsync(Project, on); }
        catch (WorkstationException e) { Error = e.Message; }
    }
}

/// <summary>The Unreal projects in one repository.</summary>
public sealed partial class UnrealPlugins(WorkstationClient engine, string repo) : ObservableObject
{
    public ObservableCollection<UnrealPluginItem> Projects { get; } = [];

    public bool Any => Projects.Count > 0;
    public bool NeedsAttention => Projects.Any(p => p.NeedsAttention);
    public string Summary => Projects.FirstOrDefault(p => p.Working is not null)?.Working
        ?? (Projects.Any(p => p.Project.Plugin.State == "update-available") ? "Plugin update"
        : Projects.Any(p => p.Project.Plugin.State == "not-installed") ? "Plugin not installed"
        : "Unreal plugin");

    public async Task LoadAsync()
    {
        List<UnrealProject> found;
        try { found = await engine.UnrealProjectsAsync(repo); }
        catch (WorkstationException) { return; } // an older engine without Unreal support
        foreach (var gone in Projects.Where(p => found.All(f => f.Project != p.Project.Project)).ToList()) Projects.Remove(gone);
        foreach (var project in found)
        {
            var item = Projects.FirstOrDefault(p => p.Project.Project == project.Project);
            if (item is null)
            {
                item = new UnrealPluginItem(engine, project, LoadAsync);
                item.PropertyChanged += (_, _) => Changed();
                Projects.Add(item);
            }
            else item.Project = project;
            if (!string.IsNullOrEmpty(project.OperationId) && item.Working is null)
            {
                var running = (await engine.OperationsAsync()).FirstOrDefault(o => o.Id == project.OperationId);
                if (running is { Finished: false }) _ = item.FollowAsync(running);
            }
        }
        Changed();
    }

    void Changed()
    {
        OnPropertyChanged(nameof(Any));
        OnPropertyChanged(nameof(NeedsAttention));
        OnPropertyChanged(nameof(Summary));
    }
}
