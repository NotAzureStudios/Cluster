using System.Text.Json.Nodes;
using Avalonia.Controls;
using Avalonia.Input.Platform;
using Avalonia.Platform.Storage;
using Cluster.Desktop.Core;
using Cluster.Desktop.Core.Bridge;
using Cluster.Desktop.Features.Shell;

namespace Cluster.Desktop.Features.Web;

/// <summary>What a web screen's window gives the bridge.</summary>
public interface IWebHost
{
    TopLevel? Window { get; }
    void Back();
    void Forward();
    void Reload();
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
    ];

    static readonly string[] OwnCapabilities =
    [
        "runtime.info", "session.status", "session.clear", "notification.status", "notification.show", "clipboard.status", "clipboard.readText",
        "clipboard.writeText", "dialog.pickFiles", "dialog.pickDirectory", "dialog.saveFile", "file.open", "file.reveal", "navigation.back",
        "navigation.forward", "window.reload", "window.workspace.open", "window.serverProfiles", "window.kiosk.status", "shortcut.global.status",
        "shortcut.global.setEnabled", "workspace.recent",
    ];

    readonly FileHandles _handles = new();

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
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or InvalidOperationException) { return request.Refuse("NATIVE_FAILED", e.Message); }
    }

    async Task<JsonNode?> DispatchAsync(NativeRequest r)
    {
        if (EngineCapabilities.Contains(r.Capability)) return await EngineAsync(r);
        switch (r.Capability)
        {
            case "runtime.info": return RuntimeInfo();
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
            ["nativeTransfers"] = false, ["nativeStartupDiagnostics"] = false, ["nativeSaveDialogs"] = true, ["nativeFilesystemDrop"] = false,
            ["sharedRendererParity"] = true, ["requestProfileBinding"] = true, ["strictPayloadSchemas"] = true,
        };
    }

    JsonObject Notify(NativeRequest r)
    {
        var title = r.Get("title", 120) ?? throw new BridgeException("INVALID_PAYLOAD", "A notification needs a title.");
        var route = r.Get("route", 512);
        if (route is not null && !DeepLink.SafeRoute(route)) throw new BridgeException("INVALID_ROUTE", "The notification's screen isn't valid.");
        var priority = r.Get("priority", 16)?.ToLowerInvariant() is ("critical" or "high" or "medium") and var p ? p : "normal";
        var (shown, reason) = app.Notify(title, r.Get("body", 320), route, r.Get("tag", 128), priority);
        var result = new JsonObject { ["shown"] = shown };
        if (reason is not null) result[reason] = true;
        return result;
    }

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
