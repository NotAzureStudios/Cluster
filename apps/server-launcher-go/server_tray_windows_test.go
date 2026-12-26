//go:build windows

package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestTheTrayStaysAwayFromUpdates(t *testing.T) {
	root := t.TempDir()
	if updateUnderWay(root) { t.Fatal("nothing is updating") }
	if err := publishWebUpdateStatus(root, webServerUpdateStatus{State: "installing"}); err != nil { t.Fatal(err) }
	if !updateUnderWay(root) { t.Fatal("an install is running") }
	if err := publishWebUpdateStatus(root, webServerUpdateStatus{State: "installed"}); err != nil { t.Fatal(err) }
	if updateUnderWay(root) { t.Fatal("the install finished") }
	request := nativeBrokerServerUpdateRequestPath(root)
	if err := os.MkdirAll(filepath.Dir(request), 0700); err != nil { t.Fatal(err) }
	if err := os.WriteFile(request, []byte("{}"), 0600); err != nil { t.Fatal(err) }
	if !updateUnderWay(root) { t.Fatal("an install was asked for") }
}

func TestSessionsCanBeRead(t *testing.T) {
	if _, err := sessionsWithManager(); err != nil { t.Fatal(err) }
	for _, session := range activeSessions() { if session == 0 { t.Fatal("services have no screen") } }
}
