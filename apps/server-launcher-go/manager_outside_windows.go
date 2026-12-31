//go:build windows

package main

// The Server Manager runs from its own copy outside the Server folder. An
// update replaces that folder, and Windows won't let go of it while a program
// in it is open. The copy stays open through updates and then hands over to
// the version that was installed.
//
// The Server folder travels in the environment, not the command line: the
// installer looks for command lines that mention it.
import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
	"unsafe"
)

const (
	managerActionEnv  = "CLUSTER_MANAGER_ACTION"
	managerNoticeEnv  = "CLUSTER_MANAGER_NOTICE"
	managerReplaceEnv = "CLUSTER_MANAGER_REPLACES"
	managerPlaceEnv   = "CLUSTER_MANAGER_PLACE"

	managerActionInstall = "install"
)

func installedManager(root string) string { return filepath.Join(root, "bin", "ClusterServer.exe") }

// trustedManager is the program to give administrator rights to: always the
// installed one, never the copy in someone's own folder.
func trustedManager() (string, error) {
	if launcherRoot != "" && fileExists(installedManager(launcherRoot)) {
		self, err := os.Executable()
		if err != nil { return "", err }
		if managerIsOutside(launcherRoot, self) && strings.EqualFold(filepath.Base(self), "ClusterServer.exe") { return installedManager(launcherRoot), nil }
		return self, nil
	}
	return os.Executable()
}

func managerRunsOutside(root string) bool {
	self, err := os.Executable()
	return err == nil && managerIsOutside(root, self)
}

func copyFileTo(source, dest string) error {
	in, err := os.Open(source)
	if err != nil { return err }
	defer in.Close()
	out, err := os.OpenFile(dest, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o700)
	if err != nil { return err }
	if _, err := io.Copy(out, in); err != nil { out.Close(); return err }
	return out.Close()
}

// managerCopy puts the installed Manager in this person's own folder, one per
// version so an open one is never in the way, and clears the others.
func managerCopy(root string) (string, error) {
	source := installedManager(root)
	hash, err := serverFileSHA256(source)
	if err != nil { return "", err }
	cache, err := os.UserCacheDir()
	if err != nil { return "", err }
	folder := filepath.Join(cache, "Cluster", "Manager")
	target := filepath.Join(folder, hash[:16], "ClusterServer.exe")
	if have, err := serverFileSHA256(target); err != nil || !strings.EqualFold(have, hash) {
		if err := os.MkdirAll(filepath.Dir(target), 0o700); err != nil { return "", err }
		partial := fmt.Sprintf("%s.%d.partial", target, os.Getpid())
		defer os.Remove(partial)
		if err := copyFileTo(source, partial); err != nil { return "", err }
		if err := os.Rename(partial, target); err != nil { return "", err }
		if have, err := serverFileSHA256(target); err != nil || !strings.EqualFold(have, hash) { return "", errors.New("the Manager's copy doesn't match the installed one") }
	}
	if entries, err := os.ReadDir(folder); err == nil {
		// One that's still open can't be removed and goes next time.
		for _, entry := range entries { if entry.Name() != hash[:16] { _ = os.RemoveAll(filepath.Join(folder, entry.Name())) } }
	}
	_ = os.RemoveAll(filepath.Join(cache, "Cluster", "Updater")) // the separate updater window of earlier versions
	return target, nil
}

func openManagerOutside(root string, options launcherOptions, extra ...string) error {
	program, err := managerCopy(root)
	if err != nil { return err }
	args := []string{"--interface"}
	for _, flag := range []struct { on bool; name string }{{options.noAutostart, "--no-autostart"}, {options.startup, "--startup"}, {options.tray, "--tray"}, {options.browser, "--browser"}} {
		if flag.on { args = append(args, flag.name) }
	}
	command := exec.Command(program, args...)
	command.Dir = filepath.Dir(program)
	command.Env = append(append(os.Environ(), managerRootEnv+"="+root), extra...)
	if err := command.Start(); err != nil { return err }
	return command.Process.Release()
}

// shouldMoveOutside: only for the service. A server that runs inside this
// window can't be updated while it's open anyway.
func shouldMoveOutside(root string) bool {
	if managerRunsOutside(root) || !fileExists(filepath.Join(root, ".cluster-installer-managed.json")) { return false }
	service, err := queryClusterService()
	return err == nil && service.Installed
}

/* ---- Following an update ---- */

// followUpdate runs every second. It shows an install however it was started:
// here, on the web, from a phone or overnight.
func (ui *windowsControlPanel) followUpdate() {
	c := ui.controller
	status := readWebUpdateStatus(c.options.root)
	now := time.Now()
	if updateIsActive(status, now) {
		if !managerRunsOutside(c.options.root) { ui.moveOutside(""); return }
		first := ui.update == nil
		key := status.State + status.Step + fmt.Sprint(status.Progress)
		if first || key != ui.updateKey {
			ui.updateKey = key
			if first { ui.updateSince = now }
			if status.State == "installing" { fmt.Println(firstText(status.Message, status.Step)) }
			ui.mu.Lock(); ui.update, ui.installAskedAt = &status, time.Time{}; ui.mu.Unlock()
			c.mu.Lock(); c.updateInFlight = true; c.mu.Unlock()
			ui.setWorking("")
			ui.refreshState()
		}
		if status.State == "queued" && !ui.updateNudged && now.Sub(ui.updateSince) > 90*time.Second {
			ui.updateNudged = true
			ui.ask("The updater service hasn't picked this up yet.", "Fix it", false, func() { c.mu.Lock(); c.updateInFlight = false; c.mu.Unlock(); c.FixEverything() })
		}
		return
	}
	ui.mu.Lock(); asked := ui.installAskedAt; ui.mu.Unlock()
	if ui.update == nil && !asked.IsZero() && now.Sub(asked) > 2*time.Minute {
		ui.mu.Lock(); ui.installAskedAt = time.Time{}; ui.mu.Unlock()
		c.mu.Lock(); c.updateInFlight = false; c.mu.Unlock()
		ui.setWorking("")
		ui.show(&panelNotice{tone: toneWarn, text: "The update didn't start.", accept: "Try again", onAccept: c.BeginSignedServerInstallation})
		return
	}
	// A file caught mid-write reads as idle.
	if ui.update == nil || !updateIsOver(status, now) { return }
	ui.mu.Lock(); ui.update = nil; ui.mu.Unlock()
	ui.updateKey, ui.updateNudged = "", false
	c.mu.Lock(); c.updateInFlight = false; c.mu.Unlock()
	c.refreshServiceState()
	ui.refreshFacts()
	result := updateOutcome(status)
	ui.updateNotice = ""
	switch {
	case result.OK:
		ui.updateNotice = result.Text
		ui.say(toneOK, result.Text)
	case result.Retry: ui.show(&panelNotice{tone: toneBad, text: result.Text, accept: "Try again", onAccept: c.BeginSignedServerInstallation})
	default: ui.show(&panelNotice{tone: toneBad, text: result.Text, accept: "Fix it", onAccept: c.FixEverything})
	}
	ui.refreshState()
}

// moveOutside hands over to a copy that can stay open, with something to do.
func (ui *windowsControlPanel) moveOutside(action string) {
	if ui.leaving { return }
	c := ui.controller
	if err := openManagerOutside(c.options.root, ui.nextOptions(), managerReplaceEnv+"=1", managerActionEnv+"="+action, managerPlaceEnv+"="+ui.place()); err != nil {
		c.mu.Lock(); c.updateInFlight = false; c.mu.Unlock()
		c.reportServerUpdateResult("The update can't start: this window couldn't move out of the Server folder: " + err.Error())
		return
	}
	ui.leaving = true
	procPostMessageW.Call(ui.hwnd, wmAppExit, 0, 0)
}

// followInstalledVersion hands over once another version is in place.
func (ui *windowsControlPanel) followInstalledVersion() {
	root := ui.controller.options.root
	if ui.leaving || ui.update != nil || !managerRunsOutside(root) || updateUnderWay(root) { return }
	info, err := os.Stat(installedManager(root))
	if err != nil { return }
	// The hand-over can fail, while a virus scanner holds the new program for
	// instance, so another version is looked at again every minute.
	seen := fmt.Sprint(info.Size(), info.ModTime().UnixNano())
	ui.mu.Lock(); same := seen == ui.installedSeen; ui.mu.Unlock()
	if same || time.Since(ui.installedLookedAt) < time.Minute { return }
	ui.installedLookedAt = time.Now()
	go func() {
		self, err := os.Executable()
		if err != nil { return }
		mine, errA := serverFileSHA256(self)
		installed, errB := serverFileSHA256(installedManager(root))
		if errA != nil || errB != nil { return }
		if mine != installed { procPostMessageW.Call(ui.hwnd, wmAppNewVersion, 0, 0); return }
		ui.mu.Lock(); ui.installedSeen = seen; ui.mu.Unlock()
	}()
}

func (ui *windowsControlPanel) openInstalledVersion() {
	if ui.leaving || ui.update != nil { return }
	root := ui.controller.options.root
	if program, err := os.ReadFile(installedManager(root)); err == nil && !bytes.Contains(program, []byte(managerRootEnv)) {
		// Gone back to a version that only runs from the Server folder. It opens
		// once this window is gone, since only one can be open.
		ui.afterwards = func() {
			command := exec.Command(installedManager(root), "--root", root, "--interface", "--no-autostart")
			command.Dir = filepath.Dir(root)
			if command.Start() == nil { _ = command.Process.Release() }
		}
		ui.leaving = true
		procPostMessageW.Call(ui.hwnd, wmAppExit, 0, 0)
		return
	}
	if err := openManagerOutside(root, ui.nextOptions(), managerReplaceEnv+"=1", managerNoticeEnv+"="+ui.updateNotice, managerPlaceEnv+"="+ui.place()); err != nil {
		ui.say(toneWarn, "Close and reopen this window to use the new version: "+err.Error())
		return
	}
	ui.leaving = true
	procPostMessageW.Call(ui.hwnd, wmAppExit, 0, 0)
}

func (ui *windowsControlPanel) nextOptions() launcherOptions {
	visible, _, _ := user32.NewProc("IsWindowVisible").Call(ui.hwnd)
	return launcherOptions{noAutostart: true, tray: visible == 0}
}

func (ui *windowsControlPanel) place() string {
	if zoomed, _, _ := procIsZoomed.Call(ui.hwnd); zoomed != 0 { return "" }
	if iconic, _, _ := user32.NewProc("IsIconic").Call(ui.hwnd); iconic != 0 { return "" }
	var r winRect
	procGetWindowRect.Call(ui.hwnd, uintptr(unsafe.Pointer(&r)))
	return fmt.Sprintf("%d %d %d %d", r.left, r.top, r.right-r.left, r.bottom-r.top)
}

// installNow asks the updater service for the install. The window stays open
// and follows it.
func (c *windowsServerController) installNow() {
	_, err := queueBrokerSignedServerUpdate(c.options.root)
	if errors.Is(err, errServerUpdateNeedsReview) {
		c.mu.Lock(); c.updateInFlight = false; c.mu.Unlock()
		text := "An earlier update didn't finish. Clear it and install this one? Nothing installed is removed."
		if last := readWebUpdateStatus(c.options.root); last.Message != "" && last.State != "idle" { text = last.Message + "\r\n\r\n" + text }
		c.ui.ask(text, "Clear and install", false, func() {
			c.mu.Lock(); c.updateInFlight = true; c.mu.Unlock()
			go func() {
				err := clearStaleServerUpdate(c.options.root)
				if isAccessDenied(err) { err = runSelfElevatedAndWait(c.ui.hwnd, "--root", c.options.root, "--update-clear") }
				if err == nil { _, err = queueBrokerSignedServerUpdate(c.options.root) }
				c.installAsked(err)
			}()
		})
		return
	}
	c.installAsked(err)
}

func (c *windowsServerController) installAsked(err error) {
	if err == nil {
		c.ui.mu.Lock(); c.ui.installAskedAt = time.Now(); c.ui.mu.Unlock()
		c.ui.setWorking("Starting the update")
		return
	}
	c.mu.Lock(); c.updateInFlight = false; c.mu.Unlock()
	c.reportServerUpdateResult("The update couldn't start: " + err.Error())
}
