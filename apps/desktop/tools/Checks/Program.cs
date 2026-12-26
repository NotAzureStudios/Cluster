using Cluster.Desktop.Core.Library;

var failures = 0;
void Check(string name, bool ok) { Console.WriteLine($"{(ok ? "PASS" : "FAIL")} {name}"); if (!ok) failures++; }
LibraryEntry Entry(string id, string path, int revision = 1, bool folder = false, string? parent = null)
    => new(id, parent, folder ? "folder" : "file", path, 10, revision, null, null, true, $"/api/library/{id}/file", null);
Dictionary<string, MirrorItem> Seen(params MirrorItem[] items) => items.ToDictionary(i => i.Id);

// First sync: everything is new, folders before the files inside them.
var first = LibraryMirror.Plan(Seen(), [Entry("f2", "Art/Hero.png", parent: "d1"), Entry("d1", "Art", folder: true), Entry("f1", "Readme.md")]);
Check("first sync adds every item", first.Count == 3 && first.All(c => c is AddLocal));
Check("folders come before their files", first.OfType<AddLocal>().Select(a => a.Entry.Id).ToList().IndexOf("d1") < first.OfType<AddLocal>().Select(a => a.Entry.Id).ToList().IndexOf("f2"));

// Nothing changed: nothing to do.
var same = Seen(new("d1", "Art", 1, true), new("f2", "Art/Hero.png", 1, false));
Check("an unchanged Library plans nothing", LibraryMirror.Plan(same, [Entry("d1", "Art", folder: true), Entry("f2", "Art/Hero.png", parent: "d1")]).Count == 0);

// New contents on the server.
var refreshed = LibraryMirror.Plan(same, [Entry("d1", "Art", folder: true), Entry("f2", "Art/Hero.png", revision: 2, parent: "d1")]);
Check("a new revision refreshes the file", refreshed.Count == 1 && refreshed[0] is RefreshLocal r && r.Entry.Id == "f2");

// A folder renamed on the server moves once; its files ride along.
var renamed = LibraryMirror.Plan(same, [Entry("d1", "Characters", folder: true), Entry("f2", "Characters/Hero.png", parent: "d1")]);
Check("a renamed folder is one move", renamed.Count == 1 && renamed[0] is MoveLocal m && m.Entry.Id == "d1" && m.From == "Art");

// A file moved out of its folder while the folder was renamed.
var both = LibraryMirror.Plan(same, [Entry("d1", "Characters", folder: true), Entry("f2", "Hero.png")]);
Check("a file moved out of a renamed folder moves from its new place", both.OfType<MoveLocal>().Any(x => x.Entry.Id == "f2" && x.From == "Characters/Hero.png"));

// Removed on the server: children before their folder.
var removed = LibraryMirror.Plan(same, []);
Check("removals go deepest first", removed.Count == 2 && removed[0] is RemoveLocal { Item.Id: "f2" } && removed[1] is RemoveLocal { Item.Id: "d1" });

Check("Office lock files stay local", LibraryMirror.IsScratch("~$Budget.xlsx") && !LibraryMirror.IsScratch("Budget.xlsx"));
Check("conflict copies keep the extension", LibraryMirror.ConflictName("Hero.png", "Alex") == "Hero (conflicted copy from Alex).png");

// State survives a restart.
var file = Path.Combine(Path.GetTempPath(), $"mirror-{Guid.NewGuid():N}.json");
var state = new MirrorState { Items = same };
state.Save(file);
var loaded = MirrorState.Load(file);
Check("mirror state round-trips", loaded.Items.Count == 2 && loaded.At("art/hero.png")?.Id == "f2");
File.Delete(file);

await BridgeChecks.RunAsync(Check);
// Cloudflare refuses programs that don't name themselves, and its refusal isn't in Cluster's words.
var gate = new Gate();
using (var client = new Cluster.Desktop.Core.ServerClient(new Uri("https://cluster.test/"), "device", gate))
{
    var said = "";
    try { await client.RedeemAsync("code", "verifier"); } catch (Cluster.Desktop.Core.ApiException refusal) { said = refusal.Message; }
    Check("the app says what it is", gate.Agent.StartsWith("Cluster-Desktop/", StringComparison.Ordinal));
    Check("a refusal from Cloudflare says so", said == "Cloudflare blocked this app before it reached Cluster (403).");
}

// Signing in goes through the browser: only a hash of this app's secret leaves it.
{
    var folder = Path.Combine(Path.GetTempPath(), $"signin-{Guid.NewGuid():N}");
    var opened = new List<string>();
    var signIn = new Cluster.Desktop.Features.SignIn.SignInViewModel(Cluster.Desktop.Core.AppStore.Open(folder), (_, _) => Task.CompletedTask) { OpenBrowser = opened.Add, Address = "cluster.test" };
    signIn.SignInCommand.Execute(null);
    signIn.SignInCommand.Execute(null);
    Check("sign-in opens the server in the browser", opened.All(url => System.Text.RegularExpressions.Regex.IsMatch(url, "^https://cluster\\.test/#desktop-sign-in/[A-Za-z0-9_-]{43}$")) && signIn.Waiting);
    Check("every attempt has its own secret", opened.Count == 2 && opened[0] != opened[1]);
    signIn.Start("cluster.test", canCancel: false);
    await signIn.CompleteAsync(new string('a', 43));
    Check("a code nobody asked for is ignored", signIn.Error is null && !signIn.Busy);
    var code = new string('b', 43);
    Check("the browser's code is found in its link", Cluster.Desktop.Core.DeepLink.SignInCode($"cluster://sign-in/{code}") == code && Cluster.Desktop.Core.DeepLink.SignInCode("cluster://open/projects") is null);
    if (Directory.Exists(folder)) Directory.Delete(folder, recursive: true);
}

// Opening without a connection: who you were is kept until you sign out.
{
    var folder = Path.Combine(Path.GetTempPath(), $"offline-{Guid.NewGuid():N}");
    const string url = "https://cluster.test/";
    var alex = new Cluster.Desktop.Core.User("u1", "alex", "Alex", null, null, true);
    var store = Cluster.Desktop.Core.AppStore.Open(folder);
    store.SetSession(url, "cluster_session=x");
    store.SetLastUser(url, alex);
    Check("who you were survives a restart", Cluster.Desktop.Core.AppStore.Open(folder).LastUser(url) == alex);
    store.SetSession(url, null);
    Check("signing out forgets who you were", Cluster.Desktop.Core.AppStore.Open(folder).LastUser(url) is null);
    Check("only an unreachable server opens offline", new Cluster.Desktop.Core.ApiException(0, "OFFLINE", "").Retryable && new Cluster.Desktop.Core.ApiException(530, "HTTP_530", "").Retryable && !new Cluster.Desktop.Core.ApiException(401, "AUTH_REQUIRED", "").Retryable);
    Directory.Delete(folder, recursive: true);
}

// What the app does on this PC, and where its window was, survive a restart.
{
    var folder = Path.Combine(Path.GetTempPath(), $"place-{Guid.NewGuid():N}");
    var store = Cluster.Desktop.Core.AppStore.Open(folder);
    Check("closing keeps Cluster running unless you say otherwise", !store.QuitOnClose && store.Window is null);
    var place = new Cluster.Desktop.Core.AppStore.WindowPlace(-1200, 40, 1280, 800, true);
    (store.QuitOnClose, store.Window) = (true, place);
    var again = Cluster.Desktop.Core.AppStore.Open(folder);
    Check("this PC's settings and window place are kept", again.QuitOnClose && again.Window == place);
    Directory.Delete(folder, recursive: true);
}

await TransferChecks.RunAsync(Check);
await UpdateChecks.RunAsync(Check);

#if WINDOWS
if (args.Contains("--explorer")) failures += await ExplorerCheck.RunAsync(Check);
if (Array.IndexOf(args, "--app") is >= 0 and var at && at + 1 < args.Length) await AppCheck.RunAsync(args[at + 1], Check);
#endif

Console.WriteLine(failures == 0 ? "All checks passed" : $"{failures} checks failed");
return failures == 0 ? 0 : 1;

sealed class Gate : HttpMessageHandler
{
    public string Agent = "";
    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
    {
        Agent = request.Headers.UserAgent.ToString();
        var reply = new HttpResponseMessage(System.Net.HttpStatusCode.Forbidden) { Content = new StringContent("error code: 1010") };
        reply.Headers.TryAddWithoutValidation("Server", "cloudflare");
        return Task.FromResult(reply);
    }
}
