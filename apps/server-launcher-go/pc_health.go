package main

// What this PC itself says: drives that are wearing out, a Windows restart
// that's waiting, and power. The updater service writes the drives, since only
// it may ask; the Server's own service writes the power. The Manager, the web
// and the iPhone app read both.
import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

type driveReading struct {
	Name           string  `json:"name"`
	Letters        string  `json:"letters"`
	Media          string  `json:"media"`
	Size           float64 `json:"size"`
	Health         *int    `json:"health"` // Windows: 0 healthy, 1 warning, 2 unhealthy
	Predicted      bool    `json:"predicted"`
	Temperature    *int    `json:"temperature"`
	Wear           *int    `json:"wear"`
	Uncorrected    *int64  `json:"uncorrected"`
}

type driveHealth struct {
	Name         string `json:"name"`
	State        string `json:"state"` // ok, warn or bad
	Problem      string `json:"problem,omitempty"`
	SizeBytes    int64  `json:"sizeBytes,omitempty"`
	TemperatureC int    `json:"temperatureC,omitempty"`
	WearPercent  int    `json:"wearPercent,omitempty"`
}

type pcHealth struct {
	Schema       int           `json:"schema"`
	WrittenAt    time.Time     `json:"writtenAt"`
	Drives       []driveHealth `json:"drives"`
	RestartSince *time.Time    `json:"restartSince,omitempty"`
}

type pcPower struct {
	Battery   bool      `json:"battery"` // there is one, like a UPS
	OnBattery bool      `json:"onBattery"`
	Percent   int       `json:"percent"`
	Stopped   bool      `json:"stopped"`
	WrittenAt time.Time `json:"writtenAt"`
}

func pcHealthPath(root string) string { return filepath.Join(root, "data", "system", "runtime", "pc-health.json") }
func pcPowerPath(root string) string  { return filepath.Join(root, "data", "system", "runtime", "pc-power.json") }

func judgeDrive(reading driveReading) driveHealth {
	drive := driveHealth{Name: strings.TrimSpace(reading.Name), State: "ok", SizeBytes: int64(reading.Size)}
	if drive.Name == "" { drive.Name = "Drive" }
	if letters := strings.TrimSpace(reading.Letters); letters != "" { drive.Name = strings.Join(strings.Split(letters, ""), ":, ") + ": (" + drive.Name + ")" }
	if reading.Temperature != nil && *reading.Temperature > 0 && *reading.Temperature < 150 { drive.TemperatureC = *reading.Temperature }
	if reading.Wear != nil && *reading.Wear > 0 && *reading.Wear <= 100 { drive.WearPercent = *reading.Wear }
	hot := 60
	if strings.EqualFold(reading.Media, "SSD") { hot = 75 }
	say := func(state, problem string) { drive.State, drive.Problem = state, problem }
	switch {
	case reading.Predicted || (reading.Health != nil && *reading.Health == 2): say("bad", "is failing. Replace it soon")
	case reading.Health != nil && *reading.Health == 1: say("warn", "reports a problem")
	case drive.WearPercent >= 90: say("warn", fmt.Sprintf("is %d%% worn out", drive.WearPercent))
	case reading.Uncorrected != nil && *reading.Uncorrected >= 10: say("warn", fmt.Sprintf("couldn't read %d times", *reading.Uncorrected))
	case drive.TemperatureC >= hot: say("warn", fmt.Sprintf("is hot, %d °C", drive.TemperatureC))
	}
	return drive
}

func judgeDrives(output []byte) ([]driveHealth, error) {
	var readings []driveReading
	if err := json.Unmarshal(output, &readings); err != nil { return nil, err }
	drives := make([]driveHealth, 0, len(readings))
	for _, reading := range readings { drives = append(drives, judgeDrive(reading)) }
	sort.Slice(drives, func(i, j int) bool { return drives[i].Name < drives[j].Name })
	return drives, nil
}

func readPCFile(path string, into any) bool {
	data, err := os.ReadFile(path)
	return err == nil && len(data) < 256*1024 && json.Unmarshal(data, into) == nil
}

func writePCFile(path string, value any) error {
	data, err := json.Marshal(value)
	if err != nil { return err }
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil { return err }
	if err := os.WriteFile(path+".next", data, 0o600); err != nil { return err }
	return os.Rename(path+".next", path)
}

/* ---- Power ---- */

type powerReading struct {
	Battery  bool
	Plugged  bool
	Percent  int // -1 when unknown
	Seconds  int // left, -1 when unknown
}

type powerAction int

const (
	powerNothing powerAction = iota
	powerLost
	powerStop
	powerBack
)

const (
	powerStopPercent = 20
	powerStopSeconds = 5 * 60
	powerSettled     = time.Minute
)

// powerWatch decides when a UPS or battery is nearly empty. Cluster stops
// while there's still time to close the database, and starts once power has
// been back for a minute.
type powerWatch struct {
	lostAt, backAt time.Time
	told, stopped  bool
}

func (w *powerWatch) next(reading powerReading, now time.Time) powerAction {
	if !reading.Battery {
		// A UPS that's unplugged from the PC must not leave Cluster stopped.
		if !w.stopped { return powerNothing }
		*w = powerWatch{}
		return powerBack
	}
	if reading.Plugged {
		if w.lostAt.IsZero() && !w.stopped { return powerNothing }
		if w.backAt.IsZero() { w.backAt = now }
		if now.Sub(w.backAt) < powerSettled { return powerNothing }
		worth := w.told || w.stopped
		*w = powerWatch{}
		if worth { return powerBack }
		return powerNothing
	}
	w.backAt = time.Time{}
	if w.lostAt.IsZero() { w.lostAt = now }
	low := (reading.Percent >= 0 && reading.Percent <= powerStopPercent) || (reading.Seconds >= 0 && reading.Seconds <= powerStopSeconds)
	if low && !w.stopped { w.stopped, w.told = true, true; return powerStop }
	if !w.told && now.Sub(w.lostAt) >= powerSettled { w.told = true; return powerLost }
	return powerNothing
}

/* ---- The Manager's line ---- */

func pcRow(health *pcHealth, power *pcPower, now time.Time) managerRow {
	row := managerRow{Title: "This PC", Detail: "Not checked yet", Tone: toneOff}
	parts := []string{}
	raise := func(tone rowTone) { if tone > row.Tone || row.Tone == toneOff { row.Tone = tone } }
	if health != nil && now.Sub(health.WrittenAt) < 48*time.Hour {
		raise(toneOK)
		fine, warmest, worn := 0, 0, 0
		for _, drive := range health.Drives {
			if drive.State == "ok" { fine++ } else { parts = append(parts, drive.Name+" "+drive.Problem) }
			if drive.State == "warn" { raise(toneWarn) }
			if drive.State == "bad" { raise(toneBad) }
			warmest, worn = max(warmest, drive.TemperatureC), max(worn, drive.WearPercent)
		}
		if fine > 0 {
			text := plural(fine, "healthy drive")
			if warmest > 0 { text += fmt.Sprintf(", %d °C", warmest) }
			if worn > 0 { text += fmt.Sprintf(", %d%% worn", worn) }
			parts = append(parts, text)
		}
		if health.RestartSince != nil {
			parts = append(parts, "Windows is waiting to restart since "+lowerFirst(dayAndTime(*health.RestartSince, now)))
			raise(toneWarn)
		}
	}
	if power != nil && power.Battery {
		raise(toneOK)
		switch {
		case power.Stopped: parts = append([]string{fmt.Sprintf("Power is out. Cluster stopped at %d%% battery and starts when it's back", power.Percent)}, parts...); raise(toneBad)
		case power.OnBattery: parts = append([]string{fmt.Sprintf("Power is out, battery at %d%%", power.Percent)}, parts...); raise(toneWarn)
		default: parts = append(parts, fmt.Sprintf("battery %d%%", power.Percent))
		}
	}
	if len(parts) > 0 { row.Detail = strings.Join(parts, "  ·  ") }
	return row
}
