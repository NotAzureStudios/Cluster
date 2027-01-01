using System.Diagnostics;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Cluster.Desktop.Core;

public sealed record RepoRef(string Id, string Name, string RelativePath, string Trust)
{
    public bool Trusted => Trust == "trusted";
}

public sealed record Workspace(string Id, string Name, string RootName, List<RepoRef> Repositories);

public sealed record RepoStatus(string Branch, bool Detached, string? Upstream, int Ahead, int Behind, int ChangedFiles, int Conflicts, bool Clean, bool? LfsAvailable);

public sealed record FileLockInfo(string? Owner, string? Ownership);

public sealed record FileChange(string Path, string State, bool Staged, bool Tracked, bool Binary, bool Lockable, FileLockInfo? Lock, string? PreviousPath)
{
    public string Name => System.IO.Path.GetFileName(Path);
    public string Folder => System.IO.Path.GetDirectoryName(Path)?.Replace('\\', '/') ?? "";
    /// <summary>Unreal content, code or everything else: how the Changes list groups files.</summary>
    public string Group => Binary || Path.EndsWith(".uasset", StringComparison.OrdinalIgnoreCase) || Path.EndsWith(".umap", StringComparison.OrdinalIgnoreCase)
        ? "Assets"
        : System.IO.Path.GetExtension(Path).ToLowerInvariant() is ".cpp" or ".h" or ".hpp" or ".cs" or ".ts" or ".tsx" or ".go" or ".py" or ".js" ? "Code" : "Other";
    public bool LockedByOthers => Lock?.Ownership == "theirs";
}

public sealed record FileLock(string Id, string Path, string? Owner, string? LockedAt, string? Ownership)
{
    public bool Mine => Ownership == "ours";
}

public sealed record Branch(string Name, bool Current, string? Upstream);

/// <summary>A merge, rebase, cherry-pick or revert that stopped part way, usually on conflicts.</summary>
public sealed record Recovery(string Operation, bool InProgress, int ConflictCount, bool CanContinue, bool CanAbort);

public sealed record Remote(string Name, string Url);

/// <summary>A repository's branches, remotes, and the merge or rebase in progress if any.</summary>
public sealed record RepoDetails(List<Branch> Branches, List<Remote> Remotes, Recovery? Recovery);

public sealed record Commit(string Revision, string ShortRevision, string Author, string AuthoredAt, string Summary, string? AuthorEmail = null);

public sealed record UnrealEngineRef(string Association, bool Found, string? Version);
public sealed record UnrealPlugin(string State, string Installed, string Bundled, bool Managed, bool AutoUpdate, bool Removed, string? AutoInstallError);
/// <summary>Unreal ignore and Git LFS rules the repository doesn't have yet.</summary>
public sealed record UnrealRules(List<string>? MissingIgnores, List<string>? MissingLfs, bool Complete);
/// <summary>An Unreal project in a repository, and Cluster's plugin in it. Project is the .uproject's path in the repository.</summary>
public sealed record UnrealProject(string RepositoryId, string Project, string Name, bool HasCode, UnrealEngineRef Engine, UnrealPlugin Plugin, UnrealRules? Rules, bool EditorOpen, string? OperationId);

public sealed record GitOperation(string Id, string Kind, string State, string? Stage, string? Message, int Percent, string? ProgressMessage, string? LastError, JsonNode? Result)
{
    public bool Finished => State is "succeeded" or "failed" or "cancelled";
}

public sealed record WorkstationDiscovery(int Protocol, string Endpoint, string Token);

public sealed class WorkstationException(string code, string message) : Exception(message)
{
    public string Code { get; } = code;
}

/// <summary>
/// The Git engine: the Go service that runs Git and Git LFS for this computer. The app
/// starts it if it isn't running; the Unreal plugin finds the same instance through the
/// discovery file.
/// </summary>
public sealed class WorkstationHost
{
    readonly string _executable;
    readonly string _discoveryFile;

    public WorkstationHost(string executable, string discoveryFile) { _executable = executable; _discoveryFile = discoveryFile; }

    public static WorkstationHost ForCurrentInstall()
    {
        var name = OperatingSystem.IsWindows() ? "cluster-workstation-service.exe" : "cluster-workstation-service";
        var executable = Environment.GetEnvironmentVariable("CLUSTER_WORKSTATION_PATH") ?? Path.Combine(AppContext.BaseDirectory, name);
        var home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        return new WorkstationHost(executable, Path.Combine(home, ".cluster", "workstation", "source-control-endpoint.json"));
    }

    public async Task<WorkstationClient> ConnectAsync(CancellationToken ct = default)
    {
        if (await TryExistingAsync(ct) is { } running) return running;
        if (!File.Exists(_executable)) throw new WorkstationException("ENGINE_MISSING", "The Git engine isn't installed with this app.");
        Process.Start(new ProcessStartInfo(_executable) { UseShellExecute = false, CreateNoWindow = true });
        for (var attempt = 0; attempt < 50; attempt++)
        {
            await Task.Delay(200, ct);
            if (await TryExistingAsync(ct) is { } started) return started;
        }
        throw new WorkstationException("ENGINE_START_FAILED", "The Git engine didn't start.");
    }

    async Task<WorkstationClient?> TryExistingAsync(CancellationToken ct)
    {
        WorkstationDiscovery? found;
        try { found = JsonSerializer.Deserialize(await File.ReadAllTextAsync(_discoveryFile, ct), Json.Shared.GetTypeInfo<WorkstationDiscovery>()); }
        catch (Exception e) when (e is IOException or JsonException or UnauthorizedAccessException) { return null; }
        if (found is null || found.Protocol != WorkstationClient.Protocol || !Uri.TryCreate(found.Endpoint, UriKind.Absolute, out var endpoint) || !endpoint.IsLoopback) return null;
        var client = new WorkstationClient(endpoint, found.Token);
        if (await client.HealthyAsync(ct)) return client;
        client.Dispose();
        return null;
    }
}

public sealed class WorkstationClient : IDisposable
{
    public const int Protocol = 1;
    readonly HttpClient _http;

    public WorkstationClient(Uri endpoint, string token)
    {
        _http = new HttpClient(new HttpClientHandler { UseProxy = false }) { BaseAddress = endpoint, Timeout = TimeSpan.FromMinutes(10) };
        _http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
    }

    public async Task<bool> HealthyAsync(CancellationToken ct)
    {
        try
        {
            var health = JsonNode.Parse(await _http.GetStringAsync("health", ct));
            return health?["service"]?.GetValue<string>() == "cluster-workstation" && health["protocol"]?.GetValue<int>() == Protocol;
        }
        catch (Exception e) when (e is HttpRequestException or TaskCanceledException or JsonException) { return false; }
    }

    // Workspaces: folders on this computer that hold repositories.

    public async Task<List<Workspace>> WorkspacesAsync(CancellationToken ct = default)
        => Read<List<Workspace>>((await NativeAsync("workspace.local.list", new JsonObject(), ct))?["workspaces"]) ?? [];

    public async Task<Workspace> AddWorkspaceAsync(string rootPath, CancellationToken ct = default)
        => Read<Workspace>((await NativeAsync("workspace.local.create", new JsonObject { ["rootPath"] = rootPath }, ct))?["workspace"])!;

    /// <summary>Forgets a folder. Nothing on disk changes.</summary>
    public Task RemoveWorkspaceAsync(Workspace workspace, CancellationToken ct = default)
        => NativeAsync("workspace.local.remove", new JsonObject { ["workspaceId"] = workspace.Id }, ct);

    /// <summary>Adds every Git repository found in the workspace and trusts it.</summary>
    public async Task<Workspace> AttachFoundRepositoriesAsync(Workspace workspace, CancellationToken ct = default)
    {
        var found = await NativeAsync("workspace.local.discoverRepositories", new JsonObject { ["workspaceId"] = workspace.Id }, ct);
        var current = workspace;
        foreach (var candidate in found?["repositories"]?.AsArray() ?? [])
        {
            var id = candidate?["candidateId"]?.GetValue<string>();
            if (id is null) continue;
            current = Read<Workspace>((await NativeAsync("workspace.local.attachRepository", new JsonObject { ["workspaceId"] = workspace.Id, ["candidateId"] = id }, ct))?["workspace"])!;
        }
        foreach (var repo in current.Repositories.Where(r => !r.Trusted))
            current = await TrustAsync(current, repo, ct);
        return current;
    }

    public async Task<Workspace> TrustAsync(Workspace workspace, RepoRef repo, CancellationToken ct = default)
        => Read<Workspace>((await NativeAsync("workspace.local.setRepositoryTrust", new JsonObject { ["workspaceId"] = workspace.Id, ["repositoryId"] = repo.Id, ["trusted"] = true }, ct))?["workspace"])!;

    public async Task<GitOperation> CloneAsync(Workspace workspace, string remote, string folderName, CancellationToken ct = default)
        => Read<GitOperation>((await NativeAsync("git.local.clone", new JsonObject { ["workspaceId"] = workspace.Id, ["remote"] = remote, ["destinationName"] = folderName }, ct))?["operation"])!;

    /// <summary>Signs Git in to one Cluster server; an empty token signs it out.</summary>
    public Task SetCredentialsAsync(Uri server, string username, string? token, CancellationToken ct = default)
        => NativeAsync("git.local.credentials.set", new JsonObject { ["origin"] = server.GetLeftPart(UriPartial.Authority), ["username"] = username, ["token"] = token ?? "" }, ct);

    public async Task<List<GitOperation>> OperationsAsync(CancellationToken ct = default)
        => Read<List<GitOperation>>((await NativeAsync("git.local.operation.list", new JsonObject(), ct))?["operations"]) ?? [];

    // Repository work.

    public async Task<RepoStatus> StatusAsync(string repo, CancellationToken ct = default)
        => Read<RepoStatus>(await SourceAsync("repository.status", repo, null, null, ct))!;

    public async Task<List<FileChange>> ChangesAsync(string repo, CancellationToken ct = default)
    {
        var result = await SourceAsync("files.status", repo, null, null, ct);
        return Read<List<FileChange>>(result is JsonObject o ? o["files"] : result) ?? [];
    }

    public async Task<string> DiffAsync(string repo, string path, bool staged, CancellationToken ct = default)
        => (await SourceAsync("diff.read", repo, [path], new JsonObject { ["staged"] = staged }, ct))?["patch"]?.GetValue<string>() ?? "";

    public async Task<List<Commit>> HistoryAsync(string repo, int limit = 50, CancellationToken ct = default)
        => Read<List<Commit>>(await SourceAsync("repository.history", repo, null, new JsonObject { ["limit"] = limit }, ct)) ?? [];

    public async Task<RepoDetails> DetailsAsync(string repo, CancellationToken ct = default)
    {
        var details = await NativeAsync("git.local.details", new JsonObject { ["repositoryId"] = repo }, ct);
        return new RepoDetails(Read<List<Branch>>(details?["branches"]) ?? [], Read<List<Remote>>(details?["remotes"]) ?? [], Read<Recovery>(details?["recovery"]));
    }

    /// <summary>Settles a conflicted file: "conflict.mine", "conflict.theirs" or "conflict.resolved" (you edited it).</summary>
    public Task ResolveConflictAsync(string repo, string path, string action, CancellationToken ct = default)
        => NativeAsync("git.local.mutate", new JsonObject { ["repositoryId"] = repo, ["action"] = action, ["relativePath"] = path }, ct);

    /// <summary>Continues or abandons the merge, rebase, cherry-pick or revert in progress.</summary>
    public Task FinishOperationAsync(string repo, string operation, bool abort, CancellationToken ct = default)
        => NativeAsync("git.local.mutate", new JsonObject { ["repositoryId"] = repo, ["action"] = $"{operation}.{(abort ? "abort" : "continue")}" }, ct);

    /// <summary>Opens a repository file in its program, or shows it in File Explorer.</summary>
    public Task OpenAsync(string repo, string path, bool reveal, CancellationToken ct = default)
        => NativeAsync("git.local.open", new JsonObject { ["repositoryId"] = repo, ["relativePath"] = path, ["reveal"] = reveal }, ct);

    public async Task SwitchBranchAsync(string repo, string name, bool create, CancellationToken ct = default)
    {
        if (create) await NativeAsync("git.local.mutate", new JsonObject { ["repositoryId"] = repo, ["action"] = "branch.create", ["name"] = name }, ct);
        await NativeAsync("git.local.mutate", new JsonObject { ["repositoryId"] = repo, ["action"] = "branch.checkout", ["name"] = name }, ct);
    }

    public async Task<List<FileLock>> LocksAsync(string repo, CancellationToken ct = default)
        => Read<List<FileLock>>(await SourceAsync("locks.list", repo, null, null, ct)) ?? [];

    public Task LockAsync(string repo, string path, CancellationToken ct = default) => SourceAsync("locks.acquire", repo, [path], null, ct);
    public Task UnlockAsync(string repo, string path, bool force = false, CancellationToken ct = default) => SourceAsync("locks.release", repo, [path], new JsonObject { ["force"] = force }, ct);
    public Task RevertAsync(string repo, IEnumerable<string> paths, CancellationToken ct = default) => SourceAsync("files.revert", repo, paths, null, ct);

    /// <summary>Commits the given files and pushes, as a background job with progress.</summary>
    public async Task<GitOperation> CommitAndPushAsync(string repo, string message, IEnumerable<string> paths, CancellationToken ct = default)
        => Read<GitOperation>((await SourceAsync("operation.start", repo, paths, new JsonObject { ["action"] = "changes.commit", ["message"] = message, ["push"] = true }, ct))?["operation"])!;

    /// <summary>fetch, pull (fast-forward only), rebase or push.</summary>
    public async Task<GitOperation> SyncAsync(string repo, string mode, CancellationToken ct = default)
        => Read<GitOperation>((await SourceAsync("operation.start", repo, null, new JsonObject { ["action"] = "repository.sync", ["mode"] = mode }, ct))?["operation"])!;

    public async Task<List<UnrealProject>> UnrealProjectsAsync(string repo, CancellationToken ct = default)
        => Read<List<UnrealProject>>((await NativeAsync("unreal.projects", new JsonObject { ["repositoryId"] = repo }, ct))?["projects"]) ?? [];

    /// <summary>Installs or updates the plugin; it waits for Unreal Editor to close the project.</summary>
    public async Task<GitOperation> InstallUnrealPluginAsync(UnrealProject project, CancellationToken ct = default)
        => Read<GitOperation>((await NativeAsync("unreal.plugin.install", new JsonObject { ["repositoryId"] = project.RepositoryId, ["project"] = project.Project }, ct))?["operation"])!;

    public async Task<GitOperation> RemoveUnrealPluginAsync(UnrealProject project, CancellationToken ct = default)
        => Read<GitOperation>((await NativeAsync("unreal.plugin.remove", new JsonObject { ["repositoryId"] = project.RepositoryId, ["project"] = project.Project }, ct))?["operation"])!;

    /// <summary>Adds the missing Unreal rules to .gitignore and .gitattributes, as changes to commit.</summary>
    public Task AddUnrealRulesAsync(UnrealProject project, CancellationToken ct = default)
        => NativeAsync("unreal.repository.addRules", new JsonObject { ["repositoryId"] = project.RepositoryId, ["project"] = project.Project }, ct);

    public Task SetUnrealAutoUpdateAsync(UnrealProject project, bool on, CancellationToken ct = default)
        => NativeAsync("unreal.plugin.settings", new JsonObject { ["repositoryId"] = project.RepositoryId, ["project"] = project.Project, ["autoUpdate"] = on }, ct);

    public async Task<GitOperation> OperationAsync(string repo, string operationId, CancellationToken ct = default)
        => Read<GitOperation>((await SourceAsync("operation.status", repo, null, new JsonObject { ["operationId"] = operationId }, ct))?["operation"])!;

    public Task CancelAsync(string repo, string operationId, CancellationToken ct = default)
        => SourceAsync("operation.cancel", repo, null, new JsonObject { ["operationId"] = operationId }, ct);

    /// <summary>Polls a background job until it ends, reporting each change.</summary>
    public async Task<GitOperation> WaitAsync(string? repo, GitOperation operation, Action<GitOperation> progress, CancellationToken ct = default)
    {
        var current = operation;
        while (!current.Finished)
        {
            progress(current);
            await Task.Delay(400, ct);
            current = repo is null
                ? (await OperationsAsync(ct)).FirstOrDefault(o => o.Id == current.Id) ?? current with { State = "failed", LastError = "The job disappeared." }
                : await OperationAsync(repo, current.Id, ct);
        }
        progress(current);
        if (current.State == "failed") throw new WorkstationException("OPERATION_FAILED", Plain(current.LastError ?? current.Message ?? "Git didn't finish."));
        return current;
    }

    /// <summary>Any engine capability, as the web screens ask for it.</summary>
    public Task<JsonNode?> CapabilityAsync(string capability, JsonObject payload, CancellationToken ct = default) => NativeAsync(capability, payload, ct);

    async Task<JsonNode?> NativeAsync(string capability, JsonObject payload, CancellationToken ct)
    {
        var reply = await PostAsync("v1/native/capability", new JsonObject { ["capability"] = capability, ["payload"] = payload }, ct);
        return Unwrap(reply);
    }

    async Task<JsonNode?> SourceAsync(string action, string repo, IEnumerable<string>? paths, JsonObject? input, CancellationToken ct)
    {
        var request = new JsonObject
        {
            ["schema"] = 1, ["protocol"] = Protocol, ["requestId"] = Guid.NewGuid().ToString("D"), ["action"] = action, ["repositoryId"] = repo,
            ["paths"] = new JsonArray((paths ?? []).Select(p => (JsonNode?)JsonValue.Create(p)).ToArray()), ["input"] = input ?? new JsonObject(),
        };
        return Unwrap(await PostAsync("v1/source-control/actions", request, ct));
    }

    async Task<JsonNode?> PostAsync(string path, JsonObject body, CancellationToken ct)
    {
        try
        {
            using var response = await _http.PostAsJsonAsync(path, (JsonNode)body, Json.Shared.GetTypeInfo<JsonNode>(), ct);
            return JsonNode.Parse(await response.Content.ReadAsStringAsync(ct));
        }
        catch (Exception e) when (e is HttpRequestException or JsonException)
        {
            throw new WorkstationException("ENGINE_UNREACHABLE", "Lost contact with the Git engine.");
        }
    }

    static JsonNode? Unwrap(JsonNode? reply)
    {
        if (reply?["ok"]?.GetValue<bool>() == true) return reply["result"];
        var error = reply?["error"];
        throw new WorkstationException(error?["code"]?.GetValue<string>() ?? "ENGINE_ERROR", Plain(error?["message"]?.GetValue<string>() ?? "The Git engine refused that."));
    }

    /// <summary>Git's errors carry the whole command line; people need the last useful line.</summary>
    public static string Plain(string message)
    {
        // A server refusing a push says why in brackets: "! [remote rejected] main -> main (protected branch; …)".
        var rejected = System.Text.RegularExpressions.Regex.Match(message, @"\[remote rejected\][^(\n]*\(([^)\n]+)\)");
        if (rejected.Success) return char.ToUpperInvariant(rejected.Groups[1].Value[0]) + rejected.Groups[1].Value[1..] + ".";
        var lines = message.Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Where(l => !l.StartsWith("hint:", StringComparison.Ordinal)).ToArray();
        var line = lines.LastOrDefault(l => l.StartsWith("error:", StringComparison.Ordinal) || l.StartsWith("fatal:", StringComparison.Ordinal)) ?? lines.LastOrDefault() ?? message;
        return line.Replace("fatal: ", "").Replace("error: ", "");
    }

    static T? Read<T>(JsonNode? node) => node is null ? default : node.Deserialize(Json.Shared.GetTypeInfo<T>());

    public void Dispose() => _http.Dispose();
}
