//go:build windows

package main

// The Manager's two jobs with files someone picks: saving a report, and
// bringing another server's data to this PC.
import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

var (
	ole32                = syscall.NewLazyDLL("ole32.dll")
	procOleInitialize    = ole32.NewProc("OleInitialize")
	procCoTaskMemFree    = ole32.NewProc("CoTaskMemFree")
	procBrowseForFolder  = shell32.NewProc("SHBrowseForFolderW")
	procPathFromIDList   = shell32.NewProc("SHGetPathFromIDListW")
	procGetOpenFileNameW = syscall.NewLazyDLL("comdlg32.dll").NewProc("GetOpenFileNameW")
)

// pickFolder and pickFile open Windows' own dialogs, on the window's thread.
func (ui *windowsControlPanel) pickFolder(title string) string {
	procOleInitialize.Call(0)
	info := struct {
		owner, root     uintptr
		display, title  *uint16
		flags           uint32
		callback, param uintptr
		image           int32
	}{owner: ui.hwnd, title: utf16(title), flags: 0x41} // file system folders, new style
	var name [260]uint16
	info.display = &name[0]
	list, _, _ := procBrowseForFolder.Call(uintptr(unsafe.Pointer(&info)))
	if list == 0 { return "" }
	defer procCoTaskMemFree.Call(list)
	var path [1024]uint16
	if ok, _, _ := procPathFromIDList.Call(list, uintptr(unsafe.Pointer(&path[0]))); ok == 0 { return "" }
	return syscall.UTF16ToString(path[:])
}

func (ui *windowsControlPanel) pickFile(title string) string {
	var path [1024]uint16
	filter := append(append(syscall.StringToUTF16("Recovery key"), syscall.StringToUTF16("*.txt")...), append(append(syscall.StringToUTF16("All files"), syscall.StringToUTF16("*.*")...), 0)...)
	dialog := struct {
		size                                          uint32
		owner, instance                               uintptr
		filter, customFilter                          *uint16
		customSize, filterIndex                       uint32
		file                                          *uint16
		fileSize                                      uint32
		fileTitle                                     *uint16
		fileTitleSize                                 uint32
		initial, title                                *uint16
		flags                                         uint32
		fileOffset, extensionOffset                   uint16
		extension                                     *uint16
		data, hook                                    uintptr
		template                                      *uint16
		reserved                                      uintptr
		reservedNumber, flagsEx                       uint32
	}{owner: ui.hwnd, filter: &filter[0], file: &path[0], fileSize: uint32(len(path)), title: utf16(title), flags: 0x00081804} // explorer style, file must exist, keep the working folder
	dialog.size = uint32(unsafe.Sizeof(dialog))
	if ok, _, _ := procGetOpenFileNameW.Call(uintptr(unsafe.Pointer(&dialog))); ok == 0 { return "" }
	return syscall.UTF16ToString(path[:])
}

/* ---- Save a report ---- */

func (c *windowsServerController) SaveReport() {
	rows, facts := c.ui.snapshotRows()
	summary := []string{}
	for _, row := range rows { summary = append(summary, row.Title+": "+row.Detail) }
	state, _ := c.snapshot()
	summary = append(summary, "", "Running: "+fmt.Sprint(state == panelRunning)+", as a service: "+fmt.Sprint(facts.Service))
	c.setBusy(true)
	c.ui.setWorking("Saving a report")
	go func() {
		path, err := c.saveReport(summary)
		c.ui.setWorking("")
		c.setBusy(false)
		if err != nil { c.ui.say(toneWarn, "The report couldn't be saved: "+err.Error()); return }
		c.ui.say(toneOK, "Saved to "+path+". Passwords and keys are left out; names in the logs aren't.")
		_ = exec.Command("explorer.exe", "/select,", path).Start()
	}()
}

func (c *windowsServerController) saveReport(summary []string) (string, error) {
	home, err := os.UserHomeDir()
	if err != nil { return "", err }
	folder := filepath.Join(home, "Downloads")
	if info, err := os.Stat(folder); err != nil || !info.IsDir() { folder = home }
	now := time.Now()
	path := filepath.Join(folder, "Cluster report "+now.Format("2006-01-02 1504")+".zip")
	file, err := os.Create(path)
	if err != nil { return "", err }
	err = writeServerReport(c.options.root, summary, file, now)
	if closing := file.Close(); err == nil { err = closing }
	if err != nil { _ = os.Remove(path) }
	return path, err
}

/* ---- Bringing another server's data here ---- */

func (c *windowsServerController) BringOver() {
	folder := c.ui.pickFolder("The other server's backups, on a drive or your NAS")
	if folder == "" { return }
	go func() {
		c.setBusy(true)
		c.ui.setWorking("Looking for backups")
		folder, backups, err := findBackups(folder)
		c.ui.setWorking("")
		c.setBusy(false)
		if err != nil { c.ui.say(toneWarn, "Nothing to bring over: "+err.Error()+"."); return }
		backups = backups[:min(len(backups), 15)]
		titles := make([]string, len(backups))
		for i, backup := range backups { titles[i] = strings.Join([]string{dayAndTime(backup.CreatedAt, time.Now()), "Cluster " + backup.Version, formatBytesCompact(uint64(backup.SizeBytes))}, "  ·  ") }
		c.ui.pick(c.ui.more, titles, func(i int) { c.bringOver(folder, backups[i]) })
	}()
}

func (c *windowsServerController) bringOver(folder string, backup serverBackup) {
	root := c.options.root
	manifest, err := readBackupManifest(folder, backup.File)
	if err != nil { c.ui.say(toneWarn, "That backup can't be read: "+err.Error()); return }
	mine := readEnvFile(filepath.Join(root, "apps", "server", ".env"))
	known := map[string]bool{secretKeyID(mine["CLUSTER_SECRET_KEY"]): true}
	for _, previous := range strings.Split(mine["CLUSTER_SECRET_KEY_PREVIOUS"], ",") { known[secretKeyID(strings.TrimSpace(previous))] = true }
	keyFile := ""
	if !known[manifest.Signature.KeyID] {
		if keyFile = c.ui.pickFile("The other server's recovery key"); keyFile == "" { return }
		key, err := readRecoveryKey(keyFile)
		if err != nil { c.ui.say(toneWarn, "Nothing was changed: "+err.Error()+"."); return }
		if secretKeyID(key) != manifest.Signature.KeyID { c.ui.say(toneWarn, "That key doesn't open this backup. Use the one saved from the other server."); return }
	}
	when := lowerFirst(dayAndTime(backup.CreatedAt, time.Now()))
	c.ui.ask(fmt.Sprintf("Bring over the backup from %s? It replaces everything on this server. Stop Cluster on the other PC first, so nobody keeps working there. %s", when, c.peopleWarning()), "Bring over", true, func() {
		c.setBusy(true)
		go func() {
			settings, err := readServerSettings(root)
			if err == nil { err = copyBackupHere(folder, serverBackupsDirectory(root, settings), backup.File, func(percent int) { c.ui.setWorking(fmt.Sprintf("%s, %d%%", workingCopy, percent)) }) }
			if err == nil && keyFile != "" {
				c.ui.setWorking("Adding the recovery key")
				if err = acceptRecoveryKeyFile(root, keyFile); isAccessDenied(err) { err = runSelfElevatedAndWait(c.ui.hwnd, "--root", root, "--accept-recovery-key", keyFile) }
			}
			c.ui.setWorking("")
			c.setBusy(false)
			if errors.Is(err, errElevationDeclined) { c.ui.say(toneOff, "Nothing changed. It needs administrator approval."); return }
			if err != nil { c.ui.say(toneWarn, "It wasn't brought over: "+err.Error()); return }
			c.startRestore(backup.File)
		}()
	})
}
