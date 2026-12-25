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

// previousVersion finds the version the last update replaced. An update whose
// kept files are incomplete, or that something else has since installed over,
// isn't offered.
func previousVersion(root string) (previousServerVersion, error) {
	recovery := filepath.Join(filepath.Dir(root), "UpdateRecovery")
	entries, err := os.ReadDir(recovery)
	if err != nil { return previousServerVersion{}, errors.New("no earlier version is kept on this server") }
	type kept struct { id string; at time.Time }
	var updates []kept
	for _, entry := range entries {
		if !entry.IsDir() || !serverUpdateIDPattern.MatchString(entry.Name()) { continue }
		info, err := os.Stat(filepath.Join(recovery, entry.Name(), "application-baseline.json"))
		if err == nil { updates = append(updates, kept{entry.Name(), info.ModTime()}) }
	}
	sort.Slice(updates, func(i, j int) bool { return updates[i].at.After(updates[j].at) })
	for _, update := range updates {
		// An update that was already undone has nothing left to go back to.
		if _, err := os.Lstat(filepath.Join(recovery, update.id, "failed-application")); err == nil { continue }
		application, _, err := inspectServerApplicationRollback(root, update.id)
		if err != nil { break }
		release := serverReleaseName(application)
		if release == "" { break }
		return previousServerVersion{ID: update.id, Release: release, SavedAt: update.at}, nil
	}
	return previousServerVersion{}, errors.New("no earlier version is kept on this server")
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
	if _, _, err := inspectServerApplicationRollback(root, target.ID); err != nil { return false, err }
	if err := acquireNativeServerUpdateHold(root, target.ID); err != nil { return false, err }
	steps.Progress("Stopping Cluster", 20)
	if err := steps.Stop(); err != nil {
		return false, errors.Join(fmt.Errorf("Cluster didn't stop: %w", err), releaseNativeServerUpdateHold(root, target.ID))
	}
	steps.Progress("Putting back "+target.Release, 45)
	if err := restorePreviousServerApplication(root, target.ID); err != nil { return true, err }
	if err := restorePreviousPortableServerLauncher(root, target.ID); err != nil { return true, err }
	steps.Progress("Putting back the database", 65)
	if err := restoreColdPostgresSnapshot(root, target.ID); err != nil { return true, err }
	steps.Progress("Starting Cluster", 85)
	if err := steps.Start(); err != nil { return true, fmt.Errorf("%s didn't start: %w", target.Release, err) }
	return true, releaseNativeServerUpdateHold(root, target.ID)
}
