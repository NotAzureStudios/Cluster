using System.Text.Json.Nodes;
using Avalonia.Controls;
using Avalonia.Input.Platform;
using Avalonia.Platform.Storage;
using Avalonia.Threading;
using Cluster.Desktop.Core;
using Cluster.Desktop.Core.Bridge;
using Cluster.Desktop.Core.Transfers;
using Cluster.Desktop.Features.Shell;

namespace Cluster.Desktop.Features.Web;

/// <summary>What a web screen's window gives the bridge.</summary>
public interface IWebHost
{
    TopLevel? Window { get; }
    void Back();
    void Forward();
    void Reload();
    /// <summary>The page moved to another screen by itself.</summary>
    void Follow(string route, string title);
    /// <summary>A button on one of the page's notifications was pressed.</summary>
    void NotificationPressed(string subject, string action, string? text);
}

/// <summary>
/// Answers the web app's requests for desktop features (window.clusterDesktop). Each request
/// is checked against the signed-in server, then answered once. Anything this app doesn't
/// do is refused with NOT_AVAILABLE, so the web app falls back to what a browser does.
/// </summary>
public sealed class NativeBridge(DesktopApp app, ShellViewModel shell, IWebHost host)
{
    /// <summary>Git and workspace requests the engine answers as they are.</summary>
    static readonly HashSet<string> EngineCapabilities =
    [
        "workstation.status", "workspace.local.list", "workspace.local.create", "workspace.local.remove", "workspace.local.discoverRepositories",
        "workspace.local.attachRepository", "workspace.local.setRepositoryTrust", "git.local.status", "git.local.details", "git.local.init",
        "git.local.lfsHealth", "git.local.lfsPolicy", "git.local.diff", "git.local.mutate", "git.local.secretScan", "git.local.clone",
        "git.local.operation.start", "git.local.operation.list", "git.local.operation.cancel", "task.local.definitions", "task.local.run",
        "task.local.list", "task.local.cancel", "hardware.local.capabilities",
        "unreal.projects", "unreal.plugin.install", "unreal.plugin.remove", "unreal.plugin.settings",
    ];

    static readonly string[] OwnCapabilities =
    [
        "runtime.info", "session.status", "session.clear", "notification.status", "notification.show", "clipboard.status", "clipboard.readText",
        "clipboard.writeText", "dialog.pickFiles", "dialog.pickDirectory", "dialog.saveFile", "file.open", "file.reveal", "navigation.back",
        "navigation.forward", "window.reload", "window.workspace.open", "window.serverProfiles", "window.kiosk.status", "shortcut.global.status",
        "shortcut.global.setEnabled", "workspace.recent", "transfer.list", "transfer.status", "transfer.claim", "transfer.download",
        "transfer.uploadProjectFile", "transfer.pause", "transfer.resume", "transfer.retry", "transfer.cancel", "transfer.remove", "transfer.retryAll",
        "transfer.open", "transfer.reveal", "diagnostics.startup", "diagnostics.preview", "diagnostics.export",
        "app.status", "app.settings", "app.settings.set", "app.badge", "app.progress", "app.route", "app.update.check", "app.update.install", "app.reveal", "unreal.plugin.reveal",
    ];

    static readonly HashSet<string> AssetRoles = ["source", "derived", "proxy", "export", "reference", "deliverable"];
    static readonly HashSet<string> AssetStatuses = ["active", "review", "approved", "superseded", "archived"];
    static readonly HashSet<string> EvidenceKinds = ["card", "ticket", "build", "whiteboard", "qa_plan", "qa_session"];
    static readonly HashSet<string> EvidenceRelationships = ["evidence_for", "references", "informs", "supports"];
    static readonly System.Text.RegularExpressions.Regex SafeId = new("^[A-Za-z0-9_-]{1,200}$");

    readonly FileHandles _handles = new();
    readonly Dictionary<string, (string Text, string Sha256, DateTimeOffset Expires)> _previews = [];

    /// <summary>The transfer list as an event for the web app.</summary>
    public string TransferEvent() => new JsonObject
    {
        ["schema"] = 1, ["event"] = "transfer.changed", ["profileId"] = shell.ProfileId,
        ["items"] = shell.Transfers?.Project() ?? new JsonArray(), ["queueStatus"] = QueueStatus(),
    }.ToJsonString();

    /// <summary>The page is gone, and what it was sending with it.</summary>
    public void Closed() => app.ReportProgress(this, working: false, null);

    /// <summary>The reply to send back, or null when the message wasn't a request.</summary>
    public async Task<string?> HandleAsync(string? body)
    {
        if (NativeRequest.Parse(body) is not { } request) return null;
        try
        {
            if (request.Capability != "runtime.info")
            {
                if (request.ProfileId != shell.ProfileId) throw new BridgeException("PROFILE_CONTEXT_MISMATCH", "This request was for another server.");
                if (request.BrokerEpoch != shell.BrokerEpoch) throw new BridgeException("BROKER_EPOCH_EXPIRED", "Cluster signed in again; retry.");
            }
            return request.Reply(await DispatchAsync(request));
        }
        catch (BridgeException e) { return request.Refuse(e.Code, e.Message); }
        catch (WorkstationException e) { return request.Refuse(e.Code, e.Message); }
        catch (TransferFailure e) { return request.Refuse(e.Code, e.Message); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or InvalidOperationException) { return request.Refuse("NATIVE_FAILED", e.Message); }
    }

    async Task<JsonNode?> DispatchAsync(NativeRequest r)
    {
        if (EngineCapabilities.Contains(r.Capability)) return await EngineAsync(r);
        switch (r.Capability)
        {
            case "runtime.info": return RuntimeInfo();
            case "app.status": return AppStatus();
            case "app.update.check": await app.Updates.CheckAsync(); return AppStatus();
            case "app.update.install":
                if (app.Updates.Offer is not { } offer) throw new BridgeException("UPDATE_NOT_READY", "There's no update ready to install.");
                await Dispatcher.UIThread.InvokeAsync(() => app.InstallUpdate(offer));
                return new JsonObject { ["restarting"] = true };
            case "app.settings": return Settings();
            case "app.settings.set":
                if (r.Flag("startWithWindows") is { } start) OsIntegration.StartsWithWindows = start;
                if (r.Flag("quitOnClose") is { } quit) app.Store.QuitOnClose = quit;
                if (r.Flag("notifications") is { } notifications) app.Store.NotificationsOn = notifications;
                if (r.Flag("shortcuts") is { } shortcuts) app.ShortcutsOn = shortcuts;
                return Settings();
            case "app.route":
                if (r.Get("route", 512) is { } shown && DeepLink.SafeRoute(shown)) host.Follow(shown, r.Get("title", 80) ?? "Cluster");
                return Ok();
            case "app.badge":
                app.Unread = r.Payload["count"] is JsonValue count && count.TryGetValue<int>(out var unread) ? Math.Clamp(unread, 0, 100_000) : 0;
                return Ok();
            case "app.progress":
                app.ReportProgress(this, r.Flag("working") == true, r.Payload["percent"] is JsonValue part && part.TryGetValue<int>(out var percent) ? Math.Clamp(percent, 0, 100) : null);
                return Ok();
            case "app.reveal": Launch(AppContext.BaseDirectory.TrimEnd('\\', '/'), reveal: false); return Ok();
            case "unreal.plugin.reveal": return await RevealUnrealPluginAsync(r);
            case "session.status": return new JsonObject { ["ready"] = shell.SignedIn };
            case "session.clear":
                _handles.Clear();
                await shell.SignOutCommand.ExecuteAsync(null);
                return new JsonObject { ["cleared"] = true };
            case "notification.status": return new JsonObject { ["available"] = OsIntegration.NotificationsSupported, ["enabled"] = app.Store.NotificationsOn };
            case "notification.show": return Notify(r);
            case "clipboard.status":
                return new JsonObject { ["available"] = host.Window?.Clipboard is not null, ["writeOnly"] = false, ["readText"] = true, ["readRequiresConfirmation"] = false, ["backgroundRead"] = false, ["maxTextCharacters"] = 100_000 };
            case "clipboard.readText":
            {
                var text = host.Window?.Clipboard is { } clipboard ? await clipboard.TryGetTextAsync() : null;
                return new JsonObject { ["text"] = text is null ? null : text.Length > 100_000 ? text[..100_000] : text };
            }
            case "clipboard.writeText":
            {
                if (host.Window?.Clipboard is not { } clipboard) return new JsonObject { ["written"] = false };
                await clipboard.SetTextAsync(r.Get("text", 100_000) ?? "");
                return new JsonObject { ["written"] = true };
            }
            case "dialog.pickFiles": return await PickFilesAsync(r);
            case "dialog.pickDirectory": return await PickFolderAsync(r);
            case "dialog.saveFile": return await PickSaveAsync(r);
            case "file.open": Launch(_handles.Resolve(r.Get("handle")).Path, reveal: false); return new JsonObject { ["ok"] = true };
            case "file.reveal": Launch(_handles.Resolve(r.Get("handle")).Path, reveal: true); return new JsonObject { ["ok"] = true };
            case "navigation.back": host.Back(); return new JsonObject { ["ok"] = true };
            case "navigation.forward": host.Forward(); return new JsonObject { ["ok"] = true };
            case "window.reload": host.Reload(); return new JsonObject { ["reloaded"] = true };
            case "window.serverProfiles": app.ShowServers(); return new JsonObject { ["opened"] = true };
            case "window.workspace.open":
            {
                var route = r.Get("route", 512);
                if (!DeepLink.SafeRoute(route)) throw new BridgeException("INVALID_ROUTE", "That screen can't open in its own window.");
                app.OpenWorkspace(route!, r.Get("title", 120) ?? "Cluster");
                return new JsonObject { ["opened"] = true };
            }
            case "window.kiosk.status": return new JsonObject { ["enabled"] = false, ["sessionMode"] = "signed-in", ["exitShortcut"] = "", ["persistent"] = false };
            case "shortcut.global.status": return Shortcuts();
            case "shortcut.global.setEnabled":
                app.ShortcutsOn = r.Flag("enabled") ?? true;
                return Shortcuts();
            case "workspace.recent": return new JsonArray();
            case "transfer.status":
            case "transfer.claim": return QueueStatus();
            case "transfer.list": return Queue().Project();
            case "transfer.download":
                return Accepted(Queue().Download(r.Get("url", 2048) ?? "", r.Get("fileName", 180) ?? "download", r.Get("checksumSha256", 64)));
            case "transfer.uploadProjectFile": return Accepted(UploadProjectFile(r));
            case "transfer.pause": Queue().Pause(TransferId(r)); return Ok();
            case "transfer.resume": Queue().Resume(TransferId(r)); return Ok();
            case "transfer.retry": Queue().Retry(TransferId(r)); return Ok();
            case "transfer.cancel": Queue().Cancel(TransferId(r)); return Ok();
            case "transfer.remove": Queue().Remove(TransferId(r)); return Ok();
            case "transfer.retryAll": Queue().RetryAll(); return Ok();
            case "transfer.open":
            case "transfer.reveal":
                Launch(Queue().Downloaded(TransferId(r)) ?? throw new BridgeException("TRANSFER_NOT_READY", "That download isn't finished."), r.Capability == "transfer.reveal");
                return Ok();
            case "diagnostics.startup":
            {
                var crashes = Crashes();
                return new JsonObject
                {
                    ["sessionId"] = crashes.SessionId, ["crashStreak"] = crashes.CrashStreak, ["safeModeRecommended"] = crashes.CrashStreak >= 3,
                    ["version"] = CrashReports.Version, ["platform"] = CrashReports.Platform,
                    ["cpuArchitecture"] = System.Runtime.InteropServices.RuntimeInformation.ProcessArchitecture.ToString().ToLowerInvariant(),
                };
            }
            case "diagnostics.preview":
            {
                var (text, sha) = Crashes().Summary();
                var id = "dp-" + Convert.ToHexStringLower(System.Security.Cryptography.RandomNumberGenerator.GetBytes(12));
                var expires = DateTimeOffset.UtcNow.AddMinutes(10);
                foreach (var old in _previews.Where(p => p.Value.Expires < DateTimeOffset.UtcNow).Select(p => p.Key).ToList()) _previews.Remove(old);
                _previews[id] = (text, sha, expires);
                return new JsonObject
                {
                    ["previewId"] = id, ["sha256"] = sha, ["generatedAt"] = DateTimeOffset.UtcNow.ToString("O"), ["expiresAt"] = expires.ToString("O"),
                    ["sizeBytes"] = System.Text.Encoding.UTF8.GetByteCount(text), ["mimeType"] = "application/json", ["text"] = text,
                };
            }
            case "diagnostics.export":
            {
                if (r.Get("previewId", 64) is not { } previewId || !_previews.TryGetValue(previewId, out var preview) || preview.Expires < DateTimeOffset.UtcNow || preview.Sha256 != r.Get("sha256", 64))
                    throw new BridgeException("DIAGNOSTICS_PREVIEW_EXPIRED", "Prepare the report again.");
                var destination = _handles.Resolve(r.Get("destinationHandle"), directory: false);
                if (!destination.Writable) throw new BridgeException("HANDLE_NOT_WRITABLE", "Choose where to save the report.");
                await File.WriteAllTextAsync(destination.Path, preview.Text);
                return new JsonObject { ["written"] = true, ["sha256"] = preview.Sha256, ["sizeBytes"] = System.Text.Encoding.UTF8.GetByteCount(preview.Text) };
            }
            default: throw new BridgeException("NOT_AVAILABLE", "The desktop app doesn't do that yet.");
        }
    }

    JsonObject RuntimeInfo()
    {
        var capabilities = new JsonArray(OwnCapabilities.Concat(shell.Engine is null ? Enumerable.Empty<string>() : EngineCapabilities).Select(c => (JsonNode?)c).ToArray());
        return new JsonObject
        {
            ["schema"] = 3, ["protocolVersion"] = 3, ["brokerEpoch"] = shell.BrokerEpoch,
            ["platform"] = OperatingSystem.IsWindows() ? "windows" : OperatingSystem.IsMacOS() ? "macos" : "linux",
            ["appVersion"] = typeof(NativeBridge).Assembly.GetName().Version?.ToString(3),
            ["profileId"] = shell.ProfileId, ["serverUrl"] = shell.Server?.BaseUrl.GetLeftPart(UriPartial.Authority) ?? "",
            ["capabilities"] = capabilities, ["opaqueFileHandles"] = true, ["rawFilesystemPathsExposed"] = false, ["profileIsolation"] = true,
            ["nativeFileWatching"] = false, ["nativeNavigation"] = true, ["nativeRecentWorkspaces"] = false,
            ["workstationService"] = shell.Engine is not null, ["workstationServiceProtocol"] = 1, ["workstationOperationEvents"] = false,
            ["nativeTransfers"] = shell.Transfers is not null, ["nativeStartupDiagnostics"] = app.Crashes is not null, ["nativeSaveDialogs"] = true, ["nativeFilesystemDrop"] = false,
            ["sharedRendererParity"] = true, ["requestProfileBinding"] = true, ["strictPayloadSchemas"] = true,
        };
    }

    /// <summary>
    /// Shows a project's plugin folder in Explorer. The page names the project, not a path,
    /// and the folder is only highlighted, never opened or run.
    /// </summary>
    async Task<JsonNode?> RevealUnrealPluginAsync(NativeRequest r)
    {
        if (shell.Engine is not { } engine) throw new BridgeException("WORKSTATION_UNAVAILABLE", "The Git engine isn't running.");
        var repository = r.Get("repositoryId", 200) ?? throw new BridgeException("INVALID_REQUEST", "Name the repository.");
        var project = r.Get("project", 400) ?? throw new BridgeException("INVALID_REQUEST", "Name the project.");
        var listed = await engine.CapabilityAsync("unreal.projects", new JsonObject { ["repositoryId"] = repository });
        var folder = (listed?["projects"] as JsonArray ?? new JsonArray()).OfType<JsonObject>()
            .FirstOrDefault(p => p["project"]?.GetValue<string>() == project)?["pluginFolder"]?.GetValue<string>()
            ?? throw new BridgeException("UNREAL_PROJECT_NOT_FOUND", "That Unreal project isn't in your repositories.");
        await engine.CapabilityAsync("git.local.open", new JsonObject { ["repositoryId"] = repository, ["relativePath"] = folder, ["reveal"] = true });
        return Ok();
    }

    /// <summary>This copy of Cluster, for Library → Downloads.</summary>
    JsonObject AppStatus()
    {
        var version = typeof(NativeBridge).Assembly.GetName().Version;
        var folder = AppContext.BaseDirectory.TrimEnd('\\', '/');
        var local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        var installed = local.Length > 0 && string.Equals(folder, Path.Combine(local, "Programs", "Cluster"), StringComparison.OrdinalIgnoreCase);
        var updates = app.Updates;
        return new JsonObject
        {
            ["version"] = version?.ToString(3),
            ["kind"] = version is null || version.Major == 0 ? "development" : installed ? "installed" : "portable",
            // Shown, not used: the user's own folder name stays out of the page.
            ["location"] = installed ? @"%LOCALAPPDATA%\Programs\Cluster" : Path.GetFileName(folder),
            ["updates"] = updates.Enabled, ["checking"] = updates.Checking,
            ["checkedAt"] = updates.CheckedAt?.ToString("O"), ["error"] = updates.Error,
            ["update"] = updates.Offer is { } offer ? new JsonObject { ["version"] = offer.Version } : null,
        };
    }

    /// <summary>This PC's own settings, for Settings → Desktop.</summary>
    JsonObject Settings() => new()
    {
        ["startWithWindows"] = OsIntegration.CanStartWithWindows ? OsIntegration.StartsWithWindows : null, ["quitOnClose"] = app.Store.QuitOnClose,
        ["notifications"] = OsIntegration.NotificationsSupported ? app.Store.NotificationsOn : null, ["shortcuts"] = Shortcuts(),
    };

    TransferQueue Queue() => shell.Transfers ?? throw new BridgeException("TRANSFER_SESSION_REQUIRED", "Sign in before transferring files.");
    CrashReports Crashes() => app.Crashes ?? throw new BridgeException("NOT_AVAILABLE", "Crash reports are off in this build.");
    JsonObject QueueStatus() => new() { ["writable"] = shell.Transfers is not null, ["blockedReason"] = shell.Transfers is null ? "unavailable" : "" };
    static JsonObject Ok() => new() { ["ok"] = true };
    static JsonObject Accepted(string transferId) => new() { ["accepted"] = true, ["transferId"] = transferId };
    static string TransferId(NativeRequest r) => r.Get("transferId", 64) ?? throw new BridgeException("TRANSFER_NOT_FOUND", "Which transfer?");

    /// <summary>A picked file uploaded as a project file, checked the way the server will check it.</summary>
    string UploadProjectFile(NativeRequest r)
    {
        var file = _handles.Resolve(r.Get("handle"), directory: false);
        var projectId = r.Get("projectId", 80);
        if (projectId is null || !SafeId.IsMatch(projectId)) throw new BridgeException("TRANSFER_PROJECT_INVALID", "Choose a project.");
        var title = r.Get("title", 180);
        var originalName = r.Get("originalName", 180);
        if (title is null || originalName is null) throw new BridgeException("TRANSFER_METADATA_INVALID", "A file needs a title and a name.");
        var role = r.Get("assetRole", 32) ?? "source";
        var status = r.Get("status", 32) ?? "active";
        if (!AssetRoles.Contains(role) || !AssetStatuses.Contains(status)) throw new BridgeException("TRANSFER_METADATA_INVALID", "That role or status isn't one Cluster knows.");
        var tags = new JsonArray();
        if (r.Payload["tags"] is { } tagNode)
        {
            if (tagNode is not JsonArray list || list.Count > 40) throw new BridgeException("TRANSFER_METADATA_INVALID", "Too many tags.");
            foreach (var tag in list)
            {
                if (tag is not JsonValue v || !v.TryGetValue<string>(out var text) || text.Trim().Length is 0 or > 60) throw new BridgeException("TRANSFER_METADATA_INVALID", "A tag is empty or too long.");
                tags.Add(text.Trim());
            }
        }
        var body = new JsonObject
        {
            ["title"] = title, ["originalName"] = originalName, ["sizeBytes"] = new FileInfo(file.Path).Length,
            ["mimeType"] = r.Get("mimeType", 128) ?? "application/octet-stream", ["category"] = r.Get("category", 80) ?? "shared",
            ["assetRole"] = role, ["status"] = status, ["tags"] = tags,
        };
        foreach (var field in new[] { "versionGroupId", "versionLabel", "derivedFromId", "proxyOfId", "exportOfId" })
            if (r.Get(field, 100) is { } value) body[field] = value;
        if (r.Payload["versionNumber"] is JsonValue number && number.TryGetValue<double>(out var version) && version is >= 1 and <= 100_000 && version == Math.Floor(version))
            body["versionNumber"] = (int)version;

        JsonObject? evidence = null;
        var kind = r.Get("evidenceForKind", 40);
        var target = r.Get("evidenceForId", 200);
        var relationship = r.Get("evidenceRelationship", 40);
        if (kind is not null || target is not null || relationship is not null)
        {
            if (kind is null || !EvidenceKinds.Contains(kind) || target is null || !SafeId.IsMatch(target) || relationship is null || !EvidenceRelationships.Contains(relationship))
                throw new BridgeException("TRANSFER_EVIDENCE_INTENT_INVALID", "That related work isn't valid.");
            evidence = new JsonObject { ["targetKind"] = kind, ["targetId"] = target, ["relationship"] = relationship };
        }
        return Queue().Upload(file.Path, projectId, body, evidence);
    }

    JsonObject Notify(NativeRequest r)
    {
        var title = r.Get("title", 120) ?? throw new BridgeException("INVALID_PAYLOAD", "A notification needs a title.");
        var route = r.Get("route", 512);
        if (route is not null && !DeepLink.SafeRoute(route)) throw new BridgeException("INVALID_ROUTE", "The notification's screen isn't valid.");
        var priority = r.Get("priority", 16)?.ToLowerInvariant() is ("critical" or "high" or "medium") and var p ? p : "normal";
        var subject = r.Get("subject", 128);
        var (shown, reason) = app.Notify(title, r.Get("body", 320), route, r.Get("tag", 128), priority, Buttons(r), (action, text) => { if (subject is not null) host.NotificationPressed(subject, action, text); });
        var result = new JsonObject { ["shown"] = shown };
        if (reason is not null) result[reason] = true;
        return result;
    }

    /// <summary>Up to four buttons, as Windows allows five; anything malformed is left off.</summary>
    static List<NotificationButton> Buttons(NativeRequest r) => r.Payload["actions"] is not JsonArray actions ? [] :
    [.. actions.OfType<JsonObject>().Take(4)
        .Select(action => new NotificationButton(Text(action, "id", 40), Text(action, "label", 60), Text(action, "placeholder", 80) is { Length: > 0 } hint ? hint : null))
        .Where(button => SafeId.IsMatch(button.Id) && button.Label.Length > 0)];

    static string Text(JsonObject from, string name, int max) =>
        from[name] is JsonValue value && value.TryGetValue<string>(out var text) ? text.Trim() is var trimmed && trimmed.Length > max ? trimmed[..max] : text.Trim() : "";

    JsonObject Shortcuts()
    {
        var bindings = IGlobalShortcuts.Bindings;
        return new JsonObject
        {
            ["enabled"] = app.ShortcutsOn, ["registered"] = app.Shortcuts?.Registered ?? false, ["supported"] = app.Shortcuts is not null,
            ["provider"] = OperatingSystem.IsWindows() ? "windows" : "none", ["error"] = app.Shortcuts?.Error,
            ["showCluster"] = bindings[0].Keys, ["commandPalette"] = bindings[1].Keys, ["quickCreate"] = bindings[2].Keys,
        };
    }

    async Task<JsonNode?> EngineAsync(NativeRequest r)
    {
        if (shell.Engine is not { } engine) throw new BridgeException("WORKSTATION_UNAVAILABLE", "The Git engine isn't running.");
        var payload = r.Payload;
        if (r.Capability == "workspace.local.create")
        {
            payload = (JsonObject)payload.DeepClone();
            payload.Remove("handle");
            payload["rootPath"] = _handles.Resolve(r.Get("handle"), directory: true).Path;
            var projects = new JsonArray();
            foreach (var id in (r.Payload["projectIds"] as JsonArray ?? new JsonArray()).OfType<JsonValue>().Select(v => v.TryGetValue<string>(out var s) ? s.Trim() : null).Where(s => !string.IsNullOrEmpty(s)))
                projects.Add(new JsonObject { ["profileId"] = shell.ProfileId, ["projectId"] = id });
            payload.Remove("projectIds");
            payload["projectRefs"] = projects;
        }
        return await engine.CapabilityAsync(r.Capability, payload);
    }

    async Task<JsonNode?> PickFilesAsync(NativeRequest r)
    {
        var storage = Storage();
        var options = new FilePickerOpenOptions { Title = r.Get("title", 120) ?? "Choose files", AllowMultiple = r.Flag("multiple") ?? false, FileTypeFilter = Filters(r) };
        var files = await storage.OpenFilePickerAsync(options);
        return new JsonArray(files.Select(f => f.TryGetLocalPath()).OfType<string>().Select(path => (JsonNode?)_handles.Issue(path, directory: false)).ToArray());
    }

    async Task<JsonNode?> PickFolderAsync(NativeRequest r)
    {
        var folders = await Storage().OpenFolderPickerAsync(new FolderPickerOpenOptions { Title = r.Get("title", 120) ?? "Choose a folder", AllowMultiple = false });
        return folders.FirstOrDefault()?.TryGetLocalPath() is { } path ? _handles.Issue(path, directory: true) : null;
    }

    async Task<JsonNode?> PickSaveAsync(NativeRequest r)
    {
        var file = await Storage().SaveFilePickerAsync(new FilePickerSaveOptions { Title = r.Get("title", 120) ?? "Save", SuggestedFileName = r.Get("suggestedName", 200), FileTypeChoices = Filters(r) });
        return file?.TryGetLocalPath() is { } path ? _handles.Issue(path, directory: false, writable: true) : null;
    }

    IStorageProvider Storage() => host.Window?.StorageProvider ?? throw new BridgeException("DIALOG_UNAVAILABLE", "The window isn't ready.");

    static List<FilePickerFileType>? Filters(NativeRequest r)
    {
        var types = new List<FilePickerFileType>();
        foreach (var filter in (r.Payload["filters"] as JsonArray ?? new JsonArray()).OfType<JsonObject>().Take(16))
        {
            var name = filter["name"] is JsonValue n && n.TryGetValue<string>(out var s) ? s : "Files";
            var patterns = (filter["extensions"] as JsonArray ?? new JsonArray()).OfType<JsonValue>()
                .Select(e => e.TryGetValue<string>(out var x) ? x.Trim().TrimStart('.') : "")
                .Where(x => x.Length is > 0 and <= 16 && x.All(char.IsAsciiLetterOrDigit)).Select(x => "*." + x).ToList();
            if (patterns.Count > 0) types.Add(new FilePickerFileType(name) { Patterns = patterns });
        }
        return types.Count > 0 ? types : null;
    }

    static void Launch(string path, bool reveal)
    {
        if (!File.Exists(path) && !Directory.Exists(path)) throw new BridgeException("FILE_MISSING", "That file isn't there anymore.");
        var start = reveal && OperatingSystem.IsWindows()
            ? new System.Diagnostics.ProcessStartInfo("explorer.exe", $"/select,\"{path}\"") { UseShellExecute = true }
            : new System.Diagnostics.ProcessStartInfo(reveal ? Path.GetDirectoryName(path) ?? path : path) { UseShellExecute = true };
        System.Diagnostics.Process.Start(start);
    }
}
