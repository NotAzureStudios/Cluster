//go:build windows

package main

// The Server Manager's window: everything about the server on one plain screen.
// State, performance, ports and graphics, the buttons, one line each for
// updates, backups, storage, outside access and today's problems, then the log.
import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"
)

const (
	wmPaint         = 0x000F
	wmSetCursor     = 0x0020
	wmGetMinMaxInfo = 0x0024
	wmGetDlgCode    = 0x0087
	wmDpiChanged    = 0x02E0
	wmAppNotice     = wmApp + 7
	wmAppMenu       = wmApp + 8
	wmAppMoveOut    = wmApp + 9
	wmAppNewVersion = wmApp + 10
	nifInfo         = 0x10
	mfChecked       = 0x8
	swpNoZOrder     = 0x0004
	dlgWantAllKeys  = 0x0004

	idFix          = 1040
	idRowAction    = 1041 // one per row
	idNoticeAccept = 1050
	idNoticeCancel = 1051
	idNoticeClose  = 1052
	idLogProblems  = 1053
	idAutostart    = 1054
	idRestore      = 1055
	idResetSignIn  = 1057
	idReport       = 1058
	idBringOver    = 1059
	idPicked       = 1100 // first item of a pick-one menu

	managerWidth     = 1040
	managerHeight    = 820
	managerMinWidth  = 760
	managerMargin    = 24
	managerRowHeight = 26
	managerRowLabel  = 150
	logMinHeight     = 190
)

type panelNotice struct {
	tone     rowTone
	text     string
	accept   string
	danger   bool
	onAccept func()
	onCancel func()
}

type panelFonts struct{ title, strong, body, small, mono uintptr }

type windowsControlPanel struct {
	hwnd       uintptr
	controller *windowsServerController
	dpi        int32
	darkMode   bool
	theme      panelTheme
	fonts      panelFonts
	buttons    map[uintptr]*panelButton
	hovered    uintptr

	start, stop, restart, openWeb, fix, more  uintptr
	rowAction                                 [managerRowCount]uintptr
	noticeAccept, noticeCancel, noticeClose   uintptr
	logProblems, copyLogs, openFolder         uintptr
	logEdit, commandEdit, runCommand          uintptr
	windowIcon                                uintptr
	darkFieldBrush                            uintptr

	performanceVisible, commandVisible, problemsOnly bool

	mu     sync.Mutex
	facts  managerFacts
	notice *panelNotice
	working string
	picks  []func()
	pending *panelPick

	places panelPlaces

	pendingMu        sync.Mutex
	pendingLogs      []panelLogLine
	logHistory       []panelLogLine
	logNotifyPending bool

	resourceSampler              systemResourceSampler
	gpuSampler                   nativeGpuSampler
	lastResourceAt               time.Time
	lastResourceSnapshot         resourceSnapshot
	lastPortsAt                  time.Time
	lastPortsPID                 int
	lastPortsSummary             string
	lastServiceRefreshAt         time.Time
	lastAuthorizedRestartCheckAt time.Time
	lastFactsAt                  time.Time
	factsBusy                    bool

	// update is the install under way, however it was started.
	update         *webServerUpdateStatus
	updateKey      string
	updateSince    time.Time
	updateNudged   bool
	updateNotice   string
	installAskedAt time.Time
	installedSeen  string
	leaving        bool
	afterwards     func() // once this window has closed

	updateMu               sync.Mutex
	updateResult           updateCheckResult
	installAfterStage      bool

	closing               bool
	trayRegistered        bool
	trayIcon              uintptr
	trayShown             string
	taskbarCreatedMessage uint32
}

type panelPick struct {
	button uintptr
	titles []string
	choose func(int)
}

type panelLogLine struct {
	text     string
	severity serverLogSeverity
}

// panelPlaces is where the last layout put what's painted, in 96-dpi units.
type panelPlaces struct {
	notice      winRect
	rows        [managerRowCount]winRect
	band        winRect
	performance winRect
	log         winRect
	bottom      int32
}

func (ui *windowsControlPanel) snapshotRows() ([managerRowCount]managerRow, managerFacts) {
	ui.mu.Lock()
	facts := ui.facts
	facts.Working = ui.working
	facts.Band = bandForDownload(ui.working)
	if ui.update != nil { band := bandForUpdate(*ui.update); facts.Band = &band }
	ui.mu.Unlock()
	facts.Now = time.Now()
	if ui.lastResourceSnapshot.DiskTotalBytes > 0 { facts.DiskFree, facts.DiskTotal = ui.lastResourceSnapshot.DiskFreeBytes, ui.lastResourceSnapshot.DiskTotalBytes }
	state, _ := ui.controller.snapshot()
	facts.Running, facts.Starting = state == panelRunning, state == panelStarting
	rows := managerRows(facts)
	// The notice already says it, with the same button.
	if notice := ui.currentNotice(); notice != nil && notice.text == rows[rowUpdates].Detail {
		rows[rowUpdates].Detail, rows[rowUpdates].Action = firstText(facts.Update.Release, "The update")+" didn't install", ""
	}
	return rows, facts
}

/* ---- Creating ---- */

func (ui *windowsControlPanel) createControls(instance uintptr) error {
	procLoadLibraryW.Call(uintptr(unsafe.Pointer(utf16("Msftedit.dll"))))
	ui.buttons = map[uintptr]*panelButton{}
	button := func(target *uintptr, id int, kind buttonKind, label, name string) error {
		handle, err := createControl("BUTTON", name, wsChild|wsTabStop|bsPushButton, 0, 0, 0, 0, ui.hwnd, id, instance)
		if err != nil { return err }
		*target = handle
		ui.buttons[handle] = &panelButton{kind: kind, label: label}
		return nil
	}
	for _, spec := range []struct {
		target *uintptr
		id     int
		kind   buttonKind
		label  string
		name   string
	}{
		{&ui.noticeAccept, idNoticeAccept, buttonPrimary, "", ""}, {&ui.noticeCancel, idNoticeCancel, buttonNormal, "Not now", "Not now"}, {&ui.noticeClose, idNoticeClose, buttonClose, "", "Dismiss"},
		{&ui.openWeb, idOpenWeb, buttonNormal, "Open Cluster", "Open Cluster"}, {&ui.start, idStart, buttonNormal, "Start", "Start Cluster"},
		{&ui.restart, idRestart, buttonNormal, "Restart", "Restart Cluster"}, {&ui.stop, idStop, buttonNormal, "Stop", "Stop Cluster"},
		{&ui.fix, idFix, buttonNormal, "Fix it", "Check everything and fix it"}, {&ui.more, idMore, buttonNormal, "More", "More"},
		{&ui.rowAction[rowUpdates], idRowAction + int(rowUpdates), buttonNormal, "", ""}, {&ui.rowAction[rowVersions], idRowAction + int(rowVersions), buttonLink, "", ""}, {&ui.rowAction[rowBackup], idRowAction + int(rowBackup), buttonLink, "", ""},
		{&ui.rowAction[rowStorage], idRowAction + int(rowStorage), buttonLink, "", ""}, {&ui.rowAction[rowAccess], idRowAction + int(rowAccess), buttonLink, "", ""},
		{&ui.rowAction[rowPC], idRowAction + int(rowPC), buttonLink, "", ""}, {&ui.rowAction[rowProblems], idRowAction + int(rowProblems), buttonLink, "", ""},
		{&ui.logProblems, idLogProblems, buttonToggle, "Problems only", "Show problems only"}, {&ui.copyLogs, idCopyLogs, buttonToggle, "Copy", "Copy the log"}, {&ui.openFolder, idOpenLogs, buttonToggle, "Folder", "Open the log folder"},
	} {
		if err := button(spec.target, spec.id, spec.kind, spec.label, spec.name); err != nil { return err }
	}
	var err error
	logStyle := uint32(wsChild | wsVScroll | esMultiline | esAutoVScroll | esReadOnly)
	if ui.logEdit, err = createControl("RICHEDIT50W", "", logStyle, 0, 0, 0, 0, ui.hwnd, 0, instance); err != nil {
		if ui.logEdit, err = createControl("EDIT", "", logStyle, 0, 0, 0, 0, ui.hwnd, 0, instance); err != nil { return err }
	}
	if ui.commandEdit, err = createControl("EDIT", "", wsChild|wsTabStop|esAutoHScroll, 0, 0, 0, 0, ui.hwnd, idCommand, instance); err != nil { return err }
	if err := button(&ui.runCommand, idRunCommand, buttonNormal, "Run", "Run the command"); err != nil { return err }
	procSendMessageW.Call(ui.logEdit, emSetLimitText, 2*1024*1024, 0)
	procSendMessageW.Call(ui.commandEdit, emSetCueBanner, 1, uintptr(unsafe.Pointer(utf16("status, restart, or a Windows command"))))
	originalCommandEditProc, _, _ = procSetWindowLongPtrW.Call(ui.commandEdit, ^uintptr(3), commandEditCallback)
	ui.useDPI(windowDPI(ui.hwnd))
	ui.applyTheme(ui.darkMode)
	procSetTimer.Call(ui.hwnd, 1, 1000, 0)
	return nil
}

func (ui *windowsControlPanel) useDPI(dpi int32) {
	ui.dpi = dpi
	for _, font := range []uintptr{ui.fonts.title, ui.fonts.strong, ui.fonts.body, ui.fonts.small, ui.fonts.mono} { if font != 0 { procDeleteObject.Call(font) } }
	font := func(size, weight int32, face string) uintptr { return createWindowsFont(-scaled(size, dpi), weight, face) }
	ui.fonts = panelFonts{title: font(24, 600, "Segoe UI"), strong: font(13, 600, "Segoe UI"), body: font(13, 400, "Segoe UI"), small: font(13, 400, "Segoe UI"), mono: font(14, 400, "Consolas")}
	procSendMessageW.Call(ui.logEdit, wmSetFont, ui.fonts.mono, 1)
	procSendMessageW.Call(ui.commandEdit, wmSetFont, ui.fonts.body, 1)
}

/* ---- Layout ---- */

func (ui *windowsControlPanel) measuring(use func(*canvas)) {
	hdc, _, _ := user32.NewProc("GetDC").Call(ui.hwnd)
	c := &canvas{hdc: hdc, dpi: ui.dpi}
	use(c)
	user32.NewProc("ReleaseDC").Call(ui.hwnd, hdc)
}

func (ui *windowsControlPanel) currentNotice() *panelNotice {
	ui.mu.Lock()
	defer ui.mu.Unlock()
	return ui.notice
}

// arrange places everything for a window this wide, and reports how tall the
// content is. Rows grow when what they have to say doesn't fit on one line.
func (ui *windowsControlPanel) arrange(width, height int32) int32 {
	rows, facts := ui.snapshotRows()
	notice := ui.currentNotice()
	state, _ := ui.controller.snapshot()
	place := func(handle uintptr, visible bool, x, y, w, h int32) {
		if !visible { procShowWindow.Call(handle, swHide); return }
		moveWindow(handle, scaled(x, ui.dpi), scaled(y, ui.dpi), scaled(w, ui.dpi), scaled(h, ui.dpi))
		procShowWindow.Call(handle, swShow)
	}
	right := width - managerMargin
	y := int32(112)

	ui.measuring(func(c *canvas) {
		ui.places.notice = winRect{}
		if notice != nil {
			textWidth := right - managerMargin - 28
			if notice.accept == "" { textWidth -= 34 }
			_, textHeight := c.measure(ui.fonts.body, notice.text, textWidth)
			h := textHeight + 26
			if notice.accept != "" {
				h += 46
				acceptWidth, _ := c.measure(ui.fonts.strong, notice.accept, 400)
				ui.setButton(ui.noticeAccept, notice.accept, notice.accept)
				ui.buttons[ui.noticeAccept].kind = buttonPrimary
				if notice.danger { ui.buttons[ui.noticeAccept].kind = buttonDanger }
				place(ui.noticeAccept, true, managerMargin+14, y+textHeight+24, acceptWidth+34, 34)
				place(ui.noticeCancel, true, managerMargin+14+acceptWidth+42, y+textHeight+24, 90, 34)
			}
			ui.places.notice = winRect{managerMargin, y, right, y + h}
			place(ui.noticeClose, notice.accept == "", right-36, y+8, 28, 28)
			y += h + 14
		}
		if notice == nil { place(ui.noticeClose, false, 0, 0, 0, 0) }
		if notice == nil || notice.accept == "" { place(ui.noticeAccept, false, 0, 0, 0, 0); place(ui.noticeCancel, false, 0, 0, 0, 0) }

		ui.places.band = winRect{}
		if facts.Band != nil {
			ui.places.band = winRect{managerMargin, y, right, y + 58}
			y += 70
		}

		ui.places.performance = winRect{}
		if ui.performanceVisible {
			ui.places.performance = winRect{managerMargin, y, right, y + 130}
			y += 138
		}

		x := int32(managerMargin)
		next := func(handle uintptr, visible bool, w int32) {
			place(handle, visible, x, y, w, 34)
			if visible { x += w + 8 }
		}
		stoppable := state == panelStarting || state == panelRunning || state == panelStopping
		// Only when it's something the checks can repair, unlike a full drive.
		fixable := state == panelError || rows[rowProblems].Tone >= toneWarn || rows[rowUpdates].Tone >= toneWarn
		next(ui.start, !stoppable, 96)
		next(ui.stop, stoppable, 96)
		next(ui.restart, true, 96)
		next(ui.openWeb, true, 124)
		next(ui.fix, fixable, 96)
		place(ui.more, true, right-96, y, 96, 34)
		update := updateButtonLabel(rows[rowUpdates].Action)
		ui.setButton(ui.rowAction[rowUpdates], update, update)
		place(ui.rowAction[rowUpdates], update != "", right-96-8-150, y, 150, 34)
		y += 46

		for i, row := range rows {
			h := int32(managerRowHeight)
			if _, textHeight := c.measure(ui.fonts.small, row.Detail, right-managerMargin-managerRowLabel-110); textHeight > 20 { h = 8 + min(textHeight, 72) }
			ui.places.rows[i] = winRect{managerMargin, y, right, y + h}
			if rowKind(i) != rowUpdates {
				if row.Action != "" {
					actionWidth, _ := c.measure(ui.fonts.strong, row.Action, 200)
					ui.setButton(ui.rowAction[i], row.Action, row.Action+": "+row.Title)
					place(ui.rowAction[i], true, right-actionWidth-16, y+1, actionWidth+16, managerRowHeight-2)
				} else { place(ui.rowAction[i], false, 0, 0, 0, 0) }
			}
			y += h
		}
	})

	top := y + 8
	bottom := max(height-managerMargin, top+logMinHeight)
	place(ui.openFolder, true, right-66, top, 66, 26)
	place(ui.copyLogs, true, right-66-60, top, 56, 26)
	place(ui.logProblems, true, right-66-60-114, top, 110, 26)
	ui.places.log = winRect{managerMargin, top, right, bottom}
	logBottom := bottom
	place(ui.runCommand, ui.commandVisible, right-72, bottom-34, 72, 34)
	place(ui.commandEdit, ui.commandVisible, managerMargin+12, bottom-26, right-managerMargin-72-32, 20)
	if ui.commandVisible { logBottom -= 42 }
	place(ui.logEdit, true, managerMargin+6, top+34, right-managerMargin-8, logBottom-top-38)
	ui.places.bottom = top + logMinHeight + managerMargin
	return ui.places.bottom
}

func (ui *windowsControlPanel) clientSize() (int32, int32) {
	var rect winRect
	procGetClientRect.Call(ui.hwnd, uintptr(unsafe.Pointer(&rect)))
	back := func(v int32) int32 { return int32(float64(v)*96/float64(ui.dpi) + 0.5) }
	return back(rect.right), back(rect.bottom)
}

func (ui *windowsControlPanel) relayout() {
	width, height := ui.clientSize()
	if width <= 0 || height <= 0 { return }
	ui.arrange(width, height)
	procInvalidateRect.Call(ui.hwnd, 0, 0)
	for handle := range ui.buttons { procInvalidateRect.Call(handle, 0, 0) }
}

// fit grows the window when its content needs more room. The log takes whatever
// is left, so it never shrinks by itself.
func (ui *windowsControlPanel) fit() {
	width, height := ui.clientSize()
	needed := ui.arrange(width, height)
	if zoomed, _, _ := procIsZoomed.Call(ui.hwnd); zoomed == 0 && needed > height {
		var window, client winRect
		procGetWindowRect.Call(ui.hwnd, uintptr(unsafe.Pointer(&window)))
		procGetClientRect.Call(ui.hwnd, uintptr(unsafe.Pointer(&client)))
		frame := (window.bottom - window.top) - client.bottom
		procSetWindowPos.Call(ui.hwnd, 0, 0, 0, uintptr(window.right-window.left), uintptr(scaled(needed, ui.dpi)+frame), swpNoMove|swpNoZOrder|swpNoActivate)
	}
	ui.relayout()
}

func (ui *windowsControlPanel) setButton(handle uintptr, label, name string) {
	button := ui.buttons[handle]
	if button == nil { return }
	button.label = label
	if getWindowText(handle) != name { setWindowText(handle, name) }
}

/* ---- Painting ---- */

func (ui *windowsControlPanel) headline(rows [managerRowCount]managerRow) (string, rowTone) {
	state, _ := ui.controller.snapshot()
	ui.mu.Lock()
	updating := ui.update != nil
	ui.mu.Unlock()
	if updating { return "Updating", toneBusy }
	switch state {
	case panelStarting: return "Starting", toneBusy
	case panelStopping: return "Stopping", toneBusy
	case panelError: return "Not running", toneBad
	case panelStopped:
		if rows[rowProblems].Tone == toneBad { return "Not running", toneBad }
		return "Stopped", toneOff
	}
	if rows[rowProblems].Tone == toneBad { return "Restarting", toneBad }
	if summary := ui.controller.serviceReadinessSummary(); summary != "" && !strings.Contains(summary, "verified") { return "Running, not answering", toneWarn }
	return "Running", toneOK
}

// paintBuffered draws a whole window off screen first, so it never flickers.
func paintBuffered(hwnd uintptr, dpi int32, draw func(c *canvas, width, height int32)) {
	var ps struct {
		hdc     uintptr
		erase   int32
		rect    winRect
		restore int32
		update  int32
		space   [32]byte
	}
	hdc, _, _ := procBeginPaint.Call(hwnd, uintptr(unsafe.Pointer(&ps)))
	defer procEndPaint.Call(hwnd, uintptr(unsafe.Pointer(&ps)))
	var client winRect
	procGetClientRect.Call(hwnd, uintptr(unsafe.Pointer(&client)))
	if client.right <= 0 || client.bottom <= 0 { return }
	buffer, _, _ := procCreateCompatibleDC.Call(hdc)
	bitmap, _, _ := procCreateCompatible.Call(hdc, uintptr(client.right), uintptr(client.bottom))
	old, _, _ := procSelectObject.Call(buffer, bitmap)
	c := newCanvas(buffer, dpi)
	back := func(v int32) int32 { return int32(float64(v)*96/float64(dpi) + 0.5) }
	draw(c, back(client.right), back(client.bottom))
	c.close()
	procBitBlt.Call(hdc, 0, 0, uintptr(client.right), uintptr(client.bottom), buffer, 0, 0, 0x00CC0020)
	procSelectObject.Call(buffer, old)
	procDeleteObject.Call(bitmap)
	procDeleteDC.Call(buffer)
}

func (ui *windowsControlPanel) draw(c *canvas, width, height int32) {
	t := ui.theme
	right := width - managerMargin
	c.fill(winRect{right: width + 1, bottom: height + 1}, t.background)
	rows, facts := ui.snapshotRows()
	state, tone := ui.headline(rows)
	_, lastError, _, started, activity := ui.controller.runtimeDetails()
	line := func(font uintptr, left, top, edge int32, ink uint32, value string) { c.text(font, winRect{left, top, edge, top + 20}, ink, textLeft|textMiddle|textOneLine|textEllipsis, value) }

	side := right - 360
	c.text(ui.fonts.title, winRect{managerMargin, 16, side - 16, 50}, t.text, textLeft|textMiddle|textOneLine|textEllipsis, "Cluster Server")
	version := "Version " + facts.Release
	if facts.Overview != nil && facts.Overview.Address != "" { version += "  ·  " + facts.Overview.Address }
	line(ui.fonts.small, managerMargin, 52, side-16, t.muted, version)
	c.circle(side, 27, 10, t.tone(tone))
	line(ui.fonts.strong, side+20, 22, right, t.text, state)
	line(ui.fonts.small, side, 48, right, t.muted, ui.stateDetail(facts, lastError, activity))
	line(ui.fonts.small, managerMargin, 82, right, t.text, ui.summary(facts, started))

	if notice := ui.currentNotice(); notice != nil && ui.places.notice.bottom > 0 {
		r := ui.places.notice
		c.fillRound(r, 4, ui.noticeSurface(notice))
		textRightEdge := r.right - 14
		if notice.accept == "" { textRightEdge -= 34 }
		c.text(ui.fonts.body, winRect{r.left + 14, r.top + 13, textRightEdge, r.bottom}, t.text, textLeft|textWrap, notice.text)
	}
	if band := facts.Band; band != nil && ui.places.band.bottom > 0 {
		r := ui.places.band
		c.fillRound(r, 4, t.surface)
		c.strokeRound(r, 4, t.border, 1)
		line(ui.fonts.strong, r.left+14, r.top+10, r.right-70, t.text, strings.TrimSuffix(band.Title+"  ·  "+band.Step, "  ·  "))
		c.text(ui.fonts.strong, winRect{r.right - 70, r.top + 10, r.right - 14, r.top + 30}, t.text, textRight|textMiddle|textOneLine, fmt.Sprintf("%d%%", band.Percent))
		c.fill(winRect{r.left + 14, r.top + 38, r.right - 14, r.top + 46}, t.border)
		if filled := (r.right - r.left - 28) * int32(band.Percent) / 100; filled > 0 { c.fill(winRect{r.left + 14, r.top + 38, r.left + 14 + filled, r.top + 46}, t.accent) }
	}
	for i, row := range rows {
		r := ui.places.rows[i]
		c.toneIcon(r.left, r.top+6, 14, row.Tone, t)
		line(ui.fonts.strong, r.left+22, r.top+3, r.left+managerRowLabel, t.text, row.Title)
		ink := t.text
		if row.Tone == toneBad { ink = t.bad }
		c.text(ui.fonts.small, winRect{r.left + managerRowLabel, r.top + 5, r.right - 110, r.bottom}, ink, textLeft|textWrap|textEllipsis, row.Detail)
	}
	if ui.performanceVisible { ui.drawPerformance(c, ui.places.performance, facts) }
	r := ui.places.log
	c.text(ui.fonts.strong, winRect{r.left, r.top, r.right, r.top + 26}, t.text, textLeft|textMiddle|textOneLine, "Logs")
	bottom := r.bottom
	if ui.commandVisible {
		c.fillRound(winRect{r.left, bottom - 34, r.right - 80, bottom}, 4, t.surface)
		c.strokeRound(winRect{r.left, bottom - 34, r.right - 80, bottom}, 4, t.border, 1)
		bottom -= 42
	}
	c.fillRound(winRect{r.left, r.top + 30, r.right, bottom}, 4, t.surface)
	c.strokeRound(winRect{r.left, r.top + 30, r.right, bottom}, 4, t.border, 1)
}

// stateDetail is the line under the state: what the service and Cluster say.
func (ui *windowsControlPanel) stateDetail(facts managerFacts, lastError, activity string) string {
	switch {
	case facts.Band != nil && !facts.Band.Online && !facts.Running: return "Offline during the update"
	case facts.Running && facts.Service: return "Windows service  ·  " + serviceAnswer(ui.controller.serviceReadinessSummary())
	case facts.Running: return "Running in this window"
	case facts.Starting: return firstText(activity, "Starting")
	case lastError != "": return lastError
	}
	return firstText(activity, "Server is stopped")
}

func serviceAnswer(readiness string) string {
	switch {
	case readiness == "": return "checking"
	case strings.Contains(readiness, "verified"): return "answering"
	}
	return readiness
}

func (ui *windowsControlPanel) summary(facts managerFacts, started time.Time) string {
	parts := []string{}
	if facts.Running { if up := upFor(started, facts.Now); up != "" { parts = append(parts, "Up "+strings.TrimPrefix(up, "up ")) } }
	if sample := ui.lastResourceSnapshot; sample.DiskTotalBytes > 0 {
		// The meters show these when they're open.
		if !ui.performanceVisible { parts = append(parts, fmt.Sprintf("CPU %d%%", int(sample.CPUPercent+0.5)), fmt.Sprintf("Memory %d%%", int(sample.MemoryPercent)), formatBytesCompact(sample.DiskFreeBytes)+" free") }
		if sample.ServerMemoryBytes > 0 { parts = append(parts, "Cluster uses "+formatBytesCompact(sample.ServerMemoryBytes)) }
	}
	if facts.Running && facts.Overview != nil {
		parts = append(parts, fmt.Sprintf("%d online", facts.Overview.People))
		if work := workLine(facts.Overview, facts.Now); work != "" { parts = append(parts, work) }
	}
	return strings.Join(parts, "  ·  ")
}

func (ui *windowsControlPanel) noticeSurface(notice *panelNotice) uint32 {
	return blend(ui.theme.background, ui.theme.tone(notice.tone), 0.13)
}

func (ui *windowsControlPanel) drawPerformance(c *canvas, r winRect, facts managerFacts) {
	t := ui.theme
	sample := ui.lastResourceSnapshot
	line := func(left, y, edge int32, ink uint32, value string) { c.text(ui.fonts.small, winRect{left, y, edge, y + 20}, ink, textLeft|textOneLine|textEllipsis, value) }
	bar := func(left, y, width int32, percent int) {
		c.fill(winRect{left, y, left + width, y + 10}, t.border)
		if filled := width * int32(min(max(percent, 0), 100)) / 100; filled > 0 { c.fill(winRect{left, y, left + filled, y + 10}, t.accent) }
	}
	diskUsed, disk := 0, "--"
	if sample.DiskTotalBytes > 0 {
		diskUsed = int(float64(sample.DiskTotalBytes-sample.DiskFreeBytes)*100/float64(sample.DiskTotalBytes) + 0.5)
		disk = formatBytesCompact(sample.DiskFreeBytes) + " free / " + formatBytesCompact(sample.DiskTotalBytes)
	}
	column := (r.right - r.left - 32) / 3
	for i, meter := range []struct {
		label   string
		percent int
	}{{fmt.Sprintf("CPU  %d%%", int(sample.CPUPercent+0.5)), int(sample.CPUPercent + 0.5)}, {fmt.Sprintf("System memory  %d%%", int(sample.MemoryPercent)), int(sample.MemoryPercent)}, {"Disk  " + disk, diskUsed}} {
		x := r.left + int32(i)*(column+16)
		line(x, r.top, x+column, t.text, meter.label)
		bar(x, r.top+22, column, meter.percent)
	}
	// The last 24 hours, under the reading they belong to.
	for i, read := range []func(historyPoint) float64{func(p historyPoint) float64 { return p.CPU }, func(p historyPoint) float64 { return p.Memory }, func(p historyPoint) float64 { if p.Disk == nil { return 0 }; return *p.Disk }} {
		x, floor := r.left+int32(i)*(column+16), r.top+68
		c.fill(winRect{x, floor, x + column, floor + 1}, t.border)
		for at, height := range historyColumns(facts.History, read, int(column/3), facts.Now) {
			if height < 0 { continue }
			tall := max(int32(height)*30/100, 1)
			c.fill(winRect{x + int32(at)*3, floor - tall, x + int32(at)*3 + 2, floor}, blend(t.background, t.accent, 0.55))
		}
	}
	line(r.left, r.top+74, r.right, t.text, ui.lastPortsSummary)
	line(r.left, r.top+94, r.right, t.text, ui.gpuSampler.snapshot())
	if gpu, known := ui.gpuSampler.usageSnapshot(); known { bar(r.left, r.top+116, r.right-r.left, gpu) }
}

func (ui *windowsControlPanel) drawButton(lParam uintptr) bool {
	dis := (*drawItemStruct)(unsafe.Pointer(lParam))
	button := ui.buttons[dis.hwndItem]
	if button == nil { return false }
	look := *button
	look.behind = ui.theme.background
	switch dis.hwndItem {
	case ui.noticeAccept, ui.noticeCancel, ui.noticeClose: if notice := ui.currentNotice(); notice != nil { look.behind = ui.noticeSurface(notice) }
	case ui.logProblems: look.on = ui.problemsOnly
	}
	paintButton(dis, look, ui.theme, ui.fonts.strong, ui.dpi, ui.hovered == dis.hwndItem)
	return true
}

func paintButton(dis *drawItemStruct, look panelButton, theme panelTheme, font uintptr, dpi int32, hovered bool) {
	c := newCanvas(dis.hdc, dpi)
	defer c.close()
	back := func(v int32) int32 { return int32(float64(v)*96/float64(dpi) + 0.5) }
	focused := dis.itemState&odsFocus != 0 && dis.itemState&0x0200 == 0 // ODS_NOFOCUSRECT: only when the keyboard is in use
	c.button(look, back(dis.rcItem.right), back(dis.rcItem.bottom), theme, font, hovered, dis.itemState&odsSelected != 0, focused, dis.itemState&odsDisabled != 0)
}

func (ui *windowsControlPanel) hover(target uintptr) {
	if ui.buttons[target] == nil { target = 0 }
	if ui.hovered == target { return }
	for _, handle := range []uintptr{ui.hovered, target} { if handle != 0 { procInvalidateRect.Call(handle, 0, 0) } }
	ui.hovered = target
}

func (ui *windowsControlPanel) applyTheme(dark bool) {
	ui.darkMode, ui.theme = dark, managerTheme(dark)
	if ui.darkFieldBrush != 0 { procDeleteObject.Call(ui.darkFieldBrush) }
	ui.darkFieldBrush, _, _ = procCreateSolidBrush.Call(gdiColor(ui.theme.surface))
	useDarkMenus(dark)
	applyImmersiveDarkMode(ui.hwnd, dark)
	for _, handle := range []uintptr{ui.commandEdit, ui.logEdit} { applyImmersiveDarkMode(handle, dark) }
	procSendMessageW.Call(ui.logEdit, emSetBkgndColor, 0, gdiColor(ui.theme.surface))
	ui.renderLogHistory()
	ui.relayout()
}

/* ---- Notices: what used to be pop-ups ---- */

func (ui *windowsControlPanel) say(tone rowTone, text string) { ui.show(&panelNotice{tone: tone, text: text}) }

// ask shows a question in the window. Only accepting does anything.
func (ui *windowsControlPanel) ask(text, accept string, danger bool, onAccept func()) {
	tone := toneBusy
	if danger { tone = toneWarn }
	ui.show(&panelNotice{tone: tone, text: text, accept: accept, danger: danger, onAccept: onAccept})
}

func (ui *windowsControlPanel) show(notice *panelNotice) {
	if notice != nil && notice.text != "" && notice.accept == "" { fmt.Println(notice.text) }
	ui.mu.Lock()
	ui.notice = notice
	ui.mu.Unlock()
	procPostMessageW.Call(ui.hwnd, wmAppNotice, 0, 0)
}

func (ui *windowsControlPanel) answerNotice(accepted bool) {
	ui.mu.Lock()
	notice := ui.notice
	ui.notice = nil
	ui.mu.Unlock()
	ui.fit()
	if notice == nil { return }
	if accepted && notice.onAccept != nil { notice.onAccept() }
	if !accepted && notice.onCancel != nil { notice.onCancel() }
}

func (ui *windowsControlPanel) setWorking(step string) {
	ui.mu.Lock()
	ui.working = step
	ui.mu.Unlock()
	if step != "" { fmt.Println(step) }
	ui.postState()
}

/* ---- Facts ---- */

// refreshFacts reads what the rows need, off the window's thread: services and
// files can be slow to answer.
func (ui *windowsControlPanel) refreshFacts() {
	ui.mu.Lock()
	if ui.factsBusy { ui.mu.Unlock(); return }
	ui.factsBusy = true
	previous := ui.facts
	ui.mu.Unlock()
	go func() {
		root := ui.controller.options.root
		facts := managerFacts{Release: strings.TrimPrefix(displayReleaseVersion(root), "v"), AvailableName: previous.AvailableName, Access: previous.Access}
		if overview, ok := readServerOverview(root); ok { facts.Overview = &overview }
		if settings, err := readServerSettings(root); err == nil {
			if facts.Overview == nil { facts.Overview = &serverOverview{Schema: 1} }
			if address, _ := settings["publicWebUrl"].(string); address != "" { facts.Overview.Address = strings.TrimRight(address, "/") }
			if backups := listServerBackups(serverBackupsDirectory(root, settings)); len(backups) > 0 { facts.LastBackup = &backups[0] }
		}
		ui.controller.mu.Lock()
		facts.Service = ui.controller.serviceManaged
		stopped := ui.controller.state == panelStopped
		facts.Failure = ui.controller.lastError
		ui.controller.mu.Unlock()
		if facts.Service {
			facts.Previous = previousVersions(root)
			facts.History = readHistory(root, time.Now())
			var health pcHealth
			if readPCFile(pcHealthPath(root), &health) { facts.Health = &health }
			var power pcPower
			if readPCFile(pcPowerPath(root), &power) && time.Since(power.WrittenAt) < 5*time.Minute { facts.Power = &power }
			facts.UpdaterReady = requireOwnedUpdateBroker(root) == nil && !updateBrokerStale(root)
			if recovery, waiting := readServiceRecovery(root); waiting && !stopped { facts.Recovery = &recovery }
			if stopped { facts.Failure = serviceFailure(filepath.Join(root, "data", "system", "logs", "windows-service.log")) }
		}
		status := readWebUpdateStatus(root)
		facts.Update = webUpdateFacts{State: status.State, Release: status.Release, Message: status.Message, WentBack: status.WentBack}
		if status.State == "verified" && (status.Sequence <= installedServerReleaseSequence(root)) { facts.Update = webUpdateFacts{State: "installed"} }
		ui.mu.Lock()
		facts.AvailableName, facts.Access = ui.facts.AvailableName, ui.facts.Access
		if facts.Access != nil && time.Since(facts.Access.CheckedAt) > 15*time.Minute { facts.Access = nil }
		ui.facts, ui.factsBusy = facts, false
		ui.mu.Unlock()
		ui.postState()
	}()
}

func (ui *windowsControlPanel) sampleResources() {
	if !ui.lastResourceAt.IsZero() && time.Since(ui.lastResourceAt) < 5*time.Second { return }
	_, _, pid, _, _ := ui.controller.runtimeDetails()
	ui.lastResourceSnapshot = ui.resourceSampler.sample(ui.controller.options.root, pid)
	ui.lastResourceAt = time.Now()
	if !ui.performanceVisible { return }
	ui.gpuSampler.poll()
	// Listing every listener isn't free, so the ports are read at most every 5 s.
	if ui.lastPortsAt.IsZero() || time.Since(ui.lastPortsAt) >= 5*time.Second || ui.lastPortsPID != pid {
		ui.lastPortsAt, ui.lastPortsPID, ui.lastPortsSummary = time.Now(), pid, "Ports: unavailable"
		if owners, err := nativeListenerOwners(); err == nil {
			if plan, configErr := configuredNativeNetwork(ui.controller.options.root); configErr == nil {
				describe := func(label string, port int) string {
					for _, listener := range owners { if listener.Port == port { return fmt.Sprintf("%s :%d PID %d", label, port, listener.PID) } }
					return fmt.Sprintf("%s :%d not listening", label, port)
				}
				ui.lastPortsSummary = describe("Web", plan.WebPort) + "  |  " + describe("API", plan.PublicAPIPort) + "  |  " + describe("PostgreSQL", plan.PrivatePostgresPort)
			}
		}
	}
}

/* ---- Tray ---- */

func (ui *windowsControlPanel) trayData() winNotifyIcon {
	data := winNotifyIcon{hwnd: ui.hwnd, id: 1, flags: nifMessage | nifIcon | nifTip, callbackMessage: wmAppTray, icon: ui.trayIcon}
	if data.icon == 0 { data.icon = ui.windowIcon }
	if data.icon == 0 { data.icon, _, _ = procLoadIconW.Call(0, 32512) }
	copy(data.tip[:len(data.tip)-1], syscall.StringToUTF16("Cluster Server"))
	data.cbSize = uint32(unsafe.Sizeof(data))
	return data
}

func (ui *windowsControlPanel) registerTrayIcon() bool {
	if ui.hwnd == 0 { return false }
	if ui.trayRegistered { return true }
	data := ui.trayData()
	ok, _, _ := procShellNotifyIcon.Call(nimAdd, uintptr(unsafe.Pointer(&data)))
	ui.trayRegistered, ui.trayShown = ok != 0, ""
	return ui.trayRegistered
}

func (ui *windowsControlPanel) unregisterTrayIcon() {
	if !ui.trayRegistered { return }
	data := ui.trayData()
	procShellNotifyIcon.Call(nimDelete, uintptr(unsafe.Pointer(&data)))
	ui.trayRegistered = false
}

// updateTray colors the icon and says so once when something starts to need a
// person. What was already wrong when the window opened isn't announced again.
func (ui *windowsControlPanel) updateTray() {
	if !ui.trayRegistered { return }
	rows, _ := ui.snapshotRows()
	title, tone := ui.headline(rows)
	kind, worst := worstRow(rows)
	tip := "Cluster is " + strings.ToLower(title)
	if worst > tone && worst >= toneWarn { tone, tip = worst, rows[kind].summary() }
	key := fmt.Sprint(tone, tip)
	if key == ui.trayShown { return }
	first := ui.trayShown == ""
	ui.trayShown = key
	old := ui.trayIcon
	ui.trayIcon = statusIcon(ui.windowIcon, managerTheme(true).tone(tone))
	data := ui.trayData()
	data.tip = [128]uint16{}
	copy(data.tip[:len(data.tip)-1], syscall.StringToUTF16(clipText(tip, 120)))
	if visible, _, _ := user32.NewProc("IsWindowVisible").Call(ui.hwnd); !first && worst >= toneWarn && visible == 0 {
		data.flags |= nifInfo
		copy(data.infoTitle[:len(data.infoTitle)-1], syscall.StringToUTF16(clipText(rows[kind].Title, 60)))
		copy(data.info[:len(data.info)-1], syscall.StringToUTF16(clipText(firstText(rows[kind].Detail, tip), 250)))
		data.infoFlags = 2
		if worst == toneBad { data.infoFlags = 3 }
	}
	procShellNotifyIcon.Call(nimModify, uintptr(unsafe.Pointer(&data)))
	if old != 0 { procDestroyIcon.Call(old) }
}

/* ---- Menus ---- */

type menuItem struct {
	id       uintptr
	title    string
	disabled bool
	checked  bool
}

func (ui *windowsControlPanel) popup(items []menuItem, x, y int32) {
	menu, _, _ := procCreatePopupMenu.Call()
	if menu == 0 { return }
	defer procDestroyMenu.Call(menu)
	for _, item := range items {
		if item.title == "" { procAppendMenuW.Call(menu, mfSeparator, 0, 0); continue }
		flags := uintptr(mfString)
		if item.disabled { flags |= mfGrayed }
		if item.checked { flags |= mfChecked }
		procAppendMenuW.Call(menu, flags, item.id, uintptr(unsafe.Pointer(utf16(strings.ReplaceAll(item.title, "&", "&&")))))
	}
	procSetForegroundWindow.Call(ui.hwnd)
	procTrackPopupMenu.Call(menu, tpmRightButton, uintptr(x), uintptr(y), 0, ui.hwnd, 0)
}

func (ui *windowsControlPanel) under(button uintptr) (int32, int32) {
	var rect winRect
	procGetWindowRect.Call(button, uintptr(unsafe.Pointer(&rect)))
	return rect.left, rect.bottom + 4
}

// pick offers a short list under a button; each entry runs its own choice. It
// can be asked for from any thread, and opens on the window's own.
func (ui *windowsControlPanel) pick(button uintptr, titles []string, choose func(int)) {
	ui.mu.Lock()
	ui.pending = &panelPick{button: button, titles: titles, choose: choose}
	ui.mu.Unlock()
	procPostMessageW.Call(ui.hwnd, wmAppMenu, 0, 0)
}

func (ui *windowsControlPanel) showPicks() {
	ui.mu.Lock()
	pick := ui.pending
	ui.pending = nil
	ui.mu.Unlock()
	if pick == nil { return }
	items := make([]menuItem, len(pick.titles))
	ui.picks = make([]func(), len(pick.titles))
	for i, title := range pick.titles {
		items[i] = menuItem{id: uintptr(idPicked + i), title: title}
		ui.picks[i] = func() { pick.choose(i) }
	}
	x, y := ui.under(pick.button)
	ui.popup(items, x, y)
}

func (ui *windowsControlPanel) showMoreMenu() {
	state, _ := ui.controller.snapshot()
	busy := ui.controller.busy()
	settled := state == panelRunning || state == panelStopped || state == panelError
	prefs := loadNativePanelPreferences(ui.controller.options.root)
	ui.controller.mu.Lock()
	managed := ui.controller.serviceManaged
	ui.controller.mu.Unlock()
	items := []menuItem{
		{id: idFix, title: "Check everything", disabled: busy || !settled},
		{id: idRestore, title: "Restore a backup…", disabled: busy || !settled},
	}
	items = append(items,
		menuItem{id: idResetSignIn, title: "Reset an owner's sign-in…", disabled: busy || state != panelRunning},
		menuItem{id: idBringOver, title: "Move here from another PC…", disabled: busy || !settled},
		menuItem{id: idReport, title: "Save a report", disabled: busy},
		menuItem{},
		menuItem{id: idSettings, title: "Settings…", disabled: state == panelStarting || state == panelStopping},
		menuItem{id: idOpenFolder, title: "Open server folder"},
		menuItem{id: idToggleCommand, title: "Run a command", checked: ui.commandVisible},
		menuItem{},
		menuItem{id: idPerformanceToggle, title: "Show performance", checked: ui.performanceVisible},
		menuItem{id: idThemeToggle, title: "Dark", checked: ui.darkMode},
	)
	if !managed { items = append(items, menuItem{id: idAutostart, title: "Open with Windows, in the tray", checked: prefs.StartWithWindows}) }
	x, y := ui.under(ui.more)
	ui.popup(items, x, y)
}

func (ui *windowsControlPanel) showTrayMenu() {
	state, _ := ui.controller.snapshot()
	rows, _ := ui.snapshotRows()
	title, _ := ui.headline(rows)
	items := []menuItem{{title: "Cluster is " + strings.ToLower(title), disabled: true}, {}}
	if state == panelRunning { items = append(items, menuItem{id: idOpenWeb, title: "Open Cluster"}) }
	items = append(items, menuItem{id: idTrayShow, title: "Show Server Manager"}, menuItem{})
	if state == panelRunning || state == panelStarting {
		items = append(items, menuItem{id: idRestart, title: "Restart…", disabled: state != panelRunning}, menuItem{id: idStop, title: "Stop…"})
	} else { items = append(items, menuItem{id: idStart, title: "Start", disabled: state == panelStopping}) }
	exit := "Exit"
	if ui.trayStays() { exit = "Hide until Cluster restarts" }
	items = append(items, menuItem{}, menuItem{id: idTrayExit, title: exit})
	var at winPoint
	procGetCursorPos.Call(uintptr(unsafe.Pointer(&at)))
	ui.popup(items, at.x, at.y)
}

/* ---- Window ---- */

// trayStays: while the service runs, the tray icon comes and goes with it.
func (ui *windowsControlPanel) trayStays() bool {
	ui.controller.mu.Lock()
	defer ui.controller.mu.Unlock()
	return ui.controller.serviceManaged && ui.controller.state == panelRunning && ui.trayRegistered
}

func (ui *windowsControlPanel) restoreWindow() {
	procShowWindow.Call(ui.hwnd, swRestore)
	procSetForegroundWindow.Call(ui.hwnd)
}

// exitPanel closes only this window when Cluster runs as a service.
func (ui *windowsControlPanel) exitPanel() {
	if ui.closing { return }
	ui.controller.mu.Lock()
	managed := ui.controller.serviceManaged
	ui.controller.mu.Unlock()
	state, _ := ui.controller.snapshot()
	if managed || (state != panelStarting && state != panelRunning && state != panelStopping) {
		procDestroyWindow.Call(ui.hwnd)
		return
	}
	ui.restoreWindow()
	ui.ask("Cluster runs inside this window, so closing it stops Cluster for everyone.", "Stop and close", true, func() {
		ui.closing = true
		go func() {
			ui.controller.StopAndWait(managedHostStopGrace)
			procPostMessageW.Call(ui.hwnd, wmAppExit, 0, 0)
		}()
	})
}

func (ui *windowsControlPanel) remember(change func(*nativePanelPreferences)) {
	prefs := loadNativePanelPreferences(ui.controller.options.root)
	change(&prefs)
	_ = saveNativePanelPreferences(ui.controller.options.root, prefs)
}

func commandEditWndProc(hwnd uintptr, msg uint32, wParam, lParam uintptr) uintptr {
	if msg == wmGetDlgCode && lParam != 0 && (*winMsg)(unsafe.Pointer(lParam)).wParam == vkReturn { return dlgWantAllKeys }
	if msg == wmKeyDown && wParam == vkReturn {
		if ui := activeWindowsPanel; ui != nil && ui.hwnd != 0 {
			procPostMessageW.Call(ui.hwnd, wmCommand, idRunCommand, 0)
			return 0
		}
	}
	if originalCommandEditProc != 0 {
		result, _, _ := procCallWindowProcW.Call(originalCommandEditProc, hwnd, uintptr(msg), wParam, lParam)
		return result
	}
	result, _, _ := procDefWindowProcW.Call(hwnd, uintptr(msg), wParam, lParam)
	return result
}

func windowsPanelWndProc(hwnd uintptr, msg uint32, wParam, lParam uintptr) uintptr {
	ui := activeWindowsPanel
	if ui == nil || ui.hwnd == 0 || ui.buttons == nil {
		result, _, _ := procDefWindowProcW.Call(hwnd, uintptr(msg), wParam, lParam)
		return result
	}
	if ui.taskbarCreatedMessage != 0 && msg == ui.taskbarCreatedMessage {
		ui.trayRegistered = false
		ui.registerTrayIcon()
		ui.updateTray()
		return 0
	}
	switch msg {
	case wmPaint:
		paintBuffered(hwnd, ui.dpi, ui.draw)
		return 0
	case wmEraseBkgnd:
		return 1
	case wmDpiChanged:
		ui.useDPI(int32(wParam & 0xffff))
		suggested := (*winRect)(unsafe.Pointer(lParam))
		procSetWindowPos.Call(hwnd, 0, uintptr(suggested.left), uintptr(suggested.top), uintptr(suggested.right-suggested.left), uintptr(suggested.bottom-suggested.top), swpNoZOrder|swpNoActivate)
		ui.fit()
		return 0
	case wmGetMinMaxInfo:
		info := (*[10]int32)(unsafe.Pointer(lParam))
		info[6], info[7] = scaled(managerMinWidth, ui.dpi), scaled(max(420, ui.places.bottom+40), ui.dpi)
		return 0
	case wmSetCursor:
		ui.hover(wParam)
	case wmCtlColorEdit, wmCtlColorStatic:
		procSetTextColor.Call(wParam, gdiColor(ui.theme.text))
		procSetBkColor.Call(wParam, gdiColor(ui.theme.surface))
		return ui.darkFieldBrush
	case wmDrawItem:
		if lParam != 0 && ui.drawButton(lParam) { return 1 }
	case wmSize:
		if wParam == sizeMinimized {
			if loadNativePanelPreferences(ui.controller.options.root).MinimizeToTray && ui.trayRegistered { procShowWindow.Call(hwnd, swHide) }
			return 0
		}
		ui.relayout()
		return 0
	case wmCommand:
		ui.command(int(wParam & 0xffff))
		return 0
	case wmAppNotice:
		ui.fit()
		if notice := ui.currentNotice(); notice != nil && notice.accept != "" { ui.restoreWindow() }
		return 0
	case wmAppMoveOut:
		ui.moveOutside(managerActionInstall)
		return 0
	case wmAppNewVersion:
		ui.openInstalledVersion()
		return 0
	case wmAppMenu:
		ui.showPicks()
		return 0
	case wmAppLog:
		ui.flushPendingLogs()
		return 0
	case wmAppState:
		ui.refreshState()
		return 0
	case wmTimer:
		ui.tick()
		return 0
	case wmAppTray:
		switch uint32(lParam) {
		case wmLButtonDblclk, 0x0405: // double click, or the pop-up message
			ui.restoreWindow()
		case wmRButtonUp:
			ui.showTrayMenu()
		}
		return 0
	case wmAppUpdate:
		ui.handleUpdateResult()
		return 0
	case wmAppAutostart:
		ui.controller.Start(ui.controller.options.repair)
		return 0
	case wmAppExit:
		procDestroyWindow.Call(hwnd)
		return 0
	case wmClose:
		if loadNativePanelPreferences(ui.controller.options.root).CloseToTray && ui.trayRegistered || ui.trayStays() { procShowWindow.Call(hwnd, swHide) } else { ui.exitPanel() }
		return 0
	case wmDestroy:
		ui.unregisterTrayIcon()
		procKillTimer.Call(hwnd, 1)
		if activeSettingsWindow != nil && activeSettingsWindow.hwnd != 0 { procDestroyWindow.Call(activeSettingsWindow.hwnd) }
		procPostQuitMessage.Call(0)
		return 0
	}
	result, _, _ := procDefWindowProcW.Call(hwnd, uintptr(msg), wParam, lParam)
	return result
}

// refreshState repaints what changed and resizes when a row or notice needs it.
func (ui *windowsControlPanel) refreshState() {
	state, _ := ui.controller.snapshot()
	busy := ui.controller.busy()
	enableWindow(ui.start, !busy && (state == panelStopped || state == panelError))
	enableWindow(ui.stop, !busy && (state == panelStarting || state == panelRunning))
	enableWindow(ui.restart, !busy && state == panelRunning)
	enableWindow(ui.openWeb, state == panelRunning)
	enableWindow(ui.fix, !busy && state != panelStarting && state != panelStopping)
	ui.fit()
	ui.updateTray()
}

func (ui *windowsControlPanel) tick() {
	// Right after sign-in there may be no taskbar yet to put the icon on.
	if !ui.trayRegistered && ui.registerTrayIcon() { ui.updateTray() }
	// Asking Windows about services doesn't need the once-a-second repaint.
	if ui.lastServiceRefreshAt.IsZero() || time.Since(ui.lastServiceRefreshAt) >= 5*time.Second {
		ui.lastServiceRefreshAt = time.Now()
		ui.controller.refreshServiceState()
	}
	if ui.lastFactsAt.IsZero() || time.Since(ui.lastFactsAt) >= 10*time.Second {
		ui.lastFactsAt = time.Now()
		ui.refreshFacts()
	}
	ui.controller.pollServiceReadiness()
	if ui.lastAuthorizedRestartCheckAt.IsZero() || time.Since(ui.lastAuthorizedRestartCheckAt) >= 2*time.Second {
		ui.lastAuthorizedRestartCheckAt = time.Now()
		go ui.controller.pollAuthorizedRestart()
	}
	ui.followUpdate()
	ui.followInstalledVersion()
	before := ui.lastResourceAt
	ui.sampleResources()
	if visible, _, _ := user32.NewProc("IsWindowVisible").Call(ui.hwnd); visible != 0 && ui.lastResourceAt != before { ui.fit() }
	ui.hoverCheck()
}

// hoverCheck clears a highlight left behind when the pointer leaves the window.
func (ui *windowsControlPanel) hoverCheck() {
	if ui.hovered == 0 { return }
	var at winPoint
	var rect winRect
	procGetCursorPos.Call(uintptr(unsafe.Pointer(&at)))
	procGetWindowRect.Call(ui.hovered, uintptr(unsafe.Pointer(&rect)))
	if at.x < rect.left || at.x >= rect.right || at.y < rect.top || at.y >= rect.bottom { ui.hover(0) }
}

func (ui *windowsControlPanel) command(id int) {
	c := ui.controller
	switch id {
	case idTrayShow: ui.restoreWindow()
	case idTrayExit:
		if ui.trayStays() { if service, err := queryClusterService(); err == nil { _ = hideTrayFor(c.options.root, service.PID) } }
		ui.exitPanel()
	case idMore: ui.showMoreMenu()
	case idStart: c.Start(false)
	case idStop: c.ConfirmStop()
	case idRestart: c.ConfirmRestart()
	case idOpenWeb: c.OpenWeb("")
	case idOpenLogs: c.OpenLogs()
	case idOpenFolder: c.OpenServerFolder()
	case idSettings: c.OpenSettings()
	case idFix: c.FixEverything()
	case idRestore, idRowAction + int(rowBackup): ui.chooseBackup()
	case idResetSignIn: c.ChooseOwnerToReset()
	case idBringOver: c.BringOver()
	case idReport: c.SaveReport()
	case idNoticeAccept: ui.answerNotice(true)
	case idNoticeCancel, idNoticeClose, 2: ui.answerNotice(false) // 2 is Escape
	case idRowAction + int(rowUpdates): c.UpdateAction()
	case idRowAction + int(rowVersions): c.ConfirmGoBack()
	case idRowAction + int(rowStorage): c.OpenWeb("storage")
	case idRowAction + int(rowAccess): c.TestOutsideAccess()
	case idRowAction + int(rowProblems):
		ui.problemsOnly = true
		ui.renderLogHistory()
		procInvalidateRect.Call(ui.logProblems, 0, 0)
	case idLogProblems:
		ui.problemsOnly = !ui.problemsOnly
		ui.renderLogHistory()
		procInvalidateRect.Call(ui.logProblems, 0, 0)
	case idCopyLogs: ui.copyVisibleLogs()
	case idToggleCommand:
		ui.commandVisible = !ui.commandVisible
		ui.fit()
		if ui.commandVisible { procSetFocus.Call(ui.commandEdit) }
	case idRunCommand:
		command := getWindowText(ui.commandEdit)
		setWindowText(ui.commandEdit, "")
		c.RunCommand(command)
	case idPerformanceToggle:
		ui.performanceVisible = !ui.performanceVisible
		visible := ui.performanceVisible
		ui.remember(func(prefs *nativePanelPreferences) { prefs.PerformanceView = &visible })
		ui.lastResourceAt = time.Time{}
		ui.sampleResources()
		ui.fit()
	case idThemeToggle:
		ui.applyTheme(!ui.darkMode)
		ui.remember(func(prefs *nativePanelPreferences) { prefs.DarkMode = ui.darkMode })
		if activeSettingsWindow != nil { activeSettingsWindow.applyTheme(ui.darkMode) }
	case idAutostart:
		on := !loadNativePanelPreferences(c.options.root).StartWithWindows
		if err := syncWindowsStartupRegistration(on); err != nil { ui.say(toneWarn, "Windows didn't allow that: "+err.Error()); return }
		ui.remember(func(prefs *nativePanelPreferences) { prefs.StartWithWindows, prefs.StartMinimized, prefs.MinimizeToTray, prefs.CloseToTray = on, on, on, on })
	default:
		if at := id - idPicked; at >= 0 && at < len(ui.picks) { ui.picks[at]() }
	}
}

func runWindowsControlPanel(options launcherOptions) error {
	// A window belongs to the thread that made it, so this one stays put.
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	handed := map[string]string{}
	for _, name := range []string{managerActionEnv, managerNoticeEnv, managerReplaceEnv, managerPlaceEnv} { handed[name] = os.Getenv(name); _ = os.Unsetenv(name) }
	var ui *windowsControlPanel
	defer func() { if ui != nil && ui.afterwards != nil { ui.afterwards() } }()
	takeMutex := func() (uintptr, bool, error) {
		handle, _, err := procCreateMutexW.Call(0, 0, uintptr(unsafe.Pointer(utf16("Local\\ClusterServerControlPanel"))))
		errno, ok := err.(syscall.Errno)
		return handle, ok && errno == 183, err
	}
	mutex, taken, mutexErr := takeMutex()
	// The window this one takes over from needs a moment to close.
	for wait := time.Now().Add(20 * time.Second); taken && handed[managerReplaceEnv] != "" && time.Now().Before(wait); {
		procCloseHandle.Call(mutex)
		time.Sleep(200 * time.Millisecond)
		mutex, taken, mutexErr = takeMutex()
	}
	if mutex == 0 { return fmt.Errorf("could not create Cluster Server control-panel mutex: %v", mutexErr) }
	defer procCloseHandle.Call(mutex)
	className := utf16("ClusterServerNativeControlPanel")
	if taken {
		if options.tray { return nil }
		// Opening it again brings the open one back, from the tray too.
		if existing, _, _ := procFindWindowW.Call(uintptr(unsafe.Pointer(className)), 0); existing != 0 {
			procShowWindow.Call(existing, swRestore)
			procSetForegroundWindow.Call(existing)
			return nil
		}
		messageBox(0, "Cluster Server", "The Server Manager is already open, but its window couldn't be found.", mbIconError)
		return nil
	}

	prefs := loadNativePanelPreferences(options.root)
	ui = &windowsControlPanel{darkMode: prefs.DarkMode, performanceVisible: nativePerformanceEnabled(prefs), dpi: 96}
	controller := &windowsServerController{options: options, ui: ui, state: panelStopped, controlFile: filepath.Join(options.root, "data", "system", "runtime", "windows-server.control")}
	ui.controller = controller
	controller.refreshServiceState()
	activeWindowsPanel = ui
	defer func() { activeWindowsPanel = nil }()

	instance, _, _ := procGetModuleHandleW.Call(0)
	cursor, _, _ := procLoadCursorW.Call(0, 32512)
	ui.windowIcon = loadClusterServerIcon(32)
	wc := wndClassEx{cbSize: uint32(unsafe.Sizeof(wndClassEx{})), wndProc: syscall.NewCallback(windowsPanelWndProc), instance: instance, cursor: cursor, className: className, icon: ui.windowIcon, iconSmall: loadClusterServerIcon(16)}
	if atom, _, err := procRegisterClassExW.Call(uintptr(unsafe.Pointer(&wc))); atom == 0 {
		if errno, ok := err.(syscall.Errno); !ok || errno != 1410 { return fmt.Errorf("could not register Cluster Server window class: %v", err) }
	}
	hwnd, _, err := procCreateWindowExW.Call(0, uintptr(unsafe.Pointer(className)), uintptr(unsafe.Pointer(utf16("Cluster Server"))),
		wsOverlappedWin|wsClipChildren, 120, 40, managerWidth, managerHeight, 0, 0, instance, 0)
	if hwnd == 0 { return fmt.Errorf("could not create Cluster Server control panel: %v", err) }
	ui.hwnd = hwnd
	ui.dpi = windowDPI(hwnd)
	// As big as it likes to be, or as the screen allows.
	var screen winRect
	user32.NewProc("SystemParametersInfoW").Call(0x30, 0, uintptr(unsafe.Pointer(&screen))) // SPI_GETWORKAREA
	w, h := scaled(managerWidth, ui.dpi), scaled(managerHeight, ui.dpi)
	if screen.right > screen.left { w, h = min(w, screen.right-screen.left), min(h, screen.bottom-screen.top) }
	procSetWindowPos.Call(hwnd, 0, uintptr(screen.left+max(0, (screen.right-screen.left-w)/2)), uintptr(screen.top+max(0, (screen.bottom-screen.top-h)/2)), uintptr(w), uintptr(h), swpNoZOrder|swpNoActivate)
	var x, y, wide, high int32
	if n, _ := fmt.Sscan(handed[managerPlaceEnv], &x, &y, &wide, &high); n == 4 && wide > 0 && high > 0 {
		procSetWindowPos.Call(hwnd, 0, uintptr(x), uintptr(y), uintptr(wide), uintptr(high), swpNoZOrder|swpNoActivate)
	}
	taskbarID, _, _ := procRegisterWindowMessageW.Call(uintptr(unsafe.Pointer(utf16("TaskbarCreated"))))
	ui.taskbarCreatedMessage = uint32(taskbarID)
	if ui.windowIcon != 0 {
		procSendMessageW.Call(hwnd, wmSetIcon, iconBig, loadClusterServerIcon(scaled(32, ui.dpi)))
		procSendMessageW.Call(hwnd, wmSetIcon, iconSmall, loadClusterServerIcon(scaled(16, ui.dpi)))
	}
	if err := ui.createControls(instance); err != nil { return err }
	captureCleanup, err := installWindowsOutputCapture(options.root, ui)
	if err != nil { return err }
	defer captureCleanup()
	stopFollowing := make(chan struct{})
	defer close(stopFollowing)
	if controller.serviceManaged {
		go followServerLog(filepath.Join(options.root, "data", "system", "logs", "windows-service.log"), stopFollowing, ui.postServerLog)
	}

	ui.applyWindowPreferences(prefs)
	ui.registerTrayIcon()
	ui.sampleResources()
	ui.refreshFacts()
	ui.refreshState()
	if options.tray {
		// Only the tray icon; tick keeps trying until Windows has a taskbar for it.
	} else if prefs.StartMinimized {
		procShowWindow.Call(hwnd, swMinimize)
		if prefs.MinimizeToTray && ui.trayRegistered { procShowWindow.Call(hwnd, swHide) }
	} else { procShowWindow.Call(hwnd, swShow) }
	procUpdateWindow.Call(hwnd)
	if !options.noAutostart && !controller.serviceManaged { procPostMessageW.Call(hwnd, wmAppAutostart, 0, 0) }
	controller.watchForUpdates(stopFollowing)
	controller.reportLastRestore()
	if notice := handed[managerNoticeEnv]; notice != "" { ui.say(toneOK, notice) }
	if handed[managerActionEnv] == managerActionInstall { controller.BeginSignedServerInstallation() }

	var msg winMsg
	for {
		result, _, getErr := procGetMessageW.Call(uintptr(unsafe.Pointer(&msg)), 0, 0, 0)
		if int32(result) == -1 { return fmt.Errorf("Windows message loop failed: %v", getErr) }
		if result == 0 { break }
		// Tab, Enter and Escape, in whichever window has the keyboard.
		dialog := hwnd
		if activeSettingsWindow != nil && (msg.hwnd == activeSettingsWindow.hwnd || isChildOf(activeSettingsWindow.hwnd, msg.hwnd)) { dialog = activeSettingsWindow.hwnd }
		if handled, _, _ := procIsDialogMessage.Call(dialog, uintptr(unsafe.Pointer(&msg))); handled != 0 { continue }
		procTranslateMessage.Call(uintptr(unsafe.Pointer(&msg)))
		procDispatchMessageW.Call(uintptr(unsafe.Pointer(&msg)))
	}
	cleanupRuntimes()
	return nil
}

func isChildOf(parent, child uintptr) bool {
	result, _, _ := user32.NewProc("IsChild").Call(parent, child)
	return result != 0
}

// Window preferences belong to the person at the server, never to the Server.
func (ui *windowsControlPanel) applyWindowPreferences(prefs nativePanelPreferences) {
	target := ^uintptr(1) // not on top
	if prefs.AlwaysOnTop { target = ^uintptr(0) }
	procSetWindowPos.Call(ui.hwnd, target, 0, 0, 0, 0, swpNoMove|swpNoSize|swpNoActivate)
}

/* ---- Log ---- */

func (ui *windowsControlPanel) postLog(line string) { ui.addLog(panelLogLine{text: time.Now().Format("3:04:05 PM") + "  " + line, severity: classifyLogSeverity(line)}) }

func (ui *windowsControlPanel) postServerLog(raw string) {
	text, severity := readableLogLine(raw)
	ui.addLog(panelLogLine{text: text, severity: severity})
}

func (ui *windowsControlPanel) addLog(line panelLogLine) {
	const longest = 4 * 1024
	if strings.TrimSpace(line.text) == "" { return }
	if len(line.text) > longest { line.text = line.text[:longest] + "…" }
	ui.pendingMu.Lock()
	ui.pendingLogs = append(ui.pendingLogs, line)
	if len(ui.pendingLogs) > 4000 { ui.pendingLogs = append([]panelLogLine{}, ui.pendingLogs[len(ui.pendingLogs)-4000:]...) }
	notify := !ui.logNotifyPending
	ui.logNotifyPending = true
	ui.pendingMu.Unlock()
	if notify && ui.hwnd != 0 { procPostMessageW.Call(ui.hwnd, wmAppLog, 0, 0) }
}

func (ui *windowsControlPanel) postState() { if ui.hwnd != 0 { procPostMessageW.Call(ui.hwnd, wmAppState, 0, 0) } }

// flushPendingLogs shows a bounded number of lines at a time, so a burst never
// freezes the window. The complete log stays in the log folder.
func (ui *windowsControlPanel) flushPendingLogs() {
	ui.pendingMu.Lock()
	count := min(len(ui.pendingLogs), 80)
	lines := append([]panelLogLine{}, ui.pendingLogs[:count]...)
	ui.pendingLogs = ui.pendingLogs[count:]
	more := len(ui.pendingLogs) > 0
	ui.logNotifyPending = more
	ui.logHistory = append(ui.logHistory, lines...)
	if len(ui.logHistory) > 4000 { ui.logHistory = append([]panelLogLine{}, ui.logHistory[len(ui.logHistory)-4000:]...) }
	ui.pendingMu.Unlock()
	if length, _, _ := procGetWindowTextLength.Call(ui.logEdit); length > 500000 { ui.renderLogHistory() } else { ui.appendLog(lines) }
	if more { time.AfterFunc(35*time.Millisecond, func() { procPostMessageW.Call(ui.hwnd, wmAppLog, 0, 0) }) }
}

// appendLog follows new lines only while the end of the log is in view.
func (ui *windowsControlPanel) appendLog(lines []panelLogLine) {
	var info struct{ size, mask uint32; min, max int32; page uint32; pos, track int32 }
	info.size, info.mask = uint32(unsafe.Sizeof(info)), 0x17
	user32.NewProc("GetScrollInfo").Call(ui.logEdit, 1, uintptr(unsafe.Pointer(&info)))
	atEnd := info.max == 0 || info.pos+int32(info.page) >= info.max-40
	var scroll winPoint
	procSendMessageW.Call(ui.logEdit, emGetScrollPos, 0, uintptr(unsafe.Pointer(&scroll)))
	for _, line := range lines {
		if ui.problemsOnly && line.severity != logWarning && line.severity != logError { continue }
		procSendMessageW.Call(ui.logEdit, emSetSel, ^uintptr(0), ^uintptr(0))
		format := charFormat2{cbSize: uint32(unsafe.Sizeof(charFormat2{})), dwMask: cfmColor, crTextColor: uint32(gdiColor(ui.logColor(line.severity)))}
		procSendMessageW.Call(ui.logEdit, emSetCharFormat, scfSelection, uintptr(unsafe.Pointer(&format)))
		procSendMessageW.Call(ui.logEdit, emReplaceSel, 0, uintptr(unsafe.Pointer(utf16(line.text+"\r\n"))))
	}
	if atEnd { procSendMessageW.Call(ui.logEdit, wmVScroll, sbBottom, 0) } else { procSendMessageW.Call(ui.logEdit, emSetScrollPos, 0, uintptr(unsafe.Pointer(&scroll))) }
}

func (ui *windowsControlPanel) logColor(severity serverLogSeverity) uint32 {
	switch severity {
	case logError: return ui.theme.bad
	case logWarning: return ui.theme.warn
	case logSuccess: return ui.theme.ok
	}
	return ui.theme.muted
}

func (ui *windowsControlPanel) renderLogHistory() {
	ui.pendingMu.Lock()
	history := append([]panelLogLine{}, ui.logHistory...)
	ui.pendingMu.Unlock()
	setWindowText(ui.logEdit, "")
	ui.appendLog(history)
	procSendMessageW.Call(ui.logEdit, wmVScroll, sbBottom, 0)
}

func (ui *windowsControlPanel) copyVisibleLogs() {
	text := getWindowText(ui.logEdit)
	if strings.TrimSpace(text) == "" { return }
	if err := setUnicodeClipboardText(ui.hwnd, text); err != nil { ui.say(toneWarn, "The log couldn't be copied: "+err.Error()); return }
	ui.setButton(ui.copyLogs, "Copied", "Copied")
	procInvalidateRect.Call(ui.copyLogs, 0, 0)
	time.AfterFunc(2*time.Second, func() { ui.setButton(ui.copyLogs, "Copy", "Copy the log"); procInvalidateRect.Call(ui.copyLogs, 0, 0) })
}

func openInExplorer(path string) {
	_ = os.MkdirAll(path, 0o755)
	_ = exec.Command("explorer.exe", path).Start()
}
