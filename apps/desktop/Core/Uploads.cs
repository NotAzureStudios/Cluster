using System.Net.Http.Headers;
using System.Text.Json.Nodes;

namespace Cluster.Desktop.Core;

/// <summary>
/// The server's resumable uploads: start a session, send the bytes (in chunks through
/// the server, or in parts straight to object storage), then complete it. A session
/// picks up where it stopped, so an upload survives a restart.
/// </summary>
public sealed class Uploads(ServerClient server)
{
    public static string IdOf(JsonNode? session) =>
        session?["uploadId"]?.GetValue<string>() ?? session?["id"]?.GetValue<string>() ?? throw new ApiException(0, "UPLOAD", "The server didn't start the upload.");

    /// <summary>A key makes starting idempotent: asking again returns the same session.</summary>
    public Task<JsonNode?> StartAsync(string name, long size, string mime, string? key, CancellationToken ct)
    {
        var body = new JsonObject { ["fileName"] = name, ["totalBytes"] = size, ["contentType"] = mime };
        if (key is not null) body["clientKey"] = key;
        return server.PostAsync("/api/uploads", body, ct);
    }

    /// <summary>Where a session stands: { upload: { id, status, receivedBytes, totalBytes, checksumSha256 }, transferMode }.</summary>
    public Task<JsonNode?> StatusAsync(string uploadId, CancellationToken ct) => server.GetAsync($"/api/uploads/{Uri.EscapeDataString(uploadId)}", ct);

    public Task<JsonNode?> ResumeAsync(string uploadId, CancellationToken ct) => server.PostAsync($"/api/uploads/{Uri.EscapeDataString(uploadId)}/resume", null, ct);

    /// <summary>Sends whatever the server doesn't have yet, reporting bytes received.</summary>
    public Task SendAsync(FileStream file, string uploadId, JsonNode? session, Action<long> progress, CancellationToken ct) =>
        (session?["transferMode"]?.GetValue<string>()) == "direct"
            ? SendDirectAsync(file, uploadId, session, progress, ct)
            : SendChunksAsync(file, uploadId, session, progress, ct);

    /// <summary>Completes the session; with a checksum, the server checks it got exactly this file.</summary>
    public Task<JsonNode?> CompleteAsync(string uploadId, string? sha256, CancellationToken ct) =>
        server.PostAsync($"/api/uploads/{Uri.EscapeDataString(uploadId)}/complete", sha256 is null ? new JsonObject() : new JsonObject { ["checksumSha256"] = sha256 }, ct);

    async Task SendChunksAsync(FileStream file, string uploadId, JsonNode? session, Action<long> progress, CancellationToken ct)
    {
        var size = file.Length;
        var chunkSize = Math.Clamp(Number(session?["chunkSize"]) ?? 4 << 20, 256 << 10, 8 << 20);
        var offset = Number(session?["receivedBytes"] ?? session?["upload"]?["receivedBytes"]) ?? 0;
        var buffer = new byte[chunkSize];
        while (offset < size)
        {
            file.Position = offset;
            var read = await file.ReadAtLeastAsync(buffer, (int)Math.Min(chunkSize, size - offset), throwOnEndOfStream: false, ct);
            if (read == 0) throw new ApiException(0, "UPLOAD_SOURCE_SHORT", "The file got shorter while uploading.");
            var content = new ByteArrayContent(buffer, 0, read);
            content.Headers.ContentType = new MediaTypeHeaderValue("application/octet-stream");
            content.Headers.ContentRange = new ContentRangeHeaderValue(offset, offset + read - 1, size);
            long received;
            try
            {
                using var response = await server.SendRawAsync(HttpMethod.Put, $"/api/uploads/{Uri.EscapeDataString(uploadId)}/chunks", content, ct: ct);
                received = Number(JsonNode.Parse(await response.Content.ReadAsStringAsync(ct))?["receivedBytes"]) ?? -1;
            }
            catch (ApiException e) when (e.Status == 409 && e.Code == "UPLOAD_OFFSET_CONFLICT" && Number(e.Details?["receivedBytes"]) is { } acknowledged && acknowledged != offset)
            {
                // The server already had more (or less) than we thought: carry on from its count.
                received = acknowledged;
            }
            if (received < 0 || received > size || received == offset) throw new ApiException(0, "UPLOAD_OFFSET", "The upload stalled.");
            offset = received;
            progress(offset);
        }
    }

    /// <summary>Object storage: each part goes straight to a URL the server signs.</summary>
    async Task SendDirectAsync(FileStream file, string uploadId, JsonNode? session, Action<long> progress, CancellationToken ct)
    {
        var size = file.Length;
        var part = Math.Max(5L << 20, Number(session?["chunkSize"]) ?? 16L << 20);
        var parts = (int)Math.Max(1, Number(session?["totalParts"]) ?? (size + part - 1) / part);
        using var storage = new HttpClient { Timeout = TimeSpan.FromMinutes(5) };
        for (var number = 1; number <= parts; number++)
        {
            var signed = await server.GetAsync($"/api/uploads/{Uri.EscapeDataString(uploadId)}/parts/{number}/url", ct);
            var start = (number - 1) * part;
            var length = (int)Math.Min(Number(signed?["sizeBytes"]) ?? part, size - start);
            if (signed?["completed"]?.GetValue<bool>() != true)
            {
                var buffer = new byte[length];
                file.Position = start;
                await file.ReadExactlyAsync(buffer, ct);
                using var put = await storage.PutAsync(signed?["url"]?.GetValue<string>() ?? throw new ApiException(0, "UPLOAD_DIRECT_URL_MISSING", "The server didn't return an upload address."), new ByteArrayContent(buffer), ct);
                if (!put.IsSuccessStatusCode || put.Headers.ETag?.Tag is not { } etag) throw new ApiException((int)put.StatusCode, "UPLOAD_DIRECT_PART_FAILED", $"Storage rejected part {number} of the upload.");
                await server.PostAsync($"/api/uploads/{Uri.EscapeDataString(uploadId)}/parts/{number}/complete", new JsonObject { ["etag"] = etag, ["sizeBytes"] = length }, ct);
            }
            progress(Math.Min(size, start + length));
        }
    }

    static long? Number(JsonNode? node) => node is JsonValue v && v.TryGetValue<double>(out var d) ? (long)d : null;
}
