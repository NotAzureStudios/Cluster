package main

import (
	"fmt"
	"strings"
)

var updatePhaseSteps = map[serverUpdatePhase]struct {
	label    string
	progress int
}{
	updatePhaseAuthorized:     {"Preparing", 5},
	updatePhaseWriteHold:      {"Pausing changes", 10},
	updatePhaseStopped:        {"Stopping Cluster", 20},
	updatePhaseBackupVerified: {"Backing up the database", 35},
	updatePhaseApplying:       {"Installing", 60},
	updatePhaseStarting:       {"Starting Cluster", 80},
	updatePhaseProbing:        {"Checking health", 90},
	updatePhaseCommitted:      {"Finishing", 95},
	updatePhaseReopenAccess:   {"Finishing", 98},
	updatePhaseRollingBack:    {"Restoring the previous version", 70},
	updatePhaseRecovered:      {"Previous version restored", 100},
}

// updateFailureMessage names the step that failed. After a recovery the phase
// is "restored", so the step comes from the error, which starts with its own.
func updateFailureMessage(release string, result serverUpdateTransactionResult) (step, message string) {
	phase, reason := result.Phase, strings.TrimSpace(fmt.Sprint(result.Err))
	if named, rest, found := strings.Cut(reason, ": "); found {
		if _, known := updatePhaseSteps[serverUpdatePhase(named)]; known {
			phase, reason = serverUpdatePhase(named), rest
		}
	}
	step = updatePhaseSteps[phase].label
	during := ""
	if step == "" {
		step = "Updating"
	} else {
		during = " while " + strings.ToLower(step[:1]) + step[1:]
	}
	reason = plainUpdateReason(reason)
	if len(reason) > 300 {
		reason = strings.ToValidUTF8(reason[:300], "") + "…"
	}
	reason = strings.TrimSuffix(reason, ".")
	if result.Recovered {
		return step, fmt.Sprintf("%s failed%s: %s. The previous version is running.", release, during, reason)
	}
	return step, fmt.Sprintf("%s failed%s and couldn't be undone: %s. Cluster is paused.", release, during, reason)
}
