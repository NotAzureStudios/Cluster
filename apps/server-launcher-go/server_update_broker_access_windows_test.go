//go:build windows

package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"testing"
	"unsafe"
)

// asOrdinaryUser runs check the way the Server Manager runs: as the signed-in
// person, without administrator rights. It takes the rights away from this
// thread only, with the same kind of filtered token Windows gives an
// administrator's everyday programs.
func asOrdinaryUser(t *testing.T, check func()) {
	t.Helper()
	const (
		tokenRights           = 0x0001 | 0x0002 | 0x0004 | 0x0008 // assign, duplicate, impersonate, query
		disableMaxPrivilege   = 0x1
		luaToken              = 0x4
		securityImpersonation = 2
		tokenImpersonation    = 2
	)
	var process syscall.Token
	self, err := syscall.GetCurrentProcess()
	if err != nil { t.Fatal(err) }
	if err := syscall.OpenProcessToken(self, tokenRights, &process); err != nil { t.Fatal(err) }
	defer process.Close()
	administrators, err := syscall.StringToSid("S-1-5-32-544")
	if err != nil { t.Fatal(err) }
	disable := syscall.SIDAndAttributes{Sid: administrators}
	var filtered, thread syscall.Token
	if ok, _, callErr := advapi32.NewProc("CreateRestrictedToken").Call(uintptr(process), disableMaxPrivilege|luaToken,
		1, uintptr(unsafe.Pointer(&disable)), 0, 0, 0, 0, uintptr(unsafe.Pointer(&filtered))); ok == 0 {
		t.Fatalf("CreateRestrictedToken: %v", callErr)
	}
	defer filtered.Close()
	if ok, _, callErr := advapi32.NewProc("DuplicateTokenEx").Call(uintptr(filtered), 0x0004|0x0008, 0,
		securityImpersonation, tokenImpersonation, uintptr(unsafe.Pointer(&thread))); ok == 0 {
		t.Fatalf("DuplicateTokenEx: %v", callErr)
	}
	defer thread.Close()
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	if ok, _, callErr := advapi32.NewProc("SetThreadToken").Call(0, uintptr(thread)); ok == 0 {
		t.Fatalf("SetThreadToken: %v", callErr)
	}
	defer advapi32.NewProc("RevertToSelf").Call()
	if isAdministrator(t, administrators) { t.Fatal("the check still runs as an administrator") }
	check()
}

// isAdministrator reports what the calling thread is allowed to act as.
func isAdministrator(t *testing.T, administrators *syscall.SID) bool {
	t.Helper()
	var member int32
	if ok, _, err := advapi32.NewProc("CheckTokenMembership").Call(0, uintptr(unsafe.Pointer(administrators)), uintptr(unsafe.Pointer(&member))); ok == 0 {
		t.Fatalf("CheckTokenMembership: %v", err)
	}
	return member != 0
}

// accessReport is what a failure needs to be understood from a build log.
func accessReport(paths ...string) string {
	var report strings.Builder
	for _, path := range paths {
		out, err := exec.Command("icacls.exe", path).CombinedOutput()
		fmt.Fprintf(&report, "\n%s (%v)", out, err)
	}
	out, _ := exec.Command("whoami.exe", "/user", "/groups", "/fo", "csv").CombinedOutput()
	fmt.Fprintf(&report, "\n%s", out)
	return report.String()
}

func TestServerManagerCanCheckTheUpdateBrokerButNeverChangeIt(t *testing.T) {
	root := filepath.Join(t.TempDir(), "Cluster", "Server")
	dir := updateBrokerDirectory(root)
	if err := os.MkdirAll(dir, 0700); err != nil { t.Fatal(err) }
	broker := updateBrokerExecutable(root)

	// The permissions releases up to 2.8.0 set, and what they did to the Manager.
	if out, err := exec.Command("icacls.exe", dir, "/inheritance:r", "/grant:r",
		"*S-1-5-18:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F", "*S-1-5-19:(OI)(CI)RX").CombinedOutput(); err != nil {
		t.Fatalf("%v: %s", err, out)
	}
	if err := os.WriteFile(broker, []byte("broker"), 0600); err != nil { t.Fatal(err) }
	var refusal, readRefusal, listRefusal error
	asOrdinaryUser(t, func() {
		refusal = checkServiceProvisionPath(broker, false)
		_, readRefusal = os.ReadFile(broker)
		_, listRefusal = os.ReadDir(dir)
	})
	if !isAccessDenied(refusal) {
		t.Errorf("the old permissions should reproduce the refusal, got: %v (read: %v, list: %v)%s", refusal, readRefusal, listRefusal, accessReport(dir, broker))
	}

	// The broker repairs an existing folder, including what's already in it.
	if err := secureUpdateBrokerDirectory(dir); err != nil { t.Fatal(err) }
	asOrdinaryUser(t, func() {
		if err := checkServiceProvisionPath(dir, true); err != nil { t.Fatal(err) }
		if err := checkServiceProvisionPath(broker, false); err != nil { t.Fatal(err) }
		if _, err := serverFileSHA256(broker); err != nil { t.Fatalf("can't compare the broker's version: %v", err) }
		if _, err := os.Lstat(updateBrokerDispatchPath(root)); !os.IsNotExist(err) { t.Fatalf("a missing dispatch must read as missing: %v", err) }

		if err := os.WriteFile(broker, []byte("replaced"), 0600); !isAccessDenied(err) { t.Fatalf("broker code could be overwritten: %v", err) }
		if err := os.Rename(broker, broker+".moved"); !isAccessDenied(err) { t.Fatalf("broker code could be moved: %v", err) }
		if err := os.Remove(broker); !isAccessDenied(err) { t.Fatalf("broker code could be deleted: %v", err) }
		if err := os.WriteFile(updateBrokerDispatchPath(root), []byte("{}"), 0600); !isAccessDenied(err) { t.Fatalf("a dispatch could be forged: %v", err) }
		if err := os.WriteFile(filepath.Join(dir, "ClusterUpdateBroker.next.exe"), []byte("next"), 0600); !isAccessDenied(err) { t.Fatalf("a replacement broker could be planted: %v", err) }
	})
	if data, err := os.ReadFile(broker); err != nil || string(data) != "broker" { t.Fatalf("broker changed: %q %v", data, err) }
}
