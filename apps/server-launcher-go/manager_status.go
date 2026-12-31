package main

// What the Server Manager says about this server, worked out from plain values
// so it can be tested anywhere. The running Server writes its own view of
// updates, backups, storage and outside access every minute; the Manager adds
// what it can see itself, which is all there is when Cluster is down.
import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type serverOverview struct {
	Schema    int       `json:"schema"`
	WrittenAt time.Time `json:"writtenAt"`
	Address   string    `json:"address"`
	People    int       `json:"people"`
	Updates   struct {
		State     string    `json:"state"`
		Release   string    `json:"release"`
		InstallAt time.Time `json:"installAt"`
		Problem   string    `json:"problem"`
	} `json:"updates"`
	Backup struct {
		State   string    `json:"state"`
		LastAt  time.Time `json:"lastAt"`
		Tested  bool      `json:"tested"`
		Problem string    `json:"problem"`
	} `json:"backup"`
	Storage struct {
		State      string `json:"state"`
		FreeBytes  uint64 `json:"freeBytes"`
		TotalBytes uint64 `json:"totalBytes"`
		FullInDays *int   `json:"fullInDays"`
	} `json:"storage"`
	Access   accessCheck     `json:"access"`
	Problems []serverProblem `json:"problems"`
	Work     struct {
		Running     []struct{ Label string `json:"label"`; Progress *int `json:"progress"` } `json:"running"`
		PausedUntil time.Time `json:"pausedUntil"`
	} `json:"work"`
}

type accessCheck struct {
	State                string    `json:"state"`
	CheckedAt            time.Time `json:"checkedAt"`
	CertificateExpiresAt time.Time `json:"certificateExpiresAt"`
	Problem              string    `json:"problem"`
}

type serverProblem struct {
	At    time.Time `json:"at"`
	Title string    `json:"title"`
	Count int       `json:"count"`
	Open  bool      `json:"open"`
}

func readServerOverview(root string) (serverOverview, bool) {
	var overview serverOverview
	data, err := os.ReadFile(filepath.Join(root, "data", "system", "runtime", "server-overview.json"))
	if err != nil || len(data) > 256*1024 { return overview, false }
	return overview, json.Unmarshal(data, &overview) == nil && overview.Schema == 1
}

type rowTone int

const (
	toneOK rowTone = iota
	toneOff
	toneBusy
	toneWarn
	toneBad
)

type rowKind int

const (
	rowUpdates rowKind = iota
	rowVersions
	rowBackup
	rowStorage
	rowAccess
	rowPC
	rowProblems
	managerRowCount
)

type managerRow struct {
	Title  string
	Detail string
	Tone   rowTone
	// Action is the button's short label; empty hides it.
	Action string
}

// managerFacts is everything the rows are decided from.
type managerFacts struct {
	Now      time.Time
	Release  string
	Running  bool
	Starting bool
	Failure  string // why Cluster isn't running, when nobody stopped it
	Recovery *serviceRecoveryState
	Overview *serverOverview
	// Backups found on disk, for when the Server can't say.
	LastBackup *serverBackup

	Update        webUpdateFacts
	UpdaterReady  bool
	Service       bool
	Working       string // the update or repair step under way
	Band          *updateBand // an update or download under way
	Previous      []previousServerVersion
	AvailableName string // a newer release the feed offers, not downloaded yet

	DiskFree  uint64
	DiskTotal uint64
	History   []historyPoint // the last day, five minutes apart
	Health    *pcHealth
	Power     *pcPower
	Access    *accessCheck // the last test from this window
}

// webUpdateFacts is the part of the updater's status the Manager shows.
type webUpdateFacts struct {
	State    string
	Release  string
	Message  string
	WentBack bool
}

func managerRows(f managerFacts) [managerRowCount]managerRow {
	rows := [managerRowCount]managerRow{
		rowUpdates: updatesRow(f), rowVersions: versionsRow(f), rowBackup: backupRow(f), rowStorage: storageRow(f), rowAccess: accessRow(f), rowPC: pcRow(f.Health, f.Power, f.Now), rowProblems: problemsRow(f),
	}
	// Nothing else touches the server while a version is being replaced.
	if f.Band != nil && !f.Band.Online { rows[rowBackup].Action, rows[rowStorage].Action = "", "" }
	return rows
}

func updatesRow(f managerFacts) managerRow {
	row := managerRow{Title: "Updates", Detail: "Up to date", Action: "Check"}
	name := firstText(f.Update.Release, "The update")
	switch {
	case f.Band != nil:
		return managerRow{Title: row.Title, Detail: f.Band.Title, Tone: toneBusy}
	case f.Working != "":
		return managerRow{Title: row.Title, Detail: f.Working, Tone: toneBusy}
	case f.Update.State == "blocked":
		return managerRow{Title: row.Title, Detail: f.Update.Message, Tone: toneBad, Action: "Fix it"}
	case f.Update.State == "recovered" && !f.Update.WentBack, f.Update.State == "failed":
		row.Detail, row.Tone, row.Action = f.Update.Message, toneWarn, "Try again"
	case !f.Service:
		row.Detail, row.Tone, row.Action = "Automatic updates are off: Cluster isn't a Windows service yet", toneWarn, "Set up"
	case !f.UpdaterReady:
		row.Detail, row.Tone, row.Action = "Automatic updates need a one-time setup", toneWarn, "Set up"
	case f.Update.State == "verified":
		row.Detail, row.Action = name+" is ready to install", "Install"
		if f.Overview != nil && !f.Overview.Updates.InstallAt.IsZero() && f.Overview.Updates.InstallAt.After(f.Now) {
			row.Detail = name + " installs " + lowerFirst(dayAndTime(f.Overview.Updates.InstallAt, f.Now))
		}
	case f.AvailableName != "":
		row.Detail, row.Action = f.AvailableName+" is available", "Update"
	}
	return row
}

// versionsRow says which versions this server can return to. Only ones an
// update replaced here count: a version needs its own copy of the database.
func versionsRow(f managerFacts) managerRow {
	if len(f.Previous) == 0 {
		return managerRow{Title: "Go back to", Detail: "No earlier version yet", Tone: toneOff}
	}
	names := []string{}
	for _, version := range f.Previous { names = append(names, version.Release+" ("+lowerFirst(dayAndTime(version.SavedAt, f.Now))+")") }
	row := managerRow{Title: "Go back to", Detail: strings.Join(names, ", "), Tone: toneOK}
	if f.Service && f.Band == nil && f.Working == "" { row.Action = "Go back" }
	return row
}

func backupRow(f managerFacts) managerRow {
	row := managerRow{Title: "Backup", Action: "Restore"}
	var last time.Time
	tested := false
	if f.LastBackup != nil { last, tested = f.LastBackup.CreatedAt, f.LastBackup.Tested }
	if last.IsZero() {
		return managerRow{Title: row.Title, Detail: "No backup yet", Tone: toneWarn}
	}
	row.Detail = dayAndTime(last, f.Now)
	if tested { row.Detail += ", tested" }
	if f.Overview != nil && f.Overview.Backup.Problem != "" {
		row.Tone = toneWarn
		row.Detail = strings.TrimSuffix(f.Overview.Backup.Problem, ".") + " · last " + lowerFirst(row.Detail)
	} else if f.Now.Sub(last) > 8*24*time.Hour {
		row.Tone = toneWarn
	}
	return row
}

func storageRow(f managerFacts) managerRow {
	row := managerRow{Title: "Storage"}
	free, total := f.DiskFree, f.DiskTotal
	if f.Overview != nil && f.Running && f.Overview.Storage.TotalBytes > 0 { free, total = f.Overview.Storage.FreeBytes, f.Overview.Storage.TotalBytes }
	if total == 0 { return managerRow{Title: row.Title, Detail: "Checking…", Tone: toneOff} }
	row.Detail = fmt.Sprintf("%s free of %s", formatBytesCompact(free), formatBytesCompact(total))
	if f.Overview != nil && f.Overview.Storage.FullInDays != nil {
		row.Detail += ", full in about " + roughDays(*f.Overview.Storage.FullInDays)
		if *f.Overview.Storage.FullInDays <= 30 { row.Tone = toneWarn }
	}
	const gib = 1 << 30
	if free < 5*gib || (free < 20*gib && free*10 < total) { row.Tone = toneWarn }
	if f.Running { row.Action = "Clean up" }
	return row
}

func accessRow(f managerFacts) managerRow {
	row := managerRow{Title: "Outside access", Action: "Test"}
	address := ""
	if f.Overview != nil { address = f.Overview.Address }
	check := f.Access
	if check == nil && f.Overview != nil && f.Running { check = &f.Overview.Access }
	switch {
	case address == "" || isLocalAddress(address):
		return managerRow{Title: row.Title, Detail: "Only this network: no public address is set", Tone: toneOff}
	case check == nil || check.CheckedAt.IsZero():
		row.Detail, row.Tone = hostOf(address)+" hasn't been tested", toneOff
	case check.Problem != "":
		row.Detail, row.Tone = check.Problem, toneWarn
	default:
		row.Detail = hostOf(address) + " is reachable"
		if !check.CertificateExpiresAt.IsZero() { row.Detail += ", certificate valid until " + check.CertificateExpiresAt.Local().Format("Jan 2") }
	}
	return row
}

func problemsRow(f managerFacts) managerRow {
	row := managerRow{Title: "Problems", Detail: "None today"}
	// An update stops Cluster on purpose.
	if f.Band != nil { return row }
	if f.Recovery != nil {
		row.Tone, row.Action = toneBad, "Show in log"
		row.Detail = fmt.Sprintf("Cluster stopped unexpectedly. Try %d, starting it again ", f.Recovery.Attempt)
		if f.Recovery.NextAt.After(f.Now.Add(3 * time.Second)) { row.Detail += "at " + f.Recovery.NextAt.Local().Format("3:04 PM") } else { row.Detail += "now" }
		return row
	}
	if f.Failure != "" {
		row.Detail, row.Tone, row.Action = "Cluster didn't start: "+f.Failure, toneBad, "Show in log"
		return row
	}
	if f.Overview == nil || len(f.Overview.Problems) == 0 { return row }
	row.Tone, row.Action = toneOff, "Show in log"
	parts := []string{}
	for _, problem := range f.Overview.Problems {
		if problem.Open { row.Tone = toneWarn }
		part := problem.Title
		if problem.Count > 1 { part += fmt.Sprintf(" (%d times)", problem.Count) }
		parts = append(parts, part+", "+lowerFirst(dayAndTime(problem.At, f.Now)))
	}
	row.Detail = strings.Join(parts, "  ·  ")
	return row
}

// updateButtonLabel spells out the updates action, which sits with the main
// buttons rather than on its line.
func updateButtonLabel(action string) string {
	switch action {
	case "Check": return "Check for updates"
	case "Update": return "Download update"
	case "Install": return "Install update"
	case "Set up": return "Set up updates"
	case "Fix it": return "Fix updates"
	case "Try again": return "Try update again"
	}
	return action
}

// worstRow is what the tray icon shows, and which row it's about.
func worstRow(rows [managerRowCount]managerRow) (rowKind, rowTone) {
	kind, tone := rowUpdates, toneOK
	for i, row := range rows {
		if row.Tone >= toneWarn && row.Tone > tone { kind, tone = rowKind(i), row.Tone }
	}
	return kind, tone
}

func (row managerRow) summary() string {
	if row.Detail == "" { return row.Title }
	return row.Title + ": " + row.Detail
}

/* ---- Words ---- */

func firstText(values ...string) string {
	for _, value := range values { if strings.TrimSpace(value) != "" { return value } }
	return ""
}

func plural(count int, noun string) string {
	if count == 1 { return "1 " + noun }
	return fmt.Sprintf("%d %ss", count, noun)
}

func lowerFirst(text string) string {
	for _, word := range []string{"Today", "Yesterday", "Tomorrow", "Tonight"} {
		if strings.HasPrefix(text, word) { return strings.ToLower(text[:1]) + text[1:] }
	}
	return text
}

// dayAndTime is "Today at 2:00 AM", "Tomorrow at 3:00 AM" or "Dec 3 at 2:00 AM".
func dayAndTime(at, now time.Time) string {
	at, now = at.Local(), now.Local()
	day := func(t time.Time) time.Time { return time.Date(t.Year(), t.Month(), t.Day(), 12, 0, 0, 0, time.UTC) }
	name := at.Format("Jan 2")
	switch int(day(at).Sub(day(now)).Hours() / 24) {
	case 0: name = "Today"
	case -1: name = "Yesterday"
	case 1: name = "Tomorrow"
	}
	return name + " at " + at.Format("3:04 PM")
}

func roughDays(days int) string {
	switch {
	case days <= 1: return "a day"
	case days < 14: return fmt.Sprintf("%d days", days)
	case days < 60: return fmt.Sprintf("%d weeks", (days+3)/7)
	default: return fmt.Sprintf("%d months", (days+15)/30)
	}
}

func upFor(started, now time.Time) string {
	d := now.Sub(started)
	switch {
	case started.IsZero() || d < 0: return ""
	case d >= 24*time.Hour: return fmt.Sprintf("up %dd %dh", int(d.Hours())/24, int(d.Hours())%24)
	case d >= time.Hour: return fmt.Sprintf("up %dh %dm", int(d.Hours()), int(d.Minutes())%60)
	default: return fmt.Sprintf("up %dm", int(d.Minutes()))
	}
}

func hostOf(address string) string {
	host := address
	if _, rest, found := strings.Cut(host, "://"); found { host = rest }
	host, _, _ = strings.Cut(host, "/")
	return host
}

func isLocalAddress(address string) bool {
	host := strings.ToLower(hostOf(address))
	if strings.HasPrefix(host, "[") { host, _, _ = strings.Cut(host[1:], "]") } else { host, _, _ = strings.Cut(host, ":") }
	return host == "localhost" || host == "::1" || strings.HasPrefix(host, "127.")
}

func formatBytesCompact(value uint64) string {
	const mib = 1024 * 1024
	const gib = 1024 * mib
	if value >= gib {
		return fmt.Sprintf("%.1f GB", float64(value)/float64(gib))
	}
	if value >= mib {
		return fmt.Sprintf("%.0f MB", float64(value)/float64(mib))
	}
	return fmt.Sprintf("%d KB", value/1024)
}

func serviceLogPath(root string) string { return filepath.Join(root, "data", "system", "logs", "windows-service.log") }

var startErrorMessage = regexp.MustCompile(`"message":"((?:[^"\\]|\\.)*)"`)

// serviceFailure is why Cluster's last start failed, in the log's own words, or
// "" when it was stopped on purpose or the log doesn't say.
func serviceFailure(logPath string) string {
	file, err := openShared(logPath)
	if err != nil { return "" }
	defer file.Close()
	if info, err := file.Stat(); err == nil && info.Size() > 64*1024 { _, _ = file.Seek(info.Size()-64*1024, 0) }
	data := make([]byte, 64*1024)
	n, _ := file.Read(data)
	reason := ""
	for _, raw := range strings.Split(string(data[:n]), "\n") {
		line := raw
		if _, rest, found := strings.Cut(strings.TrimSpace(line), " "); found { line = rest }
		switch {
		case strings.HasPrefix(line, "Native service starting"), strings.HasPrefix(line, "SCM stop requested"), strings.HasPrefix(line, "API and web readiness confirmed"), strings.HasPrefix(line, "Host drained"):
			reason = ""
		case strings.HasPrefix(line, "Service preflight blocked: "), strings.HasPrefix(line, "Service permission preflight blocked: "),
			strings.HasPrefix(line, "Runtime preparation failed: "), strings.HasPrefix(line, "Environment preparation failed: "), strings.HasPrefix(line, "Application preparation failed: "):
			_, reason, _ = strings.Cut(line, ": ")
			reason = strings.ToUpper(reason[:1]) + reason[1:]
		case reason != "":
			// What went wrong first is the cause.
		case strings.Contains(raw, `"msg":"Cluster server failed to start"`):
			if match := startErrorMessage.FindStringSubmatch(raw); match != nil {
				if text, err := strconv.Unquote(`"` + match[1] + `"`); err == nil { reason = clipText(strings.Join(strings.Fields(text), " "), 240) }
			}
		case strings.HasPrefix(line, "Start failed: "):
			_, reason, _ = strings.Cut(line, ": ")
		case strings.HasPrefix(line, "Host exited: "):
			reason = "Cluster stopped while starting. The server log has the details"
		}
	}
	return reason
}

/* ---- What it's doing, and how busy it's been ---- */

func workLine(overview *serverOverview, now time.Time) string {
	if overview == nil { return "" }
	parts := []string{}
	for i, work := range overview.Work.Running {
		if i == 3 { parts = append(parts, fmt.Sprintf("%d more", len(overview.Work.Running)-3)); break }
		label := work.Label
		if work.Progress != nil && *work.Progress > 0 { label += fmt.Sprintf(" %d%%", *work.Progress) }
		parts = append(parts, label)
	}
	line := ""
	if len(parts) > 0 { line = "Working on " + strings.Join(parts, ", ") }
	if overview.Work.PausedUntil.After(now) {
		if line != "" { line += "  ·  " }
		line += "Heavy work paused until " + overview.Work.PausedUntil.Local().Format("3:04 PM")
	}
	return line
}

type historyPoint struct {
	At     int64    `json:"at"`
	CPU    float64  `json:"cpu"`
	Memory float64  `json:"memory"`
	Disk   *float64 `json:"disk"`
}

func readHistory(root string, now time.Time) []historyPoint {
	var file struct{ Recent []historyPoint `json:"recent"` }
	data, err := os.ReadFile(filepath.Join(root, "data", "system", "operations", "server-history.json"))
	if err != nil || len(data) > 2*1024*1024 || json.Unmarshal(data, &file) != nil { return nil }
	from := now.Add(-24 * time.Hour).UnixMilli()
	for i, point := range file.Recent { if point.At >= from { return file.Recent[i:] } }
	return nil
}

// historyColumns turns a day into `columns` heights from 0 to 100, the highest
// value of each stretch, and -1 where Cluster wasn't running.
func historyColumns(points []historyPoint, read func(historyPoint) float64, columns int, now time.Time) []int {
	heights := make([]int, columns)
	for i := range heights { heights[i] = -1 }
	from := now.Add(-24 * time.Hour).UnixMilli()
	for _, point := range points {
		column := int((point.At - from) * int64(columns) / (24 * time.Hour).Milliseconds())
		if column < 0 || column >= columns { continue }
		heights[column] = max(heights[column], int(min(max(read(point), 0), 100)+0.5))
	}
	return heights
}
