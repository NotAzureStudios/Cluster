package main

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestCrashedServerIsAlwaysStartedAgain(t *testing.T) {
	previous := time.Duration(0)
	for attempt := 0; attempt < 200; attempt++ {
		delay := serviceRecoveryDelay(attempt)
		if delay < previous || delay < 5*time.Second || delay > 30*time.Minute {
			t.Fatalf("attempt %d waits %s after %s", attempt, delay, previous)
		}
		previous = delay
	}
	if serviceRecoveryDelay(0) != 5*time.Second || previous != 30*time.Minute { t.Fatalf("first or last wait changed: %s", previous) }
}

func TestServerManagerSeesWhenTheNextRestartIs(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Dir(serviceRecoveryPath(root)), 0700); err != nil { t.Fatal(err) }
	if _, waiting := readServiceRecovery(root); waiting { t.Fatal("nothing crashed") }
	next := time.Now().Add(time.Minute).UTC().Truncate(time.Second)
	writeServiceRecovery(root, serviceRecoveryState{Attempt: 3, Since: next.Add(-time.Hour), NextAt: next})
	if state, waiting := readServiceRecovery(root); !waiting || state.Attempt != 3 || !state.NextAt.Equal(next) { t.Fatalf("%+v %v", state, waiting) }
}
