//go:build windows

package main

import (
	"errors"
	"fmt"
	"runtime"
	"syscall"
	"time"
	"unsafe"
)

// Windows lets only administrators start or stop a service by default, so a
// panel opened by a normal user could not control Cluster. Setting up the
// service (or its updater) grants signed-in users start, stop and status on
// the Cluster service only. Its configuration stays administrator-only.
const clusterServiceSDDL = "D:" +
	"(A;;CCLCSWRPWPDTLOCRRC;;;SY)" + // LocalSystem
	"(A;;CCDCLCSWRPWPDTLOCRSDRCWDWO;;;BA)" + // Administrators: full control
	"(A;;CCLCSWRPWPDTLOCRRC;;;IU)" + // Interactive users: query, start, stop
	"(A;;CCLCSWLOCRRC;;;SU)" // Service logon users: query

var (
	apiConvertSDDL        = serviceDLL.NewProc("ConvertStringSecurityDescriptorToSecurityDescriptorW")
	apiSetServiceSecurity = serviceDLL.NewProc("SetServiceObjectSecurity")
	kernelLocalFree       = syscall.NewLazyDLL("kernel32.dll").NewProc("LocalFree")
)

const (
	writeDACAccess          = 0x00040000
	readControlAccess       = 0x00020000
	daclSecurityInformation = 0x00000004
	sddlRevision1           = 1
)

func grantInteractiveServiceControl() error {
	manager, _, callErr := apiOpenSCManager.Call(0, 0, scManagerConnect)
	if manager == 0 {
		return serviceError("open SCM for permissions", callErr)
	}
	defer closeServiceHandle(manager)
	name := syscall.StringToUTF16Ptr(clusterServiceName)
	service, _, callErr := apiOpenService.Call(manager, uintptr(unsafe.Pointer(name)), writeDACAccess|readControlAccess)
	runtime.KeepAlive(name)
	if service == 0 {
		return serviceError("open service for permissions", callErr)
	}
	defer closeServiceHandle(service)
	return setServiceSecurity(service, clusterServiceSDDL)
}

func setServiceSecurity(service uintptr, list string) error {
	sddl := syscall.StringToUTF16Ptr(list)
	var descriptor uintptr
	ok, _, callErr := apiConvertSDDL.Call(uintptr(unsafe.Pointer(sddl)), sddlRevision1, uintptr(unsafe.Pointer(&descriptor)), 0)
	runtime.KeepAlive(sddl)
	if ok == 0 {
		return serviceError("build service permissions", callErr)
	}
	defer kernelLocalFree.Call(descriptor)
	if ok, _, callErr = apiSetServiceSecurity.Call(service, daclSecurityInformation, descriptor); ok == 0 {
		return serviceError("set service permissions", callErr)
	}
	return nil
}

func isAccessDenied(err error) bool { return errors.Is(err, syscall.Errno(5)) }

// runServiceControl is the elevated fallback for a panel that can't control
// the service yet: do the action, and grant control so it won't ask again.
func runServiceControl(action string) error {
	relaunched, err := ensureWindowsAdministrator()
	if err != nil {
		return err
	}
	if relaunched {
		return nil
	}
	if err := grantInteractiveServiceControl(); err != nil {
		return err
	}
	switch action {
	case "start":
		return startClusterService()
	case "stop":
		if err := stopClusterService(); err != nil {
			return err
		}
		return waitClusterService(serviceStopped, managedHostStopGrace+15*time.Second)
	case "restart":
		if info, err := queryClusterService(); err == nil && info.State != serviceStopped {
			if err := stopClusterService(); err != nil {
				return err
			}
			if err := waitClusterService(serviceStopped, managedHostStopGrace+15*time.Second); err != nil {
				return err
			}
		}
		return startClusterService()
	case "grant":
		return nil
	}
	return fmt.Errorf("unknown service action %q", action)
}
