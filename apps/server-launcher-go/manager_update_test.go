package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestTheManagerKnowsWhenItRunsOutsideTheServerFolder(t *testing.T) {
	root := filepath.Join(t.TempDir(), "Cluster", "Server")
	for program, outside := range map[string]bool{
		filepath.Join(root, "bin", "ClusterServer.exe"):                          false,
		filepath.Join(filepath.Dir(root), "ServerTools", "ClusterServer.exe"):    true,
		filepath.Join(filepath.Dir(root), "Server2", "bin", "ClusterServer.exe"): true,
		filepath.Join(root, "..data", "ClusterServer.exe"):                       false,
	} {
		if managerIsOutside(root, program) != outside { t.Errorf("%s: want outside=%v", program, outside) }
	}
}

func TestAnInstallIsFollowedFromTheFirstStepToItsResult(t *testing.T) {
	now := time.Now()
	at := func(ago time.Duration) string { return now.Add(-ago).UTC().Format(time.RFC3339Nano) }
	backingUp := webServerUpdateStatus{State: "installing", Release: "2.9.0", Step: "Backing up the database", Progress: 35, UpdatedAt: at(20 * time.Minute)}
	if !updateIsActive(backingUp, now) || updateIsOver(backingUp, now) { t.Fatal("a long backup is still an update under way") }
	if band := bandForUpdate(backingUp); band.Title != "Updating to 2.9.0" || band.Step != "Backing up the database" || band.Percent != 35 { t.Fatalf("%+v", band) }
	backingUp.UpdatedAt = at(46 * time.Minute)
	if updateIsActive(backingUp, now) || !updateIsOver(backingUp, now) { t.Fatal("an update that went silent must be reported") }
	if updateIsOver(webServerUpdateStatus{State: "unknown"}, now) { t.Fatal("a half-written status isn't a result") }

	for _, item := range []struct { status webServerUpdateStatus; ok, retry bool }{
		{webServerUpdateStatus{State: "installed", Release: "2.9.0"}, true, false},
		{webServerUpdateStatus{State: "recovered", Message: "It failed."}, false, true},
		{webServerUpdateStatus{State: "failed", Message: "It failed."}, false, true},
		{webServerUpdateStatus{State: "recovered", WentBack: true, Message: "Went back."}, true, false},
		{webServerUpdateStatus{State: "failed", WentBack: true, Message: "Nothing changed."}, false, false},
		{webServerUpdateStatus{State: "blocked", Message: "Paused."}, false, false},
	} {
		if got := updateOutcome(item.status); got.OK != item.ok || got.Retry != item.retry || got.Text == "" { t.Errorf("%+v: %+v", item.status, got) }
	}
}

func TestDownloadsShowHowFarTheyAre(t *testing.T) {
	if band := bandForDownload("Downloading the update, 43%"); band == nil || band.Percent != 43 { t.Fatalf("%+v", band) }
	if band := bandForDownload("Checking for updates"); band != nil { t.Fatalf("%+v", band) }
}

func TestAProgramHoldingTheServerFolderIsNamed(t *testing.T) {
	reason := plainUpdateReason("installer failed: exit 1 (output: Cluster Server has active processes (4120 node.exe, 5000 node.exe, 880 Code.exe). Stop it before updating)")
	if reason != "the Server folder is still in use by node.exe, Code.exe. Close it and try again" { t.Fatal(reason) }
	if plainUpdateReason("disk full") != "disk full" { t.Fatal("other reasons stay as they are") }
}

func TestAnUpdateIsNotAFailureToStart(t *testing.T) {
	rows := managerRows(managerFacts{Now: time.Now(), Service: true, UpdaterReady: true, Running: true, LastBackup: &serverBackup{CreatedAt: time.Now()}, DiskFree: 1 << 40, DiskTotal: 1 << 41, Failure: "stopped", Band: &updateBand{Title: "Updating to 2.9.0"}})
	if rows[rowProblems].Tone == toneBad || rows[rowUpdates].Detail != "Updating to 2.9.0" || rows[rowUpdates].Action+rows[rowBackup].Action+rows[rowStorage].Action != "" { t.Fatalf("%+v", rows) }
}

// secondUpdate installs 1.0.5 over the fixture's 1.0.4, keeping that too.
func secondUpdate(t *testing.T, root string) string {
	t.Helper()
	const id = "22222222-2222-4222-8222-222222222222"
	parent := filepath.Dir(root)
	if !serverUpdateIDPattern.MatchString(id) { t.Fatal("the fixture's update ID isn't valid") }
	if _, err := copyColdPostgresSnapshot(root, id); err != nil { t.Fatal(err) }
	if err := preservePreviousServerOwner(root, id); err != nil { t.Fatal(err) }
	if err := capturePreviousPortableServerLauncher(root, id); err != nil { t.Fatal(err) }
	if err := captureServerApplicationRollback(root, id); err != nil { t.Fatal(err) }
	kept := filepath.Join(parent, "Rollback", "previous-2")
	for _, name := range []string{"CLUSTER_RELEASE.json", "bin/ClusterServer.exe"} {
		if err := os.MkdirAll(filepath.Dir(filepath.Join(kept, name)), 0700); err != nil { t.Fatal(err) }
		if err := os.Rename(filepath.Join(root, name), filepath.Join(kept, name)); err != nil { t.Fatal(err) }
	}
	if err := os.WriteFile(filepath.Join(root, "CLUSTER_RELEASE.json"), []byte(`{"schema":1,"managedInstaller":true,"releaseChannel":"stable","releaseCandidate":"1.0.5","releaseSequence":55}`), 0600); err != nil { t.Fatal(err) }
	if err := os.WriteFile(filepath.Join(root, "bin", "ClusterServer.exe"), []byte("MZ-newest"), 0600); err != nil { t.Fatal(err) }
	if err := os.WriteFile(filepath.Join(root, "data", "postgresql", "base", "1"), []byte("after both updates"), 0600); err != nil { t.Fatal(err) }
	return id
}

func TestAnyKeptVersionCanBeGoneBackTo(t *testing.T) {
	root, first := updatedServerFixture(t)
	second := secondUpdate(t, root)
	kept := previousVersions(root)
	if len(kept) != 2 { t.Fatalf("%+v", kept) }
	names := []string{}
	for _, version := range kept { names = append(names, version.ID+"="+version.Release) }
	if all := strings.Join(names, " "); !strings.Contains(all, first+"=1.0.3") || !strings.Contains(all, second+"=1.0.4") { t.Fatal(all) }

	target, err := previousVersion(root, first)
	if err != nil { t.Fatal(err) }
	changed, err := goBackToPreviousVersion(root, target, goBackSteps{Stop: func() error { return nil }, Start: func() error { return nil }, Progress: func(string, int) {}})
	if err != nil || !changed || serverReleaseName(root) != "1.0.3" { t.Fatalf("%v %v %s", changed, err, serverReleaseName(root)) }
	if data, err := os.ReadFile(filepath.Join(root, "data", "postgresql", "base", "1")); err != nil || string(data) != "before the update" { t.Fatalf("%q %v", data, err) }
	// 1.0.4 is newer than what's installed now, so it's no longer a step back.
	if kept := previousVersions(root); len(kept) != 0 { t.Fatalf("%+v", kept) }
}

func TestUpdateFailureNamesTheStepThatFailed(t *testing.T) {
	broken := errors.New("starting: The database couldn't be updated: 20270101_cards: division by zero")
	if step, message := updateFailureMessage("3.2.9", serverUpdateTransactionResult{Phase: updatePhaseRecovered, Err: broken, Recovered: true}); step != "Starting Cluster" || message != "3.2.9 failed while starting Cluster: The database couldn't be updated: 20270101_cards: division by zero. The previous version is running." {
		t.Fatalf("%q %q", step, message)
	}
	if _, message := updateFailureMessage("3.2.9", serverUpdateTransactionResult{Phase: updatePhaseBlocked, Err: errors.New("disk full.")}); !strings.HasSuffix(message, "3.2.9 failed and couldn't be undone: disk full. Cluster is paused.") {
		t.Fatal(message)
	}
}
