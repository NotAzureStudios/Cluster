package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"time"
)

// An installer is close to a gigabyte, so there's no limit on the whole
// download, only on silence. A dropped connection carries on where it stopped.
// The caller checks the finished file's size and SHA-256 against the signature.
const (
	downloadTries      = 6
	downloadWorthwhile = 1 << 20
)

var (
	downloadStall  = time.Minute
	downloadPause  = 5 * time.Second
	downloadReport = 5 * time.Second
)

// errDownloadRefused marks an answer that trying again won't change.
type errDownloadRefused struct{ error }

func downloadUpdate(client *http.Client, address string, size int64, out io.Writer, report func(percent int)) (int64, error) {
	var written int64
	var problem error
	for try := 0; try < downloadTries; try++ {
		time.Sleep(time.Duration(try) * downloadPause)
		got, err := downloadPart(client, address, written, size, out, report)
		written += got
		var refused errDownloadRefused
		if err == nil || errors.As(err, &refused) { return written, err }
		if got >= downloadWorthwhile { try = 0 }
		problem = err
	}
	return written, fmt.Errorf("the download kept stopping: %w", problem)
}

func downloadPart(client *http.Client, address string, from, size int64, out io.Writer, report func(int)) (int64, error) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	silence := time.AfterFunc(downloadStall, cancel)
	defer silence.Stop()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil { return 0, errDownloadRefused{err} }
	if from > 0 { request.Header.Set("Range", fmt.Sprintf("bytes=%d-", from)) }
	response, err := client.Do(request)
	if err != nil { return 0, err }
	defer response.Body.Close()
	body := &timedBody{response.Body, silence}
	left := size - from
	switch {
	case response.StatusCode == http.StatusPartialContent && from > 0:
		if response.ContentLength >= 0 && response.ContentLength != left { return 0, errDownloadRefused{errors.New("the rest of the installer isn't the signed size")} }
	case response.StatusCode == http.StatusOK:
		if response.ContentLength >= 0 && response.ContentLength != size { return 0, errDownloadRefused{errors.New("installer Content-Length differs from signed size")} }
		if _, err := io.CopyN(io.Discard, body, from); err != nil { return 0, err }
	case response.StatusCode >= 500 || response.StatusCode == http.StatusTooManyRequests:
		return 0, fmt.Errorf("installer download returned HTTP %d", response.StatusCode)
	default:
		return 0, errDownloadRefused{fmt.Errorf("installer download returned HTTP %d", response.StatusCode)}
	}
	target := &reportingWriter{out: out, done: from, size: size, report: report, last: time.Now()}
	// One byte over the signed size is enough to prove an answer too long.
	got, err := io.Copy(target, io.LimitReader(body, left+1))
	if target.failed != nil { return got, errDownloadRefused{target.failed} }
	if err == nil && got < left { err = io.ErrUnexpectedEOF }
	return got, err
}

type timedBody struct {
	io.Reader
	silence *time.Timer
}

func (b *timedBody) Read(p []byte) (int, error) {
	n, err := b.Reader.Read(p)
	if n > 0 { b.silence.Reset(downloadStall) }
	return n, err
}

type reportingWriter struct {
	out        io.Writer
	done, size int64
	report     func(int)
	last       time.Time
	failed     error
}

func (w *reportingWriter) Write(p []byte) (int, error) {
	n, err := w.out.Write(p)
	w.done += int64(n)
	if err != nil { w.failed = err; return n, err }
	if w.report != nil && time.Since(w.last) >= downloadReport {
		w.last = time.Now()
		w.report(int(min(99, w.done*100/max(1, w.size))))
	}
	return n, nil
}

// clearAbandonedDownloads removes what a restart mid-download left behind.
func clearAbandonedDownloads(staging string) {
	names, _ := filepath.Glob(filepath.Join(staging, ".cluster-update-*.partial"))
	for _, name := range names {
		if info, err := os.Lstat(name); err == nil && info.Mode().IsRegular() && time.Since(info.ModTime()) > time.Hour { _ = os.Remove(name) }
	}
}

// A running download touches its lock every few seconds. One left by a restart
// goes quiet and stops counting.
const stageLockQuiet = 10 * time.Minute

func stageLockHeld(path string) bool {
	info, err := os.Lstat(path)
	return err == nil && time.Since(info.ModTime()) < stageLockQuiet
}
