package main

// Cluster's Unreal plugin, installed into Unreal projects found in trusted
// repositories and kept up to date with the plugin that ships next to this
// service. The plugin is copied into <Project>/Plugins on this computer only
// (excluded from Git locally), and swapped only while Unreal Editor has the
// project closed. Projects with C++ get the source and build it with the
// project; Blueprint-only projects get a build made with their engine.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

const unrealPluginName = "ClusterSourceControl"

// A project's plugin state, as the desktop app shows it.
const (
	pluginNotInstalled = "not-installed"
	pluginCurrent      = "current"
	pluginUpdate       = "update-available"
	pluginUnmanaged    = "unmanaged" // a copy Cluster didn't install (committed by the team, or a dev build)
)

type unrealEngine struct {
	Association string // what .uproject files name: "5.4", or a source build's {GUID}
	Version     string
	Root        string
}

type unrealProjectFile struct {
	EngineAssociation string            `json:"EngineAssociation"`
	Modules           []json.RawMessage `json:"Modules"`
}

type unrealPluginRecord struct {
	Managed    bool `json:"managed"`
	AutoUpdate bool `json:"autoUpdate"`
	// Removed: someone removed the plugin here, so it isn't installed again on its own.
	Removed bool `json:"removed,omitempty"`
	// An automatic install of this plugin version failed; it isn't retried until a newer one.
	FailedVersion string `json:"failedVersion,omitempty"`
	FailedError   string `json:"failedError,omitempty"`
}

func (r unrealPluginRecord) worthKeeping() bool {
	return r.Managed || r.Removed || r.FailedVersion != ""
}

type unrealPluginState struct {
	Schema   int                           `json:"schema"`
	Projects map[string]unrealPluginRecord `json:"projects"`
}

type unrealManager struct {
	mu       sync.Mutex
	path     string
	state    unrealPluginState
	inFlight map[string]string // project key → operation id
	kick     chan struct{}
}

// kickNow asks the background loop to look for projects now (a repository was just added).
func (m *unrealManager) kickNow() {
	select {
	case m.kick <- struct{}{}:
	default:
	}
}

type unrealProject struct {
	repo        repository
	key         string
	relative    string // the .uproject, relative to the repository, with forward slashes
	file        string
	name        string
	association string
	hasCode     bool
}

// Overridable in tests.
var (
	unrealEditorOpen   = editorHasProjectOpen
	unrealEngines      = discoverUnrealEngines
	unrealPollInterval = 5 * time.Second
)

func (s *service) unreal() *unrealManager {
	s.unrealOnce.Do(func() {
		m := &unrealManager{path: filepath.Join(s.cfg.stateDir, "unreal-plugins.json"), inFlight: map[string]string{}, kick: make(chan struct{}, 1)}
		m.state = unrealPluginState{Schema: 1, Projects: map[string]unrealPluginRecord{}}
		if data, err := os.ReadFile(m.path); err == nil {
			_ = json.Unmarshal(data, &m.state)
			if m.state.Projects == nil {
				m.state.Projects = map[string]unrealPluginRecord{}
			}
		}
		s.unrealState = m
	})
	return s.unrealState
}

func (m *unrealManager) record(key string) unrealPluginRecord {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.state.Projects[key]
}

func (m *unrealManager) setRecord(key string, rec unrealPluginRecord) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if !rec.worthKeeping() {
		delete(m.state.Projects, key)
	} else {
		m.state.Projects[key] = rec
	}
	data, err := json.MarshalIndent(m.state, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(m.path), 0o700); err != nil {
		return err
	}
	tmp := m.path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, m.path)
}

// bundledUnrealPlugin is the plugin shipped with this service.
func bundledUnrealPlugin() string {
	if dir := os.Getenv("CLUSTER_UNREAL_PLUGIN_DIR"); dir != "" {
		return dir
	}
	exe, err := os.Executable()
	if err != nil {
		return ""
	}
	return filepath.Join(filepath.Dir(exe), "unreal", unrealPluginName)
}

func pluginVersion(dir string) string {
	data, err := os.ReadFile(filepath.Join(dir, unrealPluginName+".uplugin"))
	if err != nil {
		return ""
	}
	var plugin struct {
		VersionName string `json:"VersionName"`
	}
	if json.Unmarshal(data, &plugin) != nil {
		return ""
	}
	return plugin.VersionName
}

// newerVersion reports whether a is a later dotted version than b.
func newerVersion(a, b string) bool {
	pa, pb := strings.Split(a, "."), strings.Split(b, ".")
	for i := 0; i < len(pa) || i < len(pb); i++ {
		var x, y int
		if i < len(pa) {
			x, _ = strconv.Atoi(pa[i])
		}
		if i < len(pb) {
			y, _ = strconv.Atoi(pb[i])
		}
		if x != y {
			return x > y
		}
	}
	return false
}

// unrealProjectsIn finds .uproject files a few levels into a repository.
func unrealProjectsIn(repo repository) []unrealProject {
	var found []unrealProject
	rootDepth := strings.Count(filepath.Clean(repo.RootPath), string(os.PathSeparator))
	_ = filepath.WalkDir(repo.RootPath, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if d.IsDir() {
			switch d.Name() {
			case ".git", "Binaries", "Intermediate", "Saved", "DerivedDataCache", "Plugins", "Content", "node_modules":
				if path != repo.RootPath {
					return filepath.SkipDir
				}
			}
			if strings.Count(path, string(os.PathSeparator))-rootDepth > 3 {
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.EqualFold(filepath.Ext(path), ".uproject") {
			return nil
		}
		rel, _ := filepath.Rel(repo.RootPath, path)
		rel = filepath.ToSlash(rel)
		project := unrealProject{repo: repo, key: repo.ID + "|" + rel, relative: rel, file: path, name: strings.TrimSuffix(filepath.Base(path), filepath.Ext(path))}
		var parsed unrealProjectFile
		if data, err := os.ReadFile(path); err == nil && json.Unmarshal(data, &parsed) == nil {
			project.association = parsed.EngineAssociation
			project.hasCode = len(parsed.Modules) > 0
		}
		if info, err := os.Stat(filepath.Join(filepath.Dir(path), "Source")); err == nil && info.IsDir() {
			project.hasCode = true
		}
		found = append(found, project)
		return nil
	})
	return found
}

func (p unrealProject) pluginDir() string {
	return filepath.Join(filepath.Dir(p.file), "Plugins", unrealPluginName)
}

func (s *service) trustedUnrealProjects() []unrealProject {
	s.mu.RLock()
	var repos []repository
	for _, ws := range s.state.Workspaces {
		for _, repo := range ws.Repositories {
			if repo.Trust == "trusted" {
				repos = append(repos, repo)
			}
		}
	}
	s.mu.RUnlock()
	var projects []unrealProject
	for _, repo := range repos {
		projects = append(projects, unrealProjectsIn(repo)...)
	}
	return projects
}

func (s *service) unrealProjectFromPayload(p map[string]any) (unrealProject, error) {
	repo, _, err := s.repoFromPayload(p)
	if err != nil {
		return unrealProject{}, err
	}
	want := stringFromInput(p, "project")
	for _, project := range unrealProjectsIn(repo) {
		if project.relative == want {
			return project, nil
		}
	}
	return unrealProject{}, errors.New("No Unreal project at that path in this repository.")
}

func engineFor(association string, engines []unrealEngine) *unrealEngine {
	for i := range engines {
		if strings.EqualFold(engines[i].Association, association) {
			return &engines[i]
		}
	}
	return nil
}

func (s *service) pluginStatus(project unrealProject, engines []unrealEngine) map[string]any {
	m := s.unreal()
	bundled := pluginVersion(bundledUnrealPlugin())
	installed := pluginVersion(project.pluginDir())
	rec := m.record(project.key)
	state := pluginNotInstalled
	switch {
	case installed == "":
	case !rec.Managed:
		state = pluginUnmanaged
	case newerVersion(bundled, installed):
		state = pluginUpdate
	default:
		state = pluginCurrent
	}
	engine := map[string]any{"association": project.association, "found": false}
	if e := engineFor(project.association, engines); e != nil {
		engine["found"] = true
		engine["version"] = e.Version
	}
	m.mu.Lock()
	opID := m.inFlight[project.key]
	m.mu.Unlock()
	autoError := ""
	if rec.FailedVersion == bundled {
		autoError = rec.FailedError
	}
	return map[string]any{
		"repositoryId": project.repo.ID, "repositoryName": project.repo.Name, "project": project.relative, "name": project.name, "hasCode": project.hasCode, "engine": engine,
		"pluginFolder": filepath.ToSlash(filepath.Join(filepath.Dir(filepath.FromSlash(project.relative)), "Plugins", unrealPluginName)),
		"plugin": map[string]any{"state": state, "installed": installed, "bundled": bundled, "managed": rec.Managed, "autoUpdate": rec.Managed && rec.AutoUpdate,
			"removed": rec.Removed, "autoInstallError": autoError},
		"rules":      s.unrealRepositoryRules(project),
		"editorOpen": unrealEditorOpen(project.name, project.file), "operationId": opID,
	}
}

func (s *service) unrealProjectsList(p map[string]any) (any, string, error) {
	engines := unrealEngines()
	only := stringFromInput(p, "repositoryId")
	projects := []map[string]any{}
	for _, project := range s.trustedUnrealProjects() {
		if only == "" || project.repo.ID == only {
			projects = append(projects, s.pluginStatus(project, engines))
		}
	}
	list := make([]map[string]any, 0, len(engines))
	for _, e := range engines {
		list = append(list, map[string]any{"association": e.Association, "version": e.Version})
	}
	return map[string]any{"projects": projects, "engines": list, "bundled": pluginVersion(bundledUnrealPlugin())}, "", nil
}

func (s *service) unrealPluginInstall(p map[string]any) (any, string, error) {
	project, err := s.unrealProjectFromPayload(p)
	if err != nil {
		return nil, "UNREAL_PROJECT_NOT_FOUND", err
	}
	if pluginVersion(bundledUnrealPlugin()) == "" {
		return nil, "UNREAL_PLUGIN_MISSING", errors.New("This copy of Cluster doesn't include the Unreal plugin.")
	}
	return map[string]any{"operation": s.startUnrealOperation(project, "unreal.plugin.install", s.installUnrealPlugin)}, "", nil
}

func (s *service) unrealPluginRemove(p map[string]any) (any, string, error) {
	project, err := s.unrealProjectFromPayload(p)
	if err != nil {
		return nil, "UNREAL_PROJECT_NOT_FOUND", err
	}
	return map[string]any{"operation": s.startUnrealOperation(project, "unreal.plugin.remove", s.removeUnrealPlugin)}, "", nil
}

func (s *service) unrealPluginSettings(p map[string]any) (any, string, error) {
	project, err := s.unrealProjectFromPayload(p)
	if err != nil {
		return nil, "UNREAL_PROJECT_NOT_FOUND", err
	}
	rec := s.unreal().record(project.key)
	if !rec.Managed {
		return nil, "UNREAL_PLUGIN_NOT_MANAGED", errors.New("Install the plugin with Cluster first.")
	}
	rec.AutoUpdate = boolFromInput(p, "autoUpdate")
	if err := s.unreal().setRecord(project.key, rec); err != nil {
		return nil, "UNREAL_STATE_WRITE_FAILED", err
	}
	return s.pluginStatus(project, unrealEngines()), "", nil
}

// startUnrealOperation runs one install or removal per project at a time.
func (s *service) startUnrealOperation(project unrealProject, kind string, run func(context.Context, operationProgressReporter, unrealProject) error) *operation {
	m := s.unreal()
	m.mu.Lock()
	if id := m.inFlight[project.key]; id != "" {
		m.mu.Unlock()
		if op := s.operationByID(id); op != nil {
			return op
		}
		m.mu.Lock()
	}
	op := s.startOperation(kind, "", project.repo.ID, project.name, func(ctx context.Context, report operationProgressReporter) (any, error) {
		defer func() {
			m.mu.Lock()
			delete(m.inFlight, project.key)
			m.mu.Unlock()
		}()
		if err := run(ctx, report, project); err != nil {
			return nil, err
		}
		return s.pluginStatus(project, unrealEngines()), nil
	})
	m.inFlight[project.key] = op.ID
	m.mu.Unlock()
	return op
}

func (s *service) operationByID(id string) *operation {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if op := s.operations[id]; op != nil {
		return cloneOperation(op)
	}
	return nil
}

// waitForEditorClosed holds an install until Unreal Editor closes the project.
func waitForEditorClosed(ctx context.Context, report operationProgressReporter, project unrealProject, progress int) error {
	for unrealEditorOpen(project.name, project.file) {
		report("waiting", "Waiting for Unreal Editor to close "+project.name, progress)
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(unrealPollInterval):
		}
	}
	return nil
}

func (s *service) installUnrealPlugin(ctx context.Context, report operationProgressReporter, project unrealProject) error {
	bundled := bundledUnrealPlugin()
	version := pluginVersion(bundled)
	payload := bundled
	if !project.hasCode {
		// A Blueprint-only project can't build plugins itself: build one with its engine.
		engine := engineFor(project.association, unrealEngines())
		if engine == nil {
			return fmt.Errorf("Unreal Engine %s isn't installed on this computer.", displayAssociation(project.association))
		}
		built, err := s.buildUnrealPlugin(ctx, report, *engine, bundled, version)
		if err != nil {
			return err
		}
		payload = built
	}
	if err := waitForEditorClosed(ctx, report, project, 70); err != nil {
		return err
	}
	report("installing", "Installing the plugin", 85)
	if err := replaceDirectory(payload, project.pluginDir()); err != nil {
		return fmt.Errorf("Couldn't install the plugin (is Unreal Editor still open?): %w", err)
	}
	if err := excludeFromGit(project.repo.RootPath, project.pluginDir(), true, excludePluginNote); err != nil {
		return fmt.Errorf("The plugin is installed, but Git may show it as a change: %w", err)
	}
	// The provider choice lives in Saved/, which a repository without Unreal's ignore rules would commit.
	projectDir := filepath.Dir(project.file)
	_ = excludeFromGit(project.repo.RootPath, sourceControlSettingsPath(projectDir), false, excludeSettingsNote)
	selectClusterProvider(projectDir)
	rec := s.unreal().record(project.key)
	if !rec.Managed {
		rec = unrealPluginRecord{Managed: true, AutoUpdate: true}
	}
	rec.Removed, rec.FailedVersion, rec.FailedError = false, "", ""
	return s.unreal().setRecord(project.key, rec)
}

func (s *service) removeUnrealPlugin(ctx context.Context, report operationProgressReporter, project unrealProject) error {
	if err := waitForEditorClosed(ctx, report, project, 50); err != nil {
		return err
	}
	report("removing", "Removing the plugin", 80)
	if err := os.RemoveAll(project.pluginDir()); err != nil {
		return fmt.Errorf("Couldn't remove the plugin (is Unreal Editor still open?): %w", err)
	}
	_ = includeInGit(project.repo.RootPath, project.pluginDir(), true)
	deselectClusterProvider(filepath.Dir(project.file))
	return s.unreal().setRecord(project.key, unrealPluginRecord{Removed: true})
}

// buildUnrealPlugin packages the plugin with an engine, once per plugin and engine version.
func (s *service) buildUnrealPlugin(ctx context.Context, report operationProgressReporter, engine unrealEngine, source, version string) (string, error) {
	cache := filepath.Join(s.cfg.stateDir, "unreal", "builds", version, safeName(engine.Association+"-"+engine.Version))
	if pluginVersion(cache) == version {
		return cache, nil
	}
	uat := filepath.Join(engine.Root, "Engine", "Build", "BatchFiles", "RunUAT.sh")
	if runtime.GOOS == "windows" {
		uat = filepath.Join(engine.Root, "Engine", "Build", "BatchFiles", "RunUAT.bat")
	}
	if _, err := os.Stat(uat); err != nil {
		return "", fmt.Errorf("Unreal Engine %s has no build tools at %s.", engine.Version, filepath.Dir(uat))
	}
	staging := cache + ".building"
	_ = os.RemoveAll(staging)
	if err := os.MkdirAll(filepath.Dir(staging), 0o700); err != nil {
		return "", err
	}
	report("building", fmt.Sprintf("Building the plugin for Unreal %s (a few minutes)", engine.Version), 20)
	platform := map[string]string{"windows": "Win64", "darwin": "Mac", "linux": "Linux"}[runtime.GOOS]
	cmd := exec.CommandContext(ctx, uat, "BuildPlugin", "-Plugin="+filepath.Join(source, unrealPluginName+".uplugin"), "-Package="+staging, "-TargetPlatforms="+platform, "-Rocket")
	configureProcessTree(cmd)
	out, err := cmd.CombinedOutput()
	if err != nil {
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		return "", fmt.Errorf("Building the plugin failed. Blueprint-only projects need Visual Studio with C++ to build it: %s", tail(string(out), 2000))
	}
	_ = os.RemoveAll(cache)
	if err := os.Rename(staging, cache); err != nil {
		return "", err
	}
	return cache, nil
}

func displayAssociation(association string) string {
	if association == "" {
		return "(none set in the .uproject)"
	}
	return association
}

func safeName(value string) string {
	return strings.Map(func(r rune) rune {
		if r == '{' || r == '}' || r == '/' || r == '\\' || r == ':' || r == ' ' {
			return '_'
		}
		return r
	}, value)
}

// replaceDirectory swaps target for a copy of source; the old copy comes back if anything fails.
func replaceDirectory(source, target string) error {
	fresh := target + ".cluster-new"
	old := target + ".cluster-old"
	_ = os.RemoveAll(fresh)
	_ = os.RemoveAll(old)
	if err := copyTree(source, fresh); err != nil {
		_ = os.RemoveAll(fresh)
		return err
	}
	hadOld := false
	if _, err := os.Stat(target); err == nil {
		if err := os.Rename(target, old); err != nil {
			_ = os.RemoveAll(fresh)
			return err
		}
		hadOld = true
	}
	if err := os.Rename(fresh, target); err != nil {
		if hadOld {
			_ = os.Rename(old, target)
		}
		_ = os.RemoveAll(fresh)
		return err
	}
	_ = os.RemoveAll(old)
	return nil
}

// copyTree copies a plugin, leaving out build output that belongs to another machine.
func copyTree(source, target string) error {
	return filepath.WalkDir(source, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(source, path)
		if d.IsDir() && (d.Name() == "Intermediate" || d.Name() == "Saved") {
			return filepath.SkipDir
		}
		dest := filepath.Join(target, rel)
		if d.IsDir() {
			return os.MkdirAll(dest, 0o755)
		}
		in, err := os.Open(path)
		if err != nil {
			return err
		}
		defer in.Close()
		out, err := os.Create(dest)
		if err != nil {
			return err
		}
		if _, err := io.Copy(out, in); err != nil {
			out.Close()
			return err
		}
		return out.Close()
	})
}

const (
	excludePluginNote   = "# Cluster: Unreal plugin installed on this computer"
	excludeSettingsNote = "# Cluster: your revision control choice in Unreal"
)

// excludeFromGit keeps a path out of commits, on this computer only (.git/info/exclude).
func excludeFromGit(repoRoot, target string, isDir bool, note string) error {
	file, line := excludeEntry(repoRoot, target, isDir)
	if file == "" {
		return nil
	}
	data, _ := os.ReadFile(file)
	for _, existing := range strings.Split(string(data), "\n") {
		if strings.TrimSpace(existing) == line {
			return nil
		}
	}
	if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
		return err
	}
	text := string(data)
	if text != "" && !strings.HasSuffix(text, "\n") {
		text += "\n"
	}
	return os.WriteFile(file, []byte(text+note+"\n"+line+"\n"), 0o644)
}

// includeInGit takes back an exclude line Cluster added, with its note.
func includeInGit(repoRoot, target string, isDir bool) error {
	file, line := excludeEntry(repoRoot, target, isDir)
	data, err := os.ReadFile(file)
	if file == "" || err != nil {
		return nil
	}
	var kept []string
	for _, existing := range strings.Split(strings.TrimRight(string(data), "\n"), "\n") {
		if strings.TrimSpace(existing) == line {
			if n := len(kept); n > 0 && strings.HasPrefix(kept[n-1], "# Cluster: ") {
				kept = kept[:n-1]
			}
			continue
		}
		kept = append(kept, existing)
	}
	text := strings.Join(kept, "\n")
	if text != "" {
		text += "\n"
	}
	return os.WriteFile(file, []byte(text), 0o644)
}

func excludeEntry(repoRoot, target string, isDir bool) (string, string) {
	dotGit := gitDir(repoRoot)
	if dotGit == "" {
		return "", ""
	}
	// A worktree shares its exclude file with the main repository.
	if common, err := os.ReadFile(filepath.Join(dotGit, "commondir")); err == nil {
		dir := strings.TrimSpace(string(common))
		if !filepath.IsAbs(dir) {
			dir = filepath.Join(dotGit, dir)
		}
		dotGit = filepath.Clean(dir)
	}
	rel, err := filepath.Rel(repoRoot, target)
	if err != nil {
		return "", ""
	}
	line := "/" + filepath.ToSlash(rel)
	if isDir {
		line += "/"
	}
	return filepath.Join(dotGit, "info", "exclude"), line
}

// Source control settings are per user (Saved/), so choosing Cluster changes nothing for the team.
func sourceControlSettingsPath(projectDir string) string {
	platform := map[string]string{"windows": "WindowsEditor", "darwin": "MacEditor", "linux": "LinuxEditor"}[runtime.GOOS]
	return filepath.Join(projectDir, "Saved", "Config", platform, "SourceControlSettings.ini")
}

const sourceControlSection = "[SourceControl.SourceControlSettings]"

func currentProvider(text string) (string, bool) {
	inSection := false
	for _, line := range strings.Split(text, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "[") {
			inSection = line == sourceControlSection
			continue
		}
		if inSection && strings.HasPrefix(line, "Provider=") {
			return strings.TrimPrefix(line, "Provider="), true
		}
	}
	return "", false
}

// selectClusterProvider picks Cluster in Revision Control, unless another provider is already chosen.
func selectClusterProvider(projectDir string) {
	path := sourceControlSettingsPath(projectDir)
	data, _ := os.ReadFile(path)
	text := strings.ReplaceAll(string(data), "\r\n", "\n")
	provider, found := currentProvider(text)
	switch {
	case found && provider != "None" && provider != "":
		return
	case found:
		text = setProvider(text, "Cluster")
	case strings.Contains(text, sourceControlSection):
		text = strings.Replace(text, sourceControlSection, sourceControlSection+"\nProvider=Cluster", 1)
	default:
		if text != "" && !strings.HasSuffix(text, "\n") {
			text += "\n"
		}
		text += sourceControlSection + "\nProvider=Cluster\n"
	}
	_ = os.MkdirAll(filepath.Dir(path), 0o755)
	_ = os.WriteFile(path, []byte(text), 0o644)
}

func deselectClusterProvider(projectDir string) {
	path := sourceControlSettingsPath(projectDir)
	data, err := os.ReadFile(path)
	if err != nil {
		return
	}
	text := strings.ReplaceAll(string(data), "\r\n", "\n")
	if provider, _ := currentProvider(text); provider == "Cluster" {
		_ = os.WriteFile(path, []byte(setProvider(text, "None")), 0o644)
	}
}

func setProvider(text, provider string) string {
	lines := strings.Split(text, "\n")
	inSection := false
	for i, line := range lines {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "[") {
			inSection = trimmed == sourceControlSection
			continue
		}
		if inSection && strings.HasPrefix(trimmed, "Provider=") {
			lines[i] = "Provider=" + provider
		}
	}
	return strings.Join(lines, "\n")
}

// readEngineVersion reads Engine/Build/Build.version.
func readEngineVersion(root string) string {
	data, err := os.ReadFile(filepath.Join(root, "Engine", "Build", "Build.version"))
	if err != nil {
		return ""
	}
	var v struct{ MajorVersion, MinorVersion, PatchVersion int }
	if json.Unmarshal(data, &v) != nil || v.MajorVersion == 0 {
		return ""
	}
	return fmt.Sprintf("%d.%d.%d", v.MajorVersion, v.MinorVersion, v.PatchVersion)
}

// launcherEngines reads the Epic Games Launcher's list of installed engines.
func launcherEngines(datPath string) []unrealEngine {
	data, err := os.ReadFile(datPath)
	if err != nil {
		return nil
	}
	var list struct {
		InstallationList []struct {
			InstallLocation string `json:"InstallLocation"`
			AppName         string `json:"AppName"`
		} `json:"InstallationList"`
	}
	if json.Unmarshal(data, &list) != nil {
		return nil
	}
	var engines []unrealEngine
	for _, item := range list.InstallationList {
		if !strings.HasPrefix(item.AppName, "UE_") {
			continue
		}
		if version := readEngineVersion(item.InstallLocation); version != "" {
			engines = append(engines, unrealEngine{Association: strings.TrimPrefix(item.AppName, "UE_"), Version: version, Root: item.InstallLocation})
		}
	}
	return engines
}

// discoverUnrealEngines lists launcher installs, registered source builds, and
// CLUSTER_UNREAL_ENGINES (association=path entries separated by the path list separator).
func discoverUnrealEngines() []unrealEngine {
	var engines []unrealEngine
	add := func(e unrealEngine) {
		if engineFor(e.Association, engines) == nil {
			engines = append(engines, e)
		}
	}
	for _, entry := range filepath.SplitList(os.Getenv("CLUSTER_UNREAL_ENGINES")) {
		if association, root, ok := strings.Cut(entry, "="); ok {
			if version := readEngineVersion(root); version != "" {
				add(unrealEngine{Association: association, Version: version, Root: root})
			}
		}
	}
	if programData := os.Getenv("ProgramData"); programData != "" {
		for _, e := range launcherEngines(filepath.Join(programData, "Epic", "UnrealEngineLauncher", "LauncherInstalled.dat")) {
			add(e)
		}
	}
	for association, root := range registeredEngines() {
		if version := readEngineVersion(root); version != "" {
			add(unrealEngine{Association: association, Version: version, Root: root})
		}
	}
	return engines
}

// keepUnrealPluginsCurrent installs the plugin into Unreal projects in trusted
// repositories and keeps Cluster's copies current. Each install waits for Unreal
// Editor to close the project.
func (s *service) keepUnrealPluginsCurrent(first, every time.Duration) {
	m := s.unreal()
	timer := time.NewTimer(first)
	for {
		select {
		case <-timer.C:
		case <-m.kick:
			if !timer.Stop() {
				<-timer.C
			}
		}
		s.updateUnrealPlugins()
		timer.Reset(every)
	}
}

func (s *service) updateUnrealPlugins() []*operation {
	bundled := pluginVersion(bundledUnrealPlugin())
	if bundled == "" {
		return nil
	}
	var started []*operation
	for _, project := range s.trustedUnrealProjects() {
		rec := s.unreal().record(project.key)
		installed := pluginVersion(project.pluginDir())
		wanted := false
		switch {
		case rec.FailedVersion == bundled, rec.Removed:
			// Tried and failed, or someone removed it: wait for a person (or a newer plugin).
		case rec.Managed:
			wanted = rec.AutoUpdate && newerVersion(bundled, installed)
		default:
			// Not installed here yet; a copy someone else put there is left alone.
			wanted = installed == ""
		}
		if wanted {
			started = append(started, s.startUnrealOperation(project, "unreal.plugin.install", s.autoInstallUnrealPlugin))
		}
	}
	return started
}

// autoInstallUnrealPlugin is an install nobody clicked: a failure is remembered so it isn't retried every few minutes.
func (s *service) autoInstallUnrealPlugin(ctx context.Context, report operationProgressReporter, project unrealProject) error {
	err := s.installUnrealPlugin(ctx, report, project)
	if err != nil && !errors.Is(err, context.Canceled) {
		rec := s.unreal().record(project.key)
		rec.FailedVersion, rec.FailedError = pluginVersion(bundledUnrealPlugin()), err.Error()
		_ = s.unreal().setRecord(project.key, rec)
	}
	return err
}
