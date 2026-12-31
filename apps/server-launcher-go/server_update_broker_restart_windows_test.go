//go:build windows

package main

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// The broker service in these tests is this test program.
func TestMain(m *testing.M) {
	for index, arg := range os.Args {
		if arg == "--update-broker-service" && index+2 < len(os.Args) {
			if err := runUpdateBrokerService(os.Args[index+2]); err != nil { os.Exit(1) }
			os.Exit(0)
		}
	}
	os.Exit(m.Run())
}

func brokerPowerShell(t *testing.T, script string) string {
	t.Helper()
	output, err := exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-Command", "$ErrorActionPreference='Stop';"+script).CombinedOutput()
	if err != nil { t.Fatalf("%s: %v\n%s", script, err, output) }
	return string(output)
}

// registeredBroker registers and starts a real broker service over a folder of
// its own. Only on a CI machine, which has no Cluster to disturb.
func registeredBroker(t *testing.T) string {
	t.Helper()
	if os.Getenv("GITHUB_ACTIONS") != "true" { t.Skip("registers a Windows service; CI only") }
	if elevated, err := windowsProcessElevated(); err != nil || !elevated { t.Skip("needs administrator rights") }
	if info, _, err := queryBrokerService(); err != nil || info.Installed { t.Fatalf("a broker is already registered: %v %v", info, err) }
	base, err := os.MkdirTemp(os.Getenv("SystemDrive")+`\`, "cluster-broker-")
	if err != nil { t.Fatal(err) }
	root := filepath.Join(base, "Cluster", "Server")
	if err := os.MkdirAll(filepath.Join(root, "data", "system"), 0700); err != nil { t.Fatal(err) }
	marker, _ := json.Marshal(map[string]string{"managedBy": "cluster-installer", "installRoot": filepath.Dir(root)})
	if err := os.WriteFile(filepath.Join(root, ".cluster-installer-managed.json"), marker, 0600); err != nil { t.Fatal(err) }
	self, err := os.Executable()
	if err != nil { t.Fatal(err) }
	if err := placeUpdateBrokerBinary(root, self); err != nil { t.Fatal(err) }
	brokerPowerShell(t, "New-Service -Name "+clusterUpdateBrokerServiceName+" -BinaryPathName '"+updateBrokerCommand(root)+"' -StartupType Automatic | Out-Null; Start-Service "+clusterUpdateBrokerServiceName)
	t.Cleanup(func() {
		_ = exec.Command("sc.exe", "delete", clusterUpdateBrokerServiceName).Run()
		_ = exec.Command("sc.exe", "stop", clusterUpdateBrokerServiceName).Run()
		time.Sleep(3 * time.Second)
		_ = os.RemoveAll(base)
	})
	if err := requireOwnedUpdateBroker(root); err != nil { t.Fatal(err) }
	return root
}

// After an update the broker swaps in its own newer version and has to come
// back by itself, every time.
func TestBrokerComesBackAfterEveryUpdate(t *testing.T) {
	root := registeredBroker(t)
	next := filepath.Join(updateBrokerDirectory(root), "ClusterUpdateBroker.next.exe")
	for round := 1; round <= 3; round++ {
		before, _, err := queryBrokerService()
		if err != nil { t.Fatal(err) }
		program, err := os.ReadFile(updateBrokerExecutable(root))
		if err != nil { t.Fatal(err) }
		if err := os.WriteFile(next+".part", append(program, byte(round)), 0600); err != nil { t.Fatal(err) }
		if err := os.Rename(next+".part", next); err != nil { t.Fatal(err) }
		want, _ := serverFileSHA256(next)
		started := time.Now()
		for {
			info, _, err := queryBrokerService()
			got, _ := serverFileSHA256(updateBrokerExecutable(root))
			if err == nil && info.State == serviceRunning && info.PID != before.PID && strings.EqualFold(got, want) { break }
			if time.Since(started) > 45*time.Second {
				t.Fatalf("update %d: the broker did not come back: state %d, swapped %v, %v", round, info.State, strings.EqualFold(got, want), err)
			}
			time.Sleep(250 * time.Millisecond)
		}
		t.Logf("update %d: back after %s", round, time.Since(started).Round(time.Second))
	}
	if err := requireOwnedUpdateBroker(root); err != nil { t.Fatal(err) }

	// Stopped on purpose, Windows leaves it stopped. Cluster (LocalService) can
	// start it, and so can this program.
	brokerPowerShell(t, "Stop-Service "+clusterUpdateBrokerServiceName)
	brokerPowerShell(t, "$a=New-ScheduledTaskAction -Execute sc.exe -Argument 'start "+clusterUpdateBrokerServiceName+"';"+
		"$p=New-ScheduledTaskPrincipal -UserId 'NT AUTHORITY\\LOCAL SERVICE' -LogonType ServiceAccount;"+
		"Register-ScheduledTask -TaskName ClusterBrokerTest -Action $a -Principal $p -Force | Out-Null; Start-ScheduledTask ClusterBrokerTest")
	defer func() { _ = exec.Command("schtasks.exe", "/delete", "/tn", "ClusterBrokerTest", "/f").Run() }()
	for deadline := time.Now().Add(20 * time.Second); requireOwnedUpdateBroker(root) != nil; time.Sleep(250 * time.Millisecond) {
		if time.Now().After(deadline) { t.Fatal("LocalService could not start the broker") }
	}
	brokerPowerShell(t, "Stop-Service "+clusterUpdateBrokerServiceName)
	if err := readyUpdateBroker(root); err != nil { t.Fatalf("the stopped broker was not started: %v", err) }
}

func TestInstallerLetsClusterStartTheBroker(t *testing.T) {
	script, err := os.ReadFile(filepath.Join("..", "..", "tools", "installer", "Install-Cluster.ps1"))
	if err != nil { t.Fatal(err) }
	if !strings.Contains(string(script), "sdset "+clusterUpdateBrokerServiceName+" '"+updateBrokerServiceSDDL+"'") {
		t.Fatal("Install-Cluster.ps1 and the Server Manager set different rights on the updater")
	}
}
