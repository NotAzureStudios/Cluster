//go:build windows

package main

// Plain-language progress for the panel and Web Admin. Every phase the
// transaction records becomes one status line; failures say where and why.
import (
	"os"
	"path/filepath"
)

func publishUpdateProgress(root string, candidate inspectedStagedServerUpdate, phase serverUpdatePhase, state string) {
	step, ok := updatePhaseSteps[phase]
	if !ok || state == "failed" || state == "blocked" {
		return
	}
	_ = publishWebUpdateStatus(root, webServerUpdateStatus{OK: true, State: "installing", Release: candidate.Release,
		Sequence: candidate.Sequence, Step: step.label, Progress: step.progress,
		Message: step.label + " · updating to " + candidate.Release})
}

func publishUpdateFailure(root string, candidate inspectedStagedServerUpdate, result serverUpdateTransactionResult) {
	step, message := updateFailureMessage(candidate.Release, result)
	status := webServerUpdateStatus{OK: false, State: "blocked", Release: candidate.Release, Sequence: candidate.Sequence, Step: step, FailedSequence: candidate.Sequence, Message: message}
	if result.Recovered {
		status.State = "recovered"
	}
	_ = publishWebUpdateStatus(root, status)
}

// stageUpdateBrokerRefresh copies the freshly installed updater into the
// protected broker folder as .next. The broker swaps it in between updates.
func stageUpdateBrokerRefresh(root string) error {
	dir := updateBrokerDirectory(root)
	if info, err := os.Lstat(dir); err != nil || !info.IsDir() {
		return nil
	}
	next := filepath.Join(dir, "ClusterUpdateBroker.next.exe")
	_ = os.Remove(next)
	return copyBrokerWorkerExecutable(filepath.Join(root, "bin", "ClusterServer.exe"), next)
}
