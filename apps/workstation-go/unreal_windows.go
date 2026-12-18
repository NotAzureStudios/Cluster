//go:build windows

package main

import (
	"encoding/csv"
	"os/exec"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"
)

var (
	editorTitlesMu   sync.Mutex
	editorTitlesAt   time.Time
	editorTitlesSeen []string
)

// editorWindowTitles lists Unreal Editor window titles ("Archipelago - Unreal Editor"), cached briefly.
func editorWindowTitles() []string {
	editorTitlesMu.Lock()
	defer editorTitlesMu.Unlock()
	if time.Since(editorTitlesAt) < 2*time.Second {
		return editorTitlesSeen
	}
	var titles []string
	for _, image := range []string{"UnrealEditor.exe", "UE4Editor.exe"} {
		cmd := exec.Command("tasklist", "/v", "/fo", "csv", "/nh", "/fi", "imagename eq "+image)
		cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
		out, err := cmd.Output()
		if err != nil {
			continue
		}
		rows, _ := csv.NewReader(strings.NewReader(string(out))).ReadAll()
		for _, row := range rows {
			if len(row) >= 9 && strings.EqualFold(row[0], image) {
				titles = append(titles, row[len(row)-1])
			}
		}
	}
	editorTitlesAt, editorTitlesSeen = time.Now(), titles
	return titles
}

// editorHasProjectOpen: an editor titled with this project, or one still loading
// (its splash has no project in the title yet).
func editorHasProjectOpen(name, _ string) bool {
	for _, title := range editorWindowTitles() {
		if strings.Contains(strings.ToLower(title), strings.ToLower(name)) || !strings.Contains(title, " - ") {
			return true
		}
	}
	return false
}

var (
	advapi32         = syscall.NewLazyDLL("advapi32.dll")
	procRegEnumValue = advapi32.NewProc("RegEnumValueW")
)

// registeredEngines reads launcher installs (HKLM) and registered source builds (HKCU Builds).
func registeredEngines() map[string]string {
	engines := map[string]string{}
	if key, ok := openKey(syscall.HKEY_LOCAL_MACHINE, `SOFTWARE\EpicGames\Unreal Engine`); ok {
		for _, version := range subkeys(key) {
			if sub, ok := openKey(key, version); ok {
				if dir := stringValue(sub, "InstalledDirectory"); dir != "" {
					engines[version] = dir
				}
				syscall.RegCloseKey(sub)
			}
		}
		syscall.RegCloseKey(key)
	}
	if key, ok := openKey(syscall.HKEY_CURRENT_USER, `Software\Epic Games\Unreal Engine\Builds`); ok {
		for name, dir := range stringValues(key) {
			engines[name] = dir
		}
		syscall.RegCloseKey(key)
	}
	return engines
}

func openKey(parent syscall.Handle, path string) (syscall.Handle, bool) {
	var key syscall.Handle
	name, _ := syscall.UTF16PtrFromString(path)
	return key, syscall.RegOpenKeyEx(parent, name, 0, syscall.KEY_READ, &key) == nil
}

func subkeys(key syscall.Handle) []string {
	var names []string
	for i := uint32(0); ; i++ {
		buf := make([]uint16, 256)
		size := uint32(len(buf))
		if syscall.RegEnumKeyEx(key, i, &buf[0], &size, nil, nil, nil, nil) != nil {
			return names
		}
		names = append(names, syscall.UTF16ToString(buf[:size]))
	}
}

func stringValue(key syscall.Handle, name string) string {
	namePtr, _ := syscall.UTF16PtrFromString(name)
	var kind, size uint32
	if syscall.RegQueryValueEx(key, namePtr, nil, &kind, nil, &size) != nil || size == 0 {
		return ""
	}
	buf := make([]uint16, size/2+1)
	if syscall.RegQueryValueEx(key, namePtr, nil, &kind, (*byte)(unsafe.Pointer(&buf[0])), &size) != nil {
		return ""
	}
	return syscall.UTF16ToString(buf)
}

func stringValues(key syscall.Handle) map[string]string {
	values := map[string]string{}
	for i := uint32(0); ; i++ {
		name := make([]uint16, 256)
		nameSize := uint32(len(name))
		data := make([]uint16, 1024)
		dataSize := uint32(len(data) * 2)
		var kind uint32
		r, _, _ := procRegEnumValue.Call(uintptr(key), uintptr(i), uintptr(unsafe.Pointer(&name[0])), uintptr(unsafe.Pointer(&nameSize)), 0, uintptr(unsafe.Pointer(&kind)), uintptr(unsafe.Pointer(&data[0])), uintptr(unsafe.Pointer(&dataSize)))
		if r != 0 {
			return values
		}
		if kind == syscall.REG_SZ {
			values[syscall.UTF16ToString(name[:nameSize])] = syscall.UTF16ToString(data)
		}
	}
}
