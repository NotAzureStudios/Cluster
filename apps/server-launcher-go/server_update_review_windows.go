//go:build windows

package main

// An update or restart that never finished leaves its one-shot files behind,
// and a new install refuses to start until they're reviewed. Reviewing means:
// nothing is installing right now, so the leftovers are cleared and the next
// signed install can go ahead. The installed release is never touched here.

import (
	"errors"
	"os"
	"os/exec"
	"strings"
)

var errServerUpdateNeedsReview = errors.New("previous update or restart must be reviewed before another install")

// blockingServerUpdateArtifacts lists the leftovers that stop a new install.
func blockingServerUpdateArtifacts(root string) []string {
	var found []string
	for _, path := range []string{
		nativeServerUpdateRequestPath(root),
		nativeServerUpdateRequestPath(root) + ".claimed",
		nativeBrokerServerUpdateRequestPath(root),
		nativeBrokerServerUpdateRequestPath(root) + ".claimed",
		updateBrokerDispatchPath(root),
		nativeServerUpdateHoldPath(root),
		webUpdateRuntimeFile(root, "cluster-restart-request.json"),
		webUpdateRuntimeFile(root, "cluster-restart-request.json") + ".claimed",
	} {
		if _, err := os.Lstat(path); err == nil {
			found = append(found, path)
		}
	}
	return found
}

// serverUpdateWorkerRunning reports whether an update worker is still running.
// When Windows can't be asked, it answers yes so nothing is cleared mid-install.
func serverUpdateWorkerRunning() bool {
	command := exec.Command("tasklist", "/FO", "CSV", "/NH")
	configureChildProcess(command)
	out, err := command.Output()
	if err != nil {
		return true
	}
	return strings.Contains(strings.ToLower(string(out)), "cluster-update-worker-")
}

// clearStaleServerUpdate removes the leftovers of an update or restart that
// isn't running any more.
func clearStaleServerUpdate(root string) error {
	if serverUpdateWorkerRunning() {
		return errors.New("an update is installing right now; wait for it to finish")
	}
	for _, path := range blockingServerUpdateArtifacts(root) {
		if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	return publishWebUpdateStatus(root, webServerUpdateStatus{OK: true, State: "idle", Message: "A previous update that didn't finish was cleared in the Server Manager."})
}
