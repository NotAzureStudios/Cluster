//go:build windows

package main

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
)

// beginGoBack runs with administrator approval from the installed Manager. The
// files being replaced include this program, so the work itself runs from a copy
// in the updater's protected folder.
func beginGoBack(root, version string) error {
	if err := requireOwnedClusterUpdateService(root); err != nil { return err }
	if err := requireOwnedUpdateBroker(root); err != nil { return err }
	target, err := previousVersion(root, version)
	if err != nil { return err }
	id, err := newNativeServerUpdateID()
	if err != nil { return err }
	self, err := os.Executable()
	if err != nil { return err }
	worker := filepath.Join(updateBrokerDirectory(root), "Cluster-Update-Worker-"+id+".exe")
	if err := copyBrokerWorkerExecutable(self, worker); err != nil { return err }
	publishGoBack(root, target, "Preparing", 2)
	command := exec.Command(worker, "--go-back-apply", "--root", root, "--go-back-version", target.ID)
	command.Dir = filepath.Dir(root)
	command.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x00000008 | 0x00000200} // detached, own group
	if err := command.Start(); err != nil {
		_ = os.Remove(worker)
		return err
	}
	return command.Process.Release()
}

func publishGoBack(root string, target previousServerVersion, step string, progress int) {
	_ = publishWebUpdateStatus(root, webServerUpdateStatus{OK: true, State: "installing", Release: target.Release, WentBack: true,
		Step: step, Progress: progress, Message: step + " · going back to " + target.Release})
}

func runGoBack(root, version string) error {
	if elevated, err := windowsProcessElevated(); err != nil || !elevated { return errors.Join(errors.New("going back a version needs administrator approval"), err) }
	self, err := os.Executable()
	if err != nil { return err }
	if !strings.EqualFold(filepath.Dir(self), updateBrokerDirectory(root)) { return errors.New("going back a version runs only from the updater's folder") }
	if err := validateManagedRepairRoot(root); err != nil { return err }
	target, err := previousVersion(root, version)
	if err != nil { return err }
	left, leftSequence := serverReleaseName(root), installedServerReleaseSequence(root)
	changed, err := goBackToPreviousVersion(root, target, goBackSteps{
		Stop:     func() error { return stopOwnedClusterUpdateService(root) },
		Start:    func() error { return startOwnedClusterUpdateService(root) },
		Progress: func(step string, progress int) { publishGoBack(root, target, step, progress) },
	})
	if err != nil {
		status := webServerUpdateStatus{State: "failed", Release: target.Release, WentBack: true, Message: fmt.Sprintf("Cluster didn't go back to %s: %v. Nothing changed.", target.Release, err)}
		if changed {
			status.State = "blocked"
			status.Message = fmt.Sprintf("Going back to %s stopped partway: %v. Cluster is paused and nothing was deleted; send this message to support.", target.Release, err)
		} else {
			_ = startClusterService()
		}
		_ = publishWebUpdateStatus(root, status)
		return err
	}
	if err := stageUpdateBrokerRefresh(root); err != nil { fmt.Fprintln(os.Stderr, "Update Broker refresh was not staged:", err) }
	// The release that was left is remembered, so it isn't installed again overnight.
	return publishWebUpdateStatus(root, webServerUpdateStatus{OK: true, State: "recovered", Release: left, FailedSequence: leftSequence, WentBack: true,
		Step: "Done", Progress: 100, Message: fmt.Sprintf("Cluster went back to %s. It won't install %s again by itself.", target.Release, left)})
}
