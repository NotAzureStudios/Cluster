#if WINDOWS
using System.Net;
using System.Text;
using System.Text.Json.Nodes;
using Cluster.Desktop.Core;
using Cluster.Desktop.Core.Library;
using Cluster.Desktop.Platform.Windows;

/// <summary>
/// The Library in File Explorer against a stand-in server: files appear, open (download),
/// and adding, renaming and deleting reach the server.
/// </summary>
static class ExplorerCheck
{
    const string Hero = "hello from Cluster";

    public static async Task<int> RunAsync(Action<string, bool> check)
    {
        if (!CloudLibrary.Supported) { Console.WriteLine("SKIP Explorer check: this Windows has no cloud files support"); return 0; }
        var port = Random.Shared.Next(20000, 40000);
        var server = new StubServer($"http://127.0.0.1:{port}/");
        var root = Path.Combine(Path.GetTempPath(), $"ClusterLibrary-{Guid.NewGuid():N}");
        var state = Path.Combine(Path.GetTempPath(), $"cluster-mirror-{Guid.NewGuid():N}.json");
        using var client = new ServerClient(new Uri($"http://127.0.0.1:{port}/"), "check-device");
        var drive = new CloudLibrary(new LibraryApi(client), root, state, "Alex");
        var before = check;
        drive.Status += status => Console.WriteLine($"  status: {status}");
        var failed = 0;
        void Check(string name, bool ok) { before(name, ok); if (!ok) failed++; }
        try
        {
            await drive.StartAsync();
            var hero = Path.Combine(root, "Art", "Hero.txt");
            Check("Explorer shows the server's folders and files", Directory.Exists(Path.Combine(root, "Art")) && File.Exists(hero) && File.Exists(Path.Combine(root, "Readme.md")));
            Check("a file shows its full size before it downloads", new FileInfo(hero).Length == Hero.Length);
            Check("opening a file downloads it", await File.ReadAllTextAsync(hero) == Hero);

            await File.WriteAllTextAsync(Path.Combine(root, "New.txt"), "made on this PC");
            await drive.SyncAsync();
            Check("a new file uploads", server.Saw("POST /api/desktop-libraries/from-upload"));

            // Windows tells the Library about renames and deletes by other programs, like File Explorer.
            Shell($"move \"{Path.Combine(root, "Readme.md")}\" \"{Path.Combine(root, "Notes.md")}\"");
            await Until(() => server.Saw("PATCH /api/desktop-libraries/readme/rename"));
            Check("renaming renames it in the Library", server.Saw("PATCH /api/desktop-libraries/readme/rename") && server.Bodies.Any(b => b.Contains("Notes.md")));

            Shell($"del \"{hero}\"");
            await Until(() => server.Saw("DELETE /api/library/hero"));
            Check("deleting a file moves it to the Library's Trash", server.Saw("DELETE /api/library/hero"));

            // A rename Windows didn't report (made while Cluster was closed) is caught up on the next sync.
            File.Move(Path.Combine(root, "New.txt"), Path.Combine(root, "Fresh.txt"));
            await drive.SyncAsync();
            Check("a rename made while Cluster was closed reaches the Library", server.Saw("PATCH /api/desktop-libraries/new1/rename"));
            Check("renamed files aren't uploaded again", server.Seen.Count(r => r == "POST /api/uploads") == 1 && !server.Saw("GET /files/readme"));

            var fresh = Path.Combine(root, "Fresh.txt");
            await File.WriteAllTextAsync(fresh, "edited on this PC");
            await drive.SyncAsync();
            Check("an edit uploads a new version of the same file", server.Revision("new1") == 3 && server.Revision("new2") == 0);

            // Someone else saves first: their version comes down, yours is kept beside it.
            server.EditElsewhere("new1");
            await File.WriteAllTextAsync(fresh, "edited again here");
            await drive.SyncAsync();
            var copy = Path.Combine(root, "Fresh (conflicted copy from Alex).txt");
            Check("a conflicting edit is kept as a copy", File.Exists(copy) && await File.ReadAllTextAsync(copy) == "edited again here");
            Check("the other person's version is what's in the file", await File.ReadAllTextAsync(fresh) == "theirs");
            Check("the conflicted copy uploads as its own file", server.Saw("POST /api/desktop-libraries/from-upload") && server.Revision("new2") == 1);
            if (failed > 0) Console.WriteLine("  server saw:\n    " + string.Join("\n    ", server.Seen));
        }
        catch (Exception e)
        {
            Console.WriteLine(e);
            Check("the Explorer check ran", false);
        }
        finally
        {
            try { await drive.RemoveAsync(); } catch (Exception e) { Console.WriteLine($"cleanup: {e.Message}"); }
            server.Dispose();
        }
        return failed;
    }

    static void Shell(string command)
    {
        using var process = System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("cmd.exe", $"/c {command}") { UseShellExecute = false })!;
        process.WaitForExit();
    }

    static async Task Until(Func<bool> done)
    {
        for (var i = 0; i < 50 && !done(); i++) await Task.Delay(100);
    }

    sealed class StubServer : IDisposable
    {
        readonly HttpListener _listener = new();
        readonly List<string> _seen = [];
        public List<string> Bodies { get; } = [];
        long _received;

        public StubServer(string prefix)
        {
            _listener.Prefixes.Add(prefix);
            _listener.Start();
            _ = Task.Run(LoopAsync);
        }

        public bool Saw(string request) { lock (_seen) return _seen.Contains(request); }
        public IReadOnlyList<string> Seen { get { lock (_seen) return _seen.ToList(); } }

        async Task LoopAsync()
        {
            while (_listener.IsListening)
            {
                HttpListenerContext context;
                try { context = await _listener.GetContextAsync(); } catch (HttpListenerException) { return; } catch (ObjectDisposedException) { return; }
                try { await HandleAsync(context); } catch (Exception e) { Console.WriteLine($"stub: {e.Message}"); context.Response.StatusCode = 500; }
                context.Response.Close();
            }
        }

        async Task HandleAsync(HttpListenerContext context)
        {
            var request = context.Request;
            var path = request.Url!.AbsolutePath;
            var body = await new StreamReader(request.InputStream).ReadToEndAsync();
            lock (_seen) { _seen.Add($"{request.HttpMethod} {path}"); Bodies.Add(body); }
            JsonNode reply = (request.HttpMethod, path) switch
            {
                ("GET", "/api/auth/csrf") => new JsonObject { ["token"] = "check" },
                ("GET", "/api/desktop-libraries/mount-manifest") => Manifest(),
                ("GET", "/files/hero") => null!,
                ("GET", _) when path.StartsWith("/files/new") => null!,
                // Each upload is a new session that starts empty.
                ("POST", "/api/uploads") => new JsonObject { ["uploadId"] = "up1", ["transferMode"] = "chunked", ["chunkSize"] = 262144, ["receivedBytes"] = _received = 0 },
                ("PUT", "/api/uploads/up1/chunks") => new JsonObject { ["receivedBytes"] = _received += Encoding.UTF8.GetByteCount(body) },
                ("POST", "/api/uploads/up1/complete") => new JsonObject { ["ok"] = true },
                ("POST", "/api/desktop-libraries/from-upload") => Saved(body),
                ("PATCH", _) when path.EndsWith("/rename") => Renamed(path.Split('/')[3], body),
                ("DELETE", "/api/library/hero") => Removed("hero"),
                _ => new JsonObject { ["ok"] = false, ["error"] = $"Not in the stub: {request.HttpMethod} {path}" },
            };
            if (path.StartsWith("/files/"))
            {
                var bytes = Encoding.UTF8.GetBytes(path == "/files/hero" ? Hero : "theirs");
                var from = request.Headers["Range"] is { } range ? long.Parse(range["bytes=".Length..].TrimEnd('-')) : 0;
                context.Response.StatusCode = from > 0 ? 206 : 200;
                await context.Response.OutputStream.WriteAsync(bytes.AsMemory((int)from));
                return;
            }
            if (reply is JsonObject o && o["ok"]?.GetValue<bool>() == false) context.Response.StatusCode = o["conflict"] is null ? 404 : 409;
            context.Response.ContentType = "application/json";
            await context.Response.OutputStream.WriteAsync(Encoding.UTF8.GetBytes(reply.ToJsonString()));
        }

        static JsonObject Item(string id, int revision) => new() { ["item"] = new JsonObject { ["id"] = id, ["revision"] = revision } };

        // The stand-in Library changes the way the real one does, so later syncs see the result.
        readonly List<JsonObject> _entries =
        [
            Entry("art", null, "folder", "Art", 0, null),
            Entry("hero", "art", "file", "Art/Hero.txt", Hero.Length, "/files/hero"),
            Entry("readme", null, "file", "Readme.md", 5, "/files/readme"),
        ];

        JsonObject Find(string id) => _entries.First(e => e["id"]!.GetValue<string>() == id);

        int _added;

        public int Revision(string id) { lock (_entries) return _entries.FirstOrDefault(e => e["id"]!.GetValue<string>() == id)?["revision"]?.GetValue<int>() ?? 0; }

        /// <summary>Another person saves a new version of the file.</summary>
        public void EditElsewhere(string id)
        {
            lock (_entries)
            {
                var entry = Find(id);
                entry["revision"] = entry["revision"]!.GetValue<int>() + 1;
                entry["sizeBytes"] = "theirs".Length;
            }
        }

        /// <summary>A new file, or a new version of one (refused if someone else saved first).</summary>
        JsonObject Saved(string body)
        {
            var request = JsonNode.Parse(body)!;
            lock (_entries)
            {
                if (request["itemId"]?.GetValue<string>() is { } id)
                {
                    var entry = Find(id);
                    var revision = entry["revision"]!.GetValue<int>();
                    if (request["expectedRevision"]?.GetValue<int>() != revision) return new JsonObject { ["ok"] = false, ["conflict"] = true };
                    entry["revision"] = revision + 1;
                    return Item(id, revision + 1);
                }
                var added = $"new{++_added}";
                _entries.Add(Entry(added, null, "file", request["originalName"]!.GetValue<string>(), 15, $"/files/{added}"));
                return Item(added, 1);
            }
        }

        JsonObject Renamed(string id, string body)
        {
            var name = JsonNode.Parse(body)!["name"]!.GetValue<string>();
            lock (_entries)
            {
                var entry = Find(id);
                var path = entry["relativePath"]!.GetValue<string>();
                entry["relativePath"] = path.Contains('/') ? path[..(path.LastIndexOf('/') + 1)] + name : name;
                entry["revision"] = entry["revision"]!.GetValue<int>() + 1;
                return Item(id, entry["revision"]!.GetValue<int>());
            }
        }

        JsonObject Removed(string id)
        {
            lock (_entries) _entries.Remove(Find(id));
            return new JsonObject { ["ok"] = true };
        }

        static JsonObject Entry(string id, string? parent, string kind, string path, long size, string? file) => new()
        {
            ["id"] = id, ["parentId"] = parent, ["kind"] = kind, ["relativePath"] = path, ["sizeBytes"] = size,
            ["revision"] = 1, ["updatedAt"] = "2026-12-01T10:00:00Z", ["writable"] = true, ["fileUrl"] = file,
        };

        JsonObject Manifest()
        {
            lock (_entries) return new JsonObject { ["readOnly"] = false, ["entries"] = new JsonArray(_entries.Select(e => e.DeepClone()).ToArray()) };
        }

        public void Dispose() { _listener.Stop(); _listener.Close(); }
    }
}
#endif
