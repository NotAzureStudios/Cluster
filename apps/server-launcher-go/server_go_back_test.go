package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// updatedServerFixture is a server one update later: 1.0.4 is installed and
// running, and 1.0.3 is what the updater kept.
func updatedServerFixture(t *testing.T) (string, string) {
	t.Helper()
	root, id := appRollbackFixture(t)
	database := filepath.Join(root, "data", "postgresql")
	put := func(path, contents string) {
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil { t.Fatal(err) }
		if err := os.WriteFile(path, []byte(contents), 0600); err != nil { t.Fatal(err) }
	}
	put(filepath.Join(database, "PG_VERSION"), "18\n")
	put(filepath.Join(database, "base", "1"), "before the update")
	if err := os.RemoveAll(filepath.Join(filepath.Dir(root), "UpdateRecovery", id)); err != nil { t.Fatal(err) }
	if _, err := copyColdPostgresSnapshot(root, id); err != nil { t.Fatal(err) }
	if err := preservePreviousServerOwner(root, id); err != nil { t.Fatal(err) }
	if err := capturePreviousPortableServerLauncher(root, id); err != nil { t.Fatal(err) }
	if err := captureServerApplicationRollback(root, id); err != nil { t.Fatal(err) }
	kept := filepath.Join(filepath.Dir(root), "Rollback", "previous-1")
	for _, name := range []string{"CLUSTER_RELEASE.json", "bin/ClusterServer.exe", "bin/previous.txt"} {
		if err := os.MkdirAll(filepath.Dir(filepath.Join(kept, name)), 0700); err != nil { t.Fatal(err) }
		if err := os.Rename(filepath.Join(root, name), filepath.Join(kept, name)); err != nil { t.Fatal(err) }
	}
	put(filepath.Join(root, "CLUSTER_RELEASE.json"), `{"schema":1,"managedInstaller":true,"releaseChannel":"stable","releaseCandidate":"1.0.4","releaseSequence":54}`)
	put(filepath.Join(root, "bin", "ClusterServer.exe"), "MZ-new")
	put(filepath.Join(database, "base", "1"), "after the update")
	return root, id
}

func TestGoingBackReturnsTheVersionAndDatabaseFromBeforeTheUpdate(t *testing.T) {
	root, id := updatedServerFixture(t)
	target, err := previousVersion(root, "")
	if err != nil || target.ID != id || target.Release != "1.0.3" { t.Fatalf("%+v %v", target, err) }
	var done []string
	changed, err := goBackToPreviousVersion(root, target, goBackSteps{
		Stop:     func() error { done = append(done, "stop"); return nil },
		Start:    func() error { done = append(done, "start "+serverReleaseName(root)); return nil },
		Progress: func(string, int) {},
	})
	if err != nil || !changed || strings.Join(done, ",") != "stop,start 1.0.3" { t.Fatalf("%v %v %v", changed, err, done) }
	if data, err := os.ReadFile(filepath.Join(root, "data", "postgresql", "base", "1")); err != nil || string(data) != "before the update" { t.Fatalf("%q %v", data, err) }
	if data, err := os.ReadFile(filepath.Join(filepath.Dir(root), "UpdateRecovery", id, "postgresql-after-failed-update", "base", "1")); err != nil || string(data) != "after the update" { t.Fatalf("the newer database must be kept: %q %v", data, err) }
	if _, err := os.Lstat(nativeServerUpdateHoldPath(root)); !os.IsNotExist(err) { t.Fatal("Cluster is still paused") }
	if _, err := previousVersion(root, ""); err == nil { t.Fatal("the same step back was offered twice") }
}

func TestGoingBackChangesNothingWhenItCannotFinish(t *testing.T) {
	root, id := updatedServerFixture(t)
	target, err := previousVersion(root, "")
	if err != nil { t.Fatal(err) }
	steps := goBackSteps{Stop: func() error { return errors.New("busy") }, Start: func() error { return nil }, Progress: func(string, int) {}}
	if changed, err := goBackToPreviousVersion(root, target, steps); err == nil || changed || serverReleaseName(root) != "1.0.4" { t.Fatal("a Server that wouldn't stop was changed") }
	if _, err := os.Lstat(nativeServerUpdateHoldPath(root)); !os.IsNotExist(err) { t.Fatal("Cluster was left paused") }
	stopped := false
	steps.Stop = func() error { stopped = true; return nil }
	if err := os.WriteFile(filepath.Join(filepath.Dir(root), "UpdateRecovery", id, "postgresql", "base", "1"), []byte("damaged"), 0600); err != nil { t.Fatal(err) }
	if changed, err := goBackToPreviousVersion(root, target, steps); err == nil || changed || stopped { t.Fatal("a damaged copy must be refused before Cluster stops") }
}

func TestNoEarlierVersionIsOfferedOnAFreshInstall(t *testing.T) {
	root, _ := appRollbackFixture(t)
	if target, err := previousVersion(root, ""); err == nil { t.Fatalf("%+v", target) }
}
