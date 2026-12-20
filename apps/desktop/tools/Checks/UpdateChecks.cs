using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
using Cluster.Desktop.Core;

/// <summary>The updater against a stand-in feed: it only installs what the signed manifest names.</summary>
static class UpdateChecks
{
    public static async Task RunAsync(Action<string, bool> Check)
    {
        var folder = Path.Combine(Path.GetTempPath(), $"updates-{Guid.NewGuid():N}");
        var installer = RandomNumberGenerator.GetBytes(300_000);
        var feed = new Feed(installer);

        var current = new Updater(new Version(2, 5, 13), folder, _ => Task.FromResult(true), feed);
        Check("the same version offers nothing", await current.CheckAsync() is null);

        feed.Version = "2.5.14";
        var offer = await new Updater(new Version(2, 5, 13), folder, _ => Task.FromResult(true), feed).CheckAsync();
        Check("a newer version downloads its installer", offer is { Version: "2.5.14" } && File.ReadAllBytes(offer.InstallerPath).SequenceEqual(installer));
        var downloads = feed.InstallerDownloads;
        await new Updater(new Version(2, 5, 13), folder, _ => Task.FromResult(true), feed).CheckAsync();
        Check("an installer already here isn't downloaded again", feed.InstallerDownloads == downloads);

        var unsigned = false;
        try { await new Updater(new Version(2, 5, 13), folder, _ => Task.FromResult(false), feed).CheckAsync(); } catch (UpdateException) { unsigned = true; }
        Check("an unsigned feed is refused", unsigned);

        feed.Version = "2.5.15";
        feed.WrongHash = true;
        var tampered = false;
        try { await new Updater(new Version(2, 5, 13), folder, _ => Task.FromResult(true), feed).CheckAsync(); } catch (UpdateException) { tampered = true; }
        Check("an installer that doesn't match its checksum is refused and removed", tampered && !Directory.GetFiles(folder, "*2.5.15*").Any());

        feed.WrongHash = false;
        feed.Product = "cluster-server";
        var server = false;
        try { await new Updater(new Version(2, 5, 13), folder, _ => Task.FromResult(true), feed).CheckAsync(); } catch (UpdateException) { server = true; }
        Check("a server manifest is never a desktop update", server);
        Directory.Delete(folder, recursive: true);
    }

    sealed class Feed(byte[] installer) : HttpMessageHandler
    {
        public string Version = "2.5.13";
        public string Product = "cluster-desktop";
        public bool WrongHash;
        public int InstallerDownloads;

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            if (request.RequestUri!.AbsoluteUri == Updater.FeedUrl)
            {
                var manifest = new JsonObject
                {
                    ["schemaVersion"] = 1, ["product"] = Product, ["version"] = Version, ["channel"] = "stable", ["publishedAt"] = "2026-12-19T00:00:00Z",
                    ["artifacts"] = new JsonArray(new JsonObject
                    {
                        ["platform"] = "windows", ["arch"] = System.Runtime.InteropServices.RuntimeInformation.ProcessArchitecture == System.Runtime.InteropServices.Architecture.Arm64 ? "arm64" : "x64",
                        ["kind"] = "installer", ["version"] = Version, ["filename"] = $"Cluster-Desktop-Installer-{Version}-windows-x64.exe",
                        ["url"] = $"https://github.com/NotAzureStudios/Cluster/releases/download/desktop-v{Version}/Cluster-Desktop-Installer-{Version}-windows-x64.exe",
                        ["sha256"] = WrongHash ? new string('0', 64) : Convert.ToHexStringLower(SHA256.HashData(installer)), ["size"] = installer.Length,
                    }),
                    ["signature"] = "stand-in",
                };
                return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(manifest.ToJsonString(), Encoding.UTF8, "application/json") });
            }
            InstallerDownloads++;
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(installer) });
        }
    }
}
