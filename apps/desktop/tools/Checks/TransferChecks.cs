using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
using Cluster.Desktop.Core;
using Cluster.Desktop.Core.Transfers;

/// <summary>The transfer queue against a stand-in server: downloads resume, uploads land as project files.</summary>
static class TransferChecks
{
    public static async Task RunAsync(Action<string, bool> Check)
    {
        var root = Path.Combine(Path.GetTempPath(), $"transfers-{Guid.NewGuid():N}");
        Directory.CreateDirectory(root);
        var server = new FakeServer();
        var client = new ServerClient(new Uri("https://cluster.test/"), "device", server);
        var journal = Path.Combine(root, "transfers.json");
        var downloads = Path.Combine(root, "Downloads");

        // A download that was half done before Cluster closed picks up with a range request.
        Directory.CreateDirectory(downloads);
        var half = server.File[..(server.File.Length / 2)];
        File.WriteAllBytes(Path.Combine(downloads, "Hero.png.part"), half);
        var saved = new List<TransferRecord> { new() { Id = "tr-old", Direction = "download", State = "running", Url = "/api/files/hero", FileName = "Hero.png", Title = "Hero.png", Destination = Path.Combine(downloads, "Hero.png"), ETag = "\"v1\"", ExpectedSha256 = server.Sha } };
        File.WriteAllText(journal, System.Text.Json.JsonSerializer.Serialize(saved, new System.Text.Json.JsonSerializerOptions { PropertyNamingPolicy = System.Text.Json.JsonNamingPolicy.CamelCase, TypeInfoResolver = new System.Text.Json.Serialization.Metadata.DefaultJsonTypeInfoResolver() }));

        await using (var queue = new TransferQueue(client, journal, downloads))
        {
            await Until(() => queue.Items.Single().State is "complete" or "failed");
            var resumed = queue.Items.Single();
            Check("an interrupted download resumes", resumed.State == "complete" && server.LastRange == $"bytes={half.Length}-");
            Check("a resumed download is whole and checked", File.ReadAllBytes(Path.Combine(downloads, "Hero.png")).SequenceEqual(server.File));
            Check("the partial file is gone", !File.Exists(Path.Combine(downloads, "Hero.png.part")));

            var second = queue.Download("/api/files/hero", "Hero.png", null);
            await Until(() => queue.Items.First(i => i.Id == second).Finished);
            Check("a second copy gets its own name", queue.Downloaded(second)?.EndsWith("Hero (2).png") == true);

            var bad = queue.Download("/api/files/hero", "Bad.png", new string('0', 64));
            await Until(() => queue.Items.First(i => i.Id == bad).Finished);
            var failed = queue.Items.First(i => i.Id == bad);
            Check("a checksum mismatch fails and removes the file", failed is { State: "failed", ErrorCode: "TRANSFER_CHECKSUM_MISMATCH" } && !File.Exists(Path.Combine(downloads, "Bad.png")));

            var refused = false;
            try { queue.Download("https://elsewhere.test/x", "x", null); } catch (TransferFailure) { refused = true; }
            Check("downloads only come from this server", refused);

            // An upload that becomes a project file, linked to a card.
            var source = Path.Combine(root, "Concept.png");
            File.WriteAllBytes(source, server.File);
            var body = new JsonObject { ["title"] = "Concept", ["originalName"] = "Concept.png", ["category"] = "shared" };
            var link = new JsonObject { ["targetKind"] = "card", ["targetId"] = "card1", ["relationship"] = "evidence_for" };
            var upload = queue.Upload(source, "proj1", body, link);
            await Until(() => queue.Items.First(i => i.Id == upload).Finished);
            var done = queue.Items.First(i => i.Id == upload);
            Check("an upload lands as a project file", done is { State: "complete", FileSaved: true, EvidenceStatus: "linked" } && server.Received.SequenceEqual(server.File));
            Check("the upload went in chunks", server.Chunks > 1);
            Check("the project file used a fixed idempotency key", server.FinalizeKey == $"desktop-transfer:{upload}");
            Check("the link went to the card", server.LinkedTarget == "card1");

            File.WriteAllBytes(source, [1, 2, 3]);
            var changed = queue.Upload(source, "proj1", body, null);
            File.WriteAllBytes(source, [1, 2, 3, 4]);
            await Until(() => queue.Items.First(i => i.Id == changed).Finished);
            Check("a file changed after picking isn't uploaded", queue.Items.First(i => i.Id == changed).ErrorCode == "TRANSFER_UPLOAD_SOURCE_CHANGED");

            var projected = queue.Project();
            Check("the web app's list has every transfer", projected.Count == queue.Items.Count && projected[0]?["progress"] is not null);
        }
        Check("the journal survives", new FileInfo(journal).Length > 0);
        Check("safe names", TransferQueue.SafeName("..\\..\\evil:name?.txt") == "evil_name_.txt" && TransferQueue.SafeName("  ") == "download");
        Directory.Delete(root, recursive: true);
    }

    static async Task Until(Func<bool> done)
    {
        for (var i = 0; i < 200 && !done(); i++) await Task.Delay(50);
    }

    /// <summary>Just enough of a Cluster server for transfers.</summary>
    sealed class FakeServer : HttpMessageHandler
    {
        public readonly byte[] File = RandomNumberGenerator.GetBytes(9 << 20);
        public string Sha => Convert.ToHexStringLower(SHA256.HashData(File));
        public string? LastRange, FinalizeKey, LinkedTarget;
        public int Chunks;
        public byte[] Received = [];
        long _total;

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            var path = request.RequestUri!.AbsolutePath;
            var body = request.Content is null ? null : await request.Content.ReadAsByteArrayAsync(ct);
            JsonNode? json = body is { Length: > 0 } && request.Content!.Headers.ContentType?.MediaType == "application/json" ? JsonNode.Parse(body) : null;
            switch (request.Method.Method, path)
            {
                case ("GET", "/api/auth/csrf"): return Json(new JsonObject { ["token"] = "t" });
                case ("GET", "/api/files/hero"):
                {
                    LastRange = request.Headers.Range?.ToString();
                    var from = request.Headers.Range?.Ranges.First().From ?? 0;
                    var response = new HttpResponseMessage(from > 0 ? HttpStatusCode.PartialContent : HttpStatusCode.OK) { Content = new ByteArrayContent(File[(int)from..]) };
                    if (from > 0) response.Content.Headers.ContentRange = new ContentRangeHeaderValue(from, File.Length - 1, File.Length);
                    response.Headers.ETag = new EntityTagHeaderValue("\"v1\"");
                    return response;
                }
                case ("POST", "/api/uploads"):
                    _total = json!["totalBytes"]!.GetValue<long>();
                    Received = [];
                    return Json(new JsonObject { ["uploadId"] = "up1", ["transferMode"] = "cluster", ["receivedBytes"] = 0, ["chunkSize"] = 4 << 20 });
                case ("PUT", "/api/uploads/up1/chunks"):
                    Chunks++;
                    Received = [.. Received, .. body!];
                    return Json(new JsonObject { ["receivedBytes"] = Received.Length });
                case ("POST", "/api/uploads/up1/complete"):
                    return Json(new JsonObject { ["uploadId"] = "up1", ["checksumSha256"] = Convert.ToHexStringLower(SHA256.HashData(Received)), ["sizeBytes"] = Received.Length });
                case ("POST", "/api/projects/proj1/files"):
                    FinalizeKey = request.Headers.GetValues("X-Cluster-Idempotency-Key").Single();
                    return Json(new JsonObject { ["id"] = "file1", ["projectId"] = "proj1", ["checksumSha256"] = Convert.ToHexStringLower(SHA256.HashData(Received)), ["sizeBytes"] = _total });
                case ("POST", "/api/projects/proj1/workflow-links"):
                    LinkedTarget = json!["target"]!["id"]!.GetValue<string>();
                    return Json(new JsonObject { ["projectId"] = "proj1" });
                default: return new HttpResponseMessage(HttpStatusCode.NotFound) { Content = new StringContent("{\"code\":\"NOT_FOUND\"}", Encoding.UTF8, "application/json") };
            }
        }

        static HttpResponseMessage Json(JsonObject value) => new(HttpStatusCode.OK) { Content = new StringContent(value.ToJsonString(), Encoding.UTF8, "application/json") };
    }
}
