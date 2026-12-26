package main

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// The tray icon belongs to the server: while the service runs, everyone signed
// in on this PC has it. Windows gives services no screen of their own, so the
// updater service, which runs all the time, opens the Manager for them.

// trayHiddenPath holds the process ID of the server run someone hid the tray
// icon for. The next run has another ID, which brings the icon back.
func trayHiddenPath(root string) string {
	return filepath.Join(root, "data", "system", "runtime", "tray-hidden")
}

func hideTrayFor(root string, servicePID uint32) error {
	return os.WriteFile(trayHiddenPath(root), []byte(strconv.FormatUint(uint64(servicePID), 10)), 0600)
}

func trayHiddenFor(root string, servicePID uint32) bool {
	data, err := os.ReadFile(trayHiddenPath(root))
	return err == nil && strings.TrimSpace(string(data)) == strconv.FormatUint(uint64(servicePID), 10)
}

// trayBlockedBy reports whether a program in someone's session means the tray
// is already there, or that Cluster's files are being replaced.
func trayBlockedBy(program string) bool {
	name := strings.ToLower(program)
	return name == "clusterserver.exe" || strings.HasPrefix(name, "cluster updater") || strings.HasPrefix(name, "cluster-installer")
}
