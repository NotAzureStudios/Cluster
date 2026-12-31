package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestDisplayReleaseVersion(t *testing.T) {
	originalVersion := version
	version = "0.546.0"
	defer func() { version = originalVersion }()
	root := t.TempDir()
	if got := displayReleaseVersion(root); got != "v"+version {
		t.Fatalf("fallback: %s", got)
	}
	for _, tc := range []struct{ marker, expected string }{
		{`{"schema":1,"clusterVersion":"0.546.0","releaseChannel":"rc","releaseCandidate":"1.0.0-rc.7","managedInstaller":true}`, "1.0.0-rc.7"},
		{`{"schema":1,"clusterVersion":"0.545.0","releaseChannel":"rc","releaseCandidate":"1.0.0-rc.7","managedInstaller":true}`, "v" + version},
		{`{"schema":1,"clusterVersion":"0.546.0","releaseChannel":"rc","releaseCandidate":"1.0.0-rc.7","managedInstaller":false}`, "v" + version},
		{`{"schema":1,"clusterVersion":"0.546.0","releaseChannel":"rc","releaseCandidate":"1.0.0-rc.7!","managedInstaller":true}`, "v" + version},
	} {
		if err := os.WriteFile(filepath.Join(root, "CLUSTER_RELEASE.json"), []byte(tc.marker), 0600); err != nil {
			t.Fatal(err)
		}
		if got := displayReleaseVersion(root); got != tc.expected {
			t.Fatalf("got %s wanted %s", got, tc.expected)
		}
	}
	// Fresh Cluster 1.0.1 uses a stable marker; an invalid or mismatched
	// marker must never misrepresent the installed application.
	version = "1.0.1"
	for _, tc := range []struct{ marker, expected string }{
		{`{"schema":1,"clusterVersion":"1.0.1","releaseChannel":"stable","releaseCandidate":"1.0.1","managedInstaller":true}`, "1.0.1"},
		{`{"schema":1,"clusterVersion":"1.0.1","releaseChannel":"stable","releaseCandidate":"1.0.0","managedInstaller":true}`, "v1.0.1"},
		{`{"schema":1,"clusterVersion":"1.0.0","releaseChannel":"stable","releaseCandidate":"1.0.1","managedInstaller":true}`, "v1.0.1"},
	} {
		if err := os.WriteFile(filepath.Join(root, "CLUSTER_RELEASE.json"), []byte(tc.marker), 0600); err != nil { t.Fatal(err) }
		if got := displayReleaseVersion(root); got != tc.expected { t.Fatalf("stable: got %s wanted %s", got, tc.expected) }
	}
}

// A window opened before an update still runs the old program. It has to name
// what's installed, and tell someone to reopen it instead of failing the check.
func TestOldWindowNamesTheInstalledVersion(t *testing.T) {
	originalVersion := version
	version = "3.1.0"
	defer func() { version = originalVersion }()
	root := t.TempDir()
	marker := `{"schema":1,"clusterVersion":"3.1.10","releaseChannel":"stable","releaseCandidate":"3.1.10","managedInstaller":true,"prebuilt":{"server":true,"web":true,"shared":true}}`
	for name, text := range map[string]string{"CLUSTER_RELEASE.json": marker, ".cluster-installer-managed.json": `{"managedBy":"cluster-installer"}`} {
		if err := os.WriteFile(filepath.Join(root, name), []byte(text), 0o600); err != nil { t.Fatal(err) }
	}
	if got := shownRelease(root); got != "3.1.10" { t.Fatal(got) }
	for _, check := range collectNativeOfflineDiagnostics(root).Checks {
		if check.Name == "release identity" && check.Status != "warn" { t.Fatalf("%+v", check) }
	}
}

func TestStartFailureSaysWhatWentWrong(t *testing.T) {
	prisma := "Applying migration `20261231060000_packets`\nError: P3018\n\nA migration failed to apply.\n\nMigration name: 20261231060000_packets\n\nDatabase error code: 42P01\n\nDatabase error:\nERROR: relation \"_live\" does not exist\n"
	want := `20261231060000_packets: relation "_live" does not exist`
	if got := databaseFailure(prisma); got != want { t.Fatal(got) }
	log := filepath.Join(t.TempDir(), "windows-service.log")
	for text, reason := range map[string]string{
		"2026 Native service starting\n2026 Application preparation failed: the database couldn't be updated: " + want + "\n": "The database couldn't be updated: " + want,
		"2026 Native service starting\n{\"level\":50,\"err\":{\"message\":\"Port 4000 is\\n taken\"},\"msg\":\"Cluster server failed to start\"}\n2026 Start failed: Cluster stopped while starting (exit status 1)\n": "Port 4000 is taken",
		"2026 Native service starting\n2026 Start failed: Cluster wasn't ready within 6m0s\n": "Cluster wasn't ready within 6m0s",
		"2026 Start failed: old\n2026 Native service starting\n2026 API and web readiness confirmed\n": "",
	} {
		if err := os.WriteFile(log, []byte(text), 0o600); err != nil { t.Fatal(err) }
		if got := serviceFailure(log); got != reason { t.Fatalf("%q, not %q", got, reason) }
	}
}
