package main

// The service writes its own log, in another process. The Manager follows that
// file so its log shows what the Server is doing, not only what the Manager did.
import (
	"bufio"
	"encoding/json"
	"io"
	"os"
	"sort"
	"strings"
	"time"
)

const (
	followStartBytes = 64 * 1024
	followPoll       = time.Second
)

func followServerLog(path string, stop <-chan struct{}, emit func(string)) {
	var file *os.File
	var reader *bufio.Reader
	var offset int64
	partial := ""
	first := true
	closeFile := func() { if file != nil { _ = file.Close(); file, reader = nil, nil } }
	defer closeFile()
	for {
		if file == nil {
			if opened, err := openShared(path); err == nil {
				file, offset, partial = opened, 0, ""
				if info, err := file.Stat(); err == nil && first && info.Size() > followStartBytes {
					offset, _ = file.Seek(info.Size()-followStartBytes, io.SeekStart)
				}
				reader = bufio.NewReader(file)
				if offset > 0 { skipped, _ := reader.ReadString('\n'); offset += int64(len(skipped)) }
				first = false
			}
		}
		for file != nil {
			chunk, err := reader.ReadString('\n')
			offset += int64(len(chunk))
			partial += chunk
			if err != nil { break }
			if line := strings.TrimRight(partial, "\r\n"); line != "" { emit(line) }
			partial = ""
		}
		// A log that was rotated or cleared starts again from the top.
		if file != nil {
			current, statErr := os.Stat(path)
			opened, openErr := file.Stat()
			if statErr != nil || openErr != nil || !os.SameFile(current, opened) || current.Size() < offset { closeFile() }
		}
		select {
		case <-stop: return
		case <-time.After(followPoll):
		}
	}
}

// readableLogLine turns a line of the Server's log into one a person can read:
// local time, the message and its reason, then the other fields.
func readableLogLine(line string) (text string, severity serverLogSeverity) {
	stamp := ""
	if when, rest, found := strings.Cut(line, " "); found {
		if at, err := time.Parse(time.RFC3339, when); err == nil { stamp, line = at.Local().Format("3:04:05 PM"), rest }
	}
	if strings.HasPrefix(line, "{") {
		var entry struct {
			Level json.Number     `json:"level"`
			Time  json.Number     `json:"time"`
			Msg   string          `json:"msg"`
			Err   json.RawMessage `json:"err"`
			Error json.RawMessage `json:"error"`
		}
		if json.Unmarshal([]byte(line), &entry) == nil && entry.Msg != "" {
			if at, err := entry.Time.Int64(); err == nil && at > 0 { stamp = time.UnixMilli(at).Local().Format("3:04:05 PM") }
			message := entry.Msg
			if reason := logReason(entry.Err, entry.Error); reason != "" && !strings.Contains(message, reason) { message += ": " + reason }
			message += logFields(line)
			level, _ := entry.Level.Int64()
			switch {
			case level >= 50: severity = logError
			case level >= 40: severity = logWarning
			default: severity = logInfo
			}
			return strings.TrimSpace(stamp + "  " + message), severity
		}
	}
	return strings.TrimSpace(stamp + "  " + line), classifyLogSeverity(line)
}

// logFields is everything else a structured line carries, as name=value.
func logFields(line string) string {
	var fields map[string]any
	if json.Unmarshal([]byte(line), &fields) != nil { return "" }
	for _, known := range []string{"level", "time", "msg", "err", "error", "pid", "hostname", "reqId", "v"} { delete(fields, known) }
	names := make([]string, 0, len(fields))
	for name := range fields { names = append(names, name) }
	sort.Strings(names)
	text := ""
	for _, name := range names {
		value, err := json.Marshal(fields[name])
		if err != nil || string(value) == "null" { continue }
		shown := strings.Trim(string(value), `"`)
		if len(shown) > 300 { shown = shown[:300] + "…" }
		text += "  " + name + "=" + shown
	}
	return text
}

func logReason(candidates ...json.RawMessage) string {
	for _, raw := range candidates {
		if len(raw) == 0 { continue }
		var detail struct{ Message string `json:"message"` }
		if json.Unmarshal(raw, &detail) == nil && detail.Message != "" { return detail.Message }
		var text string
		if json.Unmarshal(raw, &text) == nil && text != "" { return text }
	}
	return ""
}

type serverLogSeverity int

const (
	logInfo serverLogSeverity = iota
	logWarning
	logError
	logSuccess
)

func classifyLogSeverity(line string) serverLogSeverity {
	lower := strings.ToLower(line)
	has := func(words ...string) bool {
		for _, word := range words { if strings.Contains(lower, word) { return true } }
		return false
	}
	switch {
	case has("error", "failed", "could not", "couldn't", "denied", "timed out", "fatal", "stopped unexpectedly"): return logError
	case has("warn", "retry", "interrupted", "refused"): return logWarning
	case has("ready", "completed", "started", "restored", "success"): return logSuccess
	default: return logInfo
	}
}
