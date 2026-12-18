#if WINDOWS
using System.Collections.Concurrent;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using Cluster.Desktop.Core;
using Cluster.Desktop.Core.Library;
using Microsoft.Win32.SafeHandles;
using Vanara.PInvoke;
using Windows.Security.Cryptography;
using Windows.Storage;
using Windows.Storage.Provider;
using static Vanara.PInvoke.CldApi;
using ComFileTime = System.Runtime.InteropServices.ComTypes.FILETIME;

namespace Cluster.Desktop.Platform.Windows;

/// <summary>
/// The Library in Explorer, the way OneDrive works: every file and folder is shown
/// straight away, a file downloads when something opens it, and saving or adding a file
/// uploads it. Built on Windows' cloud files API.
/// </summary>
public sealed class CloudLibrary : ILibraryDrive
{
    const int Chunk = 1 << 20; // a multiple of 4 KB, as TRANSFER_DATA requires
    readonly LibraryApi _api;
    readonly string _root;
    readonly string _statePath;
    readonly string _who;
    readonly MirrorState _state;
    readonly Lock _gate = new();
    Task _running = Task.CompletedTask;
    bool _busy, _again;
    readonly ConcurrentDictionary<string, LibraryEntry> _remote = new();
    readonly ConcurrentDictionary<CF_TRANSFER_KEY, CancellationTokenSource> _fetches = new();
    /// <summary>Paths this app is renaming or deleting itself, so the notifications aren't sent back to the server.</summary>
    readonly ConcurrentDictionary<string, byte> _own = new(StringComparer.OrdinalIgnoreCase);
    CF_CALLBACK_REGISTRATION[]? _callbacks;
    CF_CONNECTION_KEY _connection;
    bool _connected;
    bool _readOnly;
    FileSystemWatcher? _watcher;
    Timer? _poll;
    CancellationTokenSource? _debounce;

    public CloudLibrary(LibraryApi api, string root, string statePath, string who)
    {
        _api = api;
        _root = Path.GetFullPath(root).TrimEnd('\\');
        _statePath = statePath;
        _who = who;
        _state = MirrorState.Load(statePath);
    }

    public string Root => _root;
    public event Action<string>? Status;

    public static bool Supported => OperatingSystem.IsWindowsVersionAtLeast(10, 0, 19041) && StorageProviderSyncRootManager.IsSupported();

    public async Task StartAsync()
    {
        Directory.CreateDirectory(_root);
        await RegisterAsync();
        _callbacks =
        [
            new() { Type = CF_CALLBACK_TYPE.CF_CALLBACK_TYPE_FETCH_DATA, Callback = OnFetchData },
            new() { Type = CF_CALLBACK_TYPE.CF_CALLBACK_TYPE_CANCEL_FETCH_DATA, Callback = OnCancelFetch },
            new() { Type = CF_CALLBACK_TYPE.CF_CALLBACK_TYPE_NOTIFY_DELETE, Callback = OnDelete },
            new() { Type = CF_CALLBACK_TYPE.CF_CALLBACK_TYPE_NOTIFY_RENAME, Callback = OnRename },
            CF_CALLBACK_REGISTRATION.CF_CALLBACK_REGISTRATION_END,
        ];
        CfConnectSyncRoot(_root, _callbacks, IntPtr.Zero, CF_CONNECT_FLAGS.CF_CONNECT_FLAG_REQUIRE_FULL_FILE_PATH, out _connection).ThrowIfFailed();
        _connected = true;
        await SyncAsync();
        _watcher = new FileSystemWatcher(_root) { IncludeSubdirectories = true, NotifyFilter = NotifyFilters.FileName | NotifyFilters.DirectoryName | NotifyFilters.LastWrite | NotifyFilters.Size };
        _watcher.Created += (_, _) => Soon();
        _watcher.Changed += (_, _) => Soon();
        _watcher.Renamed += (_, _) => Soon();
        _watcher.EnableRaisingEvents = true;
        _poll = new Timer(_ => _ = SyncAsync(), null, TimeSpan.FromMinutes(1), TimeSpan.FromMinutes(1));
    }

    string SyncRootId => $"Cluster!{WindowsIdentity.GetCurrent().User?.Value ?? "user"}!{_api.Server.BaseUrl.Host}";

    /// <summary>Shows the folder in Explorer's sidebar with Cluster's name and icon.</summary>
    async Task RegisterAsync()
    {
        var info = new StorageProviderSyncRootInfo
        {
            Id = SyncRootId,
            Path = await StorageFolder.GetFolderFromPathAsync(_root),
            DisplayNameResource = "Cluster Library",
            IconResource = $"{Environment.ProcessPath},0",
            HydrationPolicy = StorageProviderHydrationPolicy.Full,
            HydrationPolicyModifier = StorageProviderHydrationPolicyModifier.None,
            PopulationPolicy = StorageProviderPopulationPolicy.AlwaysFull,
            InSyncPolicy = StorageProviderInSyncPolicy.Default,
            HardlinkPolicy = StorageProviderHardlinkPolicy.None,
            ShowSiblingsAsGroup = false,
            AllowPinning = true,
            Version = "1",
            Context = CryptographicBuffer.ConvertStringToBinary(_api.Server.BaseUrl.ToString(), BinaryStringEncoding.Utf8),
        };
        StorageProviderSyncRootManager.Register(info);
    }

    /// <summary>
    /// Brings this computer in line with the server, then sends up local changes. Asked
    /// while a sync is running, it runs once more after that one, and finishes with it.
    /// </summary>
    public Task SyncAsync()
    {
        lock (_gate)
        {
            if (_busy) { _again = true; return _running; }
            _busy = true;
            return _running = RunAsync();
        }
    }

    async Task RunAsync()
    {
        while (true)
        {
            await SyncOnceAsync();
            lock (_gate)
            {
                if (!_again) { _busy = false; return; }
                _again = false;
            }
        }
    }

    async Task SyncOnceAsync()
    {
        try
        {
            Status?.Invoke("Syncing");
            var manifest = await _api.ManifestAsync();
            _readOnly = manifest.ReadOnly;
            _remote.Clear();
            foreach (var entry in manifest.Entries) _remote[entry.Id] = entry;
            foreach (var change in LibraryMirror.Plan(_state.Items, manifest.Entries)) Apply(change);
            _state.Save(_statePath);
            if (!_readOnly) await SendLocalChangesAsync();
            _state.Save(_statePath);
            Status?.Invoke("Up to date");
        }
        catch (Exception e) when (e is ApiException or IOException or UnauthorizedAccessException) { Status?.Invoke(e.Message); }
    }

    void Soon()
    {
        _debounce?.Cancel();
        var debounce = _debounce = new CancellationTokenSource();
        _ = Task.Delay(TimeSpan.FromSeconds(2), debounce.Token).ContinueWith(t => { if (!t.IsCanceled) _ = SyncAsync(); }, TaskScheduler.Default);
    }

    string Full(string relative) => Path.Combine(_root, relative.Replace('/', '\\'));
    string Relative(string full) => Path.GetRelativePath(_root, full).Replace('\\', '/');

    // Server → this computer.

    void Apply(MirrorChange change)
    {
        switch (change)
        {
            case AddLocal add:
                var target = Full(add.Entry.RelativePath);
                if (File.Exists(target) || Directory.Exists(target))
                {
                    if (IdentityOf(target) == add.Entry.Id) { Remember(add.Entry); break; }
                    // Something of yours already has this name: keep it under another name.
                    Own(target, () => Move(target, ConflictPath(add.Entry.RelativePath)));
                }
                CreatePlaceholder(add.Entry);
                Remember(add.Entry);
                break;
            case MoveLocal move:
                var from = Full(move.From);
                if (File.Exists(from) || Directory.Exists(from)) Own(from, () => Move(from, Full(move.Entry.RelativePath)));
                // Keep the last-in-sync time: a local edit made before the move still uploads.
                _state.Items[move.Entry.Id] = _state.Items[move.Entry.Id] with { Path = move.Entry.RelativePath, Revision = move.Entry.Revision };
                break;
            case RefreshLocal refresh:
                RefreshFile(refresh.Entry);
                Remember(refresh.Entry);
                break;
            case RemoveLocal remove:
                var path = Full(remove.Item.Path);
                if (remove.Item.IsFolder ? Directory.Exists(path) && !Directory.EnumerateFileSystemEntries(path).Any() : File.Exists(path) && InSync(path))
                    Own(path, () => { if (remove.Item.IsFolder) Directory.Delete(path); else File.Delete(path); });
                // A file you changed stays: with no server copy it uploads as a new file.
                _state.Items.Remove(remove.Item.Id);
                break;
        }
    }

    /// <summary>Where your copy goes when it can't keep its name; numbered if that's taken too.</summary>
    string ConflictPath(string relative)
    {
        var path = Full(LibraryMirror.ConflictName(relative, _who));
        for (var n = 2; File.Exists(path) || Directory.Exists(path); n++)
            path = Full(LibraryMirror.ConflictName(relative, $"{_who} {n}"));
        return path;
    }

    void Remember(LibraryEntry entry) => _state.Items[entry.Id] = new MirrorItem(entry.Id, entry.RelativePath, entry.Revision, entry.IsFolder, WrittenAt(Full(entry.RelativePath)));

    static long WrittenAt(string path) => File.Exists(path) ? File.GetLastWriteTimeUtc(path).Ticks : 0;

    void CreatePlaceholder(LibraryEntry entry)
    {
        var full = Full(entry.RelativePath);
        Directory.CreateDirectory(Path.GetDirectoryName(full)!);
        var identity = Encoding.UTF8.GetBytes(entry.Id);
        var buffer = Marshal.AllocHGlobal(identity.Length);
        try
        {
            Marshal.Copy(identity, 0, buffer, identity.Length);
            var info = new CF_PLACEHOLDER_CREATE_INFO
            {
                RelativeFileName = Path.GetFileName(full),
                FsMetadata = Metadata(entry),
                FileIdentity = buffer,
                FileIdentityLength = (uint)identity.Length,
                Flags = CF_PLACEHOLDER_CREATE_FLAGS.CF_PLACEHOLDER_CREATE_FLAG_MARK_IN_SYNC
                    | (entry.IsFolder ? CF_PLACEHOLDER_CREATE_FLAGS.CF_PLACEHOLDER_CREATE_FLAG_DISABLE_ON_DEMAND_POPULATION : 0),
            };
            CfCreatePlaceholders(Path.GetDirectoryName(full)!, [info], 1, CF_CREATE_FLAGS.CF_CREATE_FLAG_NONE, out _).ThrowIfFailed();
        }
        finally { Marshal.FreeHGlobal(buffer); }
    }

    /// <summary>New contents on the server: drop the old local copy (keeping it if you changed it).</summary>
    void RefreshFile(LibraryEntry entry)
    {
        var full = Full(entry.RelativePath);
        if (!File.Exists(full)) { CreatePlaceholder(entry); return; }
        if (!InSync(full))
        {
            Own(full, () => Move(full, ConflictPath(entry.RelativePath)));
            CreatePlaceholder(entry);
            return;
        }
        var pinned = Pinned(full);
        using (var handle = Open(full, write: true))
        {
            // A pinned file can't be emptied, so it's unpinned for the update and pinned again after.
            if (pinned) CfSetPinState(new HFILE(handle.DangerousGetHandle()), CF_PIN_STATE.CF_PIN_STATE_UNSPECIFIED, CF_SET_PIN_FLAGS.CF_SET_PIN_FLAG_NONE, IntPtr.Zero).ThrowIfFailed();
            long usn = 0;
            CfUpdatePlaceholder(new HFILE(handle.DangerousGetHandle()), Metadata(entry), IntPtr.Zero, 0, null, 0,
                CF_UPDATE_FLAGS.CF_UPDATE_FLAG_MARK_IN_SYNC | CF_UPDATE_FLAGS.CF_UPDATE_FLAG_DEHYDRATE, ref usn, default).ThrowIfFailed();
        }
        // Files kept on this device come straight back down.
        if (pinned) _ = Task.Run(() =>
        {
            using var handle = Open(full, write: true);
            CfSetPinState(new HFILE(handle.DangerousGetHandle()), CF_PIN_STATE.CF_PIN_STATE_PINNED, CF_SET_PIN_FLAGS.CF_SET_PIN_FLAG_NONE, IntPtr.Zero);
            CfHydratePlaceholder(new HFILE(handle.DangerousGetHandle()));
        });
    }

    static CF_FS_METADATA Metadata(LibraryEntry entry)
    {
        var time = FileTime(entry.Modified);
        return new CF_FS_METADATA
        {
            FileSize = entry.IsFolder ? 0 : entry.SizeBytes,
            BasicInfo = new Kernel32.FILE_BASIC_INFO
            {
                FileAttributes = entry.IsFolder ? FileFlagsAndAttributes.FILE_ATTRIBUTE_DIRECTORY : FileFlagsAndAttributes.FILE_ATTRIBUTE_NORMAL,
                CreationTime = time, LastWriteTime = time, LastAccessTime = time, ChangeTime = time,
            },
        };
    }

    static ComFileTime FileTime(DateTime at)
    {
        var value = at.ToFileTimeUtc();
        return new ComFileTime { dwLowDateTime = unchecked((int)(value & 0xFFFFFFFF)), dwHighDateTime = (int)(value >> 32) };
    }

    // This computer → server.

    async Task SendLocalChangesAsync()
    {
        foreach (var path in Directory.EnumerateFileSystemEntries(_root, "*", new EnumerationOptions { RecurseSubdirectories = true, AttributesToSkip = System.IO.FileAttributes.Hidden | System.IO.FileAttributes.System }).OrderBy(p => p.Length))
        {
            var name = Path.GetFileName(path);
            if (LibraryMirror.IsScratch(name)) continue;
            var relative = Relative(path);
            var parentId = ParentId(relative);
            // Saving over a file (truncate-and-write, or write-then-replace) can leave a plain
            // file where the placeholder was: it's still that Library item, matched by path.
            var identity = IdentityOf(path);
            var known = identity ?? (_state.At(relative) is { } byPath && byPath.IsFolder == Directory.Exists(path) ? byPath.Id : null);
            var replaced = identity is null && known is not null;
            try
            {
                if (identity is not null && _state.Items.TryGetValue(identity, out var seen) && !string.Equals(seen.Path, relative, StringComparison.Ordinal))
                    await CatchUpMoveAsync(path, relative, seen);
                if (identity is not null && !InSync(path) && Unchanged(path, _state.Items.GetValueOrDefault(identity)))
                {
                    MarkInSync(path);
                    continue;
                }
                if (Directory.Exists(path))
                {
                    if (replaced) Convert(path, known!);
                    if (known is not null) continue;
                    var folder = await _api.CreateFolderAsync(parentId, name);
                    Convert(path, folder.Id);
                    _state.Items[folder.Id] = new MirrorItem(folder.Id, relative, folder.Revision, true);
                }
                else if (known is null)
                {
                    if (!Settled(path)) continue;
                    var saved = await _api.SaveFileAsync(path, null, parentId, null);
                    Convert(path, saved.Id);
                    _state.Items[saved.Id] = new MirrorItem(saved.Id, relative, saved.Revision, false, WrittenAt(path));
                }
                else if ((replaced || !InSync(path)) && _state.Items.TryGetValue(known, out var item) && Settled(path))
                {
                    var saved = await _api.SaveFileAsync(path, known, null, item.Revision);
                    if (replaced) Convert(path, known); else MarkInSync(path);
                    _state.Items[known] = item with { Revision = saved.Revision, Written = WrittenAt(path) };
                }
            }
            catch (IOException e)
            {
                Status?.Invoke($"{name}: {e.Message}");
            }
            catch (ApiException e) when (e.Status == 409 && known is not null && _remote.TryGetValue(known, out var current))
            {
                // Someone else saved first: your version is kept as a copy, theirs comes down.
                RefreshFile(current);
                _state.Items[known] = new MirrorItem(known, relative, current.Revision, false, WrittenAt(path));
            }
        }
    }

    /// <summary>
    /// Renamed or moved without a notice from Windows (while Cluster wasn't running, or by
    /// Cluster itself): send the move, and carry the folder's contents along in the state.
    /// </summary>
    async Task CatchUpMoveAsync(string path, string relative, MirrorItem seen)
    {
        var revision = seen.Revision;
        if (!string.Equals(Parent(seen.Path), Parent(relative), StringComparison.OrdinalIgnoreCase))
            revision = (await _api.MoveAsync(seen.Id, ParentId(relative), revision)).Revision;
        if (!string.Equals(Path.GetFileName(seen.Path), Path.GetFileName(relative), StringComparison.Ordinal))
            revision = (await _api.RenameAsync(seen.Id, Path.GetFileName(relative), revision)).Revision;
        _state.Items[seen.Id] = seen with { Path = relative, Revision = revision };
        if (seen.IsFolder)
            foreach (var child in _state.Items.Values.Where(i => i.Path.StartsWith(seen.Path + "/", StringComparison.Ordinal)).ToList())
                _state.Items[child.Id] = child with { Path = relative + child.Path[seen.Path.Length..] };
    }

    /// <summary>
    /// Windows flags a renamed or moved file as changed. Its contents only changed if it was
    /// downloaded and written to since it was last in sync.
    /// </summary>
    static bool Unchanged(string path, MirrorItem? item) =>
        Directory.Exists(path) || Dehydrated(path) || (item is { Written: > 0 } && WrittenAt(path) == item.Written);

    static string Parent(string relative) => relative.LastIndexOf('/') is var slash and >= 0 ? relative[..slash] : "";

    static bool Dehydrated(string path)
    {
        const System.IO.FileAttributes recallOnDataAccess = (System.IO.FileAttributes)0x400000;
        return (File.GetAttributes(path) & (System.IO.FileAttributes.Offline | recallOnDataAccess)) != 0;
    }

    string? ParentId(string relative)
    {
        var slash = relative.LastIndexOf('/');
        return slash < 0 ? null : _state.At(relative[..slash])?.Id;
    }

    /// <summary>A file that's still being written can't be opened exclusively; it waits for the next pass.</summary>
    static bool Settled(string path)
    {
        try { using var _ = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read); return true; }
        catch (IOException) { return false; }
    }

    void Convert(string path, string id)
    {
        var identity = Encoding.UTF8.GetBytes(id);
        var buffer = Marshal.AllocHGlobal(identity.Length);
        try
        {
            Marshal.Copy(identity, 0, buffer, identity.Length);
            using var handle = Open(path, write: true);
            CfConvertToPlaceholder(new HFILE(handle.DangerousGetHandle()), buffer, (uint)identity.Length, CF_CONVERT_FLAGS.CF_CONVERT_FLAG_MARK_IN_SYNC, out _, IntPtr.Zero).ThrowIfFailed();
        }
        finally { Marshal.FreeHGlobal(buffer); }
    }

    void MarkInSync(string path)
    {
        using var handle = Open(path, write: true);
        CfSetInSyncState(new HFILE(handle.DangerousGetHandle()), CF_IN_SYNC_STATE.CF_IN_SYNC_STATE_IN_SYNC, CF_SET_IN_SYNC_FLAGS.CF_SET_IN_SYNC_FLAG_NONE, IntPtr.Zero).ThrowIfFailed();
    }

    // Placeholder state.

    /// <summary>Pin state, sync state and the item id stored on a placeholder; null for ordinary files.</summary>
    /// <remarks>Read by hand: CF_PLACEHOLDER_BASIC_INFO ends in a variable-length identity.</remarks>
    internal static (CF_PIN_STATE Pin, CF_IN_SYNC_STATE Sync, string? Id)? Info(string path)
    {
        const int identityOffset = 28; // PinState, InSyncState, FileId, SyncRootFileId, FileIdentityLength
        var buffer = Marshal.AllocHGlobal(identityOffset + 4096);
        try
        {
            using var handle = Open(path, write: false);
            if (CfGetPlaceholderInfo(new HFILE(handle.DangerousGetHandle()), CF_PLACEHOLDER_INFO_CLASS.CF_PLACEHOLDER_INFO_BASIC, buffer, identityOffset + 4096, out _).Failed) return null;
            var length = Math.Min(Marshal.ReadInt32(buffer, 24), 4096);
            var bytes = new byte[length];
            Marshal.Copy(buffer + identityOffset, bytes, 0, length);
            return ((CF_PIN_STATE)Marshal.ReadInt32(buffer, 0), (CF_IN_SYNC_STATE)Marshal.ReadInt32(buffer, 4), length > 0 ? Encoding.UTF8.GetString(bytes) : null);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or Win32Exception) { return null; }
        finally { Marshal.FreeHGlobal(buffer); }
    }

    static string? IdentityOf(string path) => Info(path)?.Id;
    static bool InSync(string path) => Info(path)?.Sync == CF_IN_SYNC_STATE.CF_IN_SYNC_STATE_IN_SYNC;
    static bool Pinned(string path) => Info(path)?.Pin == CF_PIN_STATE.CF_PIN_STATE_PINNED;

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern SafeFileHandle CreateFileW(string name, uint access, FileShare share, IntPtr security, FileMode mode, uint flags, IntPtr template);

    /// <summary>A handle that doesn't download the file; directories need backup semantics.</summary>
    static SafeFileHandle Open(string path, bool write)
    {
        const uint readAttributes = 0x80, writeAttributes = 0x100, genericWrite = 0x40000000, backupSemantics = 0x02000000;
        var handle = CreateFileW(path, readAttributes | (write ? writeAttributes | genericWrite : 0), FileShare.ReadWrite | FileShare.Delete, IntPtr.Zero, FileMode.Open, backupSemantics, IntPtr.Zero);
        if (handle.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
        return handle;
    }

    void Own(string path, Action action)
    {
        _own[path] = 0;
        try { action(); } finally { _ = Task.Delay(TimeSpan.FromSeconds(5)).ContinueWith(_ => _own.TryRemove(path, out byte _), TaskScheduler.Default); }
    }

    static void Move(string from, string to)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(to)!);
        if (Directory.Exists(from)) Directory.Move(from, to); else File.Move(from, to);
    }

    // Callbacks from Windows. They return at once; the work runs on the thread pool and
    // answers through CfExecute with the keys copied out of the callback.

    void OnFetchData(in CF_CALLBACK_INFO info, in CF_CALLBACK_PARAMETERS parameters)
    {
        var request = Request.From(info);
        var fetch = parameters.FetchData;
        var id = Identity(info);
        var cancel = new CancellationTokenSource(TimeSpan.FromMinutes(30));
        _fetches[request.TransferKey] = cancel;
        _ = Task.Run(async () =>
        {
            var offset = fetch.RequiredFileOffset;
            try
            {
                if (id is null || !_remote.TryGetValue(id, out var entry)) throw new ApiException(0, "LIBRARY_ITEM_GONE", "This file is no longer in the Library.");
                await using var stream = await _api.OpenAsync(entry, offset, cancel.Token);
                var buffer = GC.AllocateUninitializedArray<byte>(Chunk, pinned: true);
                while (true)
                {
                    var read = await stream.ReadAtLeastAsync(buffer, Chunk, throwOnEndOfStream: false, cancel.Token);
                    if (read == 0) break;
                    Transfer(request, buffer, offset, read, NTStatus.STATUS_SUCCESS);
                    offset += read;
                    if (read < Chunk) break;
                }
            }
            catch (Exception e) when (e is ApiException or IOException or OperationCanceledException or HttpRequestException)
            {
                Transfer(request, null, offset, Math.Max(fetch.RequiredLength - (offset - fetch.RequiredFileOffset), 4096), NTStatus.STATUS_UNSUCCESSFUL);
                Status?.Invoke(e is ApiException api ? api.Message : "A file couldn't be downloaded.");
            }
            finally
            {
                _fetches.TryRemove(request.TransferKey, out _);
                cancel.Dispose();
            }
        });
    }

    void OnCancelFetch(in CF_CALLBACK_INFO info, in CF_CALLBACK_PARAMETERS parameters)
    {
        if (_fetches.TryGetValue(Request.From(info).TransferKey, out var cancel)) cancel.Cancel();
    }

    /// <summary>Deleting a file in Explorer moves it to the Library's Trash; folders are deleted in Cluster.</summary>
    void OnDelete(in CF_CALLBACK_INFO info, in CF_CALLBACK_PARAMETERS parameters)
    {
        var request = Request.From(info);
        var path = FromVolumePath(info.NormalizedPath);
        var isFolder = parameters.Delete.Flags.HasFlag(CF_CALLBACK_DELETE_FLAGS.CF_CALLBACK_DELETE_FLAG_IS_DIRECTORY);
        var id = Identity(info);
        _ = Task.Run(async () =>
        {
            var status = NTStatus.STATUS_SUCCESS;
            if (!_own.ContainsKey(path) && id is not null)
            {
                if (isFolder || _readOnly) status = NTStatus.STATUS_ACCESS_DENIED;
                else
                {
                    try
                    {
                        await _api.TrashAsync(id, _state.Items.TryGetValue(id, out var item) ? item.Revision : 0);
                        _state.Items.Remove(id);
                    }
                    catch (Exception e) { status = NTStatus.STATUS_ACCESS_DENIED; Status?.Invoke(e.Message); }
                }
            }
            var operation = Operation(request, CF_OPERATION_TYPE.CF_OPERATION_TYPE_ACK_DELETE);
            var ack = CF_OPERATION_PARAMETERS.Create(new CF_OPERATION_PARAMETERS.ACKDELETE { CompletionStatus = status });
            Acknowledge(CfExecute(operation, ref ack), "delete");
        });
    }

    void Acknowledge(HRESULT result, string what)
    {
        if (result.Failed) Status?.Invoke($"Windows refused the {what} reply ({result})");
    }

    /// <summary>Renaming or moving in Explorer renames or moves it in the Library. Moving it out of the Library isn't allowed.</summary>
    void OnRename(in CF_CALLBACK_INFO info, in CF_CALLBACK_PARAMETERS parameters)
    {
        var request = Request.From(info);
        var from = FromVolumePath(info.NormalizedPath);
        var rename = parameters.Rename;
        var to = FromVolumePath(rename.TargetPath);
        var inside = rename.Flags.HasFlag(CF_CALLBACK_RENAME_FLAGS.CF_CALLBACK_RENAME_FLAG_TARGET_IN_SCOPE);
        var id = Identity(info);
        _ = Task.Run(async () =>
        {
            var status = NTStatus.STATUS_SUCCESS;
            if (!_own.ContainsKey(from) && id is not null)
            {
                if (!inside || _readOnly) status = NTStatus.STATUS_ACCESS_DENIED;
                else
                {
                    try
                    {
                        var relative = Relative(to);
                        var revision = _state.Items.TryGetValue(id, out var item) ? item.Revision : 0;
                        if (!string.Equals(Path.GetDirectoryName(from), Path.GetDirectoryName(to), StringComparison.OrdinalIgnoreCase))
                            revision = (await _api.MoveAsync(id, ParentId(relative), revision)).Revision;
                        if (!string.Equals(Path.GetFileName(from), Path.GetFileName(to), StringComparison.Ordinal))
                            revision = (await _api.RenameAsync(id, Path.GetFileName(to), revision)).Revision;
                        if (item is not null) _state.Items[id] = item with { Path = relative, Revision = revision };
                    }
                    catch (Exception e) { status = NTStatus.STATUS_ACCESS_DENIED; Status?.Invoke(e.Message); }
                }
            }
            var operation = Operation(request, CF_OPERATION_TYPE.CF_OPERATION_TYPE_ACK_RENAME);
            var ack = CF_OPERATION_PARAMETERS.Create(new CF_OPERATION_PARAMETERS.ACKRENAME { CompletionStatus = status });
            Acknowledge(CfExecute(operation, ref ack), "rename");
        });
    }

    string FromVolumePath(string? volumePath)
    {
        var withoutDrive = _root[Path.GetPathRoot(_root)!.TrimEnd('\\').Length..];
        var path = volumePath ?? "";
        return path.StartsWith(withoutDrive, StringComparison.OrdinalIgnoreCase) ? _root + path[withoutDrive.Length..] : path;
    }

    static string? Identity(in CF_CALLBACK_INFO info)
    {
        if (info.FileIdentity == IntPtr.Zero || info.FileIdentityLength == 0) return null;
        var bytes = new byte[info.FileIdentityLength];
        Marshal.Copy(info.FileIdentity, bytes, 0, bytes.Length);
        return Encoding.UTF8.GetString(bytes);
    }

    /// <summary>The keys a callback answers with, copied out before the callback returns.</summary>
    readonly record struct Request(CF_CONNECTION_KEY Connection, CF_TRANSFER_KEY TransferKey, CF_REQUEST_KEY Key)
    {
        public static Request From(in CF_CALLBACK_INFO info) => new(info.ConnectionKey, info.TransferKey, info.RequestKey);
    }

    static CF_OPERATION_INFO Operation(Request request, CF_OPERATION_TYPE type) => new()
    {
        StructSize = (uint)Marshal.SizeOf<CF_OPERATION_INFO>(),
        Type = type,
        ConnectionKey = request.Connection,
        TransferKey = request.TransferKey,
        RequestKey = request.Key,
    };

    static void Transfer(Request request, byte[]? buffer, long offset, long length, NTStatus status)
    {
        var handle = buffer is null ? default : GCHandle.Alloc(buffer, GCHandleType.Pinned);
        try
        {
            var operation = Operation(request, CF_OPERATION_TYPE.CF_OPERATION_TYPE_TRANSFER_DATA);
            var parameters = CF_OPERATION_PARAMETERS.Create(new CF_OPERATION_PARAMETERS.TRANSFERDATA
            {
                CompletionStatus = status,
                Buffer = buffer is null ? IntPtr.Zero : handle.AddrOfPinnedObject(),
                Offset = offset,
                Length = length,
            });
            CfExecute(operation, ref parameters);
        }
        finally { if (handle.IsAllocated) handle.Free(); }
    }

    public async Task RemoveAsync()
    {
        await DisposeAsync();
        StorageProviderSyncRootManager.Unregister(SyncRootId);
    }

    public async ValueTask DisposeAsync()
    {
        _poll?.Dispose();
        _watcher?.Dispose();
        Task running;
        lock (_gate) running = _running;
        await running;
        if (_connected) CfDisconnectSyncRoot(_connection);
        _connected = false;
    }
}
#endif
