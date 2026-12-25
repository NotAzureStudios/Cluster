package main

import (
	"bytes"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func quickDownloads(t *testing.T) {
	stall, pause, report := downloadStall, downloadPause, downloadReport
	downloadStall, downloadPause, downloadReport = 200*time.Millisecond, time.Millisecond, 0
	t.Cleanup(func() { downloadStall, downloadPause, downloadReport = stall, pause, report })
}

func fileOf(size int) []byte {
	content := make([]byte, size)
	for i := range content { content[i] = byte(i * 7 >> 3) }
	return content
}

func TestDownloadCarriesOnAfterADrop(t *testing.T) {
	quickDownloads(t)
	content := fileOf(5 << 20)
	for _, ranges := range []bool{true, false} {
		var asked []string
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			asked = append(asked, r.Header.Get("Range"))
			if !ranges { r.Header.Del("Range") }
			if len(asked) < 3 { w = &droppingWriter{w, len(asked) * 2 << 20} }
			http.ServeContent(w, r, "installer", time.Time{}, bytes.NewReader(content))
		}))
		var out bytes.Buffer
		var seen []int
		n, err := downloadUpdate(server.Client(), server.URL, int64(len(content)), &out, func(p int) { seen = append(seen, p) })
		server.Close()
		if err != nil || n != int64(len(content)) || !bytes.Equal(out.Bytes(), content) { t.Fatalf("ranges=%v: got %d bytes, %v", ranges, n, err) }
		if asked[0] != "" || !strings.HasPrefix(asked[1], "bytes=") { t.Fatalf("asked for %v", asked) }
		for i := 1; i < len(seen); i++ { if seen[i] < seen[i-1] { t.Fatalf("progress went backwards: %v", seen) } }
	}
}

func TestDownloadGivesUpOnSilenceNotOnSlowness(t *testing.T) {
	quickDownloads(t)
	slow := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Length", "10")
		for i := 0; i < 10; i++ { _, _ = w.Write([]byte("x")); w.(http.Flusher).Flush(); time.Sleep(50 * time.Millisecond) }
	}))
	defer slow.Close()
	var out bytes.Buffer
	if _, err := downloadUpdate(slow.Client(), slow.URL, 10, &out, nil); err != nil || out.Len() != 10 { t.Fatalf("a slow download was cut off: %v", err) }

	tries := 0
	silent := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { tries++; <-r.Context().Done() }))
	defer silent.Close()
	started := time.Now()
	if _, err := downloadUpdate(silent.Client(), silent.URL, 10, &out, nil); err == nil || tries != downloadTries { t.Fatalf("%d tries, %v", tries, err) }
	if time.Since(started) > 10*time.Second { t.Fatal("kept waiting on a silent server") }
}

func TestDownloadRefusesTheWrongFile(t *testing.T) {
	quickDownloads(t)
	for name, handler := range map[string]http.HandlerFunc{
		"missing": http.NotFound,
		"size":    func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte("much too long")) },
	} {
		tries := 0
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { tries++; handler(w, r) }))
		var out bytes.Buffer
		_, err := downloadUpdate(server.Client(), server.URL, 5, &out, nil)
		server.Close()
		var refused errDownloadRefused
		if !errors.As(err, &refused) || tries != 1 || out.Len() != 0 { t.Fatalf("%s: %d tries, %d bytes, %v", name, tries, out.Len(), err) }
	}
}

func TestDownloadStopsWhenTheDiskIsFull(t *testing.T) {
	quickDownloads(t)
	tries := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { tries++; _, _ = w.Write([]byte("12345")) }))
	defer server.Close()
	if _, err := downloadUpdate(server.Client(), server.URL, 5, fullDisk{}, nil); err == nil || !strings.Contains(err.Error(), "disk full") || tries != 1 { t.Fatalf("%d tries, %v", tries, err) }
}

func TestARestartMidDownloadDoesNotBlockTheNext(t *testing.T) {
	dir := t.TempDir()
	lock, old, fresh := filepath.Join(dir, "lock"), filepath.Join(dir, ".cluster-update-1.partial"), filepath.Join(dir, ".cluster-update-2.partial")
	if stageLockHeld(lock) { t.Fatal("no lock, nothing running") }
	for _, name := range []string{lock, old, fresh} { if err := os.WriteFile(name, nil, 0600); err != nil { t.Fatal(err) } }
	if !stageLockHeld(lock) { t.Fatal("a download that just started is running") }
	past := time.Now().Add(-2 * time.Hour)
	_ = os.Chtimes(lock, past, past)
	_ = os.Chtimes(old, past, past)
	if stageLockHeld(lock) { t.Fatal("a quiet lock is left over") }
	clearAbandonedDownloads(dir)
	if _, err := os.Stat(old); err == nil { t.Fatal("the abandoned file is still there") }
	if _, err := os.Stat(fresh); err != nil { t.Fatal("a download in progress was removed") }
}

type fullDisk struct{}

func (fullDisk) Write([]byte) (int, error) { return 0, errors.New("disk full") }

// droppingWriter cuts the connection after so many bytes.
type droppingWriter struct {
	http.ResponseWriter
	left int
}

func (w *droppingWriter) Write(p []byte) (int, error) {
	if len(p) > w.left { p = p[:w.left] }
	w.left -= len(p)
	n, _ := w.ResponseWriter.Write(p)
	if w.left == 0 { w.ResponseWriter.(http.Flusher).Flush(); panic(http.ErrAbortHandler) }
	return n, nil
}
