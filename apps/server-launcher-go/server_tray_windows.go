//go:build windows

package main

import (
	"fmt"
	"os"
	"path/filepath"
	"syscall"
	"time"
	"unsafe"
)

const trayCheckInterval = 10 * time.Second

// trayKeeper runs in the updater service. It never opens the Manager with the
// service's own rights, only as the person who is signed in.
type trayKeeper struct {
	checked time.Time
	opened  map[uint32]time.Time
}

func (k *trayKeeper) check(root string) {
	if time.Since(k.checked) < trayCheckInterval { return }
	k.checked = time.Now()
	service, err := queryClusterService()
	if err != nil || service.State != serviceRunning || trayHiddenFor(root, service.PID) || updateUnderWay(root) { return }
	sessions := activeSessions()
	if len(sessions) == 0 { return }
	busy, err := sessionsWithManager()
	if err != nil { return }
	if k.opened == nil { k.opened = map[uint32]time.Time{} }
	for _, session := range sessions {
		// A Manager that closes straight away isn't opened over and over.
		if busy[session] || time.Since(k.opened[session]) < 5*time.Minute { continue }
		k.opened[session] = time.Now()
		if err := openTrayIn(session, root); err != nil { fmt.Fprintln(os.Stderr, "Tray icon:", err) }
	}
}

func activeSessions() []uint32 {
	type sessionInfo struct {
		id      uint32
		station *uint16
		state   uint32
	}
	wts := syscall.NewLazyDLL("wtsapi32.dll")
	var list *sessionInfo
	var count uint32
	ok, _, _ := wts.NewProc("WTSEnumerateSessionsW").Call(0, 0, 1, uintptr(unsafe.Pointer(&list)), uintptr(unsafe.Pointer(&count)))
	if ok == 0 || list == nil { return nil }
	defer wts.NewProc("WTSFreeMemory").Call(uintptr(unsafe.Pointer(list)))
	var ids []uint32
	for _, session := range unsafe.Slice(list, count) { if session.state == 0 && session.id != 0 { ids = append(ids, session.id) } }
	return ids
}

func sessionsWithManager() (map[uint32]bool, error) {
	snapshot, err := syscall.CreateToolhelp32Snapshot(syscall.TH32CS_SNAPPROCESS, 0)
	if err != nil { return nil, err }
	defer syscall.CloseHandle(snapshot)
	found := map[uint32]bool{}
	entry := syscall.ProcessEntry32{Size: uint32(unsafe.Sizeof(syscall.ProcessEntry32{}))}
	for err = syscall.Process32First(snapshot, &entry); err == nil; err = syscall.Process32Next(snapshot, &entry) {
		if !trayBlockedBy(syscall.UTF16ToString(entry.ExeFile[:])) { continue }
		var session uint32
		if ok, _, _ := kernel32.NewProc("ProcessIdToSessionId").Call(uintptr(entry.ProcessID), uintptr(unsafe.Pointer(&session))); ok != 0 { found[session] = true }
	}
	if err != syscall.ERROR_NO_MORE_FILES { return nil, err }
	return found, nil
}

func openTrayIn(session uint32, root string) error {
	var token syscall.Token
	if ok, _, err := syscall.NewLazyDLL("wtsapi32.dll").NewProc("WTSQueryUserToken").Call(uintptr(session), uintptr(unsafe.Pointer(&token))); ok == 0 {
		return fmt.Errorf("nobody to show it to: %w", err)
	}
	defer token.Close()
	userenv := syscall.NewLazyDLL("userenv.dll")
	var environment *uint16
	if ok, _, err := userenv.NewProc("CreateEnvironmentBlock").Call(uintptr(unsafe.Pointer(&environment)), uintptr(token), 0); ok == 0 { return err }
	defer userenv.NewProc("DestroyEnvironmentBlock").Call(uintptr(unsafe.Pointer(environment)))
	exe := filepath.Join(root, "bin", "ClusterServer.exe")
	line, err := syscall.UTF16PtrFromString(syscall.EscapeArg(exe) + " --root " + syscall.EscapeArg(root) + " --interface --no-autostart --tray")
	if err != nil { return err }
	startup := syscall.StartupInfo{Desktop: utf16(`winsta0\default`)}
	startup.Cb = uint32(unsafe.Sizeof(startup))
	var process syscall.ProcessInformation
	const unicodeEnvironment = 0x400
	if err := syscall.CreateProcessAsUser(token, utf16(exe), line, nil, nil, false, unicodeEnvironment, environment, utf16(root), &startup, &process); err != nil { return err }
	syscall.CloseHandle(process.Thread)
	syscall.CloseHandle(process.Process)
	return nil
}

// updateUnderWay: nothing new should start from the files an update replaces.
func updateUnderWay(root string) bool {
	for _, path := range []string{nativeBrokerServerUpdateRequestPath(root), nativeBrokerServerUpdateRequestPath(root) + ".claimed", updateBrokerDispatchPath(root)} {
		if _, err := os.Lstat(path); err == nil { return true }
	}
	state := readWebUpdateStatus(root).State
	return state == "queued" || state == "installing"
}
