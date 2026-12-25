package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"time"
)

// A crashed Server is started again for as long as the service runs: quickly at
// first, then with longer waits so a Server that can't stay up doesn't spin.
var serviceRecoveryDelays = []time.Duration{5 * time.Second, 20 * time.Second, time.Minute, 5 * time.Minute, 15 * time.Minute, 30 * time.Minute}

// A Server that stayed up this long recovered: its next crash starts over with
// the short waits.
const serviceRecoverySettled = 30 * time.Minute

func serviceRecoveryDelay(attempt int) time.Duration {
	if attempt < 0 { attempt = 0 }
	if attempt >= len(serviceRecoveryDelays) { attempt = len(serviceRecoveryDelays) - 1 }
	return serviceRecoveryDelays[attempt]
}

// serviceRecoveryState tells the Server Manager why Cluster isn't answering
// while Windows still reports the service as running.
type serviceRecoveryState struct {
	Attempt int       `json:"attempt"`
	Since   time.Time `json:"since"`
	NextAt  time.Time `json:"nextAt"`
}

func serviceRecoveryPath(root string) string {
	return filepath.Join(root, "data", "system", "runtime", "windows-service.recovery.json")
}

func writeServiceRecovery(root string, state serviceRecoveryState) {
	if data, err := json.Marshal(state); err == nil {
		_ = os.WriteFile(serviceRecoveryPath(root), data, 0600)
	}
}

func readServiceRecovery(root string) (serviceRecoveryState, bool) {
	var state serviceRecoveryState
	data, err := os.ReadFile(serviceRecoveryPath(root))
	return state, err == nil && json.Unmarshal(data, &state) == nil && state.Attempt > 0
}
