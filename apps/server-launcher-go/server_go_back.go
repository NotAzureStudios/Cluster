package main

// Going back a version on request, for a release that installed fine and turned
// out bad. It uses exactly what the updater kept when it installed that release:
// the previous application, its launcher and the database as it was. Nothing is
// deleted: the newer application and database are set aside beside them.
import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

type previousServerVersion struct {
	ID      string
	Release string
	// SavedAt is when the update stopped Cluster: the moment going back returns to.
	SavedAt time.Time
}

func serverReleaseName(dir string) string {
	data, err := os.ReadFile(filepath.Join(dir, "CLUSTER_RELEASE.json"))
	if err != nil { return "" }
	var marker struct{ ReleaseCandidate string `json:"releaseCandidate"` }
	if json.Unmarshal(data, &marker) != nil { return "" }
	return strings.TrimPrefix(strings.TrimSpace(marker.ReleaseCandidate), "v")
}

// previousVersions lists the versions updates replaced, newest first. Only
// ones older than what's installed, with the application and the database as
// they were both still here.
func previousVersions(root string) []previousServerVersion {
	recovery := filepath.Join(filepath.Dir(root), "UpdateRecovery")
	entries, err := os.ReadDir(recovery)
	if err != nil { return nil }
	installed := installedServerReleaseSequence(root)
	var kept []previousServerVersion
	for _, entry := range entries {
		if !entry.IsDir() || !serverUpdateIDPattern.MatchString(entry.Name()) { continue }
		folder := filepath.Join(recovery, entry.Name())
		info, err := os.Stat(filepath.Join(folder, "application-baseline.json"))
		if err != nil { continue }
		// An update that was already undone has nothing left to go back to.
		if _, err := os.Lstat(filepath.Join(folder, "failed-application")); err == nil { continue }
		application, _, err := keptServerApplication(root, entry.Name())
		if err != nil { continue }
		release := serverReleaseName(application)
		if release == "" || installedServerReleaseSequence(application) >= installed { continue }
		kept = append(kept, previousServerVersion{ID: entry.Name(), Release: release, SavedAt: info.ModTime()})
	}
	sort.Slice(kept, func(i, j int) bool { return kept[i].SavedAt.After(kept[j].SavedAt) })
	return kept
}

// previousVersion is the kept version with this ID, or the newest for "".
func previousVersion(root, id string) (previousServerVersion, error) {
	for _, version := range previousVersions(root) { if id == "" || version.ID == id { return version, nil } }
	return previousServerVersion{}, errors.New("that version isn't kept on this server")
}

type goBackSteps struct {
	Stop     func() error
	Start    func() error
	Progress func(step string, progress int)
}

// goBackToPreviousVersion returns true once files started moving: from then on
// a failure leaves Cluster paused for a person rather than half restored.
func goBackToPreviousVersion(root string, target previousServerVersion, steps goBackSteps) (changed bool, err error) {
	snapshot, err := coldServerUpdateRecoveryPath(root, target.ID)
	if err != nil { return false, err }
	steps.Progress("Checking the kept version", 5)
	if err := verifyColdPostgresSnapshot(snapshot); err != nil { return false, fmt.Errorf("the kept database copy didn't pass its check: %w", err) }
	if _, _, err := keptServerApplication(root, target.ID); err != nil { return false, err }
	if err := acquireNativeServerUpdateHold(root, target.ID); err != nil { return false, err }
	steps.Progress("Stopping Cluster", 20)
	if err := steps.Stop(); err != nil {
		return false, errors.Join(fmt.Errorf("Cluster didn't stop: %w", err), releaseNativeServerUpdateHold(root, target.ID))
	}
	steps.Progress("Putting back "+target.Release, 45)
	if err := restoreKeptServerApplication(root, target.ID); err != nil { return true, err }
	if err := restorePreviousPortableServerLauncher(root, target.ID); err != nil { return true, err }
	steps.Progress("Putting back the database", 65)
	if err := restoreColdPostgresSnapshot(root, target.ID); err != nil { return true, err }
	steps.Progress("Starting Cluster", 85)
	if err := steps.Start(); err != nil { return true, fmt.Errorf("%s didn't start: %w", target.Release, err) }
	return true, releaseNativeServerUpdateHold(root, target.ID)
}
