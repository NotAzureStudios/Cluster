//go:build windows

package main

import (
	"errors"
	"runtime"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

// The updater is only useful while it runs, so three things keep it running:
// Windows starts it again whenever it ends with an error, it ends that way on
// purpose after replacing itself, and Cluster starts it when it's found stopped.

// Who may do what with the updater's service. Cluster itself (LocalService) and
// whoever is signed in can start it. Only administrators can stop or change it.
// Install-Cluster.ps1 applies the same list.
const updateBrokerServiceSDDL = "D:" +
	"(A;;CCLCSWRPWPDTLOCRRC;;;SY)" + // LocalSystem
	"(A;;CCDCLCSWRPWPDTLOCRSDRCWDWO;;;BA)" + // Administrators: full control
	"(A;;CCLCSWRPLOCRRC;;;LS)" + // LocalService: query, start
	"(A;;CCLCSWRPLOCRRC;;;IU)" + // Interactive users: query, start
	"(A;;CCLCSWLOCRRC;;;SU)" // Service logon users: query

var apiChangeServiceConfig2 = serviceDLL.NewProc("ChangeServiceConfig2W")

// errBrokerReplaced ends the service as failed, which is what makes Windows start it again.
var errBrokerReplaced = errors.New("the updater replaced itself and starts again")

func openUpdateBroker(access uintptr) (uintptr, error) {
	manager, _, callErr := apiOpenSCManager.Call(0, 0, scManagerConnect)
	if manager == 0 { return 0, serviceError("open SCM for the updater", callErr) }
	defer closeServiceHandle(manager)
	name := syscall.StringToUTF16Ptr(clusterUpdateBrokerServiceName)
	service, _, callErr := apiOpenService.Call(manager, uintptr(unsafe.Pointer(name)), access)
	runtime.KeepAlive(name)
	if service == 0 { return 0, serviceError("open the updater", callErr) }
	return service, nil
}

// keepUpdateBrokerRunning tells Windows to start the updater again after it
// fails, and lets Cluster start it. Needs administrator rights.
func keepUpdateBrokerRunning() error {
	const (
		failureActions     = 2
		failureActionsFlag = 4
		restart            = 1
	)
	service, err := openUpdateBroker(serviceChangeConfig | serviceStartAccess | writeDACAccess | readControlAccess)
	if err != nil { return err }
	defer closeServiceHandle(service)
	type action struct{ kind, delay uint32 }
	// The last one repeats.
	actions := []action{{restart, 3_000}, {restart, 15_000}, {restart, 60_000}}
	plan := struct {
		resetSeconds           uint32
		rebootMessage, command *uint16
		count                  uint32
		actions                *action
	}{resetSeconds: 3600, count: uint32(len(actions)), actions: &actions[0]}
	ok, _, callErr := apiChangeServiceConfig2.Call(service, failureActions, uintptr(unsafe.Pointer(&plan)))
	runtime.KeepAlive(actions)
	if ok == 0 { return serviceError("set the updater to restart", callErr) }
	alsoOnError := int32(1)
	if ok, _, callErr = apiChangeServiceConfig2.Call(service, failureActionsFlag, uintptr(unsafe.Pointer(&alsoOnError))); ok == 0 {
		return serviceError("set the updater to restart", callErr)
	}
	return setServiceSecurity(service, updateBrokerServiceSDDL)
}

// readyUpdateBroker is requireOwnedUpdateBroker, after starting the updater when
// it's set up for this Cluster and only stopped.
func readyUpdateBroker(root string) error {
	err := requireOwnedUpdateBroker(root)
	if err == nil { return nil }
	info, image, queryErr := queryBrokerService()
	if queryErr != nil || !info.Installed || !strings.EqualFold(strings.TrimSpace(image), updateBrokerCommand(root)) { return err }
	if info.State == serviceStopped {
		service, openErr := openUpdateBroker(serviceStartAccess)
		if openErr != nil { return openErr }
		ok, _, callErr := apiStartService.Call(service, 0, 0)
		closeServiceHandle(service)
		if ok == 0 && !errors.Is(callErr, syscall.Errno(1056)) { return serviceError("start the updater", callErr) }
	}
	for deadline := time.Now().Add(10 * time.Second); ; time.Sleep(250 * time.Millisecond) {
		if err = requireOwnedUpdateBroker(root); err == nil || time.Now().After(deadline) { return err }
	}
}

// updateBrokerInstalled reports whether the updater is set up for this Cluster, running or not.
func updateBrokerInstalled(root string) bool {
	info, image, err := queryBrokerService()
	return err == nil && info.Installed && strings.EqualFold(strings.TrimSpace(image), updateBrokerCommand(root))
}
