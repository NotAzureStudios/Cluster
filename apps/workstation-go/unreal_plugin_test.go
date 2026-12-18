package main

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func writePluginT(t *testing.T, dir, version string) {
	t.Helper()
	writeT(t, dir, unrealPluginName+".uplugin", `{"FileVersion":3,"VersionName":"`+version+`","Modules":[{"Name":"ClusterSourceControl","Type":"EditorNoCommandlet"}]}`)
	writeT(t, dir, "Source/ClusterSourceControl/Private/Module.cpp", "// "+version)
	writeT(t, dir, "Intermediate/Build/junk.obj", "not copied")
}

func unrealServiceT(t *testing.T) (*service, repository, string) {
	t.Helper()
	root := t.TempDir()
	repoDir := filepath.Join(root, "Archipelago")
	gitT(t, root, "init", "-q", repoDir)
	writeT(t, repoDir, "Game/Archipelago.uproject", `{"FileVersion":3,"EngineAssociation":"5.8","Modules":[{"Name":"Archipelago","Type":"Runtime"}]}`)
	writeT(t, repoDir, "Tools/Sketch.uproject", `{"FileVersion":3,"EngineAssociation":"5.8"}`)
	repo := repository{ID: "repo-1", Name: "Archipelago", RelativePath: "Archipelago", RootPath: repoDir, Trust: "trusted"}
	if err := os.MkdirAll(filepath.Join(root, "state"), 0o700); err != nil {
		t.Fatal(err)
	}
	svc := &service{
		cfg: config{stateDir: filepath.Join(root, "state")}, statePath: filepath.Join(root, "state", "workspaces.json"), token: "test-token", startedAt: time.Now(),
		state:      persistedState{Schema: stateSchema, Workspaces: []workspace{{ID: "ws-1", Name: "Studio", RootPath: root, Repositories: []repository{repo}}}},
		candidates: map[string]candidate{}, operations: map[string]*operation{},
	}
	bundled := filepath.Join(root, "bundle", unrealPluginName)
	writePluginT(t, bundled, "0.3.0")
	t.Setenv("CLUSTER_UNREAL_PLUGIN_DIR", bundled)
	poll, engines, editor := unrealPollInterval, unrealEngines, unrealEditorOpen
	t.Cleanup(func() { unrealPollInterval, unrealEngines, unrealEditorOpen = poll, engines, editor })
	unrealPollInterval = 20 * time.Millisecond
	unrealEngines = func() []unrealEngine { return nil }
	unrealEditorOpen = func(string, string) bool { return false }
	// Background installs finish before the test's folders are removed.
	t.Cleanup(func() {
		for _, op := range svc.operationSnapshots() {
			waitOpT(t, svc, op)
		}
	})
	return svc, repo, bundled
}

func waitOpT(t *testing.T, svc *service, op *operation) *operation {
	t.Helper()
	deadline := time.Now().Add(20 * time.Second)
	for time.Now().Before(deadline) {
		if current := svc.operationByID(op.ID); current != nil && (current.State == "succeeded" || current.State == "failed" || current.State == "cancelled") {
			return current
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("operation %s did not finish", op.ID)
	return nil
}

func projectStatusT(t *testing.T, svc *service, rel string) map[string]any {
	t.Helper()
	out, _, err := svc.unrealProjectsList(map[string]any{})
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range out.(map[string]any)["projects"].([]map[string]any) {
		if p["project"] == rel {
			return p
		}
	}
	t.Fatalf("project %s not listed", rel)
	return nil
}

func pluginStateT(t *testing.T, svc *service, rel string) string {
	return projectStatusT(t, svc, rel)["plugin"].(map[string]any)["state"].(string)
}

func TestUnrealProjectsAreFoundInTrustedRepositories(t *testing.T) {
	svc, _, _ := unrealServiceT(t)
	game := projectStatusT(t, svc, "Game/Archipelago.uproject")
	if game["name"] != "Archipelago" || game["hasCode"] != true {
		t.Fatalf("unexpected project: %v", game)
	}
	if projectStatusT(t, svc, "Tools/Sketch.uproject")["hasCode"] != false {
		t.Fatal("a project without modules is Blueprint-only")
	}
	if got := pluginStateT(t, svc, "Game/Archipelago.uproject"); got != pluginNotInstalled {
		t.Fatalf("state = %s", got)
	}
	for key := range game {
		if strings.Contains(strings.ToLower(key), "path") && key != "project" {
			t.Fatalf("absolute paths must not leave the service: %s", key)
		}
	}
}

func TestInstallingThePluginIntoACodeProject(t *testing.T) {
	svc, repo, _ := unrealServiceT(t)
	out, code, err := svc.unrealPluginInstall(map[string]any{"repositoryId": repo.ID, "project": "Game/Archipelago.uproject"})
	if err != nil {
		t.Fatalf("%s: %v", code, err)
	}
	if done := waitOpT(t, svc, out.(map[string]any)["operation"].(*operation)); done.State != "succeeded" {
		t.Fatalf("install failed: %s", done.LastError)
	}
	plugin := filepath.Join(repo.RootPath, "Game", "Plugins", unrealPluginName)
	if pluginVersion(plugin) != "0.3.0" {
		t.Fatal("plugin not copied")
	}
	if _, err := os.Stat(filepath.Join(plugin, "Intermediate")); err == nil {
		t.Fatal("build output from elsewhere must not be copied")
	}
	if status := gitT(t, repo.RootPath, "status", "--porcelain", "--untracked-files=all"); strings.Contains(status, "Plugins/") || strings.Contains(status, "Saved/") {
		t.Fatalf("the plugin and the per-user provider choice must stay out of Git, even without Unreal ignore rules: %s", status)
	}
	exclude, _ := os.ReadFile(filepath.Join(repo.RootPath, ".git", "info", "exclude"))
	if strings.Count(string(exclude), "/Game/Plugins/ClusterSourceControl/") != 1 || !strings.Contains(string(exclude), "/Game/Saved/Config/") {
		t.Fatalf("exclude file: %s", exclude)
	}
	settings, _ := os.ReadFile(sourceControlSettingsPath(filepath.Join(repo.RootPath, "Game")))
	if !strings.Contains(string(settings), "[SourceControl.SourceControlSettings]\nProvider=Cluster") {
		t.Fatalf("Cluster should be the chosen provider: %s", settings)
	}
	status := projectStatusT(t, svc, "Game/Archipelago.uproject")["plugin"].(map[string]any)
	if status["state"] != pluginCurrent || status["managed"] != true || status["autoUpdate"] != true {
		t.Fatalf("status after install: %v", status)
	}
}

func TestAnotherChosenProviderIsLeftAlone(t *testing.T) {
	dir := t.TempDir()
	path := sourceControlSettingsPath(dir)
	writeT(t, filepath.Dir(path), filepath.Base(path), "[SourceControl.SourceControlSettings]\nProvider=Perforce\n")
	selectClusterProvider(dir)
	if data, _ := os.ReadFile(path); !strings.Contains(string(data), "Provider=Perforce") {
		t.Fatalf("someone's Perforce choice was overwritten: %s", data)
	}
	writeT(t, filepath.Dir(path), filepath.Base(path), "[SourceControl.SourceControlSettings]\nProvider=None\n")
	selectClusterProvider(dir)
	if data, _ := os.ReadFile(path); !strings.Contains(string(data), "Provider=Cluster") || strings.Contains(string(data), "None") {
		t.Fatalf("None should become Cluster: %s", data)
	}
	deselectClusterProvider(dir)
	if data, _ := os.ReadFile(path); !strings.Contains(string(data), "Provider=None") {
		t.Fatalf("removing the plugin should unset Cluster: %s", data)
	}
}

func TestUpdatesWaitForTheEditorAndRunAutomatically(t *testing.T) {
	svc, repo, bundled := unrealServiceT(t)
	out, _, _ := svc.unrealPluginInstall(map[string]any{"repositoryId": repo.ID, "project": "Game/Archipelago.uproject"})
	waitOpT(t, svc, out.(map[string]any)["operation"].(*operation))

	writePluginT(t, bundled, "0.4.0")
	if got := pluginStateT(t, svc, "Game/Archipelago.uproject"); got != pluginUpdate {
		t.Fatalf("state = %s, want update-available", got)
	}
	var open atomic.Bool
	open.Store(true)
	unrealEditorOpen = func(name, _ string) bool { return name == "Archipelago" && open.Load() }
	started := forProjectT(svc.updateUnrealPlugins(), "Archipelago")
	if len(started) != 1 {
		t.Fatalf("expected one automatic update, got %d", len(started))
	}
	time.Sleep(150 * time.Millisecond)
	if op := svc.operationByID(started[0].ID); op.Stage != "waiting" {
		t.Fatalf("the update should wait while the editor is open, stage = %s", op.Stage)
	}
	if again := forProjectT(svc.updateUnrealPlugins(), "Archipelago"); len(again) != 1 || again[0].ID != started[0].ID {
		t.Fatal("a second check must not start a second update for the same project")
	}
	if pluginVersion(filepath.Join(repo.RootPath, "Game", "Plugins", unrealPluginName)) != "0.3.0" {
		t.Fatal("files changed while the editor was open")
	}
	open.Store(false)
	if done := waitOpT(t, svc, started[0]); done.State != "succeeded" {
		t.Fatalf("update failed: %s", done.LastError)
	}
	if got := pluginStateT(t, svc, "Game/Archipelago.uproject"); got != pluginCurrent {
		t.Fatalf("state after update = %s", got)
	}

	writePluginT(t, bundled, "0.5.0")
	if _, _, err := svc.unrealPluginSettings(map[string]any{"repositoryId": repo.ID, "project": "Game/Archipelago.uproject", "autoUpdate": false}); err != nil {
		t.Fatal(err)
	}
	if started := forProjectT(svc.updateUnrealPlugins(), "Archipelago"); len(started) != 0 {
		t.Fatal("auto-update was turned off")
	}
}

func TestACopyClusterDidNotInstallIsNotUpdated(t *testing.T) {
	svc, repo, _ := unrealServiceT(t)
	writePluginT(t, filepath.Join(repo.RootPath, "Game", "Plugins", unrealPluginName), "0.1.0")
	if got := pluginStateT(t, svc, "Game/Archipelago.uproject"); got != pluginUnmanaged {
		t.Fatalf("state = %s", got)
	}
	if started := forProjectT(svc.updateUnrealPlugins(), "Archipelago"); len(started) != 0 {
		t.Fatal("a team's or developer's own copy must not be replaced automatically")
	}
}

func TestBlueprintOnlyProjectsGetABuildFromTheirEngine(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses a shell script in place of RunUAT")
	}
	svc, repo, _ := unrealServiceT(t)
	project := map[string]any{"repositoryId": repo.ID, "project": "Tools/Sketch.uproject"}

	out, _, _ := svc.unrealPluginInstall(project)
	if done := waitOpT(t, svc, out.(map[string]any)["operation"].(*operation)); done.State != "failed" || !strings.Contains(done.LastError, "Unreal Engine 5.8 isn't installed") {
		t.Fatalf("expected a missing-engine error, got %s: %s", done.State, done.LastError)
	}

	engine := t.TempDir()
	writeT(t, engine, "Engine/Build/Build.version", `{"MajorVersion":5,"MinorVersion":8,"PatchVersion":1}`)
	counter := filepath.Join(engine, "builds")
	writeT(t, engine, "Engine/Build/BatchFiles/RunUAT.sh", `#!/bin/sh
echo run >> "`+counter+`"
for arg in "$@"; do case "$arg" in -Package=*) pkg="${arg#-Package=}";; -Plugin=*) src="${arg#-Plugin=}";; esac; done
mkdir -p "$pkg/Binaries/Linux" && cp "$src" "$pkg/" && echo built > "$pkg/Binaries/Linux/libClusterSourceControl.so"
`)
	if err := os.Chmod(filepath.Join(engine, "Engine/Build/BatchFiles/RunUAT.sh"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("CLUSTER_UNREAL_ENGINES", "5.8="+engine)
	unrealEngines = discoverUnrealEngines
	if found := projectStatusT(t, svc, "Tools/Sketch.uproject")["engine"].(map[string]any); found["found"] != true || found["version"] != "5.8.1" {
		t.Fatalf("engine: %v", found)
	}
	out, _, _ = svc.unrealPluginInstall(project)
	if done := waitOpT(t, svc, out.(map[string]any)["operation"].(*operation)); done.State != "succeeded" {
		t.Fatalf("install failed: %s", done.LastError)
	}
	if _, err := os.Stat(filepath.Join(repo.RootPath, "Tools", "Plugins", unrealPluginName, "Binaries", "Linux", "libClusterSourceControl.so")); err != nil {
		t.Fatal("the engine's build should be installed")
	}
	// Reinstalling reuses the build made for this plugin and engine version.
	out, _, _ = svc.unrealPluginInstall(project)
	waitOpT(t, svc, out.(map[string]any)["operation"].(*operation))
	if runs, _ := os.ReadFile(counter); strings.Count(string(runs), "run") != 1 {
		t.Fatalf("expected one build, got %q", runs)
	}
}

func TestRemovingThePlugin(t *testing.T) {
	svc, repo, _ := unrealServiceT(t)
	project := map[string]any{"repositoryId": repo.ID, "project": "Game/Archipelago.uproject"}
	out, _, _ := svc.unrealPluginInstall(project)
	waitOpT(t, svc, out.(map[string]any)["operation"].(*operation))
	writeT(t, repo.RootPath, ".git/info/exclude", strings.Replace(string(mustReadT(t, filepath.Join(repo.RootPath, ".git", "info", "exclude"))), excludePluginNote, "*.log\n"+excludePluginNote, 1))
	out, _, _ = svc.unrealPluginRemove(project)
	if done := waitOpT(t, svc, out.(map[string]any)["operation"].(*operation)); done.State != "succeeded" {
		t.Fatalf("remove failed: %s", done.LastError)
	}
	if _, err := os.Stat(filepath.Join(repo.RootPath, "Game", "Plugins", unrealPluginName)); !os.IsNotExist(err) {
		t.Fatal("plugin still there")
	}
	exclude := string(mustReadT(t, filepath.Join(repo.RootPath, ".git", "info", "exclude")))
	if strings.Contains(exclude, "ClusterSourceControl") || strings.Contains(exclude, excludePluginNote) || !strings.Contains(exclude, "*.log") || !strings.Contains(exclude, excludeSettingsNote+"\n/Game/Saved/Config/") {
		t.Fatalf("only the plugin's line and note should go: %q", exclude)
	}
	if got := pluginStateT(t, svc, "Game/Archipelago.uproject"); got != pluginNotInstalled {
		t.Fatalf("state = %s", got)
	}
}

func TestReplacingKeepsTheOldCopyIfTheSwapFails(t *testing.T) {
	root := t.TempDir()
	writePluginT(t, filepath.Join(root, "new"), "2.0.0")
	target := filepath.Join(root, "Plugins", unrealPluginName)
	writePluginT(t, target, "1.0.0")
	if err := replaceDirectory(filepath.Join(root, "missing"), target); err == nil {
		t.Fatal("expected an error")
	}
	if pluginVersion(target) != "1.0.0" {
		t.Fatal("the installed copy must survive a failed update")
	}
	if err := replaceDirectory(filepath.Join(root, "new"), target); err != nil || pluginVersion(target) != "2.0.0" {
		t.Fatalf("replace: %v", err)
	}
	if entries, _ := os.ReadDir(filepath.Dir(target)); len(entries) != 1 {
		t.Fatalf("leftovers: %v", entries)
	}
}

func TestLauncherEnginesAndVersions(t *testing.T) {
	root := t.TempDir()
	engine := filepath.Join(root, "UE_5.8")
	writeT(t, engine, "Engine/Build/Build.version", `{"MajorVersion":5,"MinorVersion":8,"PatchVersion":0}`)
	dat := filepath.Join(root, "LauncherInstalled.dat")
	writeT(t, root, "LauncherInstalled.dat", `{"InstallationList":[{"InstallLocation":"`+filepath.ToSlash(engine)+`","AppName":"UE_5.8"},{"InstallLocation":"x","AppName":"Fortnite"}]}`)
	engines := launcherEngines(dat)
	if len(engines) != 1 || engines[0].Association != "5.8" || engines[0].Version != "5.8.0" {
		t.Fatalf("engines: %+v", engines)
	}
	for _, c := range []struct {
		a, b string
		want bool
	}{{"0.4.0", "0.3.9", true}, {"0.3.10", "0.3.9", true}, {"0.3.0", "0.3.0", false}, {"1.0", "1.0.1", false}, {"0.3.0", "", true}} {
		if got := newerVersion(c.a, c.b); got != c.want {
			t.Fatalf("newerVersion(%q, %q) = %v", c.a, c.b, got)
		}
	}
}

func forProjectT(ops []*operation, name string) []*operation {
	var out []*operation
	for _, op := range ops {
		if op.TargetLabel == name {
			out = append(out, op)
		}
	}
	return out
}

func TestThePluginIsInstalledIntoNewProjectsOnItsOwn(t *testing.T) {
	svc, repo, _ := unrealServiceT(t)
	project := map[string]any{"repositoryId": repo.ID, "project": "Game/Archipelago.uproject"}
	started := forProjectT(svc.updateUnrealPlugins(), "Archipelago")
	if len(started) != 1 {
		t.Fatalf("expected an automatic install, got %d", len(started))
	}
	if done := waitOpT(t, svc, started[0]); done.State != "succeeded" {
		t.Fatalf("automatic install failed: %s", done.LastError)
	}
	if got := pluginStateT(t, svc, "Game/Archipelago.uproject"); got != pluginCurrent {
		t.Fatalf("state = %s", got)
	}

	// Removed by a person: it stays removed.
	out, _, _ := svc.unrealPluginRemove(project)
	waitOpT(t, svc, out.(map[string]any)["operation"].(*operation))
	if again := forProjectT(svc.updateUnrealPlugins(), "Archipelago"); len(again) != 0 {
		t.Fatal("a removed plugin must not come back on its own")
	}
	if removed := projectStatusT(t, svc, "Game/Archipelago.uproject")["plugin"].(map[string]any)["removed"]; removed != true {
		t.Fatal("the project should show the plugin was removed")
	}
	// Installing by hand again works, and automatic updates resume.
	out, _, _ = svc.unrealPluginInstall(project)
	if done := waitOpT(t, svc, out.(map[string]any)["operation"].(*operation)); done.State != "succeeded" {
		t.Fatal(done.LastError)
	}
	if rec := svc.unreal().record(repo.ID + "|Game/Archipelago.uproject"); !rec.Managed || rec.Removed || !rec.AutoUpdate {
		t.Fatalf("record after reinstall: %+v", rec)
	}
}

func TestAFailedAutomaticInstallIsNotRetriedEveryFewMinutes(t *testing.T) {
	svc, repo, bundled := unrealServiceT(t)
	started := forProjectT(svc.updateUnrealPlugins(), "Sketch")
	if len(started) != 1 {
		t.Fatalf("expected an automatic install for the Blueprint-only project, got %d", len(started))
	}
	if done := waitOpT(t, svc, started[0]); done.State != "failed" {
		t.Fatal("expected it to fail without an engine")
	}
	plugin := projectStatusT(t, svc, "Tools/Sketch.uproject")["plugin"].(map[string]any)
	if !strings.Contains(plugin["autoInstallError"].(string), "isn't installed") {
		t.Fatalf("the failure should be shown: %v", plugin)
	}
	if again := forProjectT(svc.updateUnrealPlugins(), "Sketch"); len(again) != 0 {
		t.Fatal("the same failure must not be retried on every check")
	}
	writePluginT(t, bundled, "0.4.0")
	if again := forProjectT(svc.updateUnrealPlugins(), "Sketch"); len(again) != 1 {
		t.Fatal("a newer plugin gets another try")
	} else {
		waitOpT(t, svc, again[0])
	}
	_ = repo
}

func TestTrustingARepositoryLooksForProjectsStraightAway(t *testing.T) {
	svc, repo, _ := unrealServiceT(t)
	svc.state.Workspaces[0].Repositories[0].Trust = "untrusted"
	if _, code, err := svc.setRepositoryTrust(map[string]any{"workspaceId": "ws-1", "repositoryId": repo.ID, "trusted": true}); err != nil {
		t.Fatalf("%s: %v", code, err)
	}
	select {
	case <-svc.unreal().kick:
	default:
		t.Fatal("trusting a repository should wake the plugin installer")
	}
}

func TestUnrealRulesAreCheckedWithGit(t *testing.T) {
	svc, repo, _ := unrealServiceT(t)
	project := map[string]any{"repositoryId": repo.ID, "project": "Game/Archipelago.uproject"}
	rules := projectStatusT(t, svc, "Game/Archipelago.uproject")["rules"].(map[string]any)
	if rules["complete"] != false || len(rules["missingIgnores"].([]string)) != len(unrealIgnoreRules) || len(rules["missingLfs"].([]string)) != len(unrealLockable)+len(unrealBinary) {
		t.Fatalf("a bare repository is missing every rule: %v", rules)
	}

	// Rules written another way still count, and existing files keep their line endings.
	writeT(t, repo.RootPath, ".gitignore", "node_modules/\r\n**/Intermediate\r\n/Game/Binaries/\r\nSaved")
	writeT(t, repo.RootPath, ".gitattributes", "*.uasset filter=lfs diff=lfs merge=lfs -text\n*.png filter=lfs diff=lfs merge=lfs -text\n")
	rules = projectStatusT(t, svc, "Game/Archipelago.uproject")["rules"].(map[string]any)
	missing := strings.Join(rules["missingIgnores"].([]string), " ")
	if strings.Contains(missing, "Intermediate") || strings.Contains(missing, "Binaries") || strings.Contains(missing, "Saved") || !strings.Contains(missing, "DerivedDataCache/") {
		t.Fatalf("missing ignores: %s", missing)
	}
	lfs := strings.Join(rules["missingLfs"].([]string), "\n")
	if !strings.Contains(lfs, "*.uasset filter=lfs diff=lfs merge=lfs -text lockable") || strings.Contains(lfs, "*.png") {
		t.Fatalf("uasset needs lockable, png is already in LFS: %s", lfs)
	}

	if _, code, err := svc.unrealAddRules(project); err != nil {
		t.Fatalf("%s: %v", code, err)
	}
	if rules := projectStatusT(t, svc, "Game/Archipelago.uproject")["rules"].(map[string]any); rules["complete"] != true {
		t.Fatalf("after adding: %v", rules)
	}
	ignore := string(mustReadT(t, filepath.Join(repo.RootPath, ".gitignore")))
	if !strings.HasPrefix(ignore, "node_modules/\r\n**/Intermediate\r\n/Game/Binaries/\r\nSaved\r\n\r\n# Unreal Engine (added by Cluster)\r\n") || strings.Contains(strings.ReplaceAll(ignore, "\r\n", ""), "\n") {
		t.Fatalf("existing lines kept, new ones appended with the file's line endings: %q", ignore)
	}
	if status := gitT(t, repo.RootPath, "status", "--porcelain"); !strings.Contains(status, ".gitignore") || !strings.Contains(status, ".gitattributes") {
		t.Fatalf("the rules are changes to commit: %s", status)
	}
	if again, _, _ := svc.unrealAddRules(project); again == nil {
		t.Fatal("adding again should be a no-op")
	}
	if strings.Count(string(mustReadT(t, filepath.Join(repo.RootPath, ".gitignore"))), "added by Cluster") != 1 {
		t.Fatal("adding twice must not duplicate the rules")
	}
}

func mustReadT(t *testing.T, path string) []byte {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return data
}
