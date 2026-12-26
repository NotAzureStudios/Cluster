//go:build windows

package main

import (
	"os"
	"testing"
)

func TestThisPCCanBeAsked(t *testing.T) {
	windowsRestartWaiting()
	if reading := readPower(); reading.Percent < -1 || reading.Percent > 100 { t.Fatalf("%+v", reading) }
	// Wine has no PowerShell; the build machines are real Windows.
	if os.Getenv("GITHUB_ACTIONS") == "" { t.Skip("needs Windows itself") }
	drives, err := readDrives()
	if err != nil || len(drives) == 0 { t.Fatalf("%v %v", drives, err) }
	for _, drive := range drives { if drive.Name == "" || drive.State == "" || drive.SizeBytes <= 0 { t.Errorf("%+v", drive) } }
	t.Logf("%+v", drives)
}
