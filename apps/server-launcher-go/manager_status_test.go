package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func goodServer(now time.Time) managerFacts {
	overview := &serverOverview{Address: "https://cluster.example.com"}
	overview.Storage.FreeBytes, overview.Storage.TotalBytes = 60<<30, 120<<30
	overview.Access = accessCheck{State: "ok", CheckedAt: now, CertificateExpiresAt: now.Add(60 * 24 * time.Hour)}
	return managerFacts{Now: now, Running: true, Service: true, UpdaterReady: true, Release: "2.8.1", Overview: overview,
		LastBackup: &serverBackup{CreatedAt: now.Add(-10 * time.Hour), Tested: true}, DiskFree: 60 << 30, DiskTotal: 120 << 30, Update: webUpdateFacts{State: "installed"}}
}

func TestAHealthyServerIsAllGreen(t *testing.T) {
	now := time.Date(2026, 12, 25, 12, 0, 0, 0, time.Local)
	rows := managerRows(goodServer(now))
	if _, tone := worstRow(rows); tone != toneOK { t.Fatalf("%+v", rows) }
	for kind, want := range map[rowKind]string{rowUpdates: "Up to date", rowBackup: "Today at 2:00 AM, tested", rowStorage: "60.0 GB free of 120.0 GB", rowAccess: "cluster.example.com is reachable, certificate valid until Feb 23"} {
		if rows[kind].Detail != want { t.Errorf("%d: %q, want %q", kind, rows[kind].Detail, want) }
	}
}

func TestWhatNeedsAPersonShowsWithItsFix(t *testing.T) {
	now := time.Date(2026, 12, 25, 12, 0, 0, 0, time.Local)
	days := 21
	for name, test := range map[string]struct {
		change func(*managerFacts)
		row    rowKind
		tone   rowTone
		detail string
		action string
	}{
		"stopped update":     {func(f *managerFacts) { f.Update = webUpdateFacts{State: "blocked", Message: "why"} }, rowUpdates, toneBad, "why", "Fix it"},
		"rolled back":        {func(f *managerFacts) { f.Update = webUpdateFacts{State: "recovered", Message: "why"} }, rowUpdates, toneWarn, "why", "Try again"},
		"updater not set up": {func(f *managerFacts) { f.UpdaterReady = false }, rowUpdates, toneWarn, "one-time setup", "Set up"},
		"no backup":          {func(f *managerFacts) { f.LastBackup = nil }, rowBackup, toneWarn, "No backup yet", ""},
		"backups off":        {func(f *managerFacts) { f.Overview.Backup.Problem = "Automatic backups are off." }, rowBackup, toneWarn, "Automatic backups are off · last today", "Restore"},
		"filling up":         {func(f *managerFacts) { f.Overview.Storage.FullInDays = &days }, rowStorage, toneWarn, "full in about 3 weeks", "Clean up"},
		"unreachable":        {func(f *managerFacts) { f.Overview.Access.Problem = "It didn't answer." }, rowAccess, toneWarn, "didn't answer", "Test"},
		"crashed":            {func(f *managerFacts) { f.Recovery = &serviceRecoveryState{Attempt: 3, NextAt: now.Add(5 * time.Minute)} }, rowProblems, toneBad, "Try 3, starting it again at 12:05 PM", "Show in log"},
		"didn't start":       {func(f *managerFacts) { f.Running, f.Failure = false, "The database is missing." }, rowProblems, toneBad, "database is missing", "Show in log"},
	} {
		facts := goodServer(now)
		test.change(&facts)
		rows := managerRows(facts)
		row := rows[test.row]
		if row.Tone != test.tone || !strings.Contains(row.Detail, test.detail) || row.Action != test.action { t.Errorf("%s: %+v", name, row) }
		if kind, tone := worstRow(rows); kind != test.row || tone != test.tone { t.Errorf("%s: the tray shows %d %d", name, kind, tone) }
	}
}

func TestUpdatesSayWhatHappensNext(t *testing.T) {
	now := time.Date(2026, 12, 25, 12, 0, 0, 0, time.Local)
	facts := goodServer(now)
	facts.AvailableName = "2.8.2"
	if row := updatesRow(facts); row.Detail != "2.8.2 is available" || row.Action != "Update" { t.Fatalf("%+v", row) }
	facts.Update = webUpdateFacts{State: "verified", Release: "2.8.2"}
	if row := updatesRow(facts); row.Detail != "2.8.2 is ready to install" || row.Action != "Install" { t.Fatalf("%+v", row) }
	facts.Overview.Updates.InstallAt = now.Add(15 * time.Hour)
	if row := updatesRow(facts); row.Detail != "2.8.2 installs tomorrow at 3:00 AM" { t.Fatalf("%+v", row) }
	facts.Working = "Downloading"
	if row := updatesRow(facts); row.Tone != toneBusy || row.Action != "" { t.Fatalf("%+v", row) }
	facts.Working, facts.Update = "", webUpdateFacts{State: "recovered", WentBack: true, Message: "went back"}
	facts.AvailableName = ""
	if row := updatesRow(facts); row.Tone != toneOK { t.Fatalf("going back on purpose isn't a problem: %+v", row) }
}

func TestAStoppedServerStillKnowsItsBackupsAndDisk(t *testing.T) {
	now := time.Date(2026, 12, 25, 12, 0, 0, 0, time.Local)
	rows := managerRows(managerFacts{Now: now, Service: true, UpdaterReady: true, LastBackup: &serverBackup{CreatedAt: now.Add(-30 * time.Hour)}, DiskFree: 60 << 30, DiskTotal: 120 << 30})
	if rows[rowBackup].Detail != "Yesterday at 6:00 AM" || rows[rowBackup].Action != "Restore" || rows[rowStorage].Action != "" || rows[rowAccess].Tone != toneOff { t.Fatalf("%+v", rows) }
	for _, address := range []string{"http://localhost:3000", "http://127.0.0.1", "http://[::1]:3000"} { if !isLocalAddress(address) { t.Error(address) } }
	if isLocalAddress("https://cluster.example.com") { t.Error("a public address isn't local") }
}

func TestTheServersOwnLogIsFollowedAndReadable(t *testing.T) {
	path := filepath.Join(t.TempDir(), "windows-service.log")
	write := func(text string, flags int) {
		file, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|flags, 0600)
		if err != nil { t.Fatal(err) }
		if _, err := file.WriteString(text); err != nil { t.Fatal(err) }
		file.Close()
	}
	write("one\ntwo\n", os.O_TRUNC)
	lines, stop := make(chan string, 20), make(chan struct{})
	defer close(stop)
	go followServerLog(path, stop, func(line string) { lines <- line })
	expect := func(want string) {
		t.Helper()
		select {
		case got := <-lines: if got != want { t.Fatalf("got %q, want %q", got, want) }
		case <-time.After(5 * time.Second): t.Fatalf("never saw %q", want)
		}
	}
	expect("one"); expect("two")
	write("thr", os.O_APPEND)
	time.Sleep(1200 * time.Millisecond)
	write("ee\n", os.O_APPEND)
	expect("three")
	if err := os.Rename(path, path+".1"); err != nil { t.Fatal(err) }
	write("after rotation\n", os.O_TRUNC)
	expect("after rotation")

	text, severity := readableLogLine(`2026-12-25T09:00:00Z {"level":50,"time":1766653200000,"msg":"Backup failed","err":{"message":"disk full","stack":"x"},"reqId":"1"}`)
	if !strings.HasSuffix(text, "  Backup failed: disk full") || severity != logError || strings.Contains(text, "reqId") { t.Fatalf("%q %v", text, severity) }
	if text, _ := readableLogLine(`{"level":30,"time":1766653200000,"msg":"done","reqId":"1","ms":12,"job":"thumb"}`); !strings.HasSuffix(text, "  done  job=thumb  ms=12") { t.Fatalf("%q", text) }
	if text, severity := readableLogLine("2026-12-25T09:00:00Z API and web readiness confirmed"); !strings.HasSuffix(text, "  API and web readiness confirmed") || severity == logError { t.Fatalf("%q", text) }
	if text, _ := readableLogLine("plain"); text != "plain" { t.Fatal(text) }
}
