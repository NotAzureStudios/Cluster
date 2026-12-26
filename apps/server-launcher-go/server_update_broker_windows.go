//go:build windows

package main

// ClusterStudioUpdateBroker is a separately installed, privileged Windows
// service. Its image lives in an administrator-protected directory outside
// Server/. It consumes only one-shot signed-update intents, never commands,
// URLs, target paths, or executable names supplied by a web client.
import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"
)

const clusterUpdateBrokerServiceName = "ClusterStudioUpdateBroker"
const brokerPollInterval = 3 * time.Second

func updateBrokerExecutable(root string) string {
	return filepath.Join(updateBrokerDirectory(root), "ClusterUpdateBroker.exe")
}
func updateBrokerCommand(root string) string {
	return syscall.EscapeArg(updateBrokerExecutable(root)) +
		" --update-broker-service --root " + syscall.EscapeArg(root)
}
func updateBrokerDispatchPath(root string) string {
	return filepath.Join(updateBrokerDirectory(root), "cluster-update-dispatch.json")
}

type brokerDispatch struct {
	Schema int `json:"schema"`
	TransactionID string `json:"transactionId"`
	RequestSHA256 string `json:"requestSha256"`
}
func requireBrokerDispatch(root, id, claimPath string) error {
	var dispatch brokerDispatch
	path := updateBrokerDispatchPath(root)
	info, err := os.Lstat(path)
	if err != nil { return err }
	if !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 || info.Size()<1 || info.Size()>1024 {
		return errors.New("broker dispatch is not a bounded regular file")
	}
	data, err := os.ReadFile(path)
	if err != nil { return err }
	if err := json.Unmarshal(data, &dispatch); err != nil { return err }
	if dispatch.Schema != 1 || dispatch.TransactionID != id || len(dispatch.RequestSHA256)!=64 {
		return errors.New("broker dispatch identity mismatch")
	}
	claim, err := os.ReadFile(claimPath)
	if err != nil || len(claim)>4096 { return errors.New("broker claim could not be read safely") }
	digest := sha256.Sum256(claim)
	if !strings.EqualFold(hex.EncodeToString(digest[:]), dispatch.RequestSHA256) {
		return errors.New("broker dispatch does not match claimed authorization")
	}
	return nil
}

// Verify both the service's account-independent SCM state and its registered
// image path. No other Cluster root can borrow the privileged broker.
func queryBrokerService() (managedServiceInfo, string, error) {
	manager, _, callErr := apiOpenSCManager.Call(0, 0, scManagerConnect)
	if manager == 0 { return managedServiceInfo{}, "", serviceError("open broker SCM", callErr) }
	defer closeServiceHandle(manager)
	service, _, callErr := apiOpenService.Call(manager,
		uintptr(unsafe.Pointer(syscall.StringToUTF16Ptr(clusterUpdateBrokerServiceName))),
		serviceQueryStatus | 0x0001)
	if service == 0 {
		if errors.Is(callErr, syscall.Errno(1060)) { return managedServiceInfo{}, "", nil }
		return managedServiceInfo{}, "", serviceError("open update broker", callErr)
	}
	defer closeServiceHandle(service)
	var status windowsServiceStatusProcess
	var size uint32
	ok, _, callErr := apiQueryServiceStatusEx.Call(service, serviceStatusProcessInfo,
		uintptr(unsafe.Pointer(&status)), unsafe.Sizeof(status), uintptr(unsafe.Pointer(&size)))
	if ok == 0 { return managedServiceInfo{}, "", serviceError("query update broker", callErr) }
	// QueryServiceConfigW returns a self-contained buffer. The strings inside
	// it remain live until the image path has been copied into Go memory.
	// The SCM rejects buffers over 8 KB with RPC_X_BAD_STUB_DATA, so ask for
	// the exact size first.
	var required uint32
	queryConfig := serviceDLL.NewProc("QueryServiceConfigW")
	queryConfig.Call(service, 0, 0, uintptr(unsafe.Pointer(&required)))
	if required == 0 || required > 8*1024 { return managedServiceInfo{}, "", errors.New("broker SCM configuration has an unexpected size") }
	buffer := make([]byte, required)
	ok, _, callErr = queryConfig.Call(service, uintptr(unsafe.Pointer(&buffer[0])),
		uintptr(len(buffer)), uintptr(unsafe.Pointer(&required)))
	if ok == 0 { return managedServiceInfo{}, "", serviceError("read update broker image", callErr) }
	type serviceConfig struct {
		ServiceType, StartType, ErrorControl uint32
		BinaryPathName *uint16
		LoadOrderGroup *uint16
		TagID uint32
		Dependencies *uint16
		ServiceStartName *uint16
		DisplayName *uint16
	}
	config := (*serviceConfig)(unsafe.Pointer(&buffer[0]))
	if config.BinaryPathName == nil { return managedServiceInfo{}, "", errors.New("broker SCM image is missing") }
	readConfigString := func(ptr *uint16) (string,error) {
		if ptr == nil { return "",errors.New("broker SCM configuration is incomplete") }
		start := uintptr(unsafe.Pointer(&buffer[0]))
		address := uintptr(unsafe.Pointer(ptr))
		end := start+uintptr(len(buffer))
		if address < start || address >= end || (address-start)%2 != 0 {
			return "",errors.New("broker SCM configuration points outside returned buffer")
		}
		chars := unsafe.Slice(ptr, int((end-address)/2))
		return syscall.UTF16ToString(chars),nil
	}
	image, err := readConfigString(config.BinaryPathName)
	if err != nil { return managedServiceInfo{}, "",err }
	account, err := readConfigString(config.ServiceStartName)
	if err != nil { return managedServiceInfo{}, "",err }
	if !strings.EqualFold(account, "LocalSystem") && !strings.EqualFold(account, "NT AUTHORITY\\SYSTEM") {
		return managedServiceInfo{}, "", errors.New("broker SCM identity is not LocalSystem")
	}
	return managedServiceInfo{Installed:true, State:status.currentState, PID:status.processID}, image, nil
}
func requireOwnedUpdateBroker(root string) error {
	info, image, err := queryBrokerService()
	if err != nil { return err }
	if !info.Installed || info.State != serviceRunning {
		return errors.New("privileged Cluster Update Broker Windows Service is not running")
	}
	if !strings.EqualFold(strings.TrimSpace(image), updateBrokerCommand(root)) {
		return errors.New("Update Broker service image belongs to another installation")
	}
	if err := checkServiceProvisionPath(updateBrokerDirectory(root), true); err != nil { return err }
	if err := checkServiceProvisionPath(updateBrokerExecutable(root), false); err != nil { return err }
	return nil
}

// installUpdateBroker installs, repairs or refreshes the broker in one pass:
// leftovers from an interrupted setup, a registration that points at an old
// location and stale broker code are all fixed under the same admin approval.
func installUpdateBroker(root string) error {
	if err := validateManagedRepairRoot(root); err != nil { return err }
	if err := requireOwnedClusterUpdateService(root); err != nil { return err }
	elevated, err := windowsProcessElevated()
	if err != nil { return err }
	if !elevated { return errors.New("privileged Update Broker provisioning requires local Windows administrator approval") }
	// Existing installs get the panel's start/stop rights here too.
	if err := grantInteractiveServiceControl(); err != nil { return err }
	source, err := installedBrokerSource(root)
	if err != nil { return err }
	info, image, err := queryBrokerService()
	if err != nil { return err }
	manager, _, callErr := apiOpenSCManager.Call(0, 0, scManagerConnect|scManagerCreateService)
	if manager == 0 { return serviceError("open SCM for update broker", callErr) }
	defer closeServiceHandle(manager)
	name := syscall.StringToUTF16Ptr(clusterUpdateBrokerServiceName)
	var service uintptr
	if info.Installed {
		service, _, callErr = apiOpenService.Call(manager, uintptr(unsafe.Pointer(name)),
			serviceQueryStatus|serviceStartAccess|serviceStopAccess|serviceChangeConfig)
		if service == 0 { return serviceError("open update broker", callErr) }
		defer closeServiceHandle(service)
		if err := stopUpdateBroker(service); err != nil { return err }
	}
	if err := placeUpdateBrokerBinary(root, source); err != nil { return err }
	command := syscall.StringToUTF16Ptr(updateBrokerCommand(root))
	defer runtime.KeepAlive(command)
	if info.Installed {
		if !strings.EqualFold(strings.TrimSpace(image), updateBrokerCommand(root)) {
			ok, _, callErr := apiChangeServiceConfig.Call(service, serviceNoChange, serviceAutoStart, serviceNoChange,
				uintptr(unsafe.Pointer(command)), 0, 0, 0, 0, 0, 0)
			if ok == 0 { return serviceError("repoint update broker", callErr) }
		}
	} else {
		display := syscall.StringToUTF16Ptr("Cluster Studio Verified Update Broker")
		defer runtime.KeepAlive(display)
		// NULL account selects LocalSystem. This is a separately provisioned
		// service, never an elevation of the web-facing LocalService Host.
		service, _, callErr = apiCreateService.Call(manager,
			uintptr(unsafe.Pointer(name)), uintptr(unsafe.Pointer(display)),
			serviceQueryStatus | serviceStartAccess | serviceStopAccess | serviceDeleteAccess,
			serviceWin32OwnProcess, serviceAutoStart, serviceErrorNormal,
			uintptr(unsafe.Pointer(command)), 0, 0, 0, 0, 0)
		if service == 0 { return serviceError("register update broker", callErr) }
		defer closeServiceHandle(service)
	}
	runtime.KeepAlive(name)
	if ok, _, callErr := apiStartService.Call(service, 0, 0); ok == 0 && !errors.Is(callErr, syscall.Errno(1056)) {
		return serviceError("start update broker", callErr)
	}
	// Every elevated install passes through here, so clear old history too.
	if err := pruneUpdateHistory(root, ""); err != nil { fmt.Fprintln(os.Stderr, "Old update files were not all removed:", err) }
	return nil
}

// The broker runs a copy of the installed Server Manager, never of whatever
// executable happens to be asking.
func installedBrokerSource(root string) (string, error) {
	if self, err := os.Executable(); err == nil {
		for _, path := range nativeServerServicePaths(root) {
			if strings.EqualFold(self, path) { return self, nil }
		}
	}
	for _, path := range nativeServerServicePaths(root)[:2] {
		if fileExists(path) { return path, nil }
	}
	return "", errors.New("the installed Server Manager is missing from bin; run the Cluster installer again")
}

// setUpUpdateBroker installs or repairs the broker through one administrator
// prompt, then checks it from here: this process is the one that has to be able
// to use it, and the elevated step can't tell whether it can.
func setUpUpdateBroker(owner uintptr, root string) error {
	if err := runSelfElevatedAndWait(owner, "--root", root, "--update-broker-install"); err != nil { return err }
	for deadline := time.Now().Add(20 * time.Second); ; time.Sleep(500 * time.Millisecond) {
		// Windows reports a service as starting for a moment after it's told to start.
		err := requireOwnedUpdateBroker(root)
		if err == nil || time.Now().After(deadline) { return err }
	}
}

func stopUpdateBroker(service uintptr) error {
	var status windowsServiceStatus
	if ok, _, callErr := apiControlService.Call(service, serviceControlStop, uintptr(unsafe.Pointer(&status))); ok == 0 &&
		!errors.Is(callErr, syscall.Errno(1062)) {
		return serviceError("stop update broker", callErr)
	}
	for deadline := time.Now().Add(60 * time.Second); ; {
		info, _, err := queryBrokerService()
		if err != nil { return err }
		if info.State == serviceStopped { return nil }
		if time.Now().After(deadline) { return errors.New("the Update Broker did not stop; an update may be running") }
		time.Sleep(500 * time.Millisecond)
	}
}

// The complete permission list for the broker folder. LocalService and ordinary
// users may submit an authorized request, but must never replace the privileged
// code. Both can read the folder, and have to: the Server Manager and its
// updater window run without administrator rights and check the broker before
// asking it for anything. Nothing in here is secret.
const updateBrokerDirectorySDDL = "O:BAD:P" +
	"(A;OICI;FA;;;SY)" + // LocalSystem
	"(A;OICI;FA;;;BA)" + // Administrators
	"(A;OICI;0x1200a9;;;LS)" + // LocalService: read
	"(A;OICI;0x1200a9;;;BU)" // Signed-in users: read

var (
	apiSecurityDescriptorOwner = serviceDLL.NewProc("GetSecurityDescriptorOwner")
	apiSecurityDescriptorDACL  = serviceDLL.NewProc("GetSecurityDescriptorDacl")
	apiTreeResetSecurity       = serviceDLL.NewProc("TreeResetNamedSecurityInfoW")
)

// secureUpdateBrokerDirectory replaces every permission on the folder and what's
// in it. Adding to the list isn't enough: whoever created the folder, or anyone
// its parent let in, can be left on it as a permission of the folder's own,
// which turning inheritance off doesn't remove.
func secureUpdateBrokerDirectory(dir string) error {
	const (
		fileObject               = 1
		ownerSecurityInformation = 0x00000001
		protectedDACL            = 0x80000000
		progressNever            = 1
	)
	sddl := syscall.StringToUTF16Ptr(updateBrokerDirectorySDDL)
	var descriptor, owner, dacl uintptr
	var present, defaulted int32
	ok, _, callErr := apiConvertSDDL.Call(uintptr(unsafe.Pointer(sddl)), sddlRevision1, uintptr(unsafe.Pointer(&descriptor)), 0)
	runtime.KeepAlive(sddl)
	if ok == 0 { return serviceError("build broker folder permissions", callErr) }
	defer kernelLocalFree.Call(descriptor)
	if ok, _, callErr = apiSecurityDescriptorOwner.Call(descriptor, uintptr(unsafe.Pointer(&owner)), uintptr(unsafe.Pointer(&defaulted))); ok == 0 {
		return serviceError("read broker folder owner", callErr)
	}
	if ok, _, callErr = apiSecurityDescriptorDACL.Call(descriptor, uintptr(unsafe.Pointer(&present)), uintptr(unsafe.Pointer(&dacl)), uintptr(unsafe.Pointer(&defaulted))); ok == 0 || present == 0 || dacl == 0 {
		return serviceError("read broker folder permissions", callErr)
	}
	path, err := syscall.UTF16PtrFromString(dir)
	if err != nil { return err }
	code, _, _ := apiTreeResetSecurity.Call(uintptr(unsafe.Pointer(path)), fileObject,
		ownerSecurityInformation|daclSecurityInformation|protectedDACL, owner, 0, dacl, 0, 0, 0, progressNever, 0)
	runtime.KeepAlive(path)
	if code != 0 { return fmt.Errorf("cannot secure broker directory %s: %w", dir, syscall.Errno(code)) }
	return nil
}

// placeUpdateBrokerBinary secures the broker directory (creating it or
// reusing one left by an interrupted setup) and swaps in verified code.
func placeUpdateBrokerBinary(root, source string) error {
	dir := updateBrokerDirectory(root)
	if err := os.Mkdir(dir, 0700); err != nil && !os.IsExist(err) { return err }
	if err := checkServiceProvisionPath(dir, true); err != nil { return err }
	if err := secureUpdateBrokerDirectory(dir); err != nil { return err }
	current := updateBrokerExecutable(root)
	next := strings.TrimSuffix(current, ".exe") + ".next.exe"
	_ = os.Remove(next)
	if err := copyBrokerWorkerExecutable(source, next); err != nil { return err }
	_ = os.Remove(current + ".old")
	if fileExists(current) {
		if err := os.Rename(current, current+".old"); err != nil { _ = os.Remove(next); return err }
	}
	if err := os.Rename(next, current); err != nil {
		_ = os.Rename(current+".old", current)
		return err
	}
	return nil
}

func removeUpdateBroker(root string) error {
	elevated, err := windowsProcessElevated()
	if err != nil { return err }
	if !elevated { return errors.New("removing the Update Broker requires local administrator approval") }
	info, image, err := queryBrokerService()
	if err != nil { return err }
	if !info.Installed { return nil }
	if !strings.EqualFold(strings.TrimSpace(image), updateBrokerCommand(root)) {
		return errors.New("refusing to remove another installation's update broker")
	}
	if info.State != serviceStopped { return errors.New("stop the Update Broker Service locally before removing it") }
	manager, _, err := apiOpenSCManager.Call(0, 0, scManagerConnect)
	if manager == 0 { return serviceError("open SCM to remove broker", err) }
	defer closeServiceHandle(manager)
	service, _, err := apiOpenService.Call(manager,
		uintptr(unsafe.Pointer(syscall.StringToUTF16Ptr(clusterUpdateBrokerServiceName))),
		serviceDeleteAccess)
	if service == 0 { return serviceError("open broker removal", err) }
	defer closeServiceHandle(service)
	ok, _, err := apiDeleteService.Call(service)
	if ok == 0 { return serviceError("remove update broker", err) }
	// Leave executable and durable update evidence for explicit local review.
	return nil
}

var brokerServiceState struct {
	sync.Mutex
	status windowsServiceStatus
	handle uintptr
	root string
	stop chan struct{}
	once sync.Once
}
func reportBrokerServiceState(state uint32) {
	brokerServiceState.Lock()
	brokerServiceState.status.currentState = state
	if state == serviceRunning { brokerServiceState.status.controlsAccepted = serviceAcceptStop|serviceAcceptShutdown
	} else { brokerServiceState.status.controlsAccepted = 0 }
	if state == serviceStartPending || state == serviceStopPending {
		brokerServiceState.status.waitHint = 30000
		brokerServiceState.status.checkpoint++
	} else { brokerServiceState.status.waitHint = 0; brokerServiceState.status.checkpoint = 0 }
	status, handle := brokerServiceState.status, brokerServiceState.handle
	brokerServiceState.Unlock()
	if handle != 0 { apiSetServiceStatus.Call(handle, uintptr(unsafe.Pointer(&status))) }
}
var brokerControlCallback = syscall.NewCallback(func(control, eventType uint32, eventData, data uintptr) uintptr {
	if control == serviceControlStop || control == serviceControlShutdown {
		reportBrokerServiceState(serviceStopPending)
		brokerServiceState.Lock()
		brokerServiceState.once.Do(func(){ close(brokerServiceState.stop) })
		brokerServiceState.Unlock()
	}
	return 0
})
var brokerMainCallback = syscall.NewCallback(func(argc, argv uintptr) uintptr {
	name := syscall.StringToUTF16Ptr(clusterUpdateBrokerServiceName)
	handle, _, _ := apiRegisterServiceCtrlHandler.Call(uintptr(unsafe.Pointer(name)), brokerControlCallback, 0)
	runtime.KeepAlive(name)
	if handle == 0 { return 0 }
	brokerServiceState.Lock()
	brokerServiceState.handle = handle
	brokerServiceState.status = windowsServiceStatus{serviceType:serviceWin32OwnProcess, currentState:serviceStartPending, waitHint:30000, checkpoint:1}
	root, stop := brokerServiceState.root, brokerServiceState.stop
	brokerServiceState.Unlock()
	reportBrokerServiceState(serviceRunning)
	heartbeatDone := make(chan struct{})
	finished := make(chan struct{})
	go func(){
		defer close(finished)
		ticker := time.NewTicker(10*time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-heartbeatDone: return
			case <-ticker.C:
				brokerServiceState.Lock()
				st := brokerServiceState.status.currentState
				brokerServiceState.Unlock()
				if st==serviceStopPending { reportBrokerServiceState(st) }
			}
		}
	}()
	err := runBrokerQueue(root, stop)
	close(heartbeatDone)
	<-finished
	if err != nil {
		brokerServiceState.Lock()
		brokerServiceState.status.win32ExitCode = 1
		brokerServiceState.Unlock()
	}
	reportBrokerServiceState(serviceStopped)
	return 0
})
func runUpdateBrokerService(root string) error {
	if err := validateManagedRepairRoot(root); err != nil { return err }
	exe, err := os.Executable()
	if err != nil { return err }
	if !strings.EqualFold(exe, updateBrokerExecutable(root)) {
		return errors.New("privileged update broker can run only from its protected, provisioned executable")
	}
	brokerServiceState.Lock()
	brokerServiceState.root, brokerServiceState.stop = root, make(chan struct{})
	brokerServiceState.Unlock()
	name := syscall.StringToUTF16Ptr(clusterUpdateBrokerServiceName)
	table := []windowsServiceTableEntry{{name:name, callback:brokerMainCallback},{}}
	ok, _, err := apiStartServiceCtrlDispatcher.Call(uintptr(unsafe.Pointer(&table[0])))
	runtime.KeepAlive(table)
	runtime.KeepAlive(name)
	if ok == 0 { return serviceError("start update broker dispatcher", err) }
	return nil
}

// A failed dispatch is never silently replayed. Recovery must inspect the
// existing claim, write hold and durable journal. The broker does not issue
// requests, remove stale claims, or authorize a different release.
func runBrokerQueue(root string, stop <-chan struct{}) error {
	ticker := time.NewTicker(brokerPollInterval)
	defer ticker.Stop()
	_ = os.Remove(updateBrokerExecutable(root) + ".old")
	// Earlier releases kept the Server Manager from reading this folder, so it
	// could never start an update. Put that right without anyone being asked.
	if err := secureUpdateBrokerDirectory(updateBrokerDirectory(root)); err != nil {
		fmt.Fprintln(os.Stderr, "Update Broker folder permissions:", err)
	}
	var tray trayKeeper
	var health pcHealthKeeper
	for {
		if refreshed, err := swapInRefreshedBroker(root); err != nil {
			fmt.Fprintln(os.Stderr, "Update Broker refresh failed:", err)
		} else if refreshed {
			return nil
		}
		// A rejected request is set aside, never replayed; the broker keeps
		// serving later requests instead of stopping for good.
		if err := consumeBrokerIntent(root); err != nil {
			if _, statErr := os.Lstat(nativeBrokerServerUpdateRequestPath(root)); statErr == nil {
				_ = os.Rename(nativeBrokerServerUpdateRequestPath(root), nativeBrokerServerUpdateRequestPath(root)+".rejected-"+time.Now().UTC().Format("20060102T150405"))
			}
			current := readWebUpdateStatus(root)
			if current.State != "recovered" && current.State != "blocked" {
				_ = publishWebUpdateStatus(root, webServerUpdateStatus{OK:false, State:"failed", Step:"Starting",
					Message:"The update could not start: " + err.Error()})
			}
		}
		tray.check(root)
		health.check(root)
		select {
		case <-stop: return nil
		case <-ticker.C:
		}
	}
}
func consumeBrokerIntent(root string) error {
	path := nativeBrokerServerUpdateRequestPath(root)
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) { return nil }
	if err != nil { return err }
	if !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink!=0 || info.Size()<1 || info.Size()>4096 {
		return errors.New("update broker refused an unsafe request file")
	}
	if _, err := os.Lstat(updateBrokerDispatchPath(root)); err == nil {
		return errors.New("prior broker dispatch requires local recovery; automatic replay prohibited")
	} else if !errors.Is(err, os.ErrNotExist) { return err }
	raw, err := os.ReadFile(path)
	if err != nil { return err }
	request, err := parseNativeBrokerRequest(raw, time.Now().UTC())
	if err != nil { return err }
	if err := requireOwnedClusterUpdateService(root); err != nil { return err }
	candidate, err := inspectStagedServerUpdate(root, "main")
	if err != nil { return err }
	if candidate.Release != request.Release || candidate.Sequence != request.Sequence ||
		!strings.EqualFold(candidate.SHA256, request.InstallerSHA256) ||
		candidate.Sequence <= installedServerReleaseSequence(root) {
		return errors.New("broker authorization and signed release do not match")
	}
	if err := ensureNativeServerUpdateDiskSpace(root, candidate.Size); err != nil { return err }
	// The worker will re-open, atomically claim and independently verify the
	// same authorization after launch. A protected SYSTEM-owned dispatch
	// marker prevents a LocalService process from forging worker approval.
	// if the broker dies between the two operations.
	digest := sha256.Sum256(raw)
	dispatch := brokerDispatch{Schema:1,TransactionID:request.TransactionID,RequestSHA256:hex.EncodeToString(digest[:])}
	data, err := json.Marshal(dispatch)
	if err != nil { return err }
	record, err := os.OpenFile(updateBrokerDispatchPath(root), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil { return err }
	if _, err = record.Write(data); err == nil { err = record.Sync() }
	closeErr := record.Close()
	if err != nil { return err }
	if closeErr != nil { return closeErr }
	// The privileged worker comes from the protected broker binary, not a
	// LocalService-writable Server data directory or staged artifact.
	worker := filepath.Join(updateBrokerDirectory(root), "Cluster-Update-Worker-"+request.TransactionID+".exe")
	if err := copyBrokerWorkerExecutable(updateBrokerExecutable(root), worker); err != nil { return err }
	_ = publishWebUpdateStatus(root,webServerUpdateStatus{
		OK:true,State:"installing",Release:candidate.Release,Sequence:candidate.Sequence,
		SHA256:candidate.SHA256,Message:"Update Broker accepted a one-shot signed installation. Cluster will restart."})
	command := exec.Command(worker, "--native-update-apply", "--broker-authorized",
		"--root", root, "--update-channel", "main")
	command.Dir = filepath.Dir(filepath.Dir(root))
	command.Stdout, command.Stderr = io.Discard, io.Discard
	err = command.Run()
	var exit *exec.ExitError
	if errors.As(err, &exit) && exit.ExitCode() == 3 {
		// Failed and rolled back: the worker published why. Clear one-shot
		// admission so a retry or a newer release can proceed.
		_ = os.Remove(nativeBrokerServerUpdateRequestPath(root)+".claimed")
		_ = os.Remove(updateBrokerDispatchPath(root))
		_ = os.Remove(worker)
		return nil
	}
	if err != nil {
		if current := readWebUpdateStatus(root); current.State != "blocked" {
			_ = publishWebUpdateStatus(root,webServerUpdateStatus{
				OK:false,State:"blocked",Release:candidate.Release,Sequence:candidate.Sequence,
				Message:"The update stopped and could not confirm a safe state. Cluster kept its backup and will not install again until this is reviewed."})
		}
		return err
	}
	// A successful worker committed the release and re-opened access only after
	// readiness. Remove one-shot admission artifacts to allow future newer
	// signed updates. The independent durable journal remains untouched.
	if installedServerReleaseSequence(root) != candidate.Sequence {
		return errors.New("broker worker exited successfully but installed release differs")
	}
	// The worker already removes its own claim after committing; either may
	// be gone by now, and that is the finished state, not a failure.
	for _, path := range []string{nativeBrokerServerUpdateRequestPath(root) + ".claimed", updateBrokerDispatchPath(root)} {
		if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) { return err }
	}
	_ = os.Remove(worker)
	return nil
}
func copyBrokerWorkerExecutable(sourcePath, dest string) error {
	source, err := os.Open(sourcePath)
	if err != nil { return err }
	defer source.Close()
	info, err := source.Stat()
	if err != nil { return err }
	if !info.Mode().IsRegular() || info.Size()<128*1024 || info.Size()>200*1024*1024 {
		return errors.New("protected broker source binary invalid")
	}
	out, err := os.OpenFile(dest, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil { return err }
	ok := false
	defer func(){ if !ok { _ = os.Remove(dest) } }()
	digest := sha256.New()
	n, err := io.Copy(io.MultiWriter(out, digest), io.LimitReader(source, info.Size()+1))
	if err==nil { err=out.Sync() }
	closeErr:=out.Close()
	if err!=nil { return err }
	if closeErr!=nil { return closeErr }
	if n!=info.Size(){return errors.New("broker worker copy truncated")}
	verify,err:=os.Open(dest)
	if err!=nil {return err}
	final:=sha256.New()
	actual,err:=io.Copy(final,io.LimitReader(verify,info.Size()+1))
	closeErr=verify.Close()
	if err!=nil{return err}
	if closeErr!=nil{return closeErr}
	if actual!=n || !strings.EqualFold(hex.EncodeToString(digest.Sum(nil)),hex.EncodeToString(final.Sum(nil))) {
		return errors.New("broker worker independent copy digest mismatch")
	}
	ok=true
	return nil
}

// swapInRefreshedBroker replaces this broker with the updater carried by the
// last installed release (staged as .next by the SYSTEM worker), then restarts
// the service so the new code runs. Windows allows renaming a running image.
func swapInRefreshedBroker(root string) (bool, error) {
	current := updateBrokerExecutable(root)
	next := filepath.Join(updateBrokerDirectory(root), "ClusterUpdateBroker.next.exe")
	info, err := os.Lstat(next)
	if errors.Is(err, os.ErrNotExist) { return false, nil }
	if err != nil { return false, err }
	if !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 { return false, errors.New("refreshed broker is not a regular file") }
	old := current + ".old"
	_ = os.Remove(old)
	if err := os.Rename(current, old); err != nil { return false, err }
	if err := os.Rename(next, current); err != nil {
		_ = os.Rename(old, current)
		return false, err
	}
	restart := exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
		"Start-Sleep -Seconds 5; Start-Service -Name "+clusterUpdateBrokerServiceName)
	restart.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x00000008 | 0x00000200}
	if err := restart.Start(); err != nil { return false, err }
	_ = restart.Process.Release()
	return true, nil
}

// updateBrokerStale reports whether the broker runs older updater code than
// the installed Server Manager.
func updateBrokerStale(root string) bool {
	a, errA := serverFileSHA256(installedManager(root))
	b, errB := serverFileSHA256(updateBrokerExecutable(root))
	if errA != nil || errB != nil || strings.EqualFold(a, b) { return false }
	// Right after an update the matching one is there, waiting to be swapped in.
	next, err := serverFileSHA256(filepath.Join(updateBrokerDirectory(root), "ClusterUpdateBroker.next.exe"))
	return err != nil || !strings.EqualFold(a, next)
}


