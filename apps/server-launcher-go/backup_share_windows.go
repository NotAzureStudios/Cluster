//go:build windows

package main

// Signing in to a NAS for the second copy of the backups. The service has no
// account there, and a sign-in only counts for the logon that made it, so the
// Server starts this as a child of itself. What it needs comes over stdin.
import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"syscall"
	"unsafe"
)

var (
	mpr                     = syscall.NewLazyDLL("mpr.dll")
	procWNetAddConnection2W = mpr.NewProc("WNetAddConnection2W")
	procWNetCancelConnection2W = mpr.NewProc("WNetCancelConnection2W")
)

type netResource struct {
	scope, kind, displayType, usage uint32
	localName, remoteName, comment, provider *uint16
}

func openShare(input io.Reader) error {
	var request struct{ Share, Username, Password string }
	if err := json.NewDecoder(io.LimitReader(input, 8192)).Decode(&request); err != nil { return errors.New("no network folder was given") }
	if !strings.HasPrefix(request.Share, `\\`) || strings.Count(request.Share, `\`) != 3 { return errors.New("that isn't a network folder") }
	connect := func() uintptr {
		resource := netResource{kind: 1, remoteName: syscall.StringToUTF16Ptr(request.Share)}
		code, _, _ := procWNetAddConnection2W.Call(uintptr(unsafe.Pointer(&resource)), uintptr(unsafe.Pointer(syscall.StringToUTF16Ptr(request.Password))), uintptr(unsafe.Pointer(syscall.StringToUTF16Ptr(request.Username))), 4) // CONNECT_TEMPORARY
		return code
	}
	code := connect()
	if code == 1219 { // signed in as someone else already
		procWNetCancelConnection2W.Call(uintptr(unsafe.Pointer(syscall.StringToUTF16Ptr(request.Share))), 0, 1)
		code = connect()
	}
	return shareProblem(request.Share, code)
}

func shareProblem(share string, code uintptr) error {
	host := strings.SplitN(strings.TrimPrefix(share, `\\`), `\`, 2)[0]
	switch code {
	case 0, 85: return nil
	case 5: return fmt.Errorf("that user isn't allowed to open %s", share)
	case 53, 51, 59, 64, 121, 1231, 1203: return fmt.Errorf("%s didn't answer", host)
	case 67: return fmt.Errorf("%s has no folder called %s", host, share[strings.LastIndex(share, `\`)+1:])
	case 86, 1326, 1327, 1329, 2202: return fmt.Errorf("%s didn't accept that user and password", host)
	case 1219: return fmt.Errorf("this server is already signed in to %s as someone else", host)
	}
	return fmt.Errorf("%s couldn't be opened: %w", share, syscall.Errno(code))
}

func openShareFromStdin() error { return openShare(os.Stdin) }
