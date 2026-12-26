package main

// Restoring a backup while Cluster is down. The Server Manager can't touch the
// database itself: it belongs to the service. So it leaves one request naming
// a backup and starts Cluster, and the service restores it before anything
// opens the data. The recovery tool checks the backup, keeps a copy of what was
// there, and puts that back if the restore fails.
import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

var backupManifestName = regexp.MustCompile(`^cluster-backup-[A-Za-z0-9._-]{1,200}\.json$`)

type serverBackup struct {
	File      string
	CreatedAt time.Time
	Version   string
	Reason    string
	SizeBytes int64
	Tested    bool
	// SecondCopy: only the second copy still has it.
	SecondCopy bool
}

type restoreRequest struct {
	Backup      string    `json:"backup"`
	RequestedAt time.Time `json:"requestedAt"`
}

type restoreResult struct {
	Backup    string    `json:"backup"`
	OK        bool      `json:"ok"`
	Message   string    `json:"message"`
	AppliedAt time.Time `json:"appliedAt"`
}

func restoreRequestPath(root string) string {
	return filepath.Join(root, "data", "system", "runtime", "restore-request.json")
}
func restoreResultPath(root string) string {
	return filepath.Join(root, "data", "system", "runtime", "restore-result.json")
}

// serverBackupsDirectory follows the folder set in Cluster, or its default.
func serverBackupsDirectory(root string, settings map[string]any) string {
	if custom, _ := settings["backupsRootOverride"].(string); strings.TrimSpace(custom) != "" {
		custom = strings.TrimSpace(custom)
		if filepath.IsAbs(custom) { return custom }
		return filepath.Join(root, "data", custom)
	}
	return filepath.Join(root, "data", "Backups")
}

// secondCopyDirectory is where Cluster keeps this server's second copy, or "".
// The names match apps/server/src/core/backup-copy.ts.
func secondCopyDirectory(root string, settings map[string]any) string {
	var copy struct{ Path string `json:"path"` }
	data, err := os.ReadFile(filepath.Join(root, "data", "system", "operations", "backup-copy.json"))
	if err != nil || json.Unmarshal(data, &copy) != nil || strings.TrimSpace(copy.Path) == "" { return "" }
	id, _ := settings["serverInstanceId"].(string)
	id = regexp.MustCompile(`[^A-Za-z0-9]`).ReplaceAllString(id, "")
	if len(id) > 8 { id = id[:8] }
	if id == "" { id = "server" }
	return filepath.Join(copy.Path, "Cluster backups "+id)
}

// allServerBackups adds the ones only the second copy still has.
func allServerBackups(root string, settings map[string]any) []serverBackup {
	backups := listServerBackups(serverBackupsDirectory(root, settings))
	second := secondCopyDirectory(root, settings)
	if second == "" { return backups }
	have := map[string]bool{}
	for _, backup := range backups { have[backup.File] = true }
	for _, backup := range listServerBackups(second) {
		if !have[backup.File] { backup.SecondCopy = true; backups = append(backups, backup) }
	}
	sort.Slice(backups, func(i, j int) bool { return backups[i].CreatedAt.After(backups[j].CreatedAt) })
	return backups
}

// listServerBackups reads the backup folder directly, newest first, so the list
// works when Cluster doesn't.
func listServerBackups(dir string) []serverBackup {
	entries, err := os.ReadDir(dir)
	if err != nil { return nil }
	tested := map[string]bool{}
	var backups []serverBackup
	for _, entry := range entries {
		name := entry.Name()
		if !entry.Type().IsRegular() || !strings.HasSuffix(name, ".json") { continue }
		info, err := entry.Info()
		if err != nil || info.Size() > 4*1024*1024 { continue }
		if strings.HasPrefix(name, "cluster-recovery-evidence-") {
			var evidence struct {
				ManifestFileName string `json:"manifestFileName"`
				RestoreDrill     *struct{ OK bool `json:"ok"` } `json:"restoreDrill"`
			}
			if data, err := os.ReadFile(filepath.Join(dir, name)); err == nil && json.Unmarshal(data, &evidence) == nil && evidence.RestoreDrill != nil && evidence.RestoreDrill.OK {
				tested[evidence.ManifestFileName] = true
			}
			continue
		}
		if !backupManifestName.MatchString(name) || strings.HasSuffix(name, ".config.json") { continue }
		var manifest struct {
			CreatedAt    time.Time `json:"createdAt"`
			Version      string    `json:"version"`
			Reason       string    `json:"reason"`
			Files        map[string]struct {
				SizeBytes int64 `json:"sizeBytes"`
			} `json:"files"`
		}
		data, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil || json.Unmarshal(data, &manifest) != nil || manifest.CreatedAt.IsZero() { continue }
		backup := serverBackup{File: name, CreatedAt: manifest.CreatedAt, Version: manifest.Version, Reason: manifest.Reason}
		for _, file := range manifest.Files { backup.SizeBytes += file.SizeBytes }
		backups = append(backups, backup)
	}
	for i := range backups { backups[i].Tested = tested[backups[i].File] }
	sort.Slice(backups, func(i, j int) bool { return backups[i].CreatedAt.After(backups[j].CreatedAt) })
	return backups
}

func requestServerRestore(root, backup string) error {
	if !backupManifestName.MatchString(backup) { return errors.New("that isn't a Cluster backup") }
	if err := os.MkdirAll(filepath.Dir(restoreRequestPath(root)), 0700); err != nil { return err }
	data, err := json.Marshal(restoreRequest{Backup: backup, RequestedAt: time.Now().UTC()})
	if err != nil { return err }
	_ = os.Remove(restoreResultPath(root))
	return os.WriteFile(restoreRequestPath(root), data, 0600)
}

// takeRestoreRequest claims the request before anything is restored, so a
// restore that fails, or crashes, is never repeated on the next start.
func takeRestoreRequest(root string, now time.Time) (string, error) {
	path := restoreRequestPath(root)
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) { return "", nil }
	if err != nil { return "", err }
	if err := os.Remove(path); err != nil { return "", fmt.Errorf("the restore request couldn't be claimed: %w", err) }
	var request restoreRequest
	if len(data) > 4096 || json.Unmarshal(data, &request) != nil || !backupManifestName.MatchString(request.Backup) {
		return "", errors.New("the restore request isn't valid")
	}
	if age := now.Sub(request.RequestedAt); age < -time.Minute || age > 15*time.Minute {
		return "", errors.New("the restore request is out of date")
	}
	return request.Backup, nil
}

func readRestoreResult(root string) (restoreResult, bool) {
	var result restoreResult
	data, err := os.ReadFile(restoreResultPath(root))
	return result, err == nil && json.Unmarshal(data, &result) == nil && result.Backup != ""
}

func saveRestoreResult(root string, result restoreResult) {
	result.AppliedAt = time.Now().UTC()
	if data, err := json.Marshal(result); err == nil { _ = os.WriteFile(restoreResultPath(root), data, 0600) }
}

// applyRequestedRestore runs with the database up and the Server not started.
// Whatever happens, startup continues: on the restored data, or on what was
// there before.
func applyRequestedRestore(ctx context.Context, root, node string, env map[string]string, note func(string)) {
	backup, err := takeRestoreRequest(root, time.Now().UTC())
	if err != nil { note("Restore refused: " + err.Error()); return }
	if backup == "" { return }
	note("Restoring backup " + backup)
	if err := restoreServerBackup(ctx, root, node, env, backup); err != nil {
		note("The backup was not restored: " + err.Error())
		saveRestoreResult(root, restoreResult{Backup: backup, Message: "The backup couldn't be restored. Cluster is running on the data it had before."})
		return
	}
	note("Backup restored")
	saveRestoreResult(root, restoreResult{Backup: backup, OK: true, Message: "Backup restored."})
}

func restoreServerBackup(ctx context.Context, root, node string, env map[string]string, backup string) error {
	settings, err := readServerSettings(root)
	if err != nil { return err }
	manifest := filepath.Join(serverBackupsDirectory(root, settings), backup)
	if !fileExists(manifest) {
		second := secondCopyDirectory(root, settings)
		if second == "" { return errors.New("the backup is no longer in the backup folder") }
		// On a NAS the recovery tool signs in before it looks.
		manifest = filepath.Join(second, backup)
	}
	script := filepath.Join(root, "apps", "server", "dist", "scripts", "recovery.js")
	if !fileExists(script) { return errors.New("the recovery tool is missing from this installation") }
	cmd := exec.CommandContext(ctx, node, script, "apply", "--manifest="+manifest, "--confirm=RESTORE_CLUSTER", "--clear-stale-marker", "--acknowledge-interrupted-recovery")
	cmd.Dir = filepath.Join(root, "apps", "server")
	configureChildProcess(cmd)
	paths := map[string]string{"CLUSTER_DATA_DIR": filepath.Join(root, "data"), "CLUSTER_CONFIG_FILE": clusterConfigFile(root)}
	cmd.Env = prependPath(prependPath(mergeEnvironment(mergeEnvironment(os.Environ(), env), paths), filepath.Dir(node)), filepath.Join(root, "runtime", "postgresql", "bin"))
	output, err := cmd.CombinedOutput()
	if err != nil { return fmt.Errorf("%w: %s", err, lastLine(redactNativeLogLine(string(output)))) }
	return nil
}

func lastLine(text string) string {
	lines := strings.Split(strings.TrimSpace(text), "\n")
	return strings.TrimSpace(lines[len(lines)-1])
}

func clusterConfigFile(root string) string {
	if explicit := strings.TrimSpace(os.Getenv("CLUSTER_CONFIG_FILE")); explicit != "" { return explicit }
	return filepath.Join(root, "data", "system", "config", "cluster.config.json")
}

func readServerSettings(root string) (map[string]any, error) {
	data, err := os.ReadFile(clusterConfigFile(root))
	if errors.Is(err, os.ErrNotExist) { return map[string]any{}, nil }
	if err != nil { return nil, err }
	var config struct{ Settings map[string]any `json:"settings"` }
	if err := json.Unmarshal(data, &config); err != nil { return nil, err }
	if config.Settings == nil { config.Settings = map[string]any{} }
	return config.Settings, nil
}
