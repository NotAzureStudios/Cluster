package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
)

var rcDisplayPattern = regexp.MustCompile(`^1\.0\.0-rc\.[1-9][0-9]*$`)
var stableDisplayPattern = regexp.MustCompile(`^([1-9][0-9]?)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$`)

// displayReleaseVersion reads the installer-managed identity from the installed
// runtime marker. Never display a stale or cross-product release label.
func displayReleaseVersion(root string) string {
	if release, clusterVersion := installedRelease(root); release != "" && clusterVersion == version { return release }
	return "v" + version
}

// installedRelease is the version in the Server folder, which isn't always the
// one asking: a window opened before an update still runs the old program.
func installedRelease(root string) (release, clusterVersion string) {
	contents, err := os.ReadFile(filepath.Join(root, "CLUSTER_RELEASE.json"))
	if err != nil { return "", "" }
	var marker struct {
		Schema           int    `json:"schema"`
		ClusterVersion   string `json:"clusterVersion"`
		ReleaseChannel   string `json:"releaseChannel"`
		ReleaseCandidate string `json:"releaseCandidate"`
		ManagedInstaller bool   `json:"managedInstaller"`
	}
	if json.Unmarshal(contents, &marker) != nil || marker.Schema != 1 ||
		!marker.ManagedInstaller ||
		!((marker.ReleaseChannel == "rc" && rcDisplayPattern.MatchString(marker.ReleaseCandidate)) ||
		  (marker.ReleaseChannel == "stable" && stableDisplayPattern.MatchString(marker.ReleaseCandidate) && marker.ReleaseCandidate == marker.ClusterVersion)) {
		return "", ""
	}
	return marker.ReleaseCandidate, marker.ClusterVersion
}

func shownRelease(root string) string {
	if release, _ := installedRelease(root); release != "" { return release }
	return version
}
