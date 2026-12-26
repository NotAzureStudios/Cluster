package main

// One file with everything someone needs to look into a problem: the state of
// the server, what the updater did and the ends of the logs. Passwords, keys
// and addresses that work like passwords are left out.
import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"time"
)

const reportLogBytes = 2 * 1024 * 1024

var (
	secretName    = regexp.MustCompile(`(?i)(password|secret|token|webhook|apikey|api_key|credential|privatekey|databaseurl|redisurl|username)`)
	webhookInText = regexp.MustCompile(`https://[^\s"']*(?:webhooks?|hooks?)/[^\s"']+`)
)

func cleanReportText(text string) string {
	lines := strings.Split(text, "\n")
	for i, line := range lines { lines[i] = webhookInText.ReplaceAllString(redactNativeLogLine(line), "[ADDRESS LEFT OUT]") }
	return strings.Join(lines, "\n")
}

func cleanReportValue(value any) any {
	switch typed := value.(type) {
	case map[string]any:
		out := map[string]any{}
		for key, inner := range typed {
			if secretName.MatchString(key) { if inner != nil && inner != "" { out[key] = "[LEFT OUT]" }; continue }
			out[key] = cleanReportValue(inner)
		}
		return out
	case []any:
		for i := range typed { typed[i] = cleanReportValue(typed[i]) }
		return typed
	case string: return cleanReportText(typed)
	}
	return value
}

func logEnding(path string) ([]byte, error) {
	file, err := openShared(path)
	if err != nil { return nil, err }
	defer file.Close()
	info, err := file.Stat()
	if err != nil { return nil, err }
	if info.Size() > reportLogBytes {
		if _, err := file.Seek(-reportLogBytes, io.SeekEnd); err != nil { return nil, err }
	}
	data, err := io.ReadAll(io.LimitReader(file, reportLogBytes))
	if err != nil { return nil, err }
	if info.Size() > reportLogBytes { if cut := bytes.IndexByte(data, '\n'); cut >= 0 { data = data[cut+1:] } }
	return []byte(cleanReportText(string(data))), nil
}

func writeServerReport(root string, summary []string, out io.Writer, now time.Time) error {
	archive := zip.NewWriter(out)
	add := func(name string, data []byte) error {
		entry, err := archive.CreateHeader(&zip.FileHeader{Name: name, Method: zip.Deflate, Modified: now})
		if err == nil { _, err = entry.Write(data) }
		return err
	}
	lines := append([]string{"Cluster " + strings.TrimPrefix(displayReleaseVersion(root), "v"), "Report from " + now.Format("2006-01-02 15:04 MST"), runtime.GOOS + " " + runtime.GOARCH, ""}, summary...)
	lines = append(lines, "", "Checks")
	for _, check := range collectNativeOfflineDiagnostics(root).Checks { lines = append(lines, fmt.Sprintf("  %s  %s: %s", check.Status, check.Name, check.Detail)) }
	if err := add("Summary.txt", []byte(cleanReportText(strings.Join(lines, "\r\n")))); err != nil { return err }

	files := map[string]string{
		"Settings.json": clusterConfigFile(root),
		"Status.json":   filepath.Join(root, "data", "system", "runtime", "server-overview.json"),
		"PC.json":       pcHealthPath(root),
		"Update.json":   filepath.Join(root, "data", "system", "runtime", "cluster-web-update-stage.json"),
		"Release.json":  filepath.Join(root, "CLUSTER_RELEASE.json"),
	}
	for name, path := range files {
		data, err := os.ReadFile(path)
		if err != nil { continue }
		var value any
		if json.Unmarshal(data, &value) != nil { continue }
		data, _ = json.MarshalIndent(cleanReportValue(value), "", "  ")
		if err := add(name, data); err != nil { return err }
	}
	logs := filepath.Join(root, "data", "system", "logs")
	entries, _ := os.ReadDir(logs)
	sort.Slice(entries, func(i, j int) bool { return entries[i].Name() < entries[j].Name() })
	for _, entry := range entries {
		if !entry.Type().IsRegular() || !strings.Contains(entry.Name(), ".log") { continue }
		info, err := entry.Info()
		if err != nil || now.Sub(info.ModTime()) > 14*24*time.Hour { continue }
		data, err := logEnding(filepath.Join(logs, entry.Name()))
		if err != nil { data = []byte("This log couldn't be read: " + err.Error()) }
		if err := add("Logs/"+entry.Name(), data); err != nil { return err }
	}
	return archive.Close()
}
