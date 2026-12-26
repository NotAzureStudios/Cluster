package main

// Moving to a new PC. The new one gets the old one's backups, from the second
// copy or any drive they were copied to, and the key that opens them. The
// chosen backup is copied here first, because Cluster's service may not reach
// the drive it's on, and then restored like any other.
import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

var recoveryKeyLine = regexp.MustCompile(`(?m)^\s*CLUSTER_SECRET_KEY(?:_PREVIOUS)?=(\S+)\s*$`)

// readRecoveryKey takes the file Admin › Server saved, or one with just the key.
func readRecoveryKey(path string) (string, error) {
	info, err := os.Stat(path)
	if err != nil { return "", err }
	if info.Size() > 64*1024 { return "", errors.New("that isn't a recovery key file") }
	data, err := os.ReadFile(path)
	if err != nil { return "", err }
	key := strings.TrimSpace(string(data))
	if match := recoveryKeyLine.FindStringSubmatch(string(data)); match != nil { key = match[1] }
	if len(key) < 32 || len(key) > 512 || strings.ContainsAny(key, " \t\r\n,=") { return "", errors.New("that isn't a recovery key file") }
	return key, nil
}

// secretKeyID names a key without giving it away; it matches keyId in
// apps/server/src/core/crypto-service.ts.
func secretKeyID(key string) string {
	sum := sha256.Sum256([]byte("cluster-secret-id:v2:" + key))
	return hex.EncodeToString(sum[:])[:16]
}

// findBackups accepts the folder with the backups in it, or the one above.
func findBackups(folder string) (string, []serverBackup, error) {
	if backups := listServerBackups(folder); len(backups) > 0 { return folder, backups, nil }
	entries, err := os.ReadDir(folder)
	if err != nil { return "", nil, err }
	found, newest := "", []serverBackup(nil)
	for _, entry := range entries {
		if !entry.IsDir() || !(strings.HasPrefix(entry.Name(), "Cluster backups ") || strings.EqualFold(entry.Name(), "Backups")) { continue }
		if backups := listServerBackups(filepath.Join(folder, entry.Name())); len(backups) > 0 && (newest == nil || backups[0].CreatedAt.After(newest[0].CreatedAt)) { found, newest = filepath.Join(folder, entry.Name()), backups }
	}
	if newest == nil { return "", nil, errors.New("there are no Cluster backups in that folder") }
	return found, newest, nil
}

type backupManifest struct {
	Files     map[string]struct{ FileName string `json:"fileName"` } `json:"files"`
	Signature struct{ KeyID string `json:"keyId"` } `json:"signature"`
}

func readBackupManifest(folder, name string) (backupManifest, error) {
	var manifest backupManifest
	if !backupManifestName.MatchString(name) { return manifest, errors.New("that isn't a Cluster backup") }
	data, err := os.ReadFile(filepath.Join(folder, name))
	if err != nil { return manifest, err }
	return manifest, json.Unmarshal(data, &manifest)
}

// copyBackupHere brings one backup and the contents it may need. The contents
// are shared between backups; what this one doesn't use is cleared later.
func copyBackupHere(from, to, name string, progress func(percent int)) error {
	manifest, err := readBackupManifest(from, name)
	if err != nil { return err }
	type item struct { path string; size int64 }
	var items []item
	var total int64
	want := func(relative string, size int64) {
		if have, err := os.Stat(filepath.Join(to, relative)); err == nil && have.Size() == size { return }
		items, total = append(items, item{relative, size}), total+size
	}
	for _, file := range manifest.Files {
		if file.FileName == "" { continue }
		if filepath.Base(file.FileName) != file.FileName { return errors.New("the backup names a file outside its folder") }
		info, err := os.Stat(filepath.Join(from, file.FileName))
		if err != nil { return fmt.Errorf("part of the backup is missing: %s", file.FileName) }
		want(file.FileName, info.Size())
	}
	err = filepath.WalkDir(filepath.Join(from, "contents"), func(path string, entry fs.DirEntry, err error) error {
		if errors.Is(err, os.ErrNotExist) { return nil }
		if err == nil && entry.IsDir() && entry.Name() == ".partial" { return fs.SkipDir }
		if err != nil || entry.IsDir() || strings.HasPrefix(entry.Name(), ".") || strings.Contains(entry.Name(), ".partial") { return err }
		info, err := entry.Info()
		if err != nil { return err }
		relative, err := filepath.Rel(from, path)
		if err != nil { return err }
		want(relative, info.Size())
		return nil
	})
	if err != nil { return err }
	var copied int64
	last := -1
	for _, item := range items {
		if err := copyWhole(filepath.Join(from, item.path), filepath.Join(to, item.path), func(n int64) {
			copied += n
			if percent := int(copied * 100 / max(total, 1)); percent != last { last = percent; progress(percent) }
		}); err != nil { return err }
	}
	// Last, so a copy that was cut off is never taken for a backup.
	return copyWhole(filepath.Join(from, name), filepath.Join(to, name), func(int64) {})
}

type countingReader struct { io.Reader; count func(int64) }

func (r countingReader) Read(p []byte) (int, error) { n, err := r.Reader.Read(p); r.count(int64(n)); return n, err }

func copyWhole(source, dest string, count func(int64)) error {
	in, err := os.Open(source)
	if err != nil { return err }
	defer in.Close()
	if err := os.MkdirAll(filepath.Dir(dest), 0o700); err != nil { return err }
	partial := dest + ".partial-manager"
	out, err := os.OpenFile(partial, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil { return err }
	_, err = io.Copy(out, countingReader{in, count})
	if closing := out.Close(); err == nil { err = closing }
	if err == nil { err = os.Rename(partial, dest) }
	if err != nil { _ = os.Remove(partial) }
	return err
}

// acceptRecoveryKey lets this server open another one's backups and the
// protected settings inside them. Its own key stays the one it uses.
func acceptRecoveryKey(root, key string) error {
	file := filepath.Join(root, "apps", "server", ".env")
	values := readEnvFile(file)
	if values["CLUSTER_SECRET_KEY"] == key { return nil }
	known := []string{}
	for _, previous := range strings.Split(values["CLUSTER_SECRET_KEY_PREVIOUS"], ",") {
		if previous = strings.TrimSpace(previous); previous == key { return nil } else if previous != "" { known = append(known, previous) }
	}
	if len(values["CLUSTER_SECRET_KEY"]) < 32 { return errors.New("start Cluster once on this PC first") }
	values["CLUSTER_SECRET_KEY_PREVIOUS"] = strings.Join(append(known, key), ",")
	return writeEnvFile(file, values)
}

func acceptRecoveryKeyFile(root, path string) error {
	key, err := readRecoveryKey(path)
	if err != nil { return err }
	return acceptRecoveryKey(root, key)
}
