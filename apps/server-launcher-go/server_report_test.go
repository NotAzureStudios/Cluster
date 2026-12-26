package main

import (
	"archive/zip"
	"bytes"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestAReportHasTheLogsAndNoSecrets(t *testing.T) {
	root := t.TempDir()
	put := func(path, text string) {
		path = filepath.Join(root, "data", "system", path)
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil { t.Fatal(err) }
		if err := os.WriteFile(path, []byte(text), 0o600); err != nil { t.Fatal(err) }
	}
	put("config/cluster.config.json", `{"settings":{"publicWebUrl":"https://cluster.example.com","mailPassword":"hunter2","databaseUrlOverride":"postgresql://a:hunter2@db/x","nested":[{"apiToken":"hunter2"}]}}`)
	put("logs/windows-service.log", strings.Repeat("an ordinary line\n", 200_000)+"CLUSTER_SECRET_KEY=hunter2\nposting to https://discord.com/api/webhooks/123/hunter2\nlast line\n")
	var out bytes.Buffer
	if err := writeServerReport(root, []string{"Updates: up to date"}, &out, time.Now()); err != nil { t.Fatal(err) }
	archive, err := zip.NewReader(bytes.NewReader(out.Bytes()), int64(out.Len()))
	if err != nil { t.Fatal(err) }
	text := map[string]string{}
	for _, file := range archive.File { reader, _ := file.Open(); data, _ := io.ReadAll(reader); text[file.Name] = string(data) }
	for name, content := range text { if strings.Contains(content, "hunter2") { t.Errorf("%s has a secret in it", name) } }
	if !strings.Contains(text["Settings.json"], "cluster.example.com") || !strings.Contains(text["Summary.txt"], "Updates: up to date") { t.Fatalf("%v", text["Settings.json"]) }
	log := text["Logs/windows-service.log"]
	if !strings.HasSuffix(log, "last line\n") || !strings.HasPrefix(log, "an ordinary line\n") || len(log) > reportLogBytes { t.Fatalf("%d", len(log)) }
}
