using System.Net.Http.Headers;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Cluster.Desktop.Core.Library;

/// <summary>One file or folder the Library shows on this computer.</summary>
public sealed record LibraryEntry(
    string Id, string? ParentId, string Kind, string RelativePath, long SizeBytes, int Revision,
    string? UpdatedAt, string? FileModifiedAt, bool Writable, string? FileUrl, string? MimeType)
{
    public bool IsFolder => Kind == "folder";
    public DateTime Modified => DateTime.TryParse(FileModifiedAt ?? UpdatedAt, System.Globalization.CultureInfo.InvariantCulture,
        System.Globalization.DateTimeStyles.AdjustToUniversal | System.Globalization.DateTimeStyles.AssumeUniversal, out var at) ? at : DateTime.UtcNow;
}

public sealed record LibraryManifest(bool ReadOnly, List<LibraryEntry> Entries);

public sealed record SavedItem(string Id, int Revision);

/// <summary>
/// The server routes behind the Library on this computer: the same ones the old
/// app's mounted Library used, plus the upload sessions the iOS app uses.
/// </summary>
public sealed class LibraryApi(ServerClient server)
{
    public ServerClient Server { get; } = server;

    public async Task<LibraryManifest> ManifestAsync(CancellationToken ct = default)
    {
        var reply = await Server.GetAsync("/api/desktop-libraries/mount-manifest", ct);
        var entries = reply?["entries"]?.Deserialize(Json.Shared.GetTypeInfo<List<LibraryEntry>>()) ?? [];
        return new LibraryManifest(reply?["readOnly"]?.GetValue<bool>() == true, entries);
    }

    /// <summary>The file's bytes from <paramref name="offset"/> on.</summary>
    public async Task<Stream> OpenAsync(LibraryEntry entry, long offset, CancellationToken ct)
    {
        var url = entry.FileUrl ?? throw new ApiException(0, "LIBRARY_FILE_UNAVAILABLE", "This file can't be downloaded to this computer.");
        var headers = offset > 0 ? new Dictionary<string, string> { ["Range"] = $"bytes={offset}-" } : null;
        var response = await Server.SendRawAsync(HttpMethod.Get, url, null, headers, ct);
        if (offset > 0 && response.StatusCode != System.Net.HttpStatusCode.PartialContent)
        {
            response.Dispose();
            throw new ApiException(0, "LIBRARY_RANGE_UNSUPPORTED", "The server didn't send the requested part of the file.");
        }
        return new ResponseStream(response, await response.Content.ReadAsStreamAsync(ct));
    }

    /// <summary>Uploads a file and saves it as a new Library file, or a new version of one.</summary>
    public async Task<SavedItem> SaveFileAsync(string path, string? itemId, string? parentId, int? expectedRevision, CancellationToken ct = default)
    {
        var name = Path.GetFileName(path);
        var mime = MimeTypes.For(name);
        var uploadId = await UploadAsync(path, name, mime, ct);
        var body = new JsonObject { ["uploadId"] = uploadId, ["originalName"] = name, ["mimeType"] = mime };
        if (itemId is not null) body["itemId"] = itemId;
        if (parentId is not null) body["parentId"] = parentId;
        if (expectedRevision is not null) body["expectedRevision"] = expectedRevision.Value;
        return Saved(await Server.PostAsync("/api/desktop-libraries/from-upload", body, ct));
    }

    public async Task<SavedItem> CreateFolderAsync(string? parentId, string title, CancellationToken ct = default)
        => Saved(await Server.PostAsync("/api/desktop-libraries/folders", new JsonObject { ["parentId"] = parentId, ["title"] = title }, ct));

    /// <summary>Renames a file (its file name) or a folder.</summary>
    public async Task<SavedItem> RenameAsync(string id, string name, int expectedRevision, CancellationToken ct = default)
        => Saved(await Server.SendJsonAsync(HttpMethod.Patch, $"/api/desktop-libraries/{Uri.EscapeDataString(id)}/rename",
            new JsonObject { ["name"] = name, ["expectedRevision"] = Math.Max(1, expectedRevision) }, ct));

    /// <summary>Moves an item into another folder, or to the top of the Library.</summary>
    public async Task<SavedItem> MoveAsync(string id, string? parentId, int expectedRevision, CancellationToken ct = default)
    {
        var body = new JsonObject { ["parentId"] = parentId };
        if (expectedRevision > 0) body["expectedRevision"] = expectedRevision;
        return Saved(await Server.SendJsonAsync(HttpMethod.Patch, $"/api/library/{Uri.EscapeDataString(id)}", body, ct));
    }

    /// <summary>Moves a file to the Library's Trash.</summary>
    public Task TrashAsync(string id, int expectedRevision, CancellationToken ct = default)
        => Server.SendJsonAsync(HttpMethod.Delete, $"/api/library/{Uri.EscapeDataString(id)}",
            expectedRevision > 0 ? new JsonObject { ["expectedRevision"] = expectedRevision } : new JsonObject(), ct);

    static SavedItem Saved(JsonNode? reply)
    {
        var item = reply?["item"] ?? reply;
        return new SavedItem(item?["id"]?.GetValue<string>() ?? throw new ApiException(0, "LIBRARY_SAVE", "The server didn't confirm the save."),
            item["revision"]?.GetValue<int>() ?? 0);
    }

    async Task<string> UploadAsync(string path, string name, string mime, CancellationToken ct)
    {
        await using var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete, 1 << 16, useAsync: true);
        var size = file.Length;
        var session = await Server.PostAsync("/api/uploads", new JsonObject { ["fileName"] = name, ["totalBytes"] = size, ["contentType"] = mime }, ct);
        var uploadId = session?["uploadId"]?.GetValue<string>() ?? throw new ApiException(0, "UPLOAD", "The server didn't start the upload.");
        if (session["transferMode"]?.GetValue<string>() == "direct") await UploadDirectAsync(file, uploadId, size, session, ct);
        else await UploadChunksAsync(file, uploadId, size, session, ct);
        await Server.PostAsync($"/api/uploads/{uploadId}/complete", new JsonObject(), ct);
        return uploadId;
    }

    async Task UploadChunksAsync(FileStream file, string uploadId, long size, JsonNode? session, CancellationToken ct)
    {
        var chunkSize = Math.Clamp(session?["chunkSize"]?.GetValue<int>() ?? 4 << 20, 256 << 10, 8 << 20);
        var offset = session?["receivedBytes"]?.GetValue<long>() ?? 0;
        var buffer = new byte[chunkSize];
        while (offset < size)
        {
            file.Position = offset;
            var read = await file.ReadAtLeastAsync(buffer, (int)Math.Min(chunkSize, size - offset), throwOnEndOfStream: false, ct);
            if (read == 0) break;
            var content = new ByteArrayContent(buffer, 0, read);
            content.Headers.ContentType = new MediaTypeHeaderValue("application/octet-stream");
            content.Headers.ContentRange = new ContentRangeHeaderValue(offset, offset + read - 1, size);
            using var response = await Server.SendRawAsync(HttpMethod.Put, $"/api/uploads/{uploadId}/chunks", content, ct: ct);
            var received = JsonNode.Parse(await response.Content.ReadAsStringAsync(ct))?["receivedBytes"]?.GetValue<long>() ?? 0;
            if (received <= offset) throw new ApiException(0, "UPLOAD_OFFSET", "The upload stalled.");
            offset = received;
        }
    }

    /// <summary>Object storage: each part goes straight to a URL the server signs.</summary>
    async Task UploadDirectAsync(FileStream file, string uploadId, long size, JsonNode? session, CancellationToken ct)
    {
        var part = Math.Max(5L << 20, session?["chunkSize"]?.GetValue<long>() ?? 16L << 20);
        var parts = Math.Max(1, session?["totalParts"]?.GetValue<int>() ?? (int)((size + part - 1) / part));
        using var storage = new HttpClient { Timeout = TimeSpan.FromMinutes(5) };
        for (var number = 1; number <= parts; number++)
        {
            var signed = await Server.GetAsync($"/api/uploads/{uploadId}/parts/{number}/url", ct);
            if (signed?["completed"]?.GetValue<bool>() == true) continue;
            var start = (number - 1) * part;
            var length = (int)Math.Min(signed?["sizeBytes"]?.GetValue<long>() ?? part, size - start);
            var buffer = new byte[length];
            file.Position = start;
            await file.ReadExactlyAsync(buffer, ct);
            using var put = await storage.PutAsync(signed?["url"]?.GetValue<string>() ?? throw new ApiException(0, "UPLOAD_DIRECT_URL_MISSING", "The server didn't return an upload address."), new ByteArrayContent(buffer), ct);
            if (!put.IsSuccessStatusCode || put.Headers.ETag?.Tag is not { } etag) throw new ApiException((int)put.StatusCode, "UPLOAD_DIRECT_PART_FAILED", $"Storage rejected part {number} of the upload.");
            await Server.PostAsync($"/api/uploads/{uploadId}/parts/{number}/complete", new JsonObject { ["etag"] = etag, ["sizeBytes"] = length }, ct);
        }
    }

    /// <summary>A response body that also releases its response.</summary>
    sealed class ResponseStream(HttpResponseMessage response, Stream inner) : Stream
    {
        public override bool CanRead => true;
        public override bool CanSeek => false;
        public override bool CanWrite => false;
        public override long Length => throw new NotSupportedException();
        public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
        public override int Read(byte[] buffer, int offset, int count) => inner.Read(buffer, offset, count);
        public override ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken ct = default) => inner.ReadAsync(buffer, ct);
        public override void Flush() { }
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
        protected override void Dispose(bool disposing)
        {
            if (disposing) { inner.Dispose(); response.Dispose(); }
            base.Dispose(disposing);
        }
    }
}

static class MimeTypes
{
    static readonly Dictionary<string, string> Known = new(StringComparer.OrdinalIgnoreCase)
    {
        [".png"] = "image/png", [".jpg"] = "image/jpeg", [".jpeg"] = "image/jpeg", [".gif"] = "image/gif", [".webp"] = "image/webp",
        [".mp4"] = "video/mp4", [".mov"] = "video/quicktime", [".mp3"] = "audio/mpeg", [".wav"] = "audio/wav", [".pdf"] = "application/pdf",
        [".txt"] = "text/plain", [".md"] = "text/markdown", [".json"] = "application/json", [".zip"] = "application/zip",
        [".psd"] = "image/vnd.adobe.photoshop", [".blend"] = "application/x-blender", [".fbx"] = "application/octet-stream",
    };

    public static string For(string name) => Known.GetValueOrDefault(Path.GetExtension(name), "application/octet-stream");
}
