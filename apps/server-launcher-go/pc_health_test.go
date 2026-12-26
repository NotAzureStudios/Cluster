package main

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestDrivesSayWhatsWrongWithThem(t *testing.T) {
	drives, err := judgeDrives([]byte(`[
	 {"name":"Samsung SSD 980","letters":"C","media":"SSD","size":1000204886016,"health":0,"predicted":false,"temperature":70,"wear":4,"uncorrected":0},
	 {"name":"WDC WD40","letters":"DE","media":"HDD","size":4e12,"health":0,"predicted":true,"temperature":31,"wear":null,"uncorrected":null},
	 {"name":"Old SSD","letters":"","media":"SSD","size":5e11,"health":0,"predicted":false,"temperature":0,"wear":93,"uncorrected":3},
	 {"name":"Hot HDD","letters":"F","media":"HDD","size":5e11,"health":0,"predicted":false,"temperature":64,"wear":0,"uncorrected":0}]`))
	if err != nil || len(drives) != 4 { t.Fatalf("%v %v", drives, err) }
	by := map[string]driveHealth{}
	for _, drive := range drives { by[drive.Name] = drive }
	if drive := by["C: (Samsung SSD 980)"]; drive.State != "ok" || drive.WearPercent != 4 || drive.TemperatureC != 70 { t.Errorf("%+v", drive) }
	if drive := by["D:, E: (WDC WD40)"]; drive.State != "bad" || !strings.Contains(drive.Problem, "failing") { t.Errorf("%+v", drive) }
	if drive := by["Old SSD"]; drive.State != "warn" || !strings.Contains(drive.Problem, "93%") { t.Errorf("%+v", drive) }
	if drive := by["F: (Hot HDD)"]; drive.State != "warn" || !strings.Contains(drive.Problem, "64 °C") { t.Errorf("%+v", drive) }
}

func TestClusterStopsBeforeTheBatteryDoesAndComesBack(t *testing.T) {
	var watch powerWatch
	now := time.Now()
	at := func(seconds int, plugged bool, percent, left int) powerAction { return watch.next(powerReading{Battery: true, Plugged: plugged, Percent: percent, Seconds: left}, now.Add(time.Duration(seconds)*time.Second)) }
	if got := at(0, true, 100, -1); got != powerNothing { t.Fatal(got) }
	// A flicker isn't news.
	if at(10, false, 100, -1) != powerNothing || at(20, true, 100, -1) != powerNothing || at(90, true, 100, -1) != powerNothing { t.Fatal("a flicker was reported") }
	if at(100, false, 99, -1) != powerNothing || at(161, false, 90, 3000) != powerLost || at(200, false, 60, 900) != powerNothing { t.Fatal("an outage is reported once") }
	if at(300, false, 40, 290) != powerStop || at(310, false, 38, 200) != powerNothing { t.Fatal("it stops once, with five minutes left") }
	if at(400, true, 40, -1) != powerNothing || at(430, false, 40, -1) != powerNothing || at(440, true, 40, -1) != powerNothing { t.Fatal("power has to hold for a minute") }
	if at(501, true, 45, -1) != powerBack || at(600, true, 50, -1) != powerNothing { t.Fatal("then it starts again") }
	if at(700, false, 20, -1) != powerStop { t.Fatal("20 percent is the end") }
	if watch.next(powerReading{Percent: -1, Seconds: -1}, now) != powerBack { t.Fatal("unplugging the UPS cable must not keep Cluster stopped") }
	var none powerWatch
	if none.next(powerReading{Percent: -1, Seconds: -1}, now) != powerNothing { t.Fatal("a PC without a battery has nothing to watch") }
}

func TestThePCLineLeadsWithWhatMatters(t *testing.T) {
	now := time.Now()
	since := now.Add(-26 * time.Hour)
	if row := pcRow(nil, nil, now); row.Tone != toneOff { t.Fatalf("%+v", row) }
	row := pcRow(&pcHealth{WrittenAt: now, Drives: []driveHealth{{Name: "C:", State: "ok", TemperatureC: 40}, {Name: "D:", State: "ok"}}}, &pcPower{Battery: true, Percent: 100}, now)
	if row.Tone != toneOK || row.Detail != "2 healthy drives, 40 °C  ·  battery 100%" { t.Fatalf("%+v", row) }
	row = pcRow(&pcHealth{WrittenAt: now, RestartSince: &since, Drives: []driveHealth{{Name: "D:", State: "bad", Problem: "is failing. Replace it soon"}}}, nil, now)
	if row.Tone != toneBad || !strings.HasPrefix(row.Detail, "D: is failing") || !strings.Contains(row.Detail, "waiting to restart") { t.Fatalf("%+v", row) }
	row = pcRow(nil, &pcPower{Battery: true, OnBattery: true, Stopped: true, Percent: 19}, now)
	if row.Tone != toneBad || !strings.Contains(row.Detail, "19%") { t.Fatalf("%+v", row) }
}

func TestADayOfHistoryFitsAnyWidth(t *testing.T) {
	now := time.Now()
	points := []historyPoint{{At: now.Add(-23*time.Hour - 50*time.Minute).UnixMilli(), CPU: 10}, {At: now.Add(-23*time.Hour - 45*time.Minute).UnixMilli(), CPU: 40}, {At: now.Add(-time.Minute).UnixMilli(), CPU: 130}, {At: now.Add(-30 * time.Hour).UnixMilli(), CPU: 99}}
	columns := historyColumns(points, func(p historyPoint) float64 { return p.CPU }, 48, now)
	if columns[0] != 40 || columns[47] != 100 || columns[20] != -1 { t.Fatalf("%v", columns) }
}

func TestTheSummarySaysWhatItsWorkingOn(t *testing.T) {
	var overview serverOverview
	if workLine(nil, time.Now()) != "" || workLine(&overview, time.Now()) != "" { t.Fatal("nothing to say") }
	if err := json.Unmarshal([]byte(`{"work":{"running":[{"label":"Backup","progress":null},{"label":"2 video conversions","progress":40}],"pausedUntil":null}}`), &overview); err != nil { t.Fatal(err) }
	if line := workLine(&overview, time.Now()); line != "Working on Backup, 2 video conversions 40%" { t.Fatal(line) }
}
