package main

// What an install means for the Server Manager, worked out from plain values.
import (
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const (
	managerRootEnv = "CLUSTER_MANAGER_ROOT"
	// The longest single step, a big database's backup, reports nothing meanwhile.
	updateSilence = 45 * time.Minute
)

type webServerUpdateStatus struct {
 OK bool `json:"ok"`
 State string `json:"state"`
 Available bool `json:"available"`
 Message string `json:"message"`
 Release string `json:"release,omitempty"`
 Sequence int `json:"sequence,omitempty"`
 SHA256 string `json:"sha256,omitempty"`
 ManualReleaseURL string `json:"manualReleaseUrl,omitempty"`
 InstallSupported bool `json:"installSupported"`
 // InstallBlocker says why a downloaded update can't install, before the night
 // it was meant to.
 InstallBlocker string `json:"installBlocker,omitempty"`
 Step string `json:"step,omitempty"`
 Progress int `json:"progress,omitempty"`
 FailedSequence int `json:"failedSequence,omitempty"`
 // WentBack marks a version someone chose to go back from, not a failed update.
 WentBack bool `json:"wentBack,omitempty"`
 UpdatedAt string `json:"updatedAt"`
}

// settledUpdate turns what an earlier update left behind into "installed" once
// this release, or a newer one, is what's running, however it got here.
func settledUpdate(state webServerUpdateStatus, installed int, release string) webServerUpdateStatus {
	switch state.State {
	case "verified", "unavailable", "failed", "recovered":
	default: return state
	}
	about := max(state.Sequence, state.FailedSequence)
	if about == 0 || about > installed { return state }
	return webServerUpdateStatus{OK: true, State: "installed", Release: release, Sequence: installed,
		Message: "Cluster " + release + " is installed and running.", UpdatedAt: state.UpdatedAt}
}

func managerIsOutside(root, program string) bool {
	relative, err := filepath.Rel(root, program)
	return err != nil || relative == ".." || strings.HasPrefix(relative, ".."+string(os.PathSeparator))
}

type updateResult struct {
	OK    bool
	Retry bool
	Text  string
}

func updateIsActive(status webServerUpdateStatus, now time.Time) bool {
	if status.State != "queued" && status.State != "installing" { return false }
	updated, err := time.Parse(time.RFC3339Nano, status.UpdatedAt)
	return err == nil && now.Sub(updated) < updateSilence
}

func updateIsOver(status webServerUpdateStatus, now time.Time) bool {
	switch status.State {
	case "installed", "blocked", "failed", "recovered", "verified": return true
	case "queued", "installing": return !updateIsActive(status, now)
	}
	return false
}

func updateOutcome(status webServerUpdateStatus) updateResult {
	switch status.State {
	case "installed": return updateResult{OK: true, Text: "Cluster " + firstText(status.Release, "is updated and") + " is installed and running."}
	case "recovered":
		if status.WentBack { return updateResult{OK: true, Text: status.Message} }
		return updateResult{Retry: true, Text: status.Message}
	case "failed":
		// A step back that changed nothing isn't an install to try again.
		return updateResult{Retry: !status.WentBack, OK: false, Text: firstText(status.Message, "The update didn't finish.")}
	case "queued", "installing": return updateResult{Text: "Nothing has happened for 45 minutes. The log may say why."}
	}
	return updateResult{Text: firstText(status.Message, "The update stopped.")}
}

// updateBand is what the Server Manager shows while an update runs.
type updateBand struct {
	Title   string
	Step    string
	Percent int
	Online  bool // only downloading
}

func bandForUpdate(status webServerUpdateStatus) updateBand {
	band := updateBand{Title: "Updating Cluster", Step: firstText(status.Step, "Installing"), Percent: min(max(status.Progress, 2), 99)}
	if status.Release != "" { band.Title = "Updating to " + status.Release }
	if status.WentBack { band.Title = "Going back to " + status.Release }
	if status.State == "queued" { band.Step, band.Percent = "Waiting for the updater", 2 }
	return band
}

// bandForDownload: the update isn't installing yet, so Cluster stays up.
func bandForDownload(working string) *updateBand {
	step, percent := splitPercent(working)
	if step != "Downloading the update" && step != workingCopy { return nil }
	return &updateBand{Title: step, Percent: percent, Online: true}
}

const workingCopy = "Copying the backup here"

var trailingPercent = regexp.MustCompile(`,? (\d{1,3})%$`)

// splitPercent takes "Downloading the update, 43%" apart.
func splitPercent(text string) (string, int) {
	match := trailingPercent.FindStringSubmatchIndex(text)
	if match == nil { return text, 0 }
	percent, _ := strconv.Atoi(text[match[2]:match[3]])
	return text[:match[0]], min(percent, 100)
}

var openPrograms = regexp.MustCompile(`active processes \(([^)]+)\)`)

// plainUpdateReason names what kept the Server folder open, when that's it.
func plainUpdateReason(reason string) string {
	match := openPrograms.FindStringSubmatch(reason)
	if match == nil { return reason }
	names := []string{}
	for _, program := range strings.Split(match[1], ", ") {
		if _, name, found := strings.Cut(program, " "); found && !strings.Contains(strings.Join(names, ","), name) { names = append(names, name) }
	}
	return "the Server folder is still in use by " + strings.Join(names, ", ") + ". Close it and try again"
}
