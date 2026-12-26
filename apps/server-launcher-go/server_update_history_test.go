package main

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestPruneUpdateHistoryKeepsNewestAndNeverFollowsLinks(t *testing.T) {
	parent := t.TempDir()
	root := filepath.Join(parent, "Server")
	live := filepath.Join(root, "packages", "shared")
	if err := os.MkdirAll(live, 0o755); err != nil { t.Fatal(err) }
	if err := os.WriteFile(filepath.Join(live, "keep.txt"), []byte("live"), 0o644); err != nil { t.Fatal(err) }
	base := time.Now().Add(-time.Hour)
	for i, name := range []string{"previous-1", "previous-2", "previous-3", "previous-4", "previous-5"} {
		dir := filepath.Join(parent, "Rollback", name, "node_modules")
		if err := os.MkdirAll(dir, 0o755); err != nil { t.Fatal(err) }
		if err := os.Symlink(live, filepath.Join(dir, "shared")); err != nil { t.Fatal(err) }
		stamp := base.Add(time.Duration(i) * time.Minute)
		_ = os.Chtimes(filepath.Join(parent, "Rollback", name), stamp, stamp)
	}
	old := filepath.Join(parent, "UpdateRecovery", "00000000-0000-0000-0000-000000000001")
	active := filepath.Join(parent, "UpdateRecovery", "00000000-0000-0000-0000-000000000002")
	newer := filepath.Join(parent, "UpdateRecovery", "00000000-0000-0000-0000-000000000003")
	between := filepath.Join(parent, "UpdateRecovery", "00000000-0000-0000-0000-000000000004")
	for i, dir := range []string{active, old, between, newer} {
		if err := os.MkdirAll(dir, 0o755); err != nil { t.Fatal(err) }
		stamp := base.Add(time.Duration(i) * time.Minute)
		_ = os.Chtimes(dir, stamp, stamp)
	}
	installer := filepath.Join(parent, "Cluster-Update-200100064-abc.exe")
	if err := os.WriteFile(installer, []byte("x"), 0o644); err != nil { t.Fatal(err) }

	if err := pruneUpdateHistory(root, "00000000-0000-0000-0000-000000000002"); err != nil { t.Fatal(err) }

	for name, want := range map[string]bool{"previous-1": false, "previous-2": false, "previous-3": true, "previous-4": true, "previous-5": true} {
		if _, err := os.Stat(filepath.Join(parent, "Rollback", name)); (err == nil) != want { t.Fatalf("%s kept=%v", name, err == nil) }
	}
	if _, err := os.Stat(filepath.Join(live, "keep.txt")); err != nil { t.Fatal("pruning followed a link into the live install") }
	if _, err := os.Stat(active); err != nil { t.Fatal("active recovery removed") }
	if _, err := os.Stat(newer); err != nil { t.Fatal("newest recovery removed") }
	if _, err := os.Stat(old); err == nil { t.Fatal("old recovery kept") }
	if _, err := os.Stat(installer); err == nil { t.Fatal("old installer kept") }

	hold := nativeServerUpdateHoldPath(root)
	_ = os.MkdirAll(filepath.Dir(hold), 0o755)
	_ = os.WriteFile(hold, []byte("{}"), 0o644)
	if err := pruneUpdateHistory(root, ""); err == nil { t.Fatal("pruned while an update held the Server") }
}
