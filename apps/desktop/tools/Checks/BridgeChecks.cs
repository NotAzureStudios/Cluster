using Cluster.Desktop.Core;
using Cluster.Desktop.Core.Bridge;

/// <summary>The web-to-app bridge, single instance and links: logic that needs no window.</summary>
static class BridgeChecks
{
    public static async Task RunAsync(Action<string, bool> Check)
    {

        var request = NativeRequest.Parse("""{"schema":1,"id":"req-1","capability":"notification.show","payload":{"title":" Hi "},"profileId":"p","brokerEpoch":"e"}""");
        Check("a request parses", request is { Capability: "notification.show", ProfileId: "p", BrokerEpoch: "e" } && request.Get("title") == "Hi");
        Check("a missing payload is empty", NativeRequest.Parse("""{"schema":1,"id":"a","capability":"runtime.info"}""")?.Payload.Count == 0);
        Check("other schemas are ignored", NativeRequest.Parse("""{"schema":2,"id":"a","capability":"runtime.info"}""") is null);
        Check("bad capabilities are ignored", NativeRequest.Parse("""{"schema":1,"id":"a","capability":"Runtime/info"}""") is null);
        Check("bad ids are ignored", NativeRequest.Parse("""{"schema":1,"id":"a b","capability":"runtime.info"}""") is null);
        Check("non-JSON is ignored", NativeRequest.Parse("hello") is null && NativeRequest.Parse(null) is null);
        Check("a payload must be an object", NativeRequest.Parse("""{"schema":1,"id":"a","capability":"runtime.info","payload":[1]}""") is null);
        Check("replies carry the id", request!.Reply(new System.Text.Json.Nodes.JsonObject { ["shown"] = true }) == """{"schema":1,"id":"req-1","ok":true,"result":{"shown":true}}""");
        Check("refusals carry a code", request.Refuse("NOPE", "No.").Contains("\"code\":\"NOPE\""));

        var now = DateTimeOffset.Parse("2026-12-19T12:00:00Z");
        var handles = new FileHandles(() => now);
        var temp = Path.GetTempFileName(); File.WriteAllText(temp, "hello");
        var issued = handles.Issue(temp, directory: false);
        var id = issued["handle"]!.GetValue<string>();
        Check("handles look like fh-", id.StartsWith("fh-") && id.Length == 35);
        Check("file handles carry size and type", issued["sizeBytes"]!.GetValue<long>() == 5 && issued["kind"]!.GetValue<string>() == "file");
        Check("a handle resolves to its path", handles.Resolve(id).Path == temp);
        var refused = false; try { handles.Resolve(id, directory: true); } catch (BridgeException e) { refused = e.Code == "HANDLE_KIND"; }
        Check("a file handle isn't a folder", refused);
        now += TimeSpan.FromMinutes(31);
        refused = false; try { handles.Resolve(id); } catch (BridgeException e) { refused = e.Code == "HANDLE_INVALID"; }
        Check("handles expire", refused);
        File.Delete(temp);

        Check("links are found among arguments", DeepLink.Find(["--flag", " cluster://open/projects "]) == "cluster://open/projects");
        Check("other schemes aren't links", !DeepLink.IsLink("https://example.com") && !DeepLink.IsLink("cluster://x\u0001"));
        Check("routes become open links", DeepLink.ForRoute("/project/abc") == "cluster://open/project/abc");
        Check("safe routes", DeepLink.SafeRoute("project/abc-1") && !DeepLink.SafeRoute("../etc") && !DeepLink.SafeRoute("a//b") && !DeepLink.SafeRoute("a b"));
        var bytes = SingleInstance.Encode(["cluster://open/a", "bad\nline", "x"]);
        Check("pipe messages round-trip", SingleInstance.Decode(bytes, bytes.Length) is ["cluster://open/a", "x"]);

        var name = "Cluster.Desktop.Test." + Guid.NewGuid().ToString("N")[..8];
        using (var first = SingleInstance.Claim([], name))
        {
            var got = new TaskCompletionSource<IReadOnlyList<string>>();
            first!.Received += args => got.TrySetResult(args);
            var second = await Task.Run(() => SingleInstance.Claim(["cluster://open/projects"], name));
            var arrived = await Task.WhenAny(got.Task, Task.Delay(5000)) == got.Task;
            Check("a second launch hands over and steps aside", second is null && arrived && got.Task.Result is ["cluster://open/projects"]);
        }

        // Git authors and lock owners become studio members.
        List<Person> studio = [new("1", "sam", "Sam Lee", null, "sam@studio.dev", null), new("2", "alex", null, "Alex", null, null)];
        Check("authors match by email first", People.Match(studio, "Someone Else", "SAM@studio.dev")?.Id == "1");
        Check("lock owners match by username", People.Match(studio, "alex", null)?.Id == "2");
        Check("names and email usernames match too", People.Match(studio, "Sam Lee", null)?.Id == "1" && People.Match(studio, "x", "alex@elsewhere.dev")?.Id == "2");
        Check("strangers stay strangers", People.Match(studio, "Nobody", "nobody@x.dev") is null);

        // A clone's remote on this server names its repository; other hosts don't.
        var studioServer = new Uri("https://cluster.studio.dev/");
        Check("a Cluster remote names its repository", Reviews.RemoteKey("https://cluster.studio.dev/git/raft-test.git", studioServer) == "raft-test");
        Check("remotes without .git work too", Reviews.RemoteKey("https://alex@cluster.studio.dev/git/raft", studioServer) == "raft");
        Check("other hosts aren't Cluster repositories", Reviews.RemoteKey("https://github.com/git/raft.git", studioServer) is null && Reviews.RemoteKey("git@cluster.studio.dev:raft.git", studioServer) is null);

        // A run that never closes cleanly counts toward the crash streak; a clean exit resets it.
        var crashFolder = Path.Combine(Path.GetTempPath(), $"crashes-{Guid.NewGuid():N}");
        var firstRun = CrashReports.Start(crashFolder);
        var secondRun = CrashReports.Start(crashFolder);
        Check("an unclean exit starts a crash streak", firstRun.CrashStreak == 0 && secondRun.CrashStreak == 1);
        secondRun.Write(new InvalidOperationException("boom"), "test");
        var (summary, sha) = secondRun.Summary();
        Check("the crash summary holds the crash", summary.Contains("boom") && sha.Length == 64 && System.Text.Json.Nodes.JsonNode.Parse(summary)?["crashStreak"]?.GetValue<int>() == 1);
        secondRun.CleanExit();
        Check("a clean exit resets the streak", CrashReports.Start(crashFolder).CrashStreak == 0);
        Directory.Delete(crashFolder, recursive: true);
    }
}
