// Renders the app's screens to PNG with a real Git engine and a sample Unreal-style
// repository. Usage: Screens <output folder> <path to cluster-workstation-service>
using System.Diagnostics;
using Avalonia;
using Avalonia.Headless;
using Avalonia.Threading;
using Cluster.Desktop;
using Cluster.Desktop.Core;
using Cluster.Desktop.Features.Shell;

namespace Screens;

public static class Program
{
    public static AppBuilder BuildAvaloniaApp() =>
        AppBuilder.Configure<App>().UseSkia().UseHeadless(new AvaloniaHeadlessPlatformOptions { UseHeadlessDrawing = false });

    public static int Main(string[] args)
    {
        var output = Path.GetFullPath(args[0]);
        var engineExe = Path.GetFullPath(args[1]);
        Directory.CreateDirectory(output);
        var root = Directory.CreateTempSubdirectory("cluster-screens").FullName;
        var engine = StartEngine(engineExe, root);
        try
        {
            var repo = Fixture.Create(Path.Combine(root, "Projects"));
            using var session = HeadlessUnitTestSession.StartNew(typeof(Program));
            return session.Dispatch(() => Capture(output, root, engineExe, repo), CancellationToken.None).GetAwaiter().GetResult();
        }
        finally
        {
            engine.Kill();
        }
    }

    static Process StartEngine(string exe, string root)
    {
        var state = Path.Combine(root, "engine");
        var start = new ProcessStartInfo(exe, ["--state-dir", state, "--discovery-file", Path.Combine(state, "endpoint.json")]) { UseShellExecute = false };
        // The Unreal plugin from this checkout, as the packaged app ships it next to the engine.
        var checkout = AppContext.BaseDirectory;
        while (checkout is not null && !Directory.Exists(Path.Combine(checkout, "integrations", "unreal"))) checkout = Path.GetDirectoryName(checkout);
        if (checkout is not null) start.Environment["CLUSTER_UNREAL_PLUGIN_DIR"] = Path.Combine(checkout, "integrations", "unreal", "ClusterSourceControl");
        return Process.Start(start)!;
    }

    static async Task<int> Capture(string output, string root, string engineExe, string repoFolder)
    {
        var host = new WorkstationHost(engineExe, Path.Combine(root, "engine", "endpoint.json"));
        var store = AppStore.Open(Path.Combine(root, "app"));
        var alex = new User("u1", "alex", "Alex", null, null, true);

        // Signed out.
        var signedOut = new ShellViewModel(new DesktopApp(store, null), host) { NeedsSignIn = true };
        signedOut.SignIn.Address = "cluster.example.dev";
        await Shoot(output, "01-sign-in", signedOut);

        // A repository with work in progress.
        var engine = await host.ConnectAsync();
        await engine.AttachFoundRepositoriesAsync(await engine.AddWorkspaceAsync(repoFolder));
        var shell = new ShellViewModel(new DesktopApp(store, null), host);
        await shell.EnterAsync(alex, "cluster.example.dev");
        shell.GoCommand.Execute(shell.Groups.SelectMany(g => g.Sections).First(s => s.Id == "source"));
        await shell.Repo!.RefreshAsync();
        shell.Repo.Message = "Raft physics and hero LODs";
        shell.Repo.Selected = shell.Repo.Files.First(f => f.Change.Path.EndsWith(".cpp", StringComparison.Ordinal));
        await Shoot(output, "02-changes-code", shell);

        shell.Repo.Selected = shell.Repo.Files.First(f => f.Change.Binary);
        await Shoot(output, "03-changes-asset", shell);

        shell.Page = Page.History;
        await Shoot(output, "04-history", shell);

        shell.Page = Page.Locks;
        await Shoot(output, "05-locks", shell);

        shell.Page = Page.Changes;
        shell.Adding = true;
        await Shoot(output, "06-add-repository", shell);
        shell.Adding = false;

        // A push the server refused because main only changes through review.
        shell.Repo.Error = "Protected branch; merge it through a review in Cluster.";
        shell.Repo.NeedsBranch = true;
        shell.Repo.NewBranch = "raft-physics";
        await Shoot(output, "07-protected-branch", shell);

        // Cluster's Unreal plugin, installed on its own when the repository was added; the
        // repository is missing Unreal's ignore and LFS rules.
        shell.Repo.Error = null;
        shell.Repo.NeedsBranch = false;
        for (var i = 0; i < 100; i++)
        {
            await shell.Repo.Unreal.LoadAsync();
            if (shell.Repo.Unreal.Projects.FirstOrDefault()?.Project.Plugin.State == "current") break;
            await Task.Delay(200);
        }
        await Shoot(output, "08-unreal-plugin", shell, OpenUnrealPanel);
        await shell.Repo.Unreal.Projects[0].AddRulesCommand.ExecuteAsync(null);
        shell.Repo.Selected = shell.Repo.Files.FirstOrDefault(f => f.Change.Path == ".gitignore") ?? shell.Repo.Selected;
        await Shoot(output, "09-unreal-rules-added", shell);

        // A folder dragged over from File Explorer, then dropped: a second repository, one that's
        // already here (by its .uproject), and a folder without any.
        shell.Dropping = true;
        await Shoot(output, "10-drop-folder", shell);
        shell.Dropping = false;
        var more = Path.Combine(root, "More");
        var tools = Path.Combine(more, "StudioTools");
        Directory.CreateDirectory(tools);
        Directory.CreateDirectory(Path.Combine(more, "Holiday photos"));
        using (var git = Process.Start(new ProcessStartInfo("git", ["init", "-q", "-b", "main"]) { WorkingDirectory = tools, UseShellExecute = false })!) git.WaitForExit();
        await shell.AddFoldersAsync([tools, Path.Combine(repoFolder, "AzureArchipelago.uproject")]);
        Expect("a dropped repository is listed", shell.Repos.Count == 2 && shell.Repos.Any(r => r.Name == "StudioTools"));
        Expect("one that's already here is selected, not added again", shell.SelectedRepo?.Name == "AzureArchipelago");
        await shell.AddFoldersAsync([Path.Combine(more, "Holiday photos")]);
        Expect("a folder without one says so and isn't kept", shell.EngineError == "No Git repository in Holiday photos." && shell.Repos.Count == 2 && (await engine.WorkspacesAsync()).Count == 2);
        await Shoot(output, "11-dropped", shell);

        // The taskbar button shows everything that's running at once.
        shell.App.ReportProgress("page", working: true, 20);
        shell.Job = new GitOperation("op", "sync", "running", null, null, 60, null, null, null);
        Expect("progress is taken together", shell.App.Progress == (true, 40));
        shell.Job = null;
        shell.App.ReportProgress("page", working: true, null);
        Expect("work without a percentage still shows", shell.App.Progress == (true, null));
        shell.App.ReportProgress("page", working: false, null);
        Expect("and nothing is left when it's done", shell.App.Progress == (false, null));

        Console.WriteLine($"Saved screens to {output}");
        return 0;
    }

    static void Expect(string what, bool ok)
    {
        if (!ok) throw new InvalidOperationException($"Failed: {what}");
        Console.WriteLine($"PASS {what}");
    }

    static void OpenUnrealPanel(MainWindow window)
    {
        if (Avalonia.Controls.ControlExtensions.FindControl<Avalonia.Controls.Button>(window, "UnrealPlugin") is { Flyout: { } flyout } button) flyout.ShowAt(button);
    }

    static async Task Shoot(string output, string name, ShellViewModel shell, Action<MainWindow>? prepare = null)
    {
        var window = new MainWindow { DataContext = shell, Width = 1280, Height = 800 };
        window.Show();
        Dispatcher.UIThread.RunJobs();
        prepare?.Invoke(window);
        for (var i = 0; i < 20; i++)
        {
            Dispatcher.UIThread.RunJobs();
            await Task.Delay(50);
        }
        window.CaptureRenderedFrame()?.Save(Path.Combine(output, name + ".png"));
        window.Close();
    }
}

/// <summary>A small Unreal-style project with history and changes in progress.</summary>
static class Fixture
{
    public static string Create(string parent)
    {
        var remote = Path.Combine(parent, ".remote", "AzureArchipelago.git");
        var repo = Path.Combine(parent, "AzureArchipelago");
        Directory.CreateDirectory(remote);
        Git(remote, "init", "--bare", "-b", "main");
        Git(parent, "clone", remote, repo);

        Write(repo, ".gitattributes", "*.uasset binary\n*.umap binary\n");
        Write(repo, "AzureArchipelago.uproject", "{ \"FileVersion\": 3, \"EngineAssociation\": \"5.6\" }\n");
        Write(repo, "Config/DefaultGame.ini", "[/Script/EngineSettings.GeneralProjectSettings]\nProjectName=Azure Archipelago\n");
        Write(repo, "Config/DefaultInput.ini", "[/Script/Engine.InputSettings]\n");
        Write(repo, "Source/Archipelago/RaftComponent.cpp", string.Join('\n',
            "#include \"RaftComponent.h\"", "", "void URaftComponent::TickComponent(float DeltaTime)", "{",
            "    const float Buoyancy = 980.f;", "    ApplyForce(FVector::UpVector * Buoyancy);", "}", ""));
        Binary(repo, "Content/Characters/Hero.uasset", 1);
        Binary(repo, "Content/Maps/Island.umap", 2);
        Commit(repo, "Alex", "Project setup", 6);

        Write(repo, "Source/Archipelago/RaftComponent.cpp", string.Join('\n',
            "#include \"RaftComponent.h\"", "", "void URaftComponent::TickComponent(float DeltaTime)", "{",
            "    const float Buoyancy = 980.f;", "    ApplyForce(FVector::UpVector * Buoyancy * DeltaTime);", "}", ""));
        Commit(repo, "Mara Quill", "Scale raft buoyancy by frame time", 3);
        Binary(repo, "Content/Maps/Island.umap", 3);
        Commit(repo, "Alex", "Dock lighting pass", 1);
        Git(repo, "push", "origin", "main");

        // Work in progress.
        Write(repo, "Source/Archipelago/RaftComponent.cpp", string.Join('\n',
            "#include \"RaftComponent.h\"", "#include \"WaterBody.h\"", "", "void URaftComponent::TickComponent(float DeltaTime)", "{",
            "    const float Depth = Water->DepthAt(GetComponentLocation());", "    const float Buoyancy = 980.f * FMath::Clamp(Depth / 50.f, 0.f, 1.f);",
            "    ApplyForce(FVector::UpVector * Buoyancy * DeltaTime);", "    ApplyDrag(0.35f);", "}", ""));
        Write(repo, "Source/Archipelago/FishingSpot.h", "#pragma once\n\nclass AFishingSpot;\n");
        Binary(repo, "Content/Characters/Hero.uasset", 4);
        File.Delete(Path.Combine(repo, "Config/DefaultInput.ini"));
        return repo;
    }

    static void Write(string repo, string path, string text)
    {
        var full = Path.Combine(repo, path);
        Directory.CreateDirectory(Path.GetDirectoryName(full)!);
        File.WriteAllText(full, text);
    }

    static void Binary(string repo, string path, int seed)
    {
        var bytes = new byte[2048];
        new Random(seed).NextBytes(bytes);
        var full = Path.Combine(repo, path);
        Directory.CreateDirectory(Path.GetDirectoryName(full)!);
        File.WriteAllBytes(full, bytes);
    }

    static void Commit(string repo, string author, string message, int hoursAgo)
    {
        Git(repo, "add", "-A");
        var when = DateTimeOffset.Now.AddHours(-hoursAgo).ToString("yyyy-MM-ddTHH:mm:sszzz");
        Git(repo, ["-c", $"user.name={author}", "-c", "user.email=team@example.dev", "commit", "-m", message, "--date", when], new() { ["GIT_COMMITTER_DATE"] = when });
    }

    static void Git(string cwd, params string[] args) => Git(cwd, args, new());

    static void Git(string cwd, string[] args, Dictionary<string, string> env)
    {
        var start = new ProcessStartInfo("git", args) { WorkingDirectory = cwd, UseShellExecute = false, RedirectStandardError = true, RedirectStandardOutput = true };
        foreach (var (key, value) in env) start.Environment[key] = value;
        using var git = Process.Start(start)!;
        git.WaitForExit();
        if (git.ExitCode != 0) throw new InvalidOperationException($"git {string.Join(' ', args)}: {git.StandardError.ReadToEnd()}");
    }
}
