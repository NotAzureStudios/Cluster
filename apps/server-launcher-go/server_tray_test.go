package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestHidingTheTrayLastsUntilTheServerRestarts(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Dir(trayHiddenPath(root)), 0700); err != nil { t.Fatal(err) }
	if trayHiddenFor(root, 40) { t.Fatal("shown unless someone hides it") }
	if err := hideTrayFor(root, 40); err != nil { t.Fatal(err) }
	if !trayHiddenFor(root, 40) || trayHiddenFor(root, 41) { t.Fatal("only this run of the server") }
}

func TestTheTrayKnowsWhoIsInTheWay(t *testing.T) {
	for name, want := range map[string]bool{"ClusterServer.exe": true, "Cluster Updater.exe": true, "Cluster Updater 12.exe": true, "Cluster-Installer.exe": true, "cluster-host.exe": false, "Cluster.exe": false} {
		if trayBlockedBy(name) != want { t.Errorf("%s", name) }
	}
}
