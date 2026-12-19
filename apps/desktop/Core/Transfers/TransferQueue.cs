using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace Cluster.Desktop.Core.Transfers;

/// <summary>One upload or download, as it's saved between runs.</summary>
public sealed class TransferRecord
{
    public string Id { get; set; } = "";
    /// <summary>"upload" or "download".</summary>
    public string Direction { get; set; } = "download";
    /// <summary>queued, running, paused, verifying, committing, complete, failed or cancelled.</summary>
    public string State { get; set; } = "queued";
    /// <summary>Finer than State while committing: finalizing-file, linking-evidence, evidence-link-failed.</summary>
    public string? Stage { get; set; }
    public string Title { get; set; } = "";
    public string FileName { get; set; } = "";
    public long TotalBytes { get; set; }
    public long TransferredBytes { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset UpdatedAt { get; set; }
    public DateTimeOffset? CompletedAt { get; set; }
    public string? ErrorCode { get; set; }
    public string? ErrorMessage { get; set; }
    public bool Retryable { get; set; }

    // Downloads: a server path, where it lands, and how to resume it.
    public string? Url { get; set; }
    public string? ExpectedSha256 { get; set; }
    public string? Destination { get; set; }
    public string? ETag { get; set; }

    // Uploads: the file as it was picked, its server session, and what it becomes.
    public string? Source { get; set; }
    public long SourceModifiedMs { get; set; }
    public string? UploadId { get; set; }
    /// <summary>The server has the whole file and confirmed its checksum.</summary>
    public bool UploadComplete { get; set; }
    public string? Sha256 { get; set; }
    public string? FinalizePath { get; set; }
    public JsonObject? FinalizeBody { get; set; }
    public JsonObject? EvidenceLink { get; set; }
    public JsonObject? Result { get; set; }
    public bool FileSaved { get; set; }
    public string? EvidenceStatus { get; set; }

    public bool Finished => State is "complete" or "failed" or "cancelled";
}

/// <summary>A transfer that stopped; Retryable means trying again may work.</summary>
public sealed class TransferFailure(string code, string message, bool retryable) : Exception(message)
{
    public string Code { get; } = code;
    public bool Retryable { get; } = retryable;
}

/// <summary>
/// Uploads and downloads that keep going in the background and survive a restart. One
/// runs at a time; each step is saved before the next starts, so a crash resumes where it
/// was: a download from its partial file, an upload from what the server already has.
/// </summary>
public sealed partial class TransferQueue : IAsyncDisposable
{
    public const int ChunkBytes = 4 << 20;
    const int MaxRecords = 200;

    readonly ServerClient _server;
    readonly string _journal;
    readonly string _downloads;
    readonly List<TransferRecord> _items;
    readonly SemaphoreSlim _wake = new(0);
    readonly CancellationTokenSource _stop = new();
    readonly object _gate = new();
    readonly object _saving = new();
    readonly Task _worker;
    TransferRecord? _active;
    CancellationTokenSource? _activeStop;
    DateTimeOffset _lastProgress;

    public TransferQueue(ServerClient server, string journalPath, string downloadsFolder)
    {
        _server = server;
        _journal = journalPath;
        _downloads = downloadsFolder;
        _items = Load(journalPath);
        // Whatever was running when Cluster closed picks up again.
        foreach (var item in _items.Where(i => i.State is "running" or "verifying" or "committing")) item.State = "queued";
        _worker = Task.Run(RunAsync);
        if (_items.Any(i => i.State == "queued")) _wake.Release();
    }

    /// <summary>Something changed; read Items for the new state.</summary>
    public event Action? Changed;

    public IReadOnlyList<TransferRecord> Items { get { lock (_gate) return _items.ToList(); } }

    [GeneratedRegex("^/api/[A-Za-z0-9/_.~%:-]+(\\?[A-Za-z0-9=&_.~%:-]*)?$")] private static partial Regex ApiPath();
    [GeneratedRegex("^[a-fA-F0-9]{64}$")] private static partial Regex Sha256Pattern();

    /// <summary>Queues a download of a server file into the Downloads folder.</summary>
    public string Download(string url, string fileName, string? sha256)
    {
        if (!ApiPath().IsMatch(url) || url.Contains("..", StringComparison.Ordinal))
            throw new TransferFailure("TRANSFER_DOWNLOAD_REQUEST_INVALID", "Downloads must come from this server.", false);
        if (sha256 is not null && !Sha256Pattern().IsMatch(sha256))
            throw new TransferFailure("TRANSFER_DOWNLOAD_REQUEST_INVALID", "That checksum isn't a SHA-256.", false);
        var name = SafeName(fileName);
        return Add(new TransferRecord { Direction = "download", Url = url, ExpectedSha256 = sha256?.ToLowerInvariant(), Title = name, FileName = name });
    }

    /// <summary>Queues an upload that becomes a project file, optionally linked to related work.</summary>
    public string Upload(string path, string projectId, JsonObject finalizeBody, JsonObject? evidenceLink)
    {
        var info = new FileInfo(path);
        if (!info.Exists || info.LinkTarget is not null) throw new TransferFailure("TRANSFER_LOCAL_FILE_UNAVAILABLE", "That file isn't there anymore.", false);
        return Add(new TransferRecord
        {
            Direction = "upload", Source = info.FullName, SourceModifiedMs = info.LastWriteTimeUtc.Ticks / TimeSpan.TicksPerMillisecond, TotalBytes = info.Length,
            Title = finalizeBody["title"]?.GetValue<string>() ?? info.Name, FileName = finalizeBody["originalName"]?.GetValue<string>() ?? info.Name,
            FinalizePath = $"/api/projects/{Uri.EscapeDataString(projectId)}/files", FinalizeBody = finalizeBody, EvidenceLink = evidenceLink,
            EvidenceStatus = evidenceLink is null ? null : "pending",
        });
    }

    public void Pause(string id) => Update(id, item =>
    {
        if (item.Finished || item.State == "paused") return false;
        item.State = "paused";
        if (item == _active) _activeStop?.Cancel();
        return true;
    });

    public void Resume(string id) => Update(id, item => item.State == "paused" && Requeue(item));
    public void Retry(string id) => Update(id, item => item.State is "failed" or "cancelled" && Requeue(item));
    public void RetryAll() { foreach (var item in Items.Where(i => i.State == "failed" && i.Retryable)) Retry(item.Id); }

    public void Cancel(string id) => Update(id, item =>
    {
        if (item.State is "complete" or "cancelled") return false;
        item.State = "cancelled";
        if (item == _active) _activeStop?.Cancel();
        if (item.Direction == "download" && item.Destination is { } destination) TryDelete(destination + ".part");
        return true;
    });

    public void Remove(string id)
    {
        lock (_gate)
        {
            var item = _items.FirstOrDefault(i => i.Id == id);
            if (item is null || !item.Finished) return;
            _items.Remove(item);
        }
        Save();
        Changed?.Invoke();
    }

    /// <summary>The downloaded file, once it's complete and still there.</summary>
    public string? Downloaded(string id) =>
        Items.FirstOrDefault(i => i.Id == id) is { Direction: "download", State: "complete", Destination: { } path } && File.Exists(path) ? path : null;

    /// <summary>The list the web app shows (ClusterNativeTransfer).</summary>
    public JsonArray Project()
    {
        var items = new JsonArray();
        foreach (var t in Items)
        {
            var item = new JsonObject
            {
                ["id"] = t.Id, ["direction"] = t.Direction, ["state"] = t.State, ["stage"] = t.Stage ?? t.State, ["title"] = t.Title, ["fileName"] = t.FileName,
                ["totalBytes"] = t.TotalBytes, ["transferredBytes"] = t.TransferredBytes,
                ["progress"] = t.TotalBytes > 0 ? Math.Clamp((double)t.TransferredBytes / t.TotalBytes, 0, 1) : t.State == "complete" ? 1 : 0,
                ["createdAt"] = t.CreatedAt.ToString("O"), ["updatedAt"] = t.UpdatedAt.ToString("O"), ["completedAt"] = t.CompletedAt?.ToString("O"),
                ["resumable"] = true, ["retryable"] = t.Retryable, ["fileSaved"] = t.FileSaved, ["evidenceStatus"] = t.EvidenceStatus,
                ["evidenceTargetKind"] = t.EvidenceLink?["targetKind"]?.DeepClone(),
                ["canPause"] = t.State is "queued" or "running", ["canResume"] = t.State == "paused",
                ["canRetry"] = t.State == "cancelled" || t.State == "failed" && t.Retryable, ["canOpen"] = Downloaded(t.Id) is not null,
            };
            if (t.ErrorCode is not null) item["error"] = new JsonObject { ["code"] = t.ErrorCode, ["message"] = t.ErrorMessage };
            items.Add(item);
        }
        return items;
    }

    string Add(TransferRecord record)
    {
        record.Id = "tr-" + Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(12));
        record.CreatedAt = record.UpdatedAt = DateTimeOffset.UtcNow;
        lock (_gate)
        {
            _items.Insert(0, record);
            // Keep the list bounded: the oldest finished transfers go first.
            while (_items.Count > MaxRecords && _items.LastOrDefault(i => i.Finished) is { } old) _items.Remove(old);
        }
        Save();
        Changed?.Invoke();
        _wake.Release();
        return record.Id;
    }

    static bool Requeue(TransferRecord item)
    {
        item.State = "queued";
        item.ErrorCode = item.ErrorMessage = null;
        item.Retryable = false;
        return true;
    }

    void Update(string id, Func<TransferRecord, bool> change)
    {
        bool changed;
        lock (_gate)
        {
            var item = _items.FirstOrDefault(i => i.Id == id) ?? throw new TransferFailure("TRANSFER_NOT_FOUND", "That transfer is gone.", false);
            changed = change(item);
            if (changed) item.UpdatedAt = DateTimeOffset.UtcNow;
        }
        if (!changed) return;
        Save();
        Changed?.Invoke();
        _wake.Release();
    }

    async Task RunAsync()
    {
        while (!_stop.IsCancellationRequested)
        {
            TransferRecord? next;
            lock (_gate) next = _items.LastOrDefault(i => i.State == "queued");
            if (next is null)
            {
                try { await _wake.WaitAsync(_stop.Token); } catch (OperationCanceledException) { return; }
                continue;
            }
            using var stop = CancellationTokenSource.CreateLinkedTokenSource(_stop.Token);
            lock (_gate) { _active = next; _activeStop = stop; next.State = "running"; }
            Step(next);
            (string Code, string Message, bool Retryable)? failure = null;
            try
            {
                if (next.Direction == "download") await DownloadAsync(next, stop.Token);
                else await UploadAsync(next, stop.Token);
            }
            catch (OperationCanceledException) { }
            catch (TransferFailure e) { failure = (e.Code, e.Message, e.Retryable); }
            catch (ApiException e) { failure = (e.Code, e.Message, e.Retryable); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException or HttpRequestException) { failure = ("TRANSFER_IO", e.Message, true); }
            catch (Exception e) { failure = ("TRANSFER_FAILED", e.Message, false); } // One bad transfer must never stop the queue.
            lock (_gate)
            {
                // Pause and cancel win over whatever the transfer was doing when they arrived.
                if (next.State is "paused" or "cancelled") { }
                else if (stop.IsCancellationRequested) next.State = _stop.IsCancellationRequested ? "queued" : "paused";
                else if (failure is { } f) Fail(next, f.Code, f.Message, f.Retryable);
                else { next.State = "complete"; next.Stage = null; next.CompletedAt = DateTimeOffset.UtcNow; }
                _active = null;
                _activeStop = null;
            }
            Step(next);
        }
    }

    static void Fail(TransferRecord item, string code, string message, bool retryable)
    {
        item.State = "failed";
        item.ErrorCode = code;
        item.ErrorMessage = message;
        item.Retryable = retryable;
        if (item.Stage == "linking-evidence") { item.Stage = "evidence-link-failed"; item.EvidenceStatus = "failed"; }
    }

    /// <summary>Saves and announces a step.</summary>
    void Step(TransferRecord item)
    {
        item.UpdatedAt = DateTimeOffset.UtcNow;
        Save();
        Changed?.Invoke();
    }

    /// <summary>Byte progress: announced a few times a second, saved with the next step.</summary>
    void Progress(TransferRecord item, long bytes)
    {
        item.TransferredBytes = bytes;
        var now = DateTimeOffset.UtcNow;
        if (now - _lastProgress < TimeSpan.FromMilliseconds(250)) return;
        _lastProgress = now;
        item.UpdatedAt = now;
        Changed?.Invoke();
    }

    async Task DownloadAsync(TransferRecord item, CancellationToken ct)
    {
        item.Destination ??= Unique(Path.Combine(_downloads, item.FileName));
        Directory.CreateDirectory(Path.GetDirectoryName(item.Destination)!);
        var part = item.Destination + ".part";
        var offset = File.Exists(part) ? new FileInfo(part).Length : 0;
        var headers = new Dictionary<string, string>();
        if (offset > 0)
        {
            headers["Range"] = $"bytes={offset}-";
            if (item.ETag is { } etag) headers["If-Range"] = etag;
        }
        using (var response = await _server.SendRawAsync(HttpMethod.Get, item.Url!, null, headers, ct))
        {
            var range = response.Content.Headers.ContentRange;
            if ((int)response.StatusCode == 206)
            {
                if (range?.From != offset) throw new TransferFailure("TRANSFER_RANGE_MISMATCH", "The server sent the wrong part of the file.", true);
                item.TotalBytes = range.Length ?? offset + (response.Content.Headers.ContentLength ?? 0);
            }
            else
            {
                // The file changed or the server can't resume: start over.
                offset = 0;
                item.TotalBytes = response.Content.Headers.ContentLength ?? 0;
            }
            item.ETag = response.Headers.ETag?.ToString();
            Step(item);
            await using var target = new FileStream(part, offset > 0 ? FileMode.Append : FileMode.Create, FileAccess.Write, FileShare.None, 1 << 16, useAsync: true);
            await using var source = await response.Content.ReadAsStreamAsync(ct);
            var buffer = new byte[1 << 16];
            var written = offset;
            int read;
            while ((read = await source.ReadAsync(buffer, ct)) > 0)
            {
                await target.WriteAsync(buffer.AsMemory(0, read), ct);
                written += read;
                Progress(item, written);
            }
            item.TransferredBytes = written;
            if (item.TotalBytes > 0 && written != item.TotalBytes) throw new TransferFailure("TRANSFER_TRUNCATED", "The download ended early.", true);
            item.TotalBytes = written;
        }
        if (item.ExpectedSha256 is { } expected)
        {
            item.State = "verifying";
            Step(item);
            if (await HashAsync(part, ct) != expected)
            {
                TryDelete(part);
                throw new TransferFailure("TRANSFER_CHECKSUM_MISMATCH", "The download didn't match its checksum, so it was removed.", false);
            }
        }
        if (File.Exists(item.Destination)) item.Destination = Unique(item.Destination);
        File.Move(part, item.Destination);
    }

    async Task UploadAsync(TransferRecord item, CancellationToken ct)
    {
        var uploads = new Uploads(_server);
        if (!item.UploadComplete)
        {
            CheckSource(item);
            await using var file = new FileStream(item.Source!, FileMode.Open, FileAccess.Read, FileShare.Read, 1 << 16, useAsync: true);
            JsonNode? session;
            if (item.UploadId is null)
            {
                session = await uploads.StartAsync(item.FileName, item.TotalBytes, MimeTypes.For(item.FileName), $"desktop-transfer:{item.Id}", ct);
                item.UploadId = Uploads.IdOf(session);
                Step(item);
            }
            else
            {
                session = await uploads.StatusAsync(item.UploadId, ct);
                var status = session?["upload"]?["status"]?.GetValue<string>();
                if (status == "PAUSED") session = await uploads.ResumeAsync(item.UploadId, ct);
                else if (status is not ("OPEN" or "COMPLETED"))
                    throw new TransferFailure("TRANSFER_REMOTE_STATE_HELD", "The server isn't accepting this upload anymore.", false);
            }
            if (session?["upload"]?["status"]?.GetValue<string>() != "COMPLETED")
                await uploads.SendAsync(file, item.UploadId, session, bytes => Progress(item, bytes), ct);
            item.TransferredBytes = item.TotalBytes;
            item.State = "verifying";
            Step(item);
            CheckSource(item);
            file.Position = 0;
            item.Sha256 = Convert.ToHexStringLower(await SHA256.HashDataAsync(file, ct));
            var receipt = await uploads.CompleteAsync(item.UploadId, item.Sha256, ct);
            if (!string.Equals(receipt?["checksumSha256"]?.GetValue<string>(), item.Sha256, StringComparison.OrdinalIgnoreCase))
                throw new TransferFailure("TRANSFER_COMPLETE_PROOF_INVALID", "The server's copy doesn't match the file.", false);
            item.UploadComplete = true;
        }
        item.State = "committing";
        if (!item.FileSaved)
        {
            item.Stage = "finalizing-file";
            Step(item);
            var body = (JsonObject)item.FinalizeBody!.DeepClone();
            body["uploadId"] = item.UploadId;
            var saved = await PostAsync(item.FinalizePath!, body, $"desktop-transfer:{item.Id}", ct) as JsonObject;
            if (saved?["id"] is null || !string.Equals(saved["checksumSha256"]?.GetValue<string>(), item.Sha256, StringComparison.OrdinalIgnoreCase))
                throw new TransferFailure("TRANSFER_FINALIZATION_PROOF_INVALID", "The server didn't confirm the project file.", true);
            item.Result = saved;
            item.FileSaved = true;
        }
        if (item.EvidenceLink is { } link && item.EvidenceStatus != "linked")
        {
            item.Stage = "linking-evidence";
            Step(item);
            var projectId = item.Result!["projectId"]!.GetValue<string>();
            var body = new JsonObject
            {
                ["source"] = new JsonObject { ["kind"] = "file", ["id"] = item.Result["id"]!.DeepClone(), ["projectId"] = projectId },
                ["target"] = new JsonObject { ["kind"] = link["targetKind"]?.DeepClone(), ["id"] = link["targetId"]?.DeepClone(), ["projectId"] = projectId },
                ["relationship"] = link["relationship"]?.DeepClone(),
            };
            await PostAsync($"/api/projects/{Uri.EscapeDataString(projectId)}/workflow-links", body, $"desktop-evidence:{item.Id}", ct);
            item.EvidenceStatus = "linked";
        }
    }

    async Task<JsonNode?> PostAsync(string path, JsonObject body, string idempotencyKey, CancellationToken ct)
    {
        using var content = new StringContent(body.ToJsonString(), System.Text.Encoding.UTF8, "application/json");
        using var response = await _server.SendRawAsync(HttpMethod.Post, path, content, new Dictionary<string, string> { ["X-Cluster-Idempotency-Key"] = idempotencyKey }, ct);
        var text = await response.Content.ReadAsStringAsync(ct);
        try { return text.Length > 0 ? JsonNode.Parse(text) : null; } catch (JsonException) { return null; }
    }

    /// <summary>An upload sends the file as it was picked; a changed file starts over as a new upload.</summary>
    static void CheckSource(TransferRecord item)
    {
        var info = new FileInfo(item.Source!);
        if (!info.Exists || info.Length != item.TotalBytes || info.LastWriteTimeUtc.Ticks / TimeSpan.TicksPerMillisecond != item.SourceModifiedMs)
            throw new TransferFailure("TRANSFER_UPLOAD_SOURCE_CHANGED", "The file changed since you picked it. Upload it again.", false);
    }

    static async Task<string> HashAsync(string path, CancellationToken ct)
    {
        await using var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 1 << 16, useAsync: true);
        return Convert.ToHexStringLower(await SHA256.HashDataAsync(file, ct));
    }

    /// <summary>A name that's safe on every system and never a path.</summary>
    public static string SafeName(string name)
    {
        var clean = new string(Path.GetFileName(name.Replace('\\', '/')).Select(c => Path.GetInvalidFileNameChars().Contains(c) || c < ' ' || c is ':' or '*' or '?' or '"' or '<' or '>' or '|' ? '_' : c).ToArray()).Trim(' ', '.');
        return clean.Length == 0 ? "download" : clean.Length > 180 ? clean[..180] : clean;
    }

    /// <summary>"Report.pdf", or "Report (2).pdf" if that's taken.</summary>
    public static string Unique(string path)
    {
        if (!File.Exists(path) && !File.Exists(path + ".part")) return path;
        var folder = Path.GetDirectoryName(path)!;
        var stem = Path.GetFileNameWithoutExtension(path);
        var extension = Path.GetExtension(path);
        for (var n = 2; ; n++)
        {
            var candidate = Path.Combine(folder, $"{stem} ({n}){extension}");
            if (!File.Exists(candidate) && !File.Exists(candidate + ".part")) return candidate;
        }
    }

    static void TryDelete(string path)
    {
        try { File.Delete(path); } catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
    }

    static List<TransferRecord> Load(string path)
    {
        try { return File.Exists(path) ? JsonSerializer.Deserialize(File.ReadAllText(path), TransferJson.Default.ListTransferRecord) ?? [] : []; }
        catch (JsonException) { return []; }
    }

    void Save()
    {
        string json;
        lock (_gate) json = JsonSerializer.Serialize(_items, TransferJson.Default.ListTransferRecord);
        lock (_saving)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(_journal)!);
            var temp = _journal + ".tmp";
            File.WriteAllText(temp, json);
            File.Move(temp, _journal, overwrite: true);
        }
    }

    public async ValueTask DisposeAsync()
    {
        _stop.Cancel();
        try { await _worker; } catch (OperationCanceledException) { }
        Save();
    }
}

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase, DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull)]
[JsonSerializable(typeof(List<TransferRecord>))]
sealed partial class TransferJson : JsonSerializerContext;
