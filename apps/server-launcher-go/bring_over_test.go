package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestAnotherServersBackupCanBeBroughtOver(t *testing.T) {
	drive, root := t.TempDir(), t.TempDir()
	put := func(path, text string) {
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil { t.Fatal(err) }
		if err := os.WriteFile(path, []byte(text), 0o600); err != nil { t.Fatal(err) }
	}
	key := strings.Repeat("old-key-", 5)
	from := filepath.Join(drive, "Cluster backups 37d5746c")
	put(filepath.Join(from, "cluster-backup-b.json"), `{"createdAt":"2026-12-02T03:00:00Z","files":{"library":{"fileName":"cluster-backup-b.library.index"}},"signature":{"keyId":"`+secretKeyID(key)+`"}}`)
	put(filepath.Join(from, "cluster-backup-b.library.index"), "list")
	put(filepath.Join(from, "contents", "abc", "aa", "aaaa"), "file")
	put(filepath.Join(from, "contents", ".partial", "x"), "never")
	folder, backups, err := findBackups(drive)
	if err != nil || folder != from || len(backups) != 1 { t.Fatalf("%s %v %v", folder, backups, err) }
	if _, _, err := findBackups(root); err == nil { t.Fatal("an empty folder has none") }

	put(filepath.Join(drive, "Cluster recovery key abc.txt"), "Recovery key for Cluster\r\n\r\n"+key+"\r\n\r\nCLUSTER_SECRET_KEY_PREVIOUS="+key+"\r\n")
	got, err := readRecoveryKey(filepath.Join(drive, "Cluster recovery key abc.txt"))
	if err != nil || got != key { t.Fatalf("%q %v", got, err) }
	if manifest, err := readBackupManifest(from, "cluster-backup-b.json"); err != nil || manifest.Signature.KeyID != secretKeyID(got) { t.Fatalf("%+v %v", manifest, err) }
	put(filepath.Join(drive, "notes.txt"), "just some notes about the server, nothing else")
	if _, err := readRecoveryKey(filepath.Join(drive, "notes.txt")); err == nil { t.Fatal("notes aren't a key") }

	to := filepath.Join(root, "data", "Backups")
	percent := 0
	if err := copyBackupHere(from, to, "cluster-backup-b.json", func(p int) { percent = p }); err != nil { t.Fatal(err) }
	if data, err := os.ReadFile(filepath.Join(to, "contents", "abc", "aa", "aaaa")); err != nil || string(data) != "file" || percent != 100 { t.Fatalf("%q %v %d", data, err, percent) }
	if _, err := os.Stat(filepath.Join(to, "contents", ".partial", "x")); err == nil { t.Fatal("leftovers were copied") }
	_ = os.Remove(filepath.Join(from, "cluster-backup-b.library.index"))
	if err := copyBackupHere(from, t.TempDir(), "cluster-backup-b.json", func(int) {}); err == nil || !strings.Contains(err.Error(), "missing") { t.Fatal(err) }

	env := filepath.Join(root, "apps", "server", ".env")
	if err := acceptRecoveryKey(root, key); err == nil { t.Fatal("a server that never started has no key of its own yet") }
	put(env, "CLUSTER_SECRET_KEY="+strings.Repeat("n", 40)+"\nCLUSTER_SECRET_KEY_PREVIOUS=earlier-key-earlier-key-earlier-key\n")
	for range 2 { if err := acceptRecoveryKey(root, key); err != nil { t.Fatal(err) } }
	values := readEnvFile(env)
	if values["CLUSTER_SECRET_KEY"] != strings.Repeat("n", 40) || values["CLUSTER_SECRET_KEY_PREVIOUS"] != "earlier-key-earlier-key-earlier-key,"+key { t.Fatalf("%v", values) }
}
