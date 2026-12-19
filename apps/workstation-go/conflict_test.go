package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// conflictRepo makes a repository where main and feature both changed A.txt, so a
// merge or rebase stops on it. Main says "mine", feature says "feature".
func conflictRepo(t *testing.T) (repository, string) {
	t.Helper()
	root := t.TempDir()
	gitT(t, root, "init", "-b", "main")
	gitT(t, root, "config", "user.name", "Cluster Test")
	gitT(t, root, "config", "user.email", "cluster@example.invalid")
	writeT(t, root, "A.txt", "base\n")
	gitT(t, root, "add", "A.txt")
	gitT(t, root, "commit", "-m", "base")
	gitT(t, root, "switch", "-c", "feature")
	writeT(t, root, "A.txt", "feature\n")
	gitT(t, root, "commit", "-am", "feature")
	gitT(t, root, "switch", "main")
	writeT(t, root, "A.txt", "mine\n")
	gitT(t, root, "commit", "-am", "mine")
	return repository{ID: "repo", RootPath: root, Trust: "trusted"}, root
}

// stopsOnConflict runs a command that's expected to stop on the conflict.
func stopsOnConflict(t *testing.T, root string, args ...string) {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = root
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0", "GIT_EDITOR=:")
	if out, err := cmd.CombinedOutput(); err == nil || !strings.Contains(string(out), "CONFLICT") {
		t.Fatalf("git %v should have stopped on a conflict: %v: %s", args, err, out)
	}
}

func readT(t *testing.T, root, rel string) string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(root, rel))
	if err != nil {
		t.Fatal(err)
	}
	return strings.TrimSpace(string(data))
}

func TestResolveConflictKeepsTheRightSide(t *testing.T) {
	cases := []struct {
		name, operation, action, want string
	}{
		{"merge keeps mine", "merge", "conflict.mine", "mine"},
		{"merge takes theirs", "merge", "conflict.theirs", "feature"},
		// Rebasing feature onto main: "mine" is the feature work being replayed.
		{"rebase keeps mine", "rebase", "conflict.mine", "feature"},
		{"rebase takes theirs", "rebase", "conflict.theirs", "mine"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			repo, root := conflictRepo(t)
			if c.operation == "merge" {
				stopsOnConflict(t, root, "merge", "feature")
			} else {
				gitT(t, root, "switch", "feature")
				stopsOnConflict(t, root, "rebase", "main")
			}
			svc := newTestService()
			if _, code, err := svc.resolveConflict(repo, c.action, "A.txt"); err != nil || code != "" {
				t.Fatalf("resolve failed: %s %v", code, err)
			}
			if got := readT(t, root, "A.txt"); got != c.want {
				t.Fatalf("A.txt = %q, want %q", got, c.want)
			}
			if unmerged := strings.TrimSpace(gitT(t, root, "diff", "--name-only", "--diff-filter=U")); unmerged != "" {
				t.Fatalf("still unmerged: %s", unmerged)
			}
			// Continuing finishes without waiting on an editor.
			if out, err := svc.gitWrite(repo, gitLocalTimeout, c.operation, "--continue"); err != nil {
				t.Fatalf("%s --continue failed: %v: %s", c.operation, err, out)
			}
			if state := recoveryState(repo, 0)["operation"]; state != "none" {
				t.Fatalf("still in a %v", state)
			}
		})
	}
}

func TestResolveConflictNeedsAFile(t *testing.T) {
	repo, _ := conflictRepo(t)
	if _, code, _ := newTestService().resolveConflict(repo, "conflict.mine", ""); code != "INVALID_PATH" {
		t.Fatalf("code = %q, want INVALID_PATH", code)
	}
}

func TestHistoryIncludesAuthorEmail(t *testing.T) {
	repo, _ := conflictRepo(t)
	result, code, err := newTestService().sourceHistory(repo, nil, 5)
	if err != nil || code != "" {
		t.Fatalf("history failed: %s %v", code, err)
	}
	entries := result.([]map[string]any)
	if len(entries) == 0 || entries[0]["authorEmail"] != "cluster@example.invalid" || entries[0]["summary"] != "mine" {
		t.Fatalf("unexpected history: %v", entries)
	}
}
