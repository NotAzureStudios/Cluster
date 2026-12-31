//go:build windows

package main

import (
	nativealerts "cluster.local/native-alerts"
	processjob "cluster.local/native-process-job"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"
)

// The native Windows Service owns the server process. The interactive window
// is a client of SCM and must never be the lifetime owner of this service.
const clusterServiceName = "ClusterStudioServer"
const (
	scManagerConnect         = 0x0001
	scManagerCreateService   = 0x0002
	serviceChangeConfig      = 0x0002
	serviceNoChange          = 0xffffffff
	serviceQueryStatus       = 0x0004
	serviceStartAccess       = 0x0010
	serviceStopAccess        = 0x0020
	serviceDeleteAccess      = 0x00010000
	serviceWin32OwnProcess   = 0x0010
	serviceAutoStart         = 2
	serviceErrorNormal       = 1
	serviceStopped           = 1
	serviceStartPending      = 2
	serviceStopPending       = 3
	serviceRunning           = 4
	serviceControlStop       = 1
	serviceControlShutdown   = 5
	serviceAcceptStop        = 1
	serviceAcceptShutdown    = 4
	serviceStatusProcessInfo = 0
)

var serviceDLL = syscall.NewLazyDLL("advapi32.dll")
var (
	apiStartServiceCtrlDispatcher = serviceDLL.NewProc("StartServiceCtrlDispatcherW")
	apiRegisterServiceCtrlHandler = serviceDLL.NewProc("RegisterServiceCtrlHandlerExW")
	apiSetServiceStatus           = serviceDLL.NewProc("SetServiceStatus")
	apiOpenSCManager              = serviceDLL.NewProc("OpenSCManagerW")
	apiOpenService                = serviceDLL.NewProc("OpenServiceW")
	apiCreateService              = serviceDLL.NewProc("CreateServiceW")
	apiStartService               = serviceDLL.NewProc("StartServiceW")
	apiControlService             = serviceDLL.NewProc("ControlService")
	apiChangeServiceConfig        = serviceDLL.NewProc("ChangeServiceConfigW")
	apiQueryServiceStatusEx       = serviceDLL.NewProc("QueryServiceStatusEx")
	apiDeleteService              = serviceDLL.NewProc("DeleteService")
	apiCloseServiceHandle         = serviceDLL.NewProc("CloseServiceHandle")
)

type windowsServiceTableEntry struct {
	name     *uint16
	callback uintptr
}
type windowsServiceStatus struct {
	serviceType, currentState, controlsAccepted, win32ExitCode, serviceSpecificExitCode, checkpoint, waitHint uint32
}
type windowsServiceStatusProcess struct {
	windowsServiceStatus
	processID, serviceFlags uint32
}
type managedServiceInfo struct {
	Installed bool
	State     uint32
	PID       uint32
}

var serviceContext struct {
	sync.Mutex
	cancel context.CancelFunc
	handle uintptr
	status windowsServiceStatus
	root   string
}

func serviceError(action string, err error) error {
	if err == syscall.Errno(0) {
		err = syscall.EINVAL
	}
	return fmt.Errorf("%s Cluster service: %w", action, err)
}
func closeServiceHandle(handle uintptr) {
	if handle != 0 {
		apiCloseServiceHandle.Call(handle)
	}
}
func openClusterService(access uint32) (uintptr, uintptr, error) {
	manager, _, err := apiOpenSCManager.Call(0, 0, scManagerConnect)
	if manager == 0 {
		return 0, 0, serviceError("open SCM", err)
	}
	service, _, openErr := apiOpenService.Call(manager, uintptr(unsafe.Pointer(syscall.StringToUTF16Ptr(clusterServiceName))), uintptr(access))
	if service == 0 {
		closeServiceHandle(manager)
		return 0, 0, serviceError("open", openErr)
	}
	return manager, service, nil
}
func queryClusterService() (managedServiceInfo, error) {
	manager, service, err := openClusterService(serviceQueryStatus)
	if err != nil {
		if errors.Is(err, syscall.Errno(1060)) {
			return managedServiceInfo{}, nil
		} // ERROR_SERVICE_DOES_NOT_EXIST
		return managedServiceInfo{}, err
	}
	defer closeServiceHandle(manager)
	defer closeServiceHandle(service)
	var status windowsServiceStatusProcess
	var size uint32
	ok, _, callErr := apiQueryServiceStatusEx.Call(service, serviceStatusProcessInfo, uintptr(unsafe.Pointer(&status)), unsafe.Sizeof(status), uintptr(unsafe.Pointer(&size)))
	if ok == 0 {
		return managedServiceInfo{}, serviceError("query", callErr)
	}
	return managedServiceInfo{Installed: true, State: status.currentState, PID: status.processID}, nil
}
func startClusterService() error {
	manager, service, err := openClusterService(serviceStartAccess)
	if err != nil {
		return err
	}
	defer closeServiceHandle(manager)
	defer closeServiceHandle(service)
	ok, _, callErr := apiStartService.Call(service, 0, 0)
	if ok == 0 && !errors.Is(callErr, syscall.Errno(1056)) {
		return serviceError("start", callErr)
	} // already running
	return nil
}
func stopClusterService() error {
	manager, service, err := openClusterService(serviceStopAccess | serviceQueryStatus)
	if err != nil {
		return err
	}
	defer closeServiceHandle(manager)
	defer closeServiceHandle(service)
	var status windowsServiceStatus
	ok, _, callErr := apiControlService.Call(service, serviceControlStop, uintptr(unsafe.Pointer(&status)))
	if ok == 0 && !errors.Is(callErr, syscall.Errno(1062)) {
		return serviceError("stop", callErr)
	} // already stopped
	return nil
}
func waitClusterService(target uint32, timeout time.Duration) error {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		current, err := queryClusterService()
		if err != nil {
			return err
		}
		if !current.Installed {
			return fmt.Errorf("Cluster service was removed")
		}
		if current.State == target {
			return nil
		}
		// Refuse to loop on terminal states that cannot reach the target.
		if target == serviceRunning && current.State == serviceStopped {
			return fmt.Errorf("Cluster service stopped during startup; inspect native logs")
		}
		time.Sleep(300 * time.Millisecond)
	}
	return fmt.Errorf("Cluster service did not reach state %d within %s", target, timeout)
}
func installClusterService(root string) error {
	// The service never runs as LocalSystem. Provision access for LocalService
	// explicitly on a dedicated data/runtime directory before installation.
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	exe, err = filepath.Abs(exe)
	if err != nil {
		return err
	}
	root, err = filepath.Abs(root)
	if err != nil {
		return err
	}
	if !filepath.IsAbs(root) || !filepath.IsAbs(exe) {
		return fmt.Errorf("service installation requires absolute paths")
	}
	if _, err := os.Stat(filepath.Join(root, "apps", "server")); err != nil {
		return fmt.Errorf("invalid Cluster service workspace: %w", err)
	}
	// Explicit service-install is elevated through the CLI entry point.
	// Require an installer-owned, complete release before touching permissions.
	if !fileExists(filepath.Join(root, ".cluster-installer-managed.json")) {
		return fmt.Errorf("service installation requires a Cluster-Installer.exe managed release")
	}
	if err := verifyManagedStartup(root, false, releasePrebuiltReady(root), installedDependencyGraphHealthy(root)); err != nil {
		return err
	}
	if err := serviceRuntimePrerequisites(root); err != nil {
		return err
	}
	if _, err := configuredNativeNetwork(root); err != nil {
		return fmt.Errorf("service installation refused: %w", err)
	}
	// Grant only managed application data and the existing server .env file,
	// never installed binaries or arbitrary external volumes. Do not create
	// service registration if any ACL or marker operation fails.
	if err := provisionClusterServiceWorkspace(root); err != nil {
		return fmt.Errorf("service installation permission provisioning failed: %w", err)
	}
	if err := checkServiceWorkspaceMarker(root); err != nil {
		return err
	}
	manager, _, openErr := apiOpenSCManager.Call(0, 0, scManagerCreateService)
	if manager == 0 {
		return serviceError("open SCM for installation", openErr)
	}
	defer closeServiceHandle(manager)
	imagePath := fmt.Sprintf("%s --service --root %s", syscall.EscapeArg(exe), syscall.EscapeArg(root))
	name := syscall.StringToUTF16Ptr(clusterServiceName)
	display := syscall.StringToUTF16Ptr("Cluster Studio Server")
	image := syscall.StringToUTF16Ptr(imagePath)
	account := syscall.StringToUTF16Ptr(`NT AUTHORITY\LocalService`)
	service, _, createErr := apiCreateService.Call(manager,
		uintptr(unsafe.Pointer(name)), uintptr(unsafe.Pointer(display)),
		serviceQueryStatus|serviceStartAccess|serviceStopAccess|serviceDeleteAccess,
		serviceWin32OwnProcess, serviceAutoStart, serviceErrorNormal,
		uintptr(unsafe.Pointer(image)), 0, 0, 0, uintptr(unsafe.Pointer(account)), 0)
	// UTF-16 buffers must outlive the SCM call, including during GC.
	runtime.KeepAlive(name)
	runtime.KeepAlive(display)
	runtime.KeepAlive(image)
	runtime.KeepAlive(account)
	if service == 0 {
		return serviceError("install", createErr)
	}
	closeServiceHandle(service)
	return grantInteractiveServiceControl()
}
func removeClusterService() error {
	info, err := queryClusterService()
	if err != nil {
		return err
	}
	if !info.Installed {
		return nil
	}
	if info.State != serviceStopped {
		return fmt.Errorf("stop the Cluster service before uninstalling it")
	}
	manager, service, err := openClusterService(serviceDeleteAccess)
	if err != nil {
		return err
	}
	defer closeServiceHandle(manager)
	defer closeServiceHandle(service)
	ok, _, callErr := apiDeleteService.Call(service)
	if ok == 0 {
		return serviceError("remove", callErr)
	}
	return nil
}
func serviceRuntimePrerequisites(root string) error {
	for _, rel := range []string{
		"CLUSTER_RELEASE.json",
		filepath.Join("apps", "server", "dist", "index.js"),
		filepath.Join("apps", "web", "dist", "index.html"),
		filepath.Join("packages", "shared", "dist", "index.js"),
		filepath.Join("node_modules", "@prisma", "client", "package.json"),
		filepath.Join("node_modules", "prisma", "package.json"),
		filepath.Join("runtime", "postgresql", "bin", "postgres.exe"),
	} {
		if _, err := os.Stat(filepath.Join(root, rel)); err != nil {
			return fmt.Errorf("service requires a prepared Windows installation (%s): %w; run the interactive setup before enabling boot-time service", rel, err)
		}
	}
	if !releasePrebuiltReady(root) {
		return fmt.Errorf("service startup requires a version-matched prebuilt release; update and verify the packaged application before service installation")
	}
	return nil
}
func checkServiceWorkspaceMarker(root string) error {
	// Explicit elevated service-install writes this marker after targeted ACL
	// provisioning. Actual LocalService access is tested at service startup.
	marker := filepath.Join(root, "data", "system", "config", "windows-service-ready.marker")
	value, err := os.ReadFile(marker)
	if err != nil || strings.TrimSpace(string(value)) != "localservice-workspace-v1" {
		return fmt.Errorf("Windows Service installation blocked: service-account workspace provisioning has not been verified; no permissions were changed (expected %s)", marker)
	}
	return nil
}
func reportServiceState(state, accepted uint32) {
	serviceContext.Lock()
	previous := serviceContext.status.currentState
	if state == serviceStartPending && previous != serviceStartPending {
		serviceContext.Unlock()
		return // an old startup heartbeat cannot revert SCM_RUNNING or SCM_STOP_PENDING
	}
	if state == serviceRunning && previous != serviceStartPending {
		serviceContext.Unlock()
		return // stop won the race; never report running again
	}
	serviceContext.status.currentState = state
	serviceContext.status.controlsAccepted = accepted
	if state == serviceStopPending || state == serviceStartPending {
		serviceContext.status.waitHint = 180000
		serviceContext.status.checkpoint++
	} else {
		serviceContext.status.waitHint = 0
		serviceContext.status.checkpoint = 0
	}
	status := serviceContext.status
	handle := serviceContext.handle
	serviceContext.Unlock()
	if handle != 0 {
		apiSetServiceStatus.Call(handle, uintptr(unsafe.Pointer(&status)))
	}
}

var serviceHandlerCallback = syscall.NewCallback(func(control, eventType uint32, eventData, context uintptr) uintptr {
	if control == serviceControlStop || control == serviceControlShutdown {
		reportServiceState(serviceStopPending, 0)
		serviceContext.Lock()
		cancel := serviceContext.cancel
		serviceContext.Unlock()
		if cancel != nil {
			cancel()
		}
	}
	return 0
})
var serviceMainCallback = syscall.NewCallback(func(argc uintptr, argv uintptr) uintptr {
	handle, _, _ := apiRegisterServiceCtrlHandler.Call(uintptr(unsafe.Pointer(syscall.StringToUTF16Ptr(clusterServiceName))), serviceHandlerCallback, 0)
	if handle == 0 {
		return 0
	}
	ctx, cancel := context.WithCancel(context.Background())
	serviceContext.Lock()
	serviceContext.handle = handle
	serviceContext.cancel = cancel
	serviceContext.status = windowsServiceStatus{serviceType: serviceWin32OwnProcess, currentState: serviceStartPending, waitHint: 30000, checkpoint: 1}
	serviceContext.Unlock()
	reportServiceState(serviceStartPending, 0)
	serviceContext.Lock()
	root := serviceContext.root
	serviceContext.Unlock()
	// Both startup and shutdown can be long. Refresh SCM checkpoints while
	// provisioning / draining, without claiming RUNNING before API readiness.
	heartbeatDone := make(chan struct{})
	heartbeatStopped := make(chan struct{})
	go func() {
		defer close(heartbeatStopped)
		ticker := time.NewTicker(10 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-heartbeatDone:
				return
			case <-ticker.C:
				serviceContext.Lock()
				current := serviceContext.status.currentState
				serviceContext.Unlock()
				if current == serviceStartPending || current == serviceStopPending {
					reportServiceState(current, 0)
				}
			}
		}
	}()
	// The SCM supervises this persistent process independently of user logon.
	err := runServiceWithAuthorizedRestarts(ctx, root, func() {
		if ctx.Err() == nil {
			reportServiceState(serviceRunning, serviceAcceptStop|serviceAcceptShutdown)
		}
	})
	close(heartbeatDone)
	<-heartbeatStopped
	if err != nil && ctx.Err() == nil {
		recordLauncherEmergency(root, nativealerts.HostUnexpectedExit)
		serviceContext.Lock()
		serviceContext.status.win32ExitCode = 1
		serviceContext.Unlock()
	}
	reportServiceState(serviceStopped, 0)
	cancel()
	return 0
})

// Keep the Windows service alive during an authorized application restart.
// SCM stop still wins; each generation owns exactly one Host/Job Object, and
// the next generation starts only after the previous one fully exits.
func runServiceWithAuthorizedRestarts(ctx context.Context, root string, onReady func()) error {
	pendingReceipt := ""
	var power powerWatch
	awake := make(chan struct{})
	keepAwake(awake)
	defer close(awake)
	for {
		childCtx, cancel := context.WithCancel(ctx)
		done := make(chan error, 1)
		receiptForThisBoot := pendingReceipt
		go func() {
			done <- runServiceManaged(childCtx, root, func() {
				if receiptForThisBoot != "" {
					if err := writeNativeRestartReceipt(root, receiptForThisBoot, "ready"); err != nil {
						fmt.Fprintf(os.Stderr, "Cannot publish restart readiness: %v\n", err)
					}
				}
				if onReady != nil { onReady() }
			})
		}()
		ticker := time.NewTicker(2 * time.Second)
		powerTicker := time.NewTicker(10 * time.Second)
		restart := false
		for !restart {
			select {
			case err := <-done:
				ticker.Stop()
				powerTicker.Stop()
				cancel()
				if receiptForThisBoot != "" && err != nil { _ = writeNativeRestartReceipt(root, receiptForThisBoot, "failed") }
				return err
			case <-ctx.Done():
				ticker.Stop()
				powerTicker.Stop()
				cancel()
				return <-done
			case <-powerTicker.C:
				if !watchPower(root, &power) { continue }
				// The battery is nearly empty: close the database while there's time.
				ticker.Stop()
				powerTicker.Stop()
				cancel()
				if err := <-done; err != nil { fmt.Fprintf(os.Stderr, "Cluster didn't stop cleanly before the battery ran out: %v\n", err) }
				if !waitForPower(ctx, root, &power) { return nil }
				restart = true
			case <-ticker.C:
				id, err := consumeAuthorizedRestart(root, time.Now().UTC())
				if err != nil {
					fmt.Fprintf(os.Stderr, "Native restart request ignored: %v\n", err)
					continue
				}
				if id == "" { continue }
				ticker.Stop()
				powerTicker.Stop()
				fmt.Fprintf(os.Stderr, "Authenticated server restart accepted: %s\n", id)
				cancel()
				err = <-done // Wait for all previous child processes to exit.
				if err != nil {
					_ = writeNativeRestartReceipt(root, id, "failed")
					return fmt.Errorf("server could not drain before managed restart: %w", err)
				}
				pendingReceipt = id
				restart = true
			}
		}
		if ctx.Err() != nil { return nil } // SCM shutdown wins over pending restart.
	}
}

// watchPower notes the power and says whether Cluster has to stop now.
func watchPower(root string, watch *powerWatch) bool {
	reading := readPower()
	if !reading.Battery && !watch.stopped { return false }
	action := watch.next(reading, time.Now())
	switch action {
	case powerLost: go recordLauncherEmergency(root, nativealerts.PowerLost)
	case powerStop: go recordLauncherEmergency(root, nativealerts.PowerStopped); serviceLogNote(root, fmt.Sprintf("The power is out and the battery is at %d%%. Stopping Cluster.", reading.Percent))
	case powerBack: go recordLauncherEmergency(root, nativealerts.PowerBack); serviceLogNote(root, "The power is back.")
	}
	_ = writePCFile(pcPowerPath(root), pcPower{Battery: reading.Battery, OnBattery: reading.Battery && !reading.Plugged, Percent: max(reading.Percent, 0), Stopped: watch.stopped, WrittenAt: time.Now().UTC()})
	return action == powerStop
}

func waitForPower(ctx context.Context, root string, watch *powerWatch) bool {
	ticker := time.NewTicker(10 * time.Second)
	defer ticker.Stop()
	for watch.stopped {
		select {
		case <-ctx.Done(): return false
		case <-ticker.C: watchPower(root, watch)
		}
	}
	return true
}

func runWindowsService(root string) error {
	serviceContext.Lock()
	serviceContext.root = root
	serviceContext.Unlock()
	name := syscall.StringToUTF16Ptr(clusterServiceName)
	table := [2]windowsServiceTableEntry{{name: name, callback: serviceMainCallback}, {}}
	ok, _, err := apiStartServiceCtrlDispatcher.Call(uintptr(unsafe.Pointer(&table[0])))
	if ok == 0 {
		return serviceError("connect to SCM", err)
	}
	return nil
}
var errServiceHostUnexpectedExit = errors.New("Cluster Host exited without an SCM stop request")

func runServiceManaged(ctx context.Context, root string, onReady func()) error {
	var readyAt time.Time
	notifyReady := func() {
		readyAt = time.Now()
		_ = os.Remove(serviceRecoveryPath(root))
		if onReady != nil {
			onReady()
		}
	}
	defer os.Remove(serviceRecoveryPath(root))
	_ = os.Remove(serviceRecoveryPath(root))
	err := runServiceManagedOnce(ctx, root, notifyReady)
	// Only a failed FIRST BOOT can trigger network-config rollback, never a
	// later crash and never an intentional SCM stop. One guarded retry maximum.
	if err != nil && readyAt.IsZero() && ctx.Err() == nil {
		restored, rollbackErr := rollbackNativeNetworkDeployment(root)
		if rollbackErr != nil {
			recordLauncherEmergency(root, nativealerts.NetworkRollbackBlocked)
			return fmt.Errorf("service startup failed: %w; guarded network rollback refused: %v", err, rollbackErr)
		}
		if restored {
			recordLauncherEmergency(root, nativealerts.NetworkRollbackRestored)
			err = runServiceManagedOnce(ctx, root, notifyReady)
		}
	}
	// Right after Windows starts, a drive or the network may not be there yet.
	for attempt := 1; attempt <= 5 && err != nil && readyAt.IsZero() && ctx.Err() == nil && windowsJustStarted() && !updateHoldsServer(root); attempt++ {
		serviceLogNote(root, fmt.Sprintf("Cluster didn't start (%v). Windows has only just started, so trying again in 30 seconds, attempt %d of 5.", err, attempt))
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(30 * time.Second):
		}
		err = runServiceManagedOnce(ctx, root, notifyReady)
	}
	// A Server that never came up fails the service, so an update or a bad
	// setting is reported rather than retried. One that was running and
	// crashed is started again until it stays up or someone stops it.
	crashedAt := time.Now()
	for attempt := 0; !readyAt.IsZero() && err != nil && ctx.Err() == nil; attempt++ {
		if readyAt.After(crashedAt) {
			if time.Since(readyAt) >= serviceRecoverySettled { attempt = 0 }
			crashedAt = time.Now()
		}
		delay := serviceRecoveryDelay(attempt)
		recordLauncherEmergency(root, nativealerts.HostUnexpectedExit)
		writeServiceRecovery(root, serviceRecoveryState{Attempt: attempt + 1, Since: crashedAt, NextAt: time.Now().Add(delay)})
		serviceLogNote(root, fmt.Sprintf("Cluster stopped unexpectedly (%v). Starting it again in %s, attempt %d.", err, delay, attempt+1))
		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			if !timer.Stop() { select {case <-timer.C: default:} }
			return nil
		case <-timer.C:
		}
		err = runServiceManagedOnce(ctx, root, func() {
			notifyReady()
			go recordLauncherEmergency(root, nativealerts.HostRecovered)
		})
	}
	return err
}

func windowsJustStarted() bool {
	milliseconds, _, _ := kernel32.NewProc("GetTickCount64").Call()
	return time.Duration(milliseconds)*time.Millisecond < 15*time.Minute
}

func updateHoldsServer(root string) bool {
	_, err := os.Lstat(nativeServerUpdateHoldPath(root))
	return err == nil
}

// serviceLogNote adds a line to the service's log while no Host is running.
func serviceLogNote(root, message string) {
	file, err := openNativeLineLogWriter(serviceLogPath(root), 32*1024*1024, 4)
	if err != nil { return }
	defer file.Close()
	fmt.Fprintf(file, "%s %s\n", time.Now().Format(time.RFC3339), redactNativeLogLine(message))
}

func runServiceManagedOnce(ctx context.Context, root string, onReady func()) error {
	// Service work does not depend on the control panel message loop.
	logDir := filepath.Join(root, "data", "system", "logs")
	if err := os.MkdirAll(logDir, 0700); err != nil {
		return err
	}
	file, err := openNativeLineLogWriter(serviceLogPath(root), 32*1024*1024, 4)
	if err != nil {
		return err
	}
	defer file.Close()
	write := func(s string) { fmt.Fprintf(file, "%s %s\n", time.Now().Format(time.RFC3339), redactNativeLogLine(s)); _ = file.Sync() }
	write("Native service starting")
	if err := serviceRuntimePrerequisites(root); err != nil {
		write("Service preflight blocked: " + err.Error())
		return err
	}
	if err := serviceNetworkPreflight(root); err != nil {
		write("Service preflight blocked: " + err.Error())
		return err
	}
	configured, configErr := loadServerConfig(root)
	if configErr != nil {
		write("Service preflight blocked: cannot read configuration")
		return configErr
	}
	if err := checkManagedWorkspaceWrites(root, configured.Settings); err != nil {
		write("Service permission preflight blocked: " + err.Error())
		return err
	}

	node, npm, cleanup, err := preparePlatformRuntime(root)
	if err != nil {
		write("Runtime preparation failed: " + err.Error())
		return err
	}
	if cleanup != nil {
		defer cleanup()
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	env, err := ensureServerEnvironment(root)
	if err != nil {
		write("Environment preparation failed: " + err.Error())
		return err
	}
	defer cleanupRuntimes()
	applyRequestedRestore(ctx, root, node, env, write)
	if err = prepareApplicationContext(ctx, root, node, npm, env, false); err != nil {
		write("Application preparation failed: " + err.Error())
		return err
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	controlFile := filepath.Join(root, "data", "system", "runtime", "windows-service.control")
	if err = os.MkdirAll(filepath.Dir(controlFile), 0700); err != nil {
		return err
	}
	if err = os.WriteFile(controlFile, []byte("run\n"), 0600); err != nil {
		return err
	}
	defer os.Remove(controlFile)
	cmd, err := managedHostCommand(launcherOptions{root: root}, node, env, controlFile)
	if err != nil {
		return err
	}
	readyFile := filepath.Join(root, "data", "system", "runtime", "windows-service.ready")
	_ = os.Remove(readyFile) // stale markers must never imply readiness
	defer os.Remove(readyFile)
	cmd.Args = append(cmd.Args, "--ready-file", readyFile)
	cmd.Stdin = nil
	cmd.Stdout = file
	cmd.Stderr = file
	job, err := processjob.New()
	if err != nil {
		return fmt.Errorf("could not allocate Windows Host process job: %w", err)
	}
	defer job.Close()
	if err = cmd.Start(); err != nil {
		return err
	}
	if err = job.Assign(cmd); err != nil {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		return fmt.Errorf("Host start refused: job ownership failed: %w", err)
	}
	write(fmt.Sprintf("Native Host PID %d (job-owned)", cmd.Process.Pid))
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	// Do not report SCM_RUNNING until Cluster Host publishes its private,
	// atomic marker after its API readiness check. This prevents false green
	// status during PostgreSQL startup, migrations and HTTP failures.
	readyTicker := time.NewTicker(250 * time.Millisecond)
	defer readyTicker.Stop()
	deadline := time.NewTimer(managedHostReadyLimit)
	defer deadline.Stop()
	awaitingReadiness := true
	for awaitingReadiness {
		select {
		case err = <-done:
			_ = job.Close()
			write(fmt.Sprintf("Start failed: Cluster stopped while starting (%v)", err))
			return fmt.Errorf("Host exited before becoming ready: %v", err)
		case <-ctx.Done():
			_ = job.Close()
			select {
			case <-done:
			case <-time.After(5 * time.Second):
			}
			return nil
		case <-deadline.C:
			_ = job.Close()
			select {
			case <-done:
			case <-time.After(5 * time.Second):
			}
			write(fmt.Sprintf("Start failed: Cluster wasn't ready within %s", managedHostReadyLimit))
			return fmt.Errorf("Cluster wasn't ready within %s", managedHostReadyLimit)
		case <-readyTicker.C:
			if b, e := os.ReadFile(readyFile); e == nil && strings.TrimSpace(string(b)) == "cluster-host-ready-v1" {
				if verifyErr := verifyNativeNetworkDeployment(root); verifyErr != nil {
					_ = job.Close()
					select {
					case <-done:
					case <-time.After(5 * time.Second):
					}
					write("Start failed: " + verifyErr.Error())
					return fmt.Errorf("native network rollout verification failed: %w", verifyErr)
				}
				awaitingReadiness = false
				if onReady != nil {
					onReady()
				}
				write("API and web readiness confirmed")
			}
		}
	}
	select {
	case err = <-done:
		write(fmt.Sprintf("Host exited: %v", err))
		if ctx.Err() == nil {
			return fmt.Errorf("%w: %v", errServiceHostUnexpectedExit, err)
		}
		return nil
	case <-ctx.Done():
		write("SCM stop requested; draining host")
		_ = os.WriteFile(controlFile, []byte("stop\n"), 0600)
		select {
		case <-done:
			write("Host drained")
			return nil
		case <-time.After(managedHostStopGrace):
			write("Host exceeded shutdown deadline; closing kernel job to terminate descendants")
			_ = job.Close()
			select {
			case <-done:
				return nil
			case <-time.After(5 * time.Second):
				return fmt.Errorf("Host did not exit after its Windows job was terminated")
			}
		}
	}
}
