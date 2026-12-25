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
	bsPlainPushButton         = 0x00000000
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
	hwnd, title, step, bar, detail, close uintptr
	root, relaunch                        string
	started                               time.Time
	lastChange                            time.Time
	lastKey                               string
	finished                              bool
	relaunched                            bool
	titleFont                             uintptr
}

var activeUpdateProgress *updateProgressWindow

// runUpdateProgressWindow is the updater window process.
func runUpdateProgressWindow() error {
	root := strings.TrimSpace(os.Getenv(updateProgressRootEnv))
	if root == "" {
		return fmt.Errorf("the updater was started without a Server folder")
	}
	launcherRoot = root // where an administrator step leaves its reason if it fails
	w := &updateProgressWindow{root: root, relaunch: os.Getenv(updateProgressRelaunchEnv), started: time.Now(), lastChange: time.Now()}
	activeUpdateProgress = w
	commonControls := winInitCommonControls{dwSize: uint32(unsafe.Sizeof(winInitCommonControls{})), dwICC: 0x20}
	procInitCommonControlsEx.Call(uintptr(unsafe.Pointer(&commonControls)))
	instance, _, _ := procGetModuleHandleW.Call(0)
	cursor, _, _ := procLoadCursorW.Call(0, 32512)
	icon := loadClusterServerIcon(root)
	className := utf16("ClusterServerUpdateProgress")
	wc := wndClassEx{cbSize: uint32(unsafe.Sizeof(wndClassEx{})), wndProc: syscall.NewCallback(updateProgressWndProc), instance: instance, cursor: cursor, background: colorBtnFace + 1, className: className, icon: icon, iconSmall: icon}
	if atom, _, err := procRegisterClassExW.Call(uintptr(unsafe.Pointer(&wc))); atom == 0 {
		return fmt.Errorf("could not register the updater window: %v", err)
	}
	hwnd, _, err := procCreateWindowExW.Call(0, uintptr(unsafe.Pointer(className)), uintptr(unsafe.Pointer(utf16("Updating Cluster"))), wsUpdateDialog, 200, 160, 480, 220, 0, 0, instance, 0)
	if hwnd == 0 {
		return fmt.Errorf("could not open the updater window: %v", err)
	}
	w.hwnd = hwnd
	stock, _, _ := procGetStockObject.Call(defaultGUIFont)
	w.titleFont = createWindowsFont(-18, 600, "Segoe UI")
	if w.titleFont == 0 {
		w.titleFont = stock
	}
	if w.title, err = createControl("STATIC", "Updating Cluster", wsChild|wsVisible|ssLeft, 20, 16, 430, 26, hwnd, 0, instance); err != nil {
		return err
	}
	if w.step, err = createControl("STATIC", "Starting…", wsChild|wsVisible|ssLeft, 20, 50, 430, 18, hwnd, 0, instance); err != nil {
		return err
	}
	if w.bar, err = createControl("msctls_progress32", "", wsChild|wsVisible, 20, 74, 424, 16, hwnd, 0, instance); err != nil {
		return err
	}
	if w.detail, err = createControl("STATIC", "The Server Manager closes while Cluster updates and opens again when it's done.", wsChild|wsVisible|ssLeft, 20, 100, 430, 48, hwnd, 0, instance); err != nil {
		return err
	}
	if w.close, err = createControl("BUTTON", "Close", wsChild|wsTabStop|bsPlainPushButton, 364, 146, 80, 26, hwnd, idUpdateProgressClose, instance); err != nil {
		return err
	}
	procSendMessageW.Call(w.title, wmSetFont, w.titleFont, 1)
	for _, control := range []uintptr{w.step, w.detail, w.close} {
		procSendMessageW.Call(control, wmSetFont, stock, 1)
	}
	procShowWindow.Call(hwnd, swShow)
	procUpdateWindow.Call(hwnd)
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
		procTranslateMessage.Call(uintptr(unsafe.Pointer(&msg)))
		procDispatchMessageW.Call(uintptr(unsafe.Pointer(&msg)))
	}
	return nil
}

// queue hands the install to the Update Broker. A leftover from an earlier
// update that never finished is cleared first, after asking.
func (w *updateProgressWindow) queue() {
	_, err := queueBrokerSignedServerUpdate(w.root)
	if errors.Is(err, errServerUpdateNeedsReview) {
		last := readWebUpdateStatus(w.root)
		question := "A previous update or restart didn't finish, so Cluster is holding further installs."
		if last.Message != "" && last.State != "idle" {
			question += "\r\n\r\nLast update status: " + last.Message
		}
		question += "\r\n\r\nClear the unfinished update and install now?"
		if messageBox(w.hwnd, "Cluster Server Update", question, mbYesNo|mbIconQuestion) != idYes {
			w.finish("The update was not started.", false)
			return
		}
		err = clearStaleServerUpdate(w.root)
		if isAccessDenied(err) {
			// Part of what's left belongs to the updater service.
			err = runElevatedAndWait(w.hwnd, w.relaunch, "--root", w.root, "--update-clear")
		}
		if err == nil {
			_, err = queueBrokerSignedServerUpdate(w.root)
		}
	}
	if err != nil {
		w.finish("The update could not start: "+err.Error(), false)
	}
}

func (w *updateProgressWindow) setText(control uintptr, text string) {
	procSetWindowTextW.Call(control, uintptr(unsafe.Pointer(utf16(text))))
}

// finish shows the outcome, reopens the Server Manager and lets the window close.
func (w *updateProgressWindow) finish(message string, ok bool) {
	if w.finished {
		return
	}
	w.finished = true
	if ok {
		w.setText(w.title, "Cluster is up to date")
		procSendMessageW.Call(w.bar, pbmSetPos, 100, 0)
	} else {
		w.setText(w.title, "The update didn't finish")
	}
	w.setText(w.detail, message)
	procShowWindow.Call(w.close, swShow)
	w.reopenManager()
	if ok {
		go func() {
			time.Sleep(4 * time.Second)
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
	if w.finished {
		return
	}
	status := readWebUpdateStatus(w.root)
	key := status.State + "|" + status.Step + "|" + fmt.Sprint(status.Progress)
	if key != w.lastKey {
		w.lastKey = key
		w.lastChange = time.Now()
	}
	if status.WentBack && status.State == "installing" {
		w.setText(w.title, "Going back to "+status.Release)
	} else if status.Release != "" && !status.WentBack {
		w.setText(w.title, "Updating Cluster to "+status.Release)
	}
	switch status.State {
	case "installed":
		w.finish(firstNonEmpty(status.Message, "Cluster "+status.Release+" is installed and running."), true)
		return
	case "blocked", "failed", "recovered":
		if status.WentBack && status.State == "recovered" {
			w.finish(status.Message, true)
			return
		}
		w.finish(firstNonEmpty(status.Message, "The update stopped. Cluster kept its backup."), false)
		return
	case "queued":
		w.setText(w.step, "Waiting for the updater service…")
		procSendMessageW.Call(w.bar, pbmSetPos, 2, 0)
	case "installing":
		step := firstNonEmpty(status.Step, "Installing")
		w.setText(w.step, fmt.Sprintf("%s · %d%%", step, status.Progress))
		procSendMessageW.Call(w.bar, pbmSetPos, uintptr(max(2, min(99, status.Progress))), 0)
	}
	if time.Since(w.lastChange) > 45*time.Minute {
		w.finish("The update hasn't reported progress for 45 minutes. Check the Server Manager logs.", false)
	}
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
	switch msg {
	case wmTimer:
		if w != nil {
			w.tick()
		}
		return 0
	case wmCommand:
		if w != nil && wParam&0xffff == idUpdateProgressClose {
			procDestroyWindow.Call(hwnd)
		}
		return 0
	case wmClose:
		// Closing mid-install only hides the window; the install carries on.
		if w != nil && !w.finished {
			if messageBox(hwnd, "Updating Cluster", "The update keeps running if you close this window, and the Server Manager reopens when you start it again. Close anyway?", mbYesNo|mbIconQuestion) != idYes {
				return 0
			}
		}
		procDestroyWindow.Call(hwnd)
		return 0
	case wmDestroy:
		procKillTimer.Call(hwnd, 1)
		procPostQuitMessage.Call(0)
		return 0
	}
	result, _, _ := procDefWindowProcW.Call(hwnd, uintptr(msg), wParam, lParam)
	return result
}
