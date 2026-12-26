//go:build windows

package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// The copy the test below starts is this same program: it writes down how it
// was started and stays open for a while, as the Server Manager does.
func init() {
	report := os.Getenv("CLUSTER_TEST_MANAGER_REPORT")
	if report == "" { return }
	folder, _ := os.Getwd()
	data, _ := json.Marshal(append([]string{folder, os.Getenv(managerRootEnv)}, os.Args...))
	_ = os.WriteFile(report+".partial", data, 0o600)
	_ = os.Rename(report+".partial", report)
	time.Sleep(4 * time.Second)
	os.Exit(0)
}

func TestTheServerFolderCanBeReplacedWhileTheManagerIsOpen(t *testing.T) {
	base := t.TempDir()
	root := filepath.Join(base, "Server")
	t.Setenv("LocalAppData", filepath.Join(base, "Local"))
	if err := os.MkdirAll(filepath.Join(root, "bin"), 0o700); err != nil { t.Fatal(err) }
	self, err := os.Executable()
	if err != nil { t.Fatal(err) }
	if err := copyFileTo(self, installedManager(root)); err != nil { t.Fatal(err) }

	report := filepath.Join(base, "report.json")
	t.Setenv("CLUSTER_TEST_MANAGER_REPORT", report)
	if err := openManagerOutside(root, launcherOptions{noAutostart: true, tray: true}); err != nil { t.Fatal(err) }
	var started []string
	for deadline := time.Now().Add(20 * time.Second); ; time.Sleep(100 * time.Millisecond) {
		if data, err := os.ReadFile(report); err == nil && json.Unmarshal(data, &started) == nil { break }
		if time.Now().After(deadline) { t.Fatal("the Manager's copy didn't start") }
	}
	// The installer refuses while any program's path or command line names the folder.
	if strings.Contains(started[0], root) || strings.Contains(strings.Join(started[2:], " "), root) { t.Fatalf("still tied to the Server folder: %q", started) }
	if started[1] != root || strings.Join(started[3:], " ") != "--interface --no-autostart --tray" { t.Fatalf("%q", started) }
	if err := os.Rename(filepath.Join(root, "bin"), filepath.Join(base, "previous-bin")); err != nil { t.Fatalf("the open Manager blocks an update: %v", err) }
	time.Sleep(5 * time.Second) // let it close, so Windows can clear the folder

	// Another version gets its own copy, and the last one goes.
	if err := os.Rename(filepath.Join(base, "previous-bin"), filepath.Join(root, "bin")); err != nil { t.Fatal(err) }
	program, err := os.OpenFile(installedManager(root), os.O_APPEND|os.O_WRONLY, 0)
	if err != nil { t.Fatal(err) }
	_, _ = program.WriteString("newer")
	program.Close()
	if _, err := managerCopy(root); err != nil { t.Fatal(err) }
	if copies, err := os.ReadDir(filepath.Join(base, "Local", "Cluster", "Manager")); err != nil || len(copies) != 1 { t.Fatalf("%v %v", copies, err) }
}
