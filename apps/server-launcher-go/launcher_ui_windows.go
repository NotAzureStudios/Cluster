//go:build windows

package main

import (
	nativealerts "cluster.local/native-alerts"
	processjob "cluster.local/native-process-job"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"
)

const (
	wmDestroy            = 0x0002
	wmDrawItem           = 0x002B
	wmSize               = 0x0005
	wmClose              = 0x0010
	wmEraseBkgnd         = 0x0014
	wmCommand            = 0x0111
	wmTimer              = 0x0113
	wmVScroll            = 0x0115
	wmKeyDown            = 0x0100
	wmSetFont            = 0x0030
	wmSetIcon            = 0x0080
	wmCtlColorEdit       = 0x0133
	wmCtlColorStatic     = 0x0138
	wmApp                = 0x8000
	wmAppLog             = wmApp + 1
	wmAppState           = wmApp + 2
	wmAppExit            = wmApp + 3
	wmAppAutostart       = wmApp + 4
	wmAppUpdate          = wmApp + 5
	wmAppTray            = wmApp + 6
	wmLButtonDblclk      = 0x0203
	wmRButtonUp          = 0x0205
	sizeMinimized        = 1
	swMinimize           = 6
	swRestore            = 9
	swpNoSize            = 0x0001
	swpNoMove            = 0x0002
	swpNoActivate        = 0x0010
	nimAdd               = 0
	nimModify            = 1
	nimDelete            = 2
	nifMessage           = 1
	nifIcon              = 2
	nifTip               = 4
	mfString             = 0
	mfSeparator          = 0x800
	mfGrayed             = 0x1
	tpmRightButton       = 0x0002
	idTrayShow           = 1030
	idTrayExit           = 1031
	emSetSel             = 0x00B1
	emReplaceSel         = 0x00C2
	emSetLimitText       = 0x00C5
	emSetCueBanner       = 0x1501
	emSetBkgndColor      = 0x0443
	emSetCharFormat      = 0x0444
	emGetScrollPos       = 0x04DD
	emSetScrollPos       = 0x04DE
	scfSelection         = 0x0001
	wsOverlappedWin      = 0x00CF0000
	wsClipChildren       = 0x02000000
	wsChild              = 0x40000000
	wsVisible            = 0x10000000
	wsTabStop            = 0x00010000
	wsVScroll            = 0x00200000
	esMultiline          = 0x0004
	esAutoVScroll        = 0x0040
	esAutoHScroll        = 0x0080
	esReadOnly           = 0x0800
	esPassword           = 0x0020
	bsPushButton         = 0x0000000B // BS_OWNERDRAW keeps native utility buttons theme-consistent.
	sbBottom             = 7
	ssLeft               = 0x00000000
	swHide               = 0
	swShow               = 5
	mbYesNo              = 0x00000004
	mbIconQuestion       = 0x00000020
	mbIconError          = 0x00000010
	idYes                = 6
	iconSmall            = 0
	iconBig              = 1
	imageIcon            = 1
	lrLoadFromFile       = 0x0010
	colorBtnFace         = 15
	defaultGUIFont       = 17
	cfUnicodeText        = 13
	gmemMoveable         = 0x0002
	odsSelected          = 0x0001
	odsDisabled          = 0x0004
	odsFocus             = 0x0010
	idStart              = 1001
	idStop               = 1002
	idRestart            = 1003
	idOpenWeb            = 1004
	idOpenLogs           = 1005
	idOpenFolder         = 1006
	idSettings           = 1008
	idCommand            = 1010
	idRunCommand         = 1011
	idThemeToggle        = 1014
	idPerformanceToggle  = 1015
	pbmSetPos            = 0x0402
	idCopyLogs           = 1016
	idMore               = 1022
	idToggleCommand      = 1023
	vkReturn             = 0x0D
)

var (
	user32                     = syscall.NewLazyDLL("user32.dll")
	kernel32                   = syscall.NewLazyDLL("kernel32.dll")
	gdi32                      = syscall.NewLazyDLL("gdi32.dll")
	procRegisterClassExW       = user32.NewProc("RegisterClassExW")
	procCreateWindowExW        = user32.NewProc("CreateWindowExW")
	procDefWindowProcW         = user32.NewProc("DefWindowProcW")
	procShowWindow             = user32.NewProc("ShowWindow")
	procUpdateWindow           = user32.NewProc("UpdateWindow")
	procGetMessageW            = user32.NewProc("GetMessageW")
	procTranslateMessage       = user32.NewProc("TranslateMessage")
	procDispatchMessageW       = user32.NewProc("DispatchMessageW")
	procPostQuitMessage        = user32.NewProc("PostQuitMessage")
	procPostMessageW           = user32.NewProc("PostMessageW")
	procSendMessageW           = user32.NewProc("SendMessageW")
	procMoveWindow             = user32.NewProc("MoveWindow")
	procEnableWindow           = user32.NewProc("EnableWindow")
	procSetWindowTextW         = user32.NewProc("SetWindowTextW")
	procInvalidateRect         = user32.NewProc("InvalidateRect")
	procGetClientRect          = user32.NewProc("GetClientRect")
	procFillRect               = user32.NewProc("FillRect")
	procDrawTextW              = user32.NewProc("DrawTextW")
	procOpenClipboard          = user32.NewProc("OpenClipboard")
	procEmptyClipboard         = user32.NewProc("EmptyClipboard")
	procSetClipboardData       = user32.NewProc("SetClipboardData")
	procCloseClipboard         = user32.NewProc("CloseClipboard")
	procGetWindowTextW         = user32.NewProc("GetWindowTextW")
	procGetWindowTextLength    = user32.NewProc("GetWindowTextLengthW")
	procDestroyWindow          = user32.NewProc("DestroyWindow")
	procLoadCursorW            = user32.NewProc("LoadCursorW")
	procMessageBoxW            = user32.NewProc("MessageBoxW")
	procSetWindowLongPtrW      = user32.NewProc("SetWindowLongPtrW")
	procCallWindowProcW        = user32.NewProc("CallWindowProcW")
	procGetStockObject         = gdi32.NewProc("GetStockObject")
	procCreateFontW            = gdi32.NewProc("CreateFontW")
	procDeleteObject           = gdi32.NewProc("DeleteObject")
	procGetModuleHandleW       = kernel32.NewProc("GetModuleHandleW")
	procCreateMutexW           = kernel32.NewProc("CreateMutexW")
	procCloseHandle            = kernel32.NewProc("CloseHandle")
	procGlobalAlloc            = kernel32.NewProc("GlobalAlloc")
	procGlobalLock             = kernel32.NewProc("GlobalLock")
	procGlobalUnlock           = kernel32.NewProc("GlobalUnlock")
	procGlobalFree             = kernel32.NewProc("GlobalFree")
	procSetTimer               = user32.NewProc("SetTimer")
	procKillTimer              = user32.NewProc("KillTimer")
	procSetForegroundWindow    = user32.NewProc("SetForegroundWindow")
	procFindWindowW            = user32.NewProc("FindWindowW")
	procLoadImageW             = user32.NewProc("LoadImageW")
	procShellNotifyIcon        = syscall.NewLazyDLL("shell32.dll").NewProc("Shell_NotifyIconW")
	procSetWindowPos           = user32.NewProc("SetWindowPos")
	procCreatePopupMenu        = user32.NewProc("CreatePopupMenu")
	procAppendMenuW            = user32.NewProc("AppendMenuW")
	procTrackPopupMenu         = user32.NewProc("TrackPopupMenu")
	procDestroyMenu            = user32.NewProc("DestroyMenu")
	procGetWindowRect          = user32.NewProc("GetWindowRect")
	procSetFocus               = user32.NewProc("SetFocus")
	procGetCursorPos           = user32.NewProc("GetCursorPos")
	procRegisterWindowMessageW = user32.NewProc("RegisterWindowMessageW")
	procLoadIconW              = user32.NewProc("LoadIconW")
	procInitCommonControlsEx    = syscall.NewLazyDLL("comctl32.dll").NewProc("InitCommonControlsEx")
	procSetTextColor           = gdi32.NewProc("SetTextColor")
	procSetBkColor             = gdi32.NewProc("SetBkColor")
	procSetBkMode              = gdi32.NewProc("SetBkMode")
	procCreateSolidBrush       = gdi32.NewProc("CreateSolidBrush")
	procSelectObject           = gdi32.NewProc("SelectObject")
	procLoadLibraryW           = kernel32.NewProc("LoadLibraryW")
	uxtheme                    = syscall.NewLazyDLL("uxtheme.dll")
	procSetWindowTheme         = uxtheme.NewProc("SetWindowTheme")
	dwmapi                     = syscall.NewLazyDLL("dwmapi.dll")
	procDwmSetWindowAttribute  = dwmapi.NewProc("DwmSetWindowAttribute")
)

const (
	cfmColor    = 0x40000000
	transparent = 1
)

type charFormat2 struct {
	cbSize          uint32
	dwMask          uint32
	dwEffects       uint32
	yHeight         int32
	yOffset         int32
	crTextColor     uint32
	bCharSet        byte
	bPitchAndFamily byte
	szFaceName      [32]uint16
	wWeight         uint16
	sSpacing        int16
	crBackColor     uint32
	lcid            uint32
	dwReserved      uint32
	sStyle          int16
	wKerning        uint16
	bUnderlineType  byte
	bAnimation      byte
	bRevAuthor      byte
	bReserved1      byte
}

type winNotifyIcon struct {
	cbSize          uint32
	hwnd            uintptr
	id              uint32
	flags           uint32
	callbackMessage uint32
	icon            uintptr
	tip             [128]uint16
	state           uint32
	stateMask       uint32
	info            [256]uint16
	version         uint32
	infoTitle       [64]uint16
	infoFlags       uint32
	guidItem        [16]byte
	balloonIcon     uintptr
}

type winPoint struct {
	x int32
	y int32
}

type winRect struct {
	left   int32
	top    int32
	right  int32
	bottom int32
}

type drawItemStruct struct {
	ctlType    uint32
	ctlID      uint32
	itemID     uint32
	itemAction uint32
	itemState  uint32
	hwndItem   uintptr
	hdc        uintptr
	rcItem     winRect
	itemData   uintptr
}

type winMsg struct {
	hwnd     uintptr
	message  uint32
	wParam   uintptr
	lParam   uintptr
	time     uint32
	pt       winPoint
	lPrivate uint32
}

type wndClassEx struct {
	cbSize     uint32
	style      uint32
	wndProc    uintptr
	clsExtra   int32
	wndExtra   int32
	instance   uintptr
	icon       uintptr
	cursor     uintptr
	background uintptr
	menuName   *uint16
	className  *uint16
	iconSmall  uintptr
}

type serverPanelState int

const (
	panelStopped serverPanelState = iota
	panelStarting
	panelRunning
	panelStopping
	panelError
)

type windowsServerController struct {
	mu                  sync.Mutex
	serviceStartedAt    time.Time
	options             launcherOptions
	ui                  *windowsControlPanel
	state               serverPanelState
	lastError           string
	cmd                 *exec.Cmd
	hostJob             *processjob.Job
	done                chan struct{}
	stopRequested       bool
	webURL              string
	controlFile         string
	startedAt           time.Time
	activity            string
	updateInFlight      bool
	doctorInFlight      bool
	repairInFlight      bool
	startupCancel       context.CancelFunc
	readinessTimer      *time.Timer
	startupTimedOut     bool
	serviceManaged      bool
	servicePID          int
	serviceProbePending bool
	serviceProbeAt      time.Time
	serviceProbeSummary string
	authorizedRestartID string
}

type winInitCommonControls struct {
	dwSize uint32
	dwICC  uint32
}

var activeWindowsPanel *windowsControlPanel
var activeSettingsWindow *windowsSettingsWindow
var originalCommandEditProc uintptr
var commandEditCallback = syscall.NewCallback(commandEditWndProc)

func runPlatformLauncher(options launcherOptions) error {
	// The ordinary control panel, local PostgreSQL, and loopback API do not
	// require an administrator token. Always elevating the UI breaks some
	// lower-integrity screenshot/overlay utilities and needlessly expands
	// the privileges held by the web/API child processes. Windows Service
	// installation/removal still requests elevation in service_actions_windows.go.
	prefs := loadNativePanelPreferences(options.root)
	if options.modeOverride == "interface" {
		options.headless = false
	} else if options.modeOverride == "command-line" {
		options.headless = true
	} else {
		options.headless = !prefs.UseInterface
	}

	setLauncherVisualMode(!options.headless)
	useDisplayScaling()
	if options.headless {
		if err := ensureWindowsConsole(); err != nil {
			return err
		}
	}
	if prefs.StartWithWindows {
		// Refresh the HKCU Run path when the server directory is moved or upgraded.
		_ = syncWindowsStartupRegistration(true)
	}
	if options.headless {
		return runServerHeadless(options)
	}
	if options.startup {
		options.noAutostart = false
	} else if !prefs.StartServerOnLaunch {
		options.noAutostart = true
	}
	return runWindowsControlPanel(options)
}

// refreshServiceState never changes the local controller while it owns a host.
// Installed services are authoritative even if a separate UI was launched.
func (c *windowsServerController) refreshServiceState() {
	info, err := queryClusterService()
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.cmd != nil {
		return
	}
	changed := false
	if err != nil {
		if c.serviceManaged {
			c.lastError = err.Error()
			changed = true
		}
	} else if info.Installed {
		next := panelStopped
		activity := "Windows Service stopped"
		switch info.State {
		case serviceRunning:
			next = panelRunning
			activity = "Windows Service running"
		case serviceStartPending:
			next = panelStarting
			activity = "Windows Service starting"
		case serviceStopPending:
			next = panelStopping
			activity = "Windows Service stopping"
		}
		previousPID := c.servicePID
		if !c.serviceManaged || c.state != next || previousPID != int(info.PID) {
			changed = true
		}
		c.serviceManaged = true
		c.state = next
		c.activity = activity
		c.servicePID = int(info.PID)
		if previousPID != c.servicePID || c.serviceStartedAt.IsZero() {
			c.serviceStartedAt = processStartTime(c.servicePID)
		}
		if next != panelRunning || previousPID != c.servicePID {
			// A service restart invalidates the old process's readiness evidence.
			// Force the next scheduled probe to inspect the new PID.
			c.serviceProbeSummary = ""
			c.serviceProbeAt = time.Time{}
		}
	} else if c.serviceManaged {
		c.serviceManaged = false
		c.servicePID = 0
		c.serviceProbeSummary = ""
		c.state = panelStopped
		c.activity = "Windows Service removed"
		changed = true
	}
	if changed {
		c.ui.postState()
	}
}

// SCM_RUNNING only proves service control state. A cheap, scheduled local probe
// checks actual application readiness without blocking the Win32 message loop.
// It reads a fixed configured local listener, never arbitrary user-supplied URLs.
func (c *windowsServerController) pollServiceReadiness() {
	c.mu.Lock()
	if !c.serviceManaged || c.state != panelRunning || c.cmd != nil || c.serviceProbePending || time.Since(c.serviceProbeAt) < 10*time.Second {
		c.mu.Unlock()
		return
	}
	c.serviceProbePending = true
	c.serviceProbeAt = time.Now()
	pid := c.servicePID
	root := c.options.root
	c.mu.Unlock()
	go func() {
		summary := "Application readiness unavailable"
		plan, err := configuredNativeNetwork(root)
		if err != nil {
			summary = "Readiness unknown: invalid network configuration"
		} else {
			summary = probeNativeReadiness(plan, strings.TrimSpace(os.Getenv("CLUSTER_HOST_TLS_CERT")) != "")
		}
		c.mu.Lock()
		if c.serviceManaged && c.servicePID == pid && c.state == panelRunning {
			c.serviceProbeSummary = summary
		}
		c.serviceProbePending = false
		c.mu.Unlock()
		if c.ui != nil {
			c.ui.postState()
		}
	}()
}

func (c *windowsServerController) serviceReadinessSummary() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.serviceProbeSummary
}

// The Win32 control panel is the independent process lifetime owner in
// interactive mode. A web request only submits an authenticated local intent.
func (c *windowsServerController) pollAuthorizedRestart() {
	c.mu.Lock()
	managed := c.serviceManaged
	state := c.state
	activeRestart := c.authorizedRestartID != ""
	c.mu.Unlock()
	// The installed Windows Service consumes its own requests. The panel must
	// never steal them and trigger a competing SCM stop/restart transaction.
	if managed || activeRestart || state == panelStarting || state == panelStopping { return }
	// No need to query SCM every two seconds while there is no request.
	if _, err := os.Lstat(nativeRestartRequestPath(c.options.root)); err != nil { return }
	if service, err := queryClusterService(); err == nil && service.Installed { return }
	id, err := consumeAuthorizedRestart(c.options.root, time.Now().UTC())
	if err != nil {
		fmt.Fprintf(os.Stderr, "Native restart request ignored: %v\n", err)
		return
	}
	if id == "" { return }
	c.mu.Lock()
	c.authorizedRestartID = id
	c.mu.Unlock()
	fmt.Printf("[%s] Authorized Server Configuration restart %s; draining and restarting owned Cluster processes.\n", time.Now().Format("15:04:05"), id)
	c.Restart()
}

func (c *windowsServerController) Start(forceRepair bool) {
	c.mu.Lock()
	busy := c.repairInFlight
	c.mu.Unlock()
	if busy {
		fmt.Fprintln(os.Stderr, "Start refused: self-repair is still in progress.")
		return
	}
	c.refreshServiceState()
	c.mu.Lock()
	managed := c.serviceManaged
	c.mu.Unlock()
	if managed {
		if forceRepair {
			fmt.Fprintln(os.Stderr, "Service mode: stop service and run the maintenance/repair procedure from an authorized console.")
			return
		}
		go c.controlService("start", startClusterService)
		return
	}
	c.mu.Lock()
	if c.state == panelStarting || c.state == panelRunning || c.state == panelStopping {
		c.mu.Unlock()
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	c.state = panelStarting
	c.lastError = ""
	c.stopRequested = false
	c.webURL = ""
	c.activity = "Preparing server"
	c.startupCancel = cancel
	c.startupTimedOut = false
	if c.readinessTimer != nil {
		c.readinessTimer.Stop()
		c.readinessTimer = nil
	}
	c.mu.Unlock()
	c.ui.postState()
	go c.startWorker(ctx, forceRepair)
}

func (c *windowsServerController) startWorker(ctx context.Context, forceRepair bool) {
	options := c.options
	fmt.Printf("[%s] Starting Cluster Server...\n", time.Now().Format("15:04:05"))
	if forceRepair && fileExists(filepath.Join(options.root, ".cluster-installer-managed.json")) {
		c.failStart(fmt.Errorf("managed release repair must use Cluster-Installer.exe; source recompilation is prohibited"))
		return
	}
	c.setActivity("Preparing private runtime")
	node, npm, cleanupRuntime, err := preparePlatformRuntime(options.root)
	if err != nil {
		c.failStart(err)
		return
	}
	if cleanupRuntime != nil {
		defer cleanupRuntime()
	}
	if c.shouldAbortStart() {
		c.transition(panelStopped, "")
		return
	}
	c.setActivity("Preparing PostgreSQL and server environment")
	env, err := ensureServerEnvironment(options.root)
	if err != nil {
		c.failStart(err)
		return
	}
	if c.shouldAbortStart() {
		cleanupRuntimes()
		c.transition(panelStopped, "")
		return
	}
	c.setActivity("Preparing application dependencies")
	applyRequestedRestore(ctx, options.root, node, env, func(message string) { fmt.Println(message) })
	if err := prepareApplicationContext(ctx, options.root, node, npm, env, forceRepair); err != nil {
		cleanupRuntimes()
		if ctx.Err() != nil {
			fmt.Printf("[%s] Cluster Server startup cancelled.\n", time.Now().Format("15:04:05"))
			c.transition(panelStopped, "")
			return
		}
		c.failStart(err)
		return
	}
	if c.shouldAbortStart() {
		cleanupRuntimes()
		c.transition(panelStopped, "")
		return
	}
	if err := os.MkdirAll(filepath.Dir(c.controlFile), 0o755); err != nil {
		cleanupRuntimes()
		c.failStart(err)
		return
	}
	if err := os.WriteFile(c.controlFile, []byte("run\n"), 0o600); err != nil {
		cleanupRuntimes()
		c.failStart(err)
		return
	}
	c.setActivity("Starting Cluster Host")
	cmd, err := managedHostCommand(options, node, env, c.controlFile)
	if err != nil {
		cleanupRuntimes()
		c.failStart(err)
		return
	}
	job, err := processjob.New()
	if err != nil {
		cleanupRuntimes()
		c.failStart(fmt.Errorf("could not allocate Host process job: %w", err))
		return
	}
	if err := cmd.Start(); err != nil {
		_ = job.Close()
		cleanupRuntimes()
		c.failStart(fmt.Errorf("could not start native Cluster host: %w", err))
		return
	}
	if err := job.Assign(cmd); err != nil {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		_ = job.Close()
		cleanupRuntimes()
		c.failStart(fmt.Errorf("Host process cannot be safely supervised: %w", err))
		return
	}
	done := make(chan struct{})
	c.mu.Lock()
	c.cmd = cmd
	c.hostJob = job
	c.done = done
	c.startupCancel = nil
	c.mu.Unlock()
	c.armReadinessWatchdog(cmd)
	c.setActivity("Waiting for API and web readiness")
	fmt.Printf("[%s] Cluster Host started (PID %d); waiting for readiness.\n", time.Now().Format("15:04:05"), cmd.Process.Pid)

	waitErr := cmd.Wait()
	// Exit of the Host executable does NOT prove its descendants exited.
	// Closing its job kills any remaining Node descendants before cleanup.
	_ = job.Close()
	close(done)
	_ = os.Remove(c.controlFile)
	cleanupRuntimes()

	c.mu.Lock()
	requested := c.stopRequested
	timedOut := c.startupTimedOut
	c.cmd = nil
	c.hostJob = nil
	c.done = nil
	if c.readinessTimer != nil {
		c.readinessTimer.Stop()
		c.readinessTimer = nil
	}
	c.mu.Unlock()
	if timedOut {
		c.failActiveAuthorizedRestart()
		recordLauncherEmergency(options.root, nativealerts.HostReadinessTimeout)
		c.transition(panelError, "Cluster Host did not become ready within 75 seconds. Check windows-server.log and run Repair & Start.")
		return
	}
	if requested {
		fmt.Printf("[%s] Cluster Server stopped.\n", time.Now().Format("15:04:05"))
		c.transition(panelStopped, "")
		return
	}
	if waitErr != nil {
		c.failActiveAuthorizedRestart()
		recordLauncherEmergency(options.root, nativealerts.HostUnexpectedExit)
		c.transition(panelError, fmt.Sprintf("Cluster Host stopped unexpectedly: %v", waitErr))
		fmt.Fprintf(os.Stderr, "Cluster Host stopped unexpectedly: %v\n", waitErr)
		return
	}
	c.transition(panelStopped, "")
}

func (c *windowsServerController) armReadinessWatchdog(cmd *exec.Cmd) {
	c.mu.Lock()
	if c.readinessTimer != nil {
		c.readinessTimer.Stop()
	}
	c.readinessTimer = time.AfterFunc(75*time.Second, func() {
		c.mu.Lock()
		if c.state != panelStarting || c.cmd != cmd {
			c.mu.Unlock()
			return
		}
		c.startupTimedOut = true
		c.activity = "Readiness timed out; stopping host"
		controlFile := c.controlFile
		process := cmd.Process
		done := c.done
		c.mu.Unlock()
		c.ui.postState()
		fmt.Fprintln(os.Stderr, "Cluster Host readiness timed out after 75 seconds; stopping the managed host.")
		_ = os.WriteFile(controlFile, []byte("stop\n"), 0o600)
		if process == nil || done == nil {
			return
		}
		go func() {
			select {
			case <-done:
				return
			case <-time.After(8 * time.Second):
				c.mu.Lock()
				job := c.hostJob
				c.mu.Unlock()
				if job != nil {
					_ = job.Close()
				}
			}
		}()
	})
	c.mu.Unlock()
}

func (c *windowsServerController) failActiveAuthorizedRestart() {
	c.mu.Lock()
	id := c.authorizedRestartID
	c.authorizedRestartID = ""
	c.mu.Unlock()
	if id != "" {
		if err := writeNativeRestartReceipt(c.options.root, id, "failed"); err != nil {
			fmt.Fprintf(os.Stderr, "Cannot publish restart failure: %v\n", err)
		}
	}
}

func (c *windowsServerController) failStart(err error) {
	c.mu.Lock()
	stage := strings.TrimSpace(c.activity)
	c.mu.Unlock()
	c.failActiveAuthorizedRestart()
	if stage == "" {
		stage = "Startup"
	}
	cleanupRuntimes()
	message := fmt.Sprintf("%s failed: %v", stage, err)
	fmt.Fprintf(os.Stderr, "Cluster Server could not start: %s\n", message)
	logs := filepath.Join(c.options.root, "data", "system", "logs")
	if mkErr := os.MkdirAll(logs, 0o755); mkErr == nil {
		failurePath := filepath.Join(logs, "last-startup-failure.log")
		_ = os.WriteFile(failurePath, []byte(fmt.Sprintf("%s Cluster Server %s\n%s\n", time.Now().Format(time.RFC3339), displayReleaseVersion(c.options.root), message)), 0o600)
		fmt.Fprintf(os.Stderr, "Startup failure summary: %s\n", failurePath)
	}
	recordLauncherEmergency(c.options.root, nativealerts.LauncherStartupFailed)
	c.transition(panelError, message)
}

func (c *windowsServerController) shouldAbortStart() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.stopRequested
}

func (c *windowsServerController) RequestStop() {
	c.refreshServiceState()
	c.mu.Lock()
	managed := c.serviceManaged
	c.mu.Unlock()
	if managed {
		go c.controlService("stop", stopClusterService)
		return
	}
	c.mu.Lock()
	state := c.state
	if state == panelStopped || state == panelError {
		c.mu.Unlock()
		return
	}
	c.stopRequested = true
	cancel := c.startupCancel
	c.startupCancel = nil
	cmd := c.cmd
	done := c.done
	controlFile := c.controlFile
	c.state = panelStopping
	if cmd == nil {
		c.activity = "Cancelling startup"
	}
	c.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	c.ui.postState()
	fmt.Printf("[%s] Stop requested.\n", time.Now().Format("15:04:05"))
	if cmd == nil {
		return
	}
	_ = os.WriteFile(controlFile, []byte("stop\n"), 0o600)
	go func(process *os.Process, completion chan struct{}) {
		if completion == nil {
			return
		}
		select {
		case <-completion:
			return
		case <-time.After(managedHostStopGrace):
			fmt.Fprintln(os.Stderr, "Graceful shutdown timed out; terminating the Cluster Host process tree.")
			c.mu.Lock()
			job := c.hostJob
			c.mu.Unlock()
			if job != nil {
				_ = job.Close()
			}
		}
	}(cmd.Process, done)
}

func (c *windowsServerController) StopAndWait(timeout time.Duration) {
	c.mu.Lock()
	managed := c.serviceManaged
	c.mu.Unlock()
	if managed {
		if err := stopClusterService(); err != nil {
			fmt.Fprintf(os.Stderr, "Service stop failed: %v\n", err)
			return
		}
		if err := waitClusterService(serviceStopped, timeout); err != nil {
			fmt.Fprintf(os.Stderr, "Service stop wait failed: %v\n", err)
		}
		c.refreshServiceState()
		return
	}
	c.RequestStop()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		state, _ := c.snapshot()
		if state == panelStopped || state == panelError {
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
	c.mu.Lock()
	cmd := c.cmd
	c.mu.Unlock()
	if cmd != nil && cmd.Process != nil {
		c.mu.Lock()
		job := c.hostJob
		c.mu.Unlock()
		if job != nil {
			_ = job.Close()
		}
	}
	cleanupRuntimes()
}

func (c *windowsServerController) Restart() {
	c.refreshServiceState()
	c.mu.Lock()
	managed := c.serviceManaged
	c.mu.Unlock()
	if managed {
		go c.controlService("restart", func() error {
			if info, err := queryClusterService(); err != nil {
				return err
			} else if info.State != serviceStopped {
				if err := stopClusterService(); err != nil { return err }
				if err := waitClusterService(serviceStopped, managedHostStopGrace+15*time.Second); err != nil { return err }
			}
			return startClusterService()
		})
		return
	}
	state, _ := c.snapshot()
	if state == panelStarting || state == panelStopping {
		return
	}
	go func() {
		if state == panelRunning {
			c.StopAndWait(managedHostStopGrace)
		}
		c.Start(false)
	}()
}

func (c *windowsServerController) RunCommand(value string) {
	command := strings.TrimSpace(value)
	if command == "" {
		return
	}
	fmt.Printf("\n> %s\n", command)
	switch strings.ToLower(command) {
	case "start":
		c.Start(false)
		return
	case "stop":
		c.ConfirmStop()
		return
	case "restart":
		c.ConfirmRestart()
		return
	case "clear", "cls":
		procPostMessageW.Call(c.ui.hwnd, wmAppLog, 0, 0)
		setWindowText(c.ui.logEdit, "")
		return
	case "open", "web":
		c.OpenWeb("")
		return
	case "logs":
		c.OpenLogs()
		return
	case "repair":
		c.FixEverything()
		return
	case "stage-update", "download-update":
		c.StageServerUpdate()
		return
	case "inspect-update", "update-readiness":
		prefs := loadNativePanelPreferences(c.options.root)
		channel := prefs.UpdateChannel
		if channel != "development" { channel = "main" }
		report := inspectServerUpdateReadiness(c.options.root,channel,inspectStagedServerUpdate)
		if report.StageVerified {
			fmt.Printf("Signed staged Server update: %s (%s, sequence %d); SHA-256 %s\n",report.Release,report.Channel,report.Sequence,report.InstallerSHA256)
		}
		for _,reason := range report.Reasons { fmt.Printf("Update blocker: %s\n",reason) }
		fmt.Println("This check does not execute an installer or restart PostgreSQL.")
		return
	case "status":
		state, lastError := c.snapshot()
		fmt.Printf("Status: %s\n", panelStateLabel(state))
		if lastError != "" {
			fmt.Printf("Last error: %s\n", lastError)
		}
		return
	}
	go func() {
		cmd := exec.Command("cmd.exe", "/d", "/s", "/c", command)
		configureChildProcess(cmd)
		cmd.Dir = c.options.root
		cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
		if err := cmd.Run(); err != nil {
			fmt.Fprintf(os.Stderr, "Command failed: %v\n", err)
		}
	}()
}

func (c *windowsServerController) OpenServerFolder() {
	_ = exec.Command("explorer.exe", c.options.root).Start()
}

func (c *windowsServerController) runtimeDetails() (serverPanelState, string, int, time.Time, string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	pid := 0
	if c.cmd != nil && c.cmd.Process != nil {
		pid = c.cmd.Process.Pid
	} else if c.serviceManaged {
		return c.state, c.lastError, c.servicePID, c.serviceStartedAt, c.activity
	}
	return c.state, c.lastError, pid, c.startedAt, c.activity
}

// BeginSignedServerInstallation starts a separate elevated, explicitly
// authorized worker and exits this UI. It never launches an installer inside
// the API or replaceable Server directory.
func (c *windowsServerController) BeginSignedServerInstallation(){
 c.refreshServiceState()
 c.mu.Lock()
 managed:=c.serviceManaged
 busy:=c.updateInFlight || c.repairInFlight || c.doctorInFlight
 c.mu.Unlock()
 if busy { c.ui.say(toneWarn,"Something else is still running. Try again when it's done."); return }
 if !managed {
  // Updates install through the Windows service's own updater, so switch first.
  c.ui.ask("Updating needs Cluster to run as a Windows service, which also starts it with Windows. Switch and update now? Windows asks for administrator approval.","Switch and update",false,func(){
   c.mu.Lock(); c.updateInFlight=true; c.mu.Unlock()
   go c.switchToService(true)
  })
  return
 }
 if loadNativePanelPreferences(c.options.root).UpdateChannel=="development" {
  c.launchSignedServerInstall()
  return
 }
 if requireOwnedUpdateBroker(c.options.root)!=nil || updateBrokerStale(c.options.root) {
  // Installs without the updater service, or with an older copy of it, get
  // it set up once; later releases refresh it themselves.
  c.mu.Lock(); c.updateInFlight=true; c.mu.Unlock()
  c.ui.postState()
  go func(){
   c.reportServerUpdateProgress("Setting up updates, approve the Windows prompt")
   if err:=setUpUpdateBroker(c.ui.hwnd,c.options.root);err!=nil{
    c.mu.Lock(); c.updateInFlight=false; c.mu.Unlock()
    c.reportServerUpdateResult("Updates weren't set up: "+err.Error())
    return
   }
   c.installViaBroker()
  }()
  return
 }
 c.mu.Lock(); c.updateInFlight=true; c.mu.Unlock()
 c.ui.postState()
 go c.installViaBroker()
}

// installViaBroker opens the updater window, a separate process running from
// outside the Server folder, and closes this panel: the panel runs from the
// files being replaced. The updater window queues the install, shows its
// progress and reopens the panel when it's done.
func (c *windowsServerController) installViaBroker() {
 if err:=launchUpdateProgressWindow(c.options.root,true);err!=nil{
  c.mu.Lock(); c.updateInFlight=false; c.mu.Unlock()
  c.ui.postState()
  c.reportServerUpdateResult("The updater couldn't open: "+err.Error())
  return
 }
 procPostMessageW.Call(c.ui.hwnd,wmAppExit,0,0)
}

// switchToService stops the interactive Server, installs the
// Windows Service (elevated), then hands over to the supervised updater. Any
// failure starts the interactive Server again and says why.
func (c *windowsServerController) switchToService(installAfter bool) {
 restart:=func(message string){
  c.mu.Lock(); c.updateInFlight=false; c.mu.Unlock()
  c.reportServerUpdateResult(message)
  c.Start(false)
 }
 c.reportServerUpdateProgress("Stopping Cluster to switch")
 c.StopAndWait(serverUpdateStopTimeout)
 if state,_:=c.snapshot(); state!=panelStopped && state!=panelError {
  restart("Cluster did not stop, so nothing was changed.")
  return
 }
 c.reportServerUpdateProgress("Setting up the Windows service, approve the Windows prompt")
 if err:=runSelfElevatedAndWait(c.ui.hwnd,"--root",c.options.root,"--service-install");err!=nil{
  if errors.Is(err,errElevationDeclined){ restart("Switch cancelled. Cluster is running in this window again.") } else { restart("The Windows Service could not be installed ("+err.Error()+"). Cluster is running in this window again.") }
  return
 }
 c.refreshServiceState()
 c.mu.Lock(); managed:=c.serviceManaged; c.mu.Unlock()
 if !managed {
  restart("The Windows Service was not found after installation. Cluster is running in this window again.")
  return
 }
 if !installAfter {
  c.mu.Lock(); c.updateInFlight=false; c.mu.Unlock()
  c.ui.setWorking("")
  c.ui.refreshFacts()
  c.ui.say(toneOK,"Cluster now runs as a Windows service.")
  return
 }
 c.reportServerUpdateProgress("Starting the update")
 c.installViaBroker()
}

func (c *windowsServerController) launchSignedServerInstall() {
 prefs:=loadNativePanelPreferences(c.options.root)
 channel:=prefs.UpdateChannel
 if channel!="development"{channel="main"}
 if err:=launchNativeServerUpdate(c.options.root,channel);err!=nil{
  c.reportServerUpdateResult("The updater couldn't open, so nothing changed: "+err.Error())
  return
 }
 // The SCM owner remains alive until the independent worker stops it.
 procPostMessageW.Call(c.ui.hwnd,wmAppExit,0,0)
}

// StageServerUpdate downloads a signed, hash-verified Server installer only.
// No update can be executed or applied by this action.
func (c *windowsServerController) StageServerUpdate() {
	c.mu.Lock()
	if c.updateInFlight { c.mu.Unlock(); return }
	c.updateInFlight = true
	c.mu.Unlock()
	c.ui.postState()
	go func() {
		message, release := c.stageServerUpdate()
		// Clear the busy flag before offering install, so the install step
		// that follows doesn't see this download as still running.
		c.mu.Lock(); c.updateInFlight = false; c.mu.Unlock()
		if release != "" { c.reportServerUpdateInstallOffer(release) } else { c.reportServerUpdateResult(message) }
	}()
}

func (c *windowsServerController) stageServerUpdate() (problem, release string) {
	prefs := loadNativePanelPreferences(c.options.root)
	channel := prefs.UpdateChannel
	if channel != "development" { channel = "main" }
	if existing, err := inspectStagedServerUpdate(c.options.root, channel); err == nil {
		return "", existing.Release
	}
	feed := configuredUpdateManifestURL(c.options.root)
	if feed == "" {
		return "No update feed is set up for the " + channel + " channel.", ""
	}
	c.reportServerUpdateProgress("Downloading the update")
	if _, err := stageServerUpdate(c.options.root, feed, channel, func(percent int) { c.reportServerUpdateProgress(fmt.Sprintf("Downloading the update, %d%%", percent)) }); err != nil {
		return fmt.Sprintf("The update couldn't be downloaded or verified: %v", err), ""
	}
	candidate, err := inspectStagedServerUpdate(c.options.root, channel)
	if err != nil {
		return fmt.Sprintf("The downloaded update failed verification, so it won't be installed: %v", err), ""
	}
	return "", candidate.Release
}

func (c *windowsServerController) OpenSettings() {
	if activeSettingsWindow != nil && activeSettingsWindow.hwnd != 0 {
		procShowWindow.Call(activeSettingsWindow.hwnd, swShow)
		procSetForegroundWindow.Call(activeSettingsWindow.hwnd)
		return
	}
	if err := openWindowsServerSettings(c); err != nil {
		c.ui.say(toneWarn, "Settings couldn't open: "+err.Error())
	}
}

func (c *windowsServerController) observeLog(line string) {
	trimmed := strings.TrimSpace(line)
	ready := false
	candidate := ""
	if strings.HasPrefix(trimmed, "Web:") {
		candidate = strings.TrimSpace(strings.TrimPrefix(trimmed, "Web:"))
	} else if strings.HasPrefix(trimmed, "Ready:") {
		candidate = strings.TrimSpace(strings.TrimPrefix(trimmed, "Ready:"))
		ready = true
	}
	if candidate != "" && (strings.HasPrefix(candidate, "http://") || strings.HasPrefix(candidate, "https://")) {
		c.mu.Lock()
		c.webURL = strings.Fields(candidate)[0]
		c.mu.Unlock()
		c.ui.postState()
	}
	if ready {
		state, _ := c.snapshot()
		if state == panelStarting {
			// Interactive mode must settle the same immutable staged network
			// transaction as the Windows Service. Previously only the SCM path
			// called verifyNativeNetworkDeployment, leaving interactive installs
			// permanently blocked by NETWORK_DEPLOYMENT_PENDING even after a
			// successful restart. Never mark a mismatched config verified.
			if err := verifyNativeNetworkDeployment(c.options.root); err != nil {
				fmt.Fprintf(os.Stderr, "Native network startup verification refused: %v\n", err)
				recordLauncherEmergency(c.options.root, nativealerts.NetworkRollbackBlocked)
				c.failActiveAuthorizedRestart()
				c.RequestStop()
				return
			}
			c.mu.Lock()
			restartID := c.authorizedRestartID
			c.authorizedRestartID = ""
			c.mu.Unlock()
			if restartID != "" {
				if err := writeNativeRestartReceipt(c.options.root, restartID, "ready"); err != nil {
					fmt.Fprintf(os.Stderr, "Cannot publish interactive restart readiness: %v\n", err)
				}
			}
			fmt.Printf("[%s] Cluster Server is ready.\n", time.Now().Format("15:04:05"))
			c.transition(panelRunning, "")
		}
	}
}

func (c *windowsServerController) transition(state serverPanelState, lastError string) {
	c.mu.Lock()
	c.state = state
	c.lastError = lastError
	if state == panelRunning && c.startedAt.IsZero() {
		c.startedAt = time.Now()
		c.activity = "Serving requests"
		c.startupTimedOut = false
	}
	if state == panelRunning || state == panelStopped || state == panelError {
		if c.readinessTimer != nil {
			c.readinessTimer.Stop()
			c.readinessTimer = nil
		}
	}
	if state == panelStopped || state == panelError {
		c.startedAt = time.Time{}
		c.activity = ""
	}
	c.mu.Unlock()
	c.ui.postState()
}

func (c *windowsServerController) setActivity(activity string) {
	c.mu.Lock()
	c.activity = activity
	c.mu.Unlock()
	c.ui.postState()
}

func (c *windowsServerController) snapshot() (serverPanelState, string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.state, c.lastError
}

func rgbColor(r, g, b byte) uint32 {
	// COLORREF is stored as 0x00BBGGRR.
	return uint32(r) | uint32(g)<<8 | uint32(b)<<16
}

func loadClusterServerIcon(root string) uintptr {
	for _, path := range []string{
		filepath.Join(root, "cluster-icon.ico"),
		filepath.Join(root, "assets", "cluster-icon.ico"),
		filepath.Join(root, "apps", "desktop", "Assets", "cluster.ico"),
	} {
		if !fileExists(path) {
			continue
		}
		handle, _, _ := procLoadImageW.Call(0, uintptr(unsafe.Pointer(utf16(path))), imageIcon, 0, 0, lrLoadFromFile)
		if handle != 0 {
			return handle
		}
	}
	return 0
}

func applyImmersiveDarkMode(hwnd uintptr, enabled bool) {
	value := int32(0)
	if enabled {
		value = 1
	}
	// DWMWA_USE_IMMERSIVE_DARK_MODE is 20 on supported Windows 10/11 builds.
	procDwmSetWindowAttribute.Call(hwnd, 20, uintptr(unsafe.Pointer(&value)), unsafe.Sizeof(value))
	theme := utf16("")
	if enabled {
		theme = utf16("DarkMode_Explorer")
	}
	procSetWindowTheme.Call(hwnd, uintptr(unsafe.Pointer(theme)), 0)
}

func setUnicodeClipboardText(owner uintptr, text string) error {
	opened, _, err := procOpenClipboard.Call(owner)
	if opened == 0 {
		return fmt.Errorf("OpenClipboard failed: %v", err)
	}
	defer procCloseClipboard.Call()
	if result, _, clearErr := procEmptyClipboard.Call(); result == 0 {
		return fmt.Errorf("EmptyClipboard failed: %v", clearErr)
	}
	encoded, encodeErr := syscall.UTF16FromString(text)
	if encodeErr != nil {
		return fmt.Errorf("clipboard text contains an embedded NUL")
	}
	bytes := uintptr(len(encoded) * 2)
	hMem, _, allocErr := procGlobalAlloc.Call(gmemMoveable, bytes)
	if hMem == 0 {
		return fmt.Errorf("GlobalAlloc failed: %v", allocErr)
	}
	locked, _, lockErr := procGlobalLock.Call(hMem)
	if locked == 0 {
		procGlobalFree.Call(hMem)
		return fmt.Errorf("GlobalLock failed: %v", lockErr)
	}
	dst := unsafe.Slice((*uint16)(unsafe.Pointer(locked)), len(encoded))
	copy(dst, encoded)
	procGlobalUnlock.Call(hMem)
	if result, _, setErr := procSetClipboardData.Call(cfUnicodeText, hMem); result == 0 {
		procGlobalFree.Call(hMem)
		return fmt.Errorf("SetClipboardData failed: %v", setErr)
	}
	// Clipboard owns hMem after SetClipboardData succeeds.
	return nil
}

func panelStateLabel(state serverPanelState) string {
	switch state {
	case panelStarting:
		return "Starting"
	case panelRunning:
		return "Running"
	case panelStopping:
		return "Stopping"
	case panelError:
		return "Error"
	default:
		return "Stopped"
	}
}

func installWindowsOutputCapture(root string, ui *windowsControlPanel) (func(), error) {
	logs := filepath.Join(root, "data", "system", "logs")
	if err := os.MkdirAll(logs, 0o755); err != nil {
		return nil, err
	}
	logPath := filepath.Join(logs, "windows-server.log")
	logFile, err := openNativeLineLogWriter(logPath, 32*1024*1024, 4)
	if err != nil {
		return nil, err
	}
	reader, writer, err := os.Pipe()
	if err != nil {
		_ = logFile.Close()
		return nil, err
	}
	originalOut, originalErr := os.Stdout, os.Stderr
	os.Stdout, os.Stderr = writer, writer
	_, _ = fmt.Fprintf(logFile, "\n===== Cluster Server %s session %s =====\n", displayReleaseVersion(root), time.Now().Format(time.RFC3339))
	drained := make(chan struct{})
	go func() {
		defer close(drained)
		if err := scanBoundedNativeLines(reader, func(raw string) {
			line := redactNativeLogLine(raw)
			_, _ = fmt.Fprintln(logFile, line)
			ui.controller.observeLog(line)
			ui.postLog(line)
		}); err != nil {
			ui.postLog("Native output capture stopped after an I/O error: " + err.Error())
		}
	}()
	return func() {
		os.Stdout, os.Stderr = originalOut, originalErr
		_ = writer.Close()
		select {
		case <-drained:
		case <-time.After(time.Second):
		}
		_ = reader.Close()
		_ = logFile.Close()
	}, nil
}

func createControl(className, text string, style uint32, x, y, width, height int32, parent uintptr, id int, instance uintptr) (uintptr, error) {
	handle, _, err := procCreateWindowExW.Call(
		0,
		uintptr(unsafe.Pointer(utf16(className))),
		uintptr(unsafe.Pointer(utf16(text))),
		uintptr(style),
		uintptr(x), uintptr(y), uintptr(width), uintptr(height),
		parent, uintptr(id), instance, 0,
	)
	if handle == 0 {
		return 0, fmt.Errorf("could not create native %s control: %v", className, err)
	}
	return handle, nil
}

func createWindowsFont(height, weight int32, face string) uintptr {
	handle, _, _ := procCreateFontW.Call(
		uintptr(height), 0, 0, 0, uintptr(weight), 0, 0, 0,
		1, 0, 0, 5, 0,
		uintptr(unsafe.Pointer(utf16(face))),
	)
	return handle
}

func moveWindow(hwnd uintptr, x, y, width, height int32) {
	if hwnd == 0 {
		return
	}
	procMoveWindow.Call(hwnd, uintptr(x), uintptr(y), uintptr(width), uintptr(height), 1)
}

func enableWindow(hwnd uintptr, enabled bool) {
	value := uintptr(0)
	if enabled {
		value = 1
	}
	procEnableWindow.Call(hwnd, value)
}

func setWindowText(hwnd uintptr, value string) {
	if hwnd == 0 {
		return
	}
	procSetWindowTextW.Call(hwnd, uintptr(unsafe.Pointer(utf16(value))))
}

func getWindowText(hwnd uintptr) string {
	if hwnd == 0 {
		return ""
	}
	length, _, _ := procGetWindowTextLength.Call(hwnd)
	if length == 0 {
		return ""
	}
	buffer := make([]uint16, int(length)+1)
	procGetWindowTextW.Call(hwnd, uintptr(unsafe.Pointer(&buffer[0])), uintptr(len(buffer)))
	return syscall.UTF16ToString(buffer)
}

func utf16(value string) *uint16 {
	pointer, _ := syscall.UTF16PtrFromString(value)
	return pointer
}

func messageBox(hwnd uintptr, title, text string, flags uintptr) uintptr {
	result, _, _ := procMessageBoxW.Call(
		hwnd,
		uintptr(unsafe.Pointer(utf16(text))),
		uintptr(unsafe.Pointer(utf16(title))),
		flags,
	)
	return result
}

// processStartTime reads when a process started, for the service's uptime.
func processStartTime(pid int) time.Time {
	if pid <= 0 { return time.Time{} }
	handle, _, _ := procOpenProcess.Call(0x1000, 0, uintptr(pid)) // PROCESS_QUERY_LIMITED_INFORMATION
	if handle == 0 { return time.Time{} }
	defer procCloseHandle.Call(handle)
	var creation, exit, kernel, user syscall.Filetime
	if ok, _, _ := kernel32.NewProc("GetProcessTimes").Call(handle, uintptr(unsafe.Pointer(&creation)), uintptr(unsafe.Pointer(&exit)), uintptr(unsafe.Pointer(&kernel)), uintptr(unsafe.Pointer(&user))); ok == 0 {
		return time.Time{}
	}
	return time.Unix(0, creation.Nanoseconds())
}

// controlService runs a Start/Stop/Restart against the Windows Service. If
// Windows refuses because this account can't control services yet, it asks
// for administrator approval once (which also grants control for next time).
// Any failure is shown, not just logged.
func (c *windowsServerController) controlService(action string, run func() error) {
	verb := map[string]string{"start": "Starting", "stop": "Stopping", "restart": "Restarting"}[action]
	c.setActivity(verb + " the Windows Service…")
	err := run()
	if err != nil && isAccessDenied(err) {
		c.setActivity(verb + " the Windows Service… approve the administrator prompt.")
		err = runSelfElevatedAndWait(c.ui.hwnd, "--root", c.options.root, "--service-control", action)
	}
	c.refreshServiceState()
	if err == nil {
		c.setActivity("")
		return
	}
	message := fmt.Sprintf("Couldn't %s Cluster: %v", action, err)
	if errors.Is(err, errElevationDeclined) {
		message = fmt.Sprintf("Cluster wasn't %s. Windows needs administrator approval for that.", map[string]string{"start": "started", "stop": "stopped", "restart": "restarted"}[action])
	}
	c.ui.say(toneWarn, message)
}
