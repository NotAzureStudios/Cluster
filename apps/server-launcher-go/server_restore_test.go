package main

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestBackupsAreListedWithoutTheServer(t *testing.T) {
	dir := t.TempDir()
	write := func(name, body string) { if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0600); err != nil { t.Fatal(err) } }
	write("cluster-backup-a.json", `{"generationId":"a","createdAt":"2026-12-01T07:00:00Z","version":"2.6.0","reason":"scheduled","files":{"database":{"sizeBytes":10},"library":{"sizeBytes":32}}}`)
	write("cluster-backup-b.json", `{"generationId":"b","createdAt":"2026-12-02T07:00:00Z","version":"2.7.0","reason":"manual"}`)
	write("cluster-backup-b.config.json", `{"settings":{}}`)
	write("cluster-backup-broken.json", `{`)
	write("cluster-recovery-evidence-1.json", `{"manifestFileName":"cluster-backup-a.json","restoreDrill":{"ok":true}}`)
	backups := listServerBackups(dir)
	if len(backups) != 2 || backups[0].File != "cluster-backup-b.json" || backups[0].Tested || !backups[1].Tested || backups[1].SizeBytes != 42 {
		t.Fatalf("%+v", backups)
	}
	if listServerBackups(filepath.Join(dir, "missing")) != nil { t.Fatal("no folder, no backups") }
}

func TestARestoreRunsOnceAndOnlyWhenItWasJustAskedFor(t *testing.T) {
	root := t.TempDir()
	now := time.Now().UTC()
	if name, err := takeRestoreRequest(root, now); name != "" || err != nil { t.Fatal(name, err) }
	for _, bad := range []string{"../cluster-backup-a.json", "cluster-backup-a.json/..", "other.json", ""} {
		if requestServerRestore(root, bad) == nil { t.Fatalf("accepted %q", bad) }
	}
	if err := requestServerRestore(root, "cluster-backup-a.json"); err != nil { t.Fatal(err) }
	if name, err := takeRestoreRequest(root, now); name != "cluster-backup-a.json" || err != nil { t.Fatal(name, err) }
	if name, err := takeRestoreRequest(root, now); name != "" || err != nil { t.Fatal("a restore ran twice", name, err) }
	if err := requestServerRestore(root, "cluster-backup-a.json"); err != nil { t.Fatal(err) }
	if name, err := takeRestoreRequest(root, now.Add(time.Hour)); name != "" || err == nil { t.Fatal("an old request was honored") }
	if _, err := os.Stat(restoreRequestPath(root)); !os.IsNotExist(err) { t.Fatal("a refused request must not stay behind") }
}

func TestBackupFolderFollowsTheSetting(t *testing.T) {
	if got := serverBackupsDirectory("/srv/Server", nil); got != filepath.Join("/srv/Server", "data", "Backups") { t.Fatal(got) }
	if got := serverBackupsDirectory("/srv/Server", map[string]any{"backupsRootOverride": "Safe"}); got != filepath.Join("/srv/Server", "data", "Safe") { t.Fatal(got) }
}
