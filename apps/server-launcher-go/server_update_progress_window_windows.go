//go:build windows

package main

// The updater window: a separate process, started by the Server Manager, that
// runs from a copy outside the Server folder. The Server Manager closes so
// nothing is left running from the files being replaced; this window shows
// the install with a progress bar, then reopens the Server Manager.
//
// Paths travel in the environment, not the command line, so the installer's
// "is anything still running from the Server folder" check doesn't see it.

import (
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

const (
	updateProgressRootEnv     = "CLUSTER_UPDATE_ROOT"
	updateProgressRelaunchEnv = "CLUSTER_UPDATE_RELAUNCH"
	updateProgressStartEnv    = "CLUSTER_UPDATE_START"
	idUpdateProgressClose     = 9101
	wsUpdateDialog            = 0x00CA0000 // caption, system menu, minimize
)

// launchUpdateProgressWindow copies this executable outside the Server folder
// and starts it as the updater window. start=true asks it to queue the install.
func launchUpdateProgressWindow(root string, start bool) error {
	self, err := os.Executable()
	if err != nil {
		return err
	}
	cache, err := os.UserCacheDir()
	if err != nil {
		cache = os.TempDir()
	}
	dir := filepath.Join(cache, "Cluster", "Updater")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	copyPath := filepath.Join(dir, "Cluster Updater.exe")
	if err := copyUpdaterExecutable(self, copyPath); err != nil {
		// A previous updater window may still have it open.
		copyPath = filepath.Join(dir, fmt.Sprintf("Cluster Updater %d.exe", time.Now().UnixNano()))
		if err := copyUpdaterExecutable(self, copyPath); err != nil {
			return err
		}
	}
	command := exec.Command(copyPath, "--update-progress")
	command.Dir = dir
	command.Env = append(os.Environ(), updateProgressRootEnv+"="+root, updateProgressRelaunchEnv+"="+self)
	if start {
		command.Env = append(command.Env, updateProgressStartEnv+"=1")
	}
	if err := command.Start(); err != nil {
		return err
	}
	return command.Process.Release()
}

func copyUpdaterExecutable(source, dest string) error {
	in, err := os.Open(source)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dest, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o700)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}

// updateHandoffDue: an install is queued or running now, so an open Server
// Manager should hand over to the updater window and close.
func updateHandoffDue(status webServerUpdateStatus) bool {
	if status.State != "queued" && status.State != "installing" {
		return false
	}
	updated, err := time.Parse(time.RFC3339Nano, status.UpdatedAt)
	return err == nil && time.Since(updated) < 15*time.Minute
}

type updateProgressWindow struct {
	hwnd           uintptr
	root, relaunch string
	dpi            int32
	theme          panelTheme
	fonts          panelFonts
	accept, close  uintptr
	hovered        uintptr
	acceptLabel    string
	onAccept       func()

	title, step, detail string
	progress            int32
	tone                rowTone

	lastChange time.Time
	lastKey    string
	asking     bool
	finished   bool
	relaunched bool
}

const (
	idUpdateProgressAccept = 9102
	updateWindowWidth      = 500
	updateWindowHeight     = 216
)

var activeUpdateProgress *updateProgressWindow

// runUpdateProgressWindow is the updater window process.
func runUpdateProgressWindow() error {
	root := strings.TrimSpace(os.Getenv(updateProgressRootEnv))
	if root == "" {
		return fmt.Errorf("the updater was started without a Server folder")
	}
	launcherRoot = root // where an administrator step leaves its reason if it fails
	useDisplayScaling()
	w := &updateProgressWindow{root: root, relaunch: os.Getenv(updateProgressRelaunchEnv), lastChange: time.Now(), tone: toneBusy,
		theme: managerTheme(loadNativePanelPreferences(root).DarkMode), title: "Updating Cluster", step: "Starting", detail: "The Server Manager closes while Cluster updates, and opens again when it's done."}
	instance, _, _ := procGetModuleHandleW.Call(0)
	cursor, _, _ := procLoadCursorW.Call(0, 32512)
	icon := loadClusterServerIcon(32)
	className := utf16("ClusterServerUpdateProgress")
	wc := wndClassEx{cbSize: uint32(unsafe.Sizeof(wndClassEx{})), wndProc: syscall.NewCallback(updateProgressWndProc), instance: instance, cursor: cursor, className: className, icon: icon, iconSmall: loadClusterServerIcon(16)}
	if atom, _, err := procRegisterClassExW.Call(uintptr(unsafe.Pointer(&wc))); atom == 0 {
		return fmt.Errorf("could not register the updater window: %v", err)
	}
	hwnd, _, err := procCreateWindowExW.Call(0, uintptr(unsafe.Pointer(className)), uintptr(unsafe.Pointer(utf16("Updating Cluster"))), wsUpdateDialog|wsClipChildren, 220, 160, updateWindowWidth, updateWindowHeight, 0, 0, instance, 0)
	if hwnd == 0 {
		return fmt.Errorf("could not open the updater window: %v", err)
	}
	w.hwnd, w.dpi = hwnd, windowDPI(hwnd)
	font := func(size, weight int32, face string) uintptr { return createWindowsFont(-scaled(size, w.dpi), weight, face) }
	w.fonts = panelFonts{title: font(21, 700, clusterFontFace()), strong: font(14, 600, "Segoe UI"), body: font(14, 400, "Segoe UI"), small: font(13, 400, "Segoe UI")}
	if w.accept, err = createControl("BUTTON", "Continue", wsChild|wsTabStop|bsPushButton, 0, 0, 0, 0, hwnd, idUpdateProgressAccept, instance); err != nil {
		return err
	}
	if w.close, err = createControl("BUTTON", "Close", wsChild|wsTabStop|bsPushButton, 0, 0, 0, 0, hwnd, idUpdateProgressClose, instance); err != nil {
		return err
	}
	activeUpdateProgress = w
	applyImmersiveDarkMode(hwnd, w.theme.background == managerTheme(true).background)
	w.arrange()
	procShowWindow.Call(hwnd, swShow)
	if os.Getenv(updateProgressStartEnv) == "1" {
		go w.queue()
	}
	procSetTimer.Call(hwnd, 1, 1000, 0)

	var msg winMsg
	for {
		result, _, _ := procGetMessageW.Call(uintptr(unsafe.Pointer(&msg)), 0, 0, 0)
		if int32(result) <= 0 {
			break
		}
		if handled, _, _ := procIsDialogMessage.Call(hwnd, uintptr(unsafe.Pointer(&msg))); handled != 0 {
			continue
		}
		procTranslateMessage.Call(uintptr(unsafe.Pointer(&msg)))
		procDispatchMessageW.Call(uintptr(unsafe.Pointer(&msg)))
	}
	return nil
}

// arrange sizes the window to what it has to say.
func (w *updateProgressWindow) arrange() {
	const margin, width = 24, updateWindowWidth
	place := func(handle uintptr, visible bool, x, y, wide int32) {
		if !visible { procShowWindow.Call(handle, swHide); return }
		moveWindow(handle, scaled(x, w.dpi), scaled(y, w.dpi), scaled(wide, w.dpi), scaled(34, w.dpi))
		procShowWindow.Call(handle, swShow)
	}
	hdc, _, _ := user32.NewProc("GetDC").Call(w.hwnd)
	c := &canvas{hdc: hdc, dpi: w.dpi}
	_, detailHeight := c.measure(w.fonts.small, w.detail, width-margin*2)
	acceptWidth, _ := c.measure(w.fonts.strong, w.acceptLabel, 300)
	user32.NewProc("ReleaseDC").Call(w.hwnd, hdc)
	y := int32(112) + detailHeight + 16
	place(w.accept, w.onAccept != nil, margin, y, acceptWidth+34)
	closeX := int32(margin)
	if w.onAccept != nil { closeX += acceptWidth + 42 }
	place(w.close, w.finished || w.asking, closeX, y, 84)
	height := y + 12
	if w.finished || w.asking { height = y + 34 + margin }
	var window, client winRect
	procGetWindowRect.Call(w.hwnd, uintptr(unsafe.Pointer(&window)))
	procGetClientRect.Call(w.hwnd, uintptr(unsafe.Pointer(&client)))
	frameX, frameY := (window.right-window.left)-client.right, (window.bottom-window.top)-client.bottom
	procSetWindowPos.Call(w.hwnd, 0, 0, 0, uintptr(scaled(width, w.dpi)+frameX), uintptr(scaled(height, w.dpi)+frameY), swpNoMove|swpNoZOrder|swpNoActivate)
	procInvalidateRect.Call(w.hwnd, 0, 0)
	for _, handle := range []uintptr{w.accept, w.close} { procInvalidateRect.Call(handle, 0, 0) }
}

func (w *updateProgressWindow) draw(c *canvas, width, height int32) {
	const margin = 24
	t := w.theme
	c.fill(winRect{right: width + 1, bottom: height + 1}, t.background)
	c.toneIcon(margin, 25, 18, w.tone, t)
	c.text(w.fonts.title, winRect{margin + 28, 16, width - margin, 52}, t.text, textLeft|textMiddle|textOneLine|textEllipsis, w.title)
	c.text(w.fonts.body, winRect{margin, 60, width - margin, 82}, t.text, textLeft|textOneLine|textEllipsis, w.step)
	c.fillRound(winRect{margin, 90, width - margin, 98}, 4, t.border)
	if filled := (width - margin*2) * w.progress / 100; filled > 7 { c.fillRound(winRect{margin, 90, margin + filled, 98}, 4, t.tone(w.tone)) }
	c.text(w.fonts.small, winRect{margin, 112, width - margin, height}, t.muted, textLeft|textWrap, w.detail)
}

// queue hands the install to the Update Broker. A leftover from an earlier
// update that never finished is cleared first, after asking.
func (w *updateProgressWindow) queue() {
	_, err := queueBrokerSignedServerUpdate(w.root)
	if errors.Is(err, errServerUpdateNeedsReview) {
		last := readWebUpdateStatus(w.root)
		w.asking, w.tone, w.title, w.step = true, toneWarn, "An earlier update didn't finish", "Clear it and install this one?"
		w.detail = "Nothing installed is removed."
		if last.Message != "" && last.State != "idle" { w.detail = last.Message + "\r\n\r\n" + w.detail }
		w.acceptLabel, w.onAccept = "Clear and install", func() { go w.clearAndQueue() }
		procPostMessageW.Call(w.hwnd, wmAppState, 0, 0)
		return
	}
	if err != nil {
		w.finish("The update could not start: "+err.Error(), false)
	}
}

func (w *updateProgressWindow) clearAndQueue() {
	err := clearStaleServerUpdate(w.root)
	if isAccessDenied(err) {
		// Part of what's left belongs to the updater service.
		err = runElevatedAndWait(w.hwnd, w.relaunch, "--root", w.root, "--update-clear")
	}
	if err == nil {
		_, err = queueBrokerSignedServerUpdate(w.root)
	}
	if err != nil {
		w.finish("The update could not start: "+err.Error(), false)
	}
}

// finish shows the outcome, reopens the Server Manager and lets the window close.
func (w *updateProgressWindow) finish(message string, ok bool) {
	if w.finished {
		return
	}
	w.finished, w.asking, w.onAccept = true, false, nil
	w.tone, w.title, w.step, w.detail = toneBad, "The update didn't finish", "Cluster kept its backup", message
	if ok {
		w.tone, w.title, w.step, w.progress = toneOK, "Done", "Cluster is running", 100
	}
	procPostMessageW.Call(w.hwnd, wmAppState, 0, 0)
	w.reopenManager()
	if ok {
		go func() {
			time.Sleep(6 * time.Second)
			procPostMessageW.Call(w.hwnd, wmClose, 0, 0)
		}()
	}
}

func (w *updateProgressWindow) reopenManager() {
	if w.relaunched || w.relaunch == "" {
		return
	}
	w.relaunched = true
	command := exec.Command(w.relaunch, "--interface", "--no-autostart", "--root", w.root)
	command.Dir = filepath.Dir(w.relaunch)
	if command.Start() == nil {
		_ = command.Process.Release()
	}
}

func (w *updateProgressWindow) tick() {
	if w.finished || w.asking {
		return
	}
	status := readWebUpdateStatus(w.root)
	key := status.State + "|" + status.Step + "|" + fmt.Sprint(status.Progress)
	if key == w.lastKey {
		if time.Since(w.lastChange) > 45*time.Minute {
			w.finish("Nothing has happened for 45 minutes. The server log may say why.", false)
		}
		return
	}
	w.lastKey, w.lastChange = key, time.Now()
	if status.WentBack && status.State == "installing" {
		w.title = "Going back to " + status.Release
	} else if status.Release != "" && !status.WentBack {
		w.title = "Updating to " + status.Release
	}
	switch status.State {
	case "installed":
		w.finish(firstNonEmpty(status.Message, "Cluster "+status.Release+" is installed and running."), true)
	case "blocked", "failed", "recovered":
		w.finish(firstNonEmpty(status.Message, "The update stopped."), status.WentBack && status.State == "recovered")
	case "queued":
		w.step, w.progress = "Waiting for the updater", 2
	case "installing":
		w.step, w.progress = firstNonEmpty(status.Step, "Installing"), int32(max(2, min(99, status.Progress)))
	}
	w.arrange()
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
}

func updateProgressWndProc(hwnd uintptr, msg uint32, wParam, lParam uintptr) uintptr {
	w := activeUpdateProgress
	if w != nil && w.hwnd == hwnd {
		switch msg {
		case wmPaint:
			paintBuffered(hwnd, w.dpi, w.draw)
			return 0
		case wmEraseBkgnd:
			return 1
		case wmSetCursor:
			if wParam != w.hovered {
				for _, handle := range []uintptr{w.hovered, wParam} { if handle == w.accept || handle == w.close { procInvalidateRect.Call(handle, 0, 0) } }
				w.hovered = wParam
			}
		case wmDrawItem:
			dis := (*drawItemStruct)(unsafe.Pointer(lParam))
			look := panelButton{kind: buttonNormal, label: "Close", behind: w.theme.background}
			if dis.hwndItem == w.accept { look.kind, look.label = buttonPrimary, w.acceptLabel }
			paintButton(dis, look, w.theme, w.fonts.strong, w.dpi, w.hovered == dis.hwndItem)
			return 1
		case wmAppState:
			w.arrange()
			return 0
		case wmTimer:
			w.tick()
			return 0
		case wmCommand:
			switch wParam & 0xffff {
			case idUpdateProgressAccept:
				accept := w.onAccept
				w.asking, w.onAccept, w.tone, w.step, w.detail = false, nil, toneBusy, "Clearing the earlier update", ""
				w.arrange()
				if accept != nil { accept() }
			case idUpdateProgressClose, 2:
				if w.asking { w.reopenManager() }
				if w.asking || w.finished { procDestroyWindow.Call(hwnd) }
			}
			return 0
		case wmClose:
			// The install carries on without this window, and the Server Manager
			// opens again from its own shortcut.
			if w.asking { w.reopenManager() }
			procDestroyWindow.Call(hwnd)
			return 0
		case wmDestroy:
			procKillTimer.Call(hwnd, 1)
			procPostQuitMessage.Call(0)
			return 0
		}
	}
	result, _, _ := procDefWindowProcW.Call(hwnd, uintptr(msg), wParam, lParam)
	return result
}
