package main

// Unreal projects need two sets of repository rules: .gitignore for the folders
// Unreal and IDEs generate, and .gitattributes so assets go to Git LFS and the
// ones that can't be merged are lockable. Repositories Cluster creates get both
// (the same lists as apps/server/src/domains/source-control/git-repository-runtime.ts);
// for others, Cluster checks with Git itself and adds only what's missing, as
// changes the person commits.

import (
	"errors"
	"os"
	"path"
	"path/filepath"
	"strings"
)

// Each rule, and a file it should match, relative to the project folder.
var unrealIgnoreRules = []struct{ pattern, sample string }{
	{"Binaries/", "Binaries/Win64/UnrealEditor-Game.dll"},
	{"DerivedDataCache/", "DerivedDataCache/Cache.ddp"},
	{"Intermediate/", "Intermediate/Build/Module.obj"},
	{"Saved/", "Saved/Logs/Game.log"},
	{".vs/", ".vs/Game/config.json"},
	{"*.sln", "Game.sln"},
	{"*.VC.db", "Game.VC.db"},
}

var (
	unrealLockable = []string{"uasset", "umap"}
	unrealBinary   = []string{"ubulk", "uexp", "upk", "udk", "fbx", "obj", "abc", "blend", "max", "ma", "mb", "psd", "tga", "exr", "hdr", "png", "jpg", "jpeg", "wav", "mp3", "ogg", "bank", "mp4", "mov", "ttf", "otf", "zip", "7z"}
)

type unrealRules struct {
	Ignore []string // .gitignore lines that are missing
	LFS    []string // .gitattributes lines that are missing
}

func (r unrealRules) output() map[string]any {
	return map[string]any{"missingIgnores": r.Ignore, "missingLfs": r.LFS, "complete": len(r.Ignore) == 0 && len(r.LFS) == 0}
}

func projectDirInRepo(project unrealProject) string {
	return path.Dir(project.relative)
}

func inProject(project unrealProject, rel string) string {
	if dir := projectDirInRepo(project); dir != "." {
		return dir + "/" + rel
	}
	return rel
}

// missingUnrealRules asks Git which rules don't apply yet, so rules written in any form count.
func (s *service) missingUnrealRules(project unrealProject) (unrealRules, error) {
	var rules unrealRules
	args := []string{"check-ignore", "--no-index", "--verbose", "--non-matching", "--"}
	for _, rule := range unrealIgnoreRules {
		args = append(args, inProject(project, rule.sample))
	}
	out, err := s.git(project.repo, gitReadTimeout, args...)
	if err != nil && strings.TrimSpace(out) == "" {
		return rules, err
	}
	notIgnored := map[string]bool{}
	for _, line := range strings.Split(out, "\n") {
		if source, file, ok := strings.Cut(line, "\t"); ok && source == "::" {
			notIgnored[file] = true
		}
	}
	for _, rule := range unrealIgnoreRules {
		if notIgnored[inProject(project, rule.sample)] {
			rules.Ignore = append(rules.Ignore, rule.pattern)
		}
	}

	args = []string{"check-attr", "filter", "lockable", "--"}
	all := append(append([]string{}, unrealLockable...), unrealBinary...)
	for _, ext := range all {
		args = append(args, inProject(project, "Content/Asset."+ext))
	}
	out, err = s.git(project.repo, gitReadTimeout, args...)
	if err != nil {
		return rules, err
	}
	lfs, lockable := map[string]bool{}, map[string]bool{}
	for _, line := range strings.Split(out, "\n") {
		parts := strings.SplitN(line, ": ", 3)
		if len(parts) != 3 {
			continue
		}
		ext := strings.TrimPrefix(path.Ext(parts[0]), ".")
		switch {
		case parts[1] == "filter" && parts[2] == "lfs":
			lfs[ext] = true
		case parts[1] == "lockable" && parts[2] == "set":
			lockable[ext] = true
		}
	}
	for _, ext := range unrealLockable {
		if !lfs[ext] || !lockable[ext] {
			rules.LFS = append(rules.LFS, "*."+ext+" filter=lfs diff=lfs merge=lfs -text lockable")
		}
	}
	for _, ext := range unrealBinary {
		if !lfs[ext] {
			rules.LFS = append(rules.LFS, "*."+ext+" filter=lfs diff=lfs merge=lfs -text")
		}
	}
	return rules, nil
}

func (s *service) unrealRepositoryRules(project unrealProject) map[string]any {
	rules, err := s.missingUnrealRules(project)
	if err != nil {
		return nil
	}
	return rules.output()
}

// unrealAddRules appends what's missing to the repository's .gitignore and .gitattributes.
func (s *service) unrealAddRules(p map[string]any) (any, string, error) {
	project, err := s.unrealProjectFromPayload(p)
	if err != nil {
		return nil, "UNREAL_PROJECT_NOT_FOUND", err
	}
	rules, err := s.missingUnrealRules(project)
	if err != nil {
		return nil, "GIT_RULES_CHECK_FAILED", err
	}
	// Patterns without a slash match anywhere, so the repository root covers every project.
	if err := appendRules(filepath.Join(project.repo.RootPath, ".gitignore"), "# Unreal Engine (added by Cluster)", rules.Ignore); err != nil {
		return nil, "GIT_RULES_WRITE_FAILED", err
	}
	if err := appendRules(filepath.Join(project.repo.RootPath, ".gitattributes"), "# Unreal Engine assets in Git LFS (added by Cluster)", rules.LFS); err != nil {
		return nil, "GIT_RULES_WRITE_FAILED", err
	}
	return s.pluginStatus(project, unrealEngines()), "", nil
}

func appendRules(file, header string, lines []string) error {
	if len(lines) == 0 {
		return nil
	}
	data, err := os.ReadFile(file)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	text := string(data)
	newline := "\n"
	if strings.Contains(text, "\r\n") {
		newline = "\r\n"
	}
	if text != "" && !strings.HasSuffix(text, "\n") {
		text += newline
	}
	if text != "" {
		text += newline
	}
	text += header + newline + strings.Join(lines, newline) + newline
	return os.WriteFile(file, []byte(text), 0o644)
}
