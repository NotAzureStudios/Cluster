//go:build windows

package main

// What the Server Manager's buttons do.
import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

func (c *windowsServerController) busy() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.updateInFlight || c.doctorInFlight || c.repairInFlight
}

func (c *windowsServerController) setBusy(busy bool) {
	c.mu.Lock()
	c.repairInFlight = busy
	c.mu.Unlock()
	c.ui.postState()
}

func (c *windowsServerController) OpenWeb(page string) {
	c.mu.Lock()
	target := c.webURL
	c.mu.Unlock()
	if target == "" {
		target = "http://127.0.0.1:3000"
		if plan, err := configuredNativeNetwork(c.options.root); err == nil {
			scheme := "http"
			if plan.TLSCertFile != "" { scheme = "https" }
			target = fmt.Sprintf("%s://localhost:%d", scheme, plan.WebPort)
		}
	}
	if page != "" { target = strings.TrimRight(target, "/") + "/#serverConfig/" + page }
	_ = exec.Command("rundll32.exe", "url.dll,FileProtocolHandler", target).Start()
}

func (c *windowsServerController) OpenLogs() { openInExplorer(filepath.Join(c.options.root, "data", "system", "logs")) }

// peopleWarning is what stopping or restarting means for whoever is in Cluster.
func (c *windowsServerController) peopleWarning() string {
	c.ui.mu.Lock()
	overview := c.ui.facts.Overview
	c.ui.mu.Unlock()
	if overview == nil || overview.People == 0 { return "Nobody is online." }
	if overview.People == 1 { return "1 person is online." }
	return fmt.Sprintf("%d people are online.", overview.People)
}

func (c *windowsServerController) ConfirmStop() {
	if state, _ := c.snapshot(); state != panelRunning && state != panelStarting { return }
	c.ui.ask("Stop Cluster? "+c.peopleWarning(), "Stop", true, c.RequestStop)
}

func (c *windowsServerController) ConfirmRestart() {
	if state, _ := c.snapshot(); state != panelRunning && state != panelStarting { c.Restart(); return }
	c.ui.ask("Restart Cluster? It's back in about a minute. "+c.peopleWarning(), "Restart", false, c.Restart)
}

/* ---- Updates ---- */

// UpdateAction is the Updates row's button: whatever the update needs next.
func (c *windowsServerController) UpdateAction() {
	rows, facts := c.ui.snapshotRows()
	switch rows[rowUpdates].Action {
	case "Set up":
		if !facts.Service { c.offerService(); return }
		c.ui.ask("Set up automatic updates? They install overnight, or whenever you choose. Windows asks for administrator approval once.", "Set up", false, func() { go c.setUpUpdater() })
	case "Fix it": c.FixEverything()
	case "Install": c.offerUpdate(facts.Update.Release, c.BeginSignedServerInstallation)
	case "Update": c.offerUpdate(facts.AvailableName, func() { c.ui.installAfterStage = true; c.StageServerUpdate() })
	default: c.CheckForUpdates()
	}
}

func (c *windowsServerController) offerService() {
	c.ui.ask("Run Cluster as a Windows service? It starts with Windows, keeps running when you sign out, and updates by itself. Windows asks for administrator approval once.", "Set up", false, func() {
		c.mu.Lock(); c.updateInFlight = true; c.mu.Unlock()
		go c.switchToService(false)
	})
}

func (c *windowsServerController) setUpUpdater() {
	c.setBusy(true)
	c.ui.setWorking("Setting up updates, approve the Windows prompt")
	err := setUpUpdateBroker(c.ui.hwnd, c.options.root)
	c.ui.setWorking("")
	c.setBusy(false)
	c.ui.refreshFacts()
	if err != nil { c.ui.say(toneWarn, "Updates weren't set up: "+err.Error()); return }
	c.ui.say(toneOK, "Automatic updates are set up.")
}

// offerUpdate says what the release brings before anything goes offline.
func (c *windowsServerController) offerUpdate(release string, install func()) {
	c.setBusy(true)
	go func() {
		installed := strings.TrimPrefix(displayReleaseVersion(c.options.root), "v")
		text := fmt.Sprintf("Update to %s? Cluster backs up, installs and restarts, which takes a few minutes. %s", release, c.peopleWarning())
		if changes := releaseChanges(installed, release); len(changes) > 0 { text += "\r\n\r\n•  " + strings.Join(changes, "\r\n•  ") }
		c.setBusy(false)
		c.ui.ask(text, "Update", false, install)
	}()
}

func (c *windowsServerController) CheckForUpdates() { c.checkForUpdates(true) }

func (c *windowsServerController) checkForUpdates(asked bool) {
	c.mu.Lock()
	if c.updateInFlight { c.mu.Unlock(); return }
	c.updateInFlight = asked
	c.mu.Unlock()
	if asked { c.ui.setWorking("Checking for updates") }
	go func() {
		result := checkUpdateManifest(c.options.root)
		if asked {
			c.mu.Lock(); c.updateInFlight = false; c.mu.Unlock()
			c.ui.setWorking("")
			fmt.Println(result.Message)
		}
		c.ui.mu.Lock()
		c.ui.facts.AvailableName = ""
		if result.Available && result.DownloadURL != "" { c.ui.facts.AvailableName = firstText(result.Release, "A newer version") }
		c.ui.mu.Unlock()
		if !asked { c.ui.postState(); return }
		switch {
		case result.Available: c.ui.postState(); c.UpdateAction()
		case result.ManualReleaseURL != "":
			c.ui.ask("A newer version is published, but this server can't update by itself yet. Open its download page?", "Open", false, func() {
				_ = exec.Command("rundll32.exe", "url.dll,FileProtocolHandler", result.ManualReleaseURL).Start()
			})
		case result.Release != "": c.ui.say(toneOK, "Cluster is up to date.")
		default: c.ui.say(toneWarn, result.Message)
		}
	}()
}

// watchForUpdates looks quietly when the window opens and a few times a day.
func (c *windowsServerController) watchForUpdates(stop <-chan struct{}) {
	go func() {
		wait := 3 * time.Second
		for {
			select {
			case <-stop: return
			case <-time.After(wait):
			}
			c.checkForUpdates(false)
			wait = 6 * time.Hour
		}
	}()
}

func (ui *windowsControlPanel) handleUpdateResult() {
	ui.updateMu.Lock()
	result := ui.updateResult
	ui.updateResult = updateCheckResult{}
	ui.updateMu.Unlock()
	ui.refreshFacts()
	if result.Available {
		if ui.installAfterStage { ui.installAfterStage = false; ui.controller.BeginSignedServerInstallation(); return }
		ui.controller.offerUpdate(result.Release, ui.controller.BeginSignedServerInstallation)
		return
	}
	ui.installAfterStage = false
	if result.Message != "" { ui.say(toneWarn, result.Message) }
}

func (c *windowsServerController) reportServerUpdateResult(message string) { c.postUpdateResult(updateCheckResult{Message: message}) }
func (c *windowsServerController) reportServerUpdateInstallOffer(release string) { c.postUpdateResult(updateCheckResult{Available: true, Release: release}) }

func (c *windowsServerController) postUpdateResult(result updateCheckResult) {
	c.ui.setWorking("")
	c.ui.updateMu.Lock()
	c.ui.updateResult = result
	c.ui.updateMu.Unlock()
	procPostMessageW.Call(c.ui.hwnd, wmAppUpdate, 0, 0)
}

func (c *windowsServerController) reportServerUpdateProgress(message string) { c.ui.setWorking(message) }

/* ---- Going back a version ---- */

func (c *windowsServerController) ConfirmGoBack() {
	kept := previousVersions(c.options.root)
	if len(kept) == 0 { c.ui.say(toneWarn, "There's no earlier version on this server to go back to."); return }
	if len(kept) == 1 { c.confirmGoBackTo(kept[0]); return }
	titles := make([]string, len(kept))
	for i, version := range kept { titles[i] = version.Release + "  ·  as it was " + lowerFirst(dayAndTime(version.SavedAt, time.Now())) }
	c.ui.pick(c.ui.rowAction[rowVersions], titles, func(i int) { c.confirmGoBackTo(kept[i]) })
}

func (c *windowsServerController) confirmGoBackTo(target previousServerVersion) {
	when := lowerFirst(dayAndTime(target.SavedAt, time.Now()))
	c.ui.ask(fmt.Sprintf("Go back to %s? Cluster returns to how it was %s. Anything added since then is set aside, not kept in Cluster. %s", target.Release, when, c.peopleWarning()), "Go back", true, func() {
		c.setBusy(true)
		go func() {
			c.ui.setWorking("Going back to " + target.Release + ", approve the Windows prompt")
			err := runSelfElevatedAndWait(c.ui.hwnd, "--root", c.options.root, "--go-back", "--go-back-version", target.ID)
			c.ui.setWorking("")
			c.setBusy(false)
			if errors.Is(err, errElevationDeclined) { c.ui.say(toneOff, "Nothing changed. Windows needs administrator approval for that."); return }
			if err != nil { c.ui.say(toneWarn, "Cluster didn't go back: "+err.Error()) }
		}()
	})
}

/* ---- Restoring a backup ---- */

func (ui *windowsControlPanel) chooseBackup() {
	c := ui.controller
	settings, err := readServerSettings(c.options.root)
	if err != nil { ui.say(toneWarn, "Cluster's settings couldn't be read: "+err.Error()); return }
	backups := listServerBackups(serverBackupsDirectory(c.options.root, settings))
	if len(backups) == 0 { ui.say(toneWarn, "There are no backups on this server yet."); return }
	backups = backups[:min(len(backups), 15)]
	titles := make([]string, len(backups))
	for i, backup := range backups {
		titles[i] = strings.Join([]string{dayAndTime(backup.CreatedAt, time.Now()), "Cluster " + backup.Version, formatBytesCompact(uint64(backup.SizeBytes))}, "  ·  ")
		if backup.Tested { titles[i] += "  ·  tested" }
	}
	ui.pick(ui.rowAction[rowBackup], titles, func(i int) { c.confirmRestore(backups[i]) })
}

func (c *windowsServerController) confirmRestore(backup serverBackup) {
	when := lowerFirst(dayAndTime(backup.CreatedAt, time.Now()))
	c.ui.ask(fmt.Sprintf("Restore the backup from %s? Everything added or changed since then is replaced. Cluster restarts, and puts today's data back if the restore fails. %s", when, c.peopleWarning()), "Restore", true, func() {
		if err := requestServerRestore(c.options.root, backup.File); err != nil { c.ui.say(toneWarn, "The restore couldn't be started: "+err.Error()); return }
		c.ui.setWorking("")
		if state, _ := c.snapshot(); state == panelRunning { c.Restart() } else { c.Start(false) }
		go c.watchRestore(backup.File)
	})
}

func (c *windowsServerController) watchRestore(file string) {
	c.setActivity("Restoring the backup")
	for deadline := time.Now().Add(3 * time.Hour); time.Now().Before(deadline); time.Sleep(2 * time.Second) {
		if result, ok := readRestoreResult(c.options.root); ok && result.Backup == file { c.showRestoreResult(result); return }
	}
}

func (c *windowsServerController) showRestoreResult(result restoreResult) {
	_ = os.Remove(restoreResultPath(c.options.root))
	if result.OK { c.ui.say(toneOK, "The backup is restored."); return }
	c.ui.say(toneBad, result.Message)
}

// reportLastRestore covers a restore that finished while this window was closed.
func (c *windowsServerController) reportLastRestore() {
	if result, ok := readRestoreResult(c.options.root); ok && time.Since(result.AppliedAt) < 24*time.Hour { c.showRestoreResult(result) }
}

/* ---- Getting an owner back in ---- */

func runAccountRecovery(root string, args ...string) ([]byte, error) {
	node, _, cleanup, err := preparePlatformRuntime(root)
	if cleanup != nil { defer cleanup() }
	if err != nil { return nil, err }
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, node, append([]string{filepath.Join(root, "apps", "server", "dist", "scripts", "bootstrap-owner.js")}, args...)...)
	cmd.Dir = filepath.Join(root, "apps", "server")
	configureChildProcess(cmd)
	cmd.Env = prependPath(mergeEnvironment(os.Environ(), readEnvFile(filepath.Join(root, "apps", "server", ".env"))), filepath.Dir(node))
	var out, problem bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &problem
	if err := cmd.Run(); err != nil { return nil, errors.New(firstText(lastLine(redactNativeLogLine(problem.String())), err.Error())) }
	return []byte(lastLine(out.String())), nil
}

func (c *windowsServerController) ChooseOwnerToReset() {
	c.setBusy(true)
	go func() {
		output, err := runAccountRecovery(c.options.root, "--list")
		c.setBusy(false)
		var accounts []struct { Username string `json:"username"`; Owner bool `json:"owner"` }
		if err == nil { err = json.Unmarshal(output, &accounts) }
		if err != nil { c.ui.say(toneWarn, "The accounts couldn't be read: "+err.Error()); return }
		titles := make([]string, len(accounts))
		for i, account := range accounts {
			titles[i] = account.Username + "  ·  admin"
			if account.Owner { titles[i] = account.Username + "  ·  owner" }
		}
		c.ui.pick(c.ui.more, titles, func(i int) {
			name := accounts[i].Username
			c.ui.ask(fmt.Sprintf("Reset sign-in for %s? They're signed out everywhere and get a temporary password, shown once. Windows asks for administrator approval.", name), "Reset", true, func() {
				c.setBusy(true)
				go func() {
					err := runSelfElevatedAndWait(c.ui.hwnd, "--root", c.options.root, "--reset-sign-in", name)
					c.setBusy(false)
					if errors.Is(err, errElevationDeclined) { c.ui.say(toneOff, "Nothing changed. Windows needs administrator approval for that.") } else if err != nil { c.ui.say(toneWarn, "The sign-in wasn't reset: "+err.Error()) }
				}()
			})
		})
	}()
}

// resetSignIn runs with administrator approval. The password is shown by this
// process alone: it's never written to a file or a log.
func resetSignIn(root, username string) error {
	if elevated, err := windowsProcessElevated(); err != nil || !elevated { return errors.New("resetting a sign-in needs administrator approval") }
	output, err := runAccountRecovery(root, username, "--json")
	if err != nil { return err }
	var credential struct { Username string `json:"username"`; TemporaryPassword string `json:"temporaryPassword"` }
	if err := json.Unmarshal(output, &credential); err != nil || credential.TemporaryPassword == "" { return errors.New("Cluster didn't return a password") }
	messageBox(0, "Temporary password", fmt.Sprintf("Sign in as %s with this temporary password. Cluster then asks for a new one.\r\n\r\n%s\r\n\r\nIt isn't shown again. Ctrl+C copies this message.", credential.Username, credential.TemporaryPassword), 0)
	return nil
}

/* ---- Outside access ---- */

func (c *windowsServerController) TestOutsideAccess() {
	c.ui.mu.Lock()
	overview := c.ui.facts.Overview
	c.ui.mu.Unlock()
	if overview == nil || overview.Address == "" { return }
	c.setBusy(true)
	go func() {
		check := testOutsideAccess(overview.Address, time.Now())
		c.ui.mu.Lock()
		c.ui.facts.Access = &check
		c.ui.mu.Unlock()
		c.setBusy(false)
	}()
}

/* ---- Fix it ---- */

type fixStep struct {
	name string
	// run returns what it changed, or "" when there was nothing to do.
	run func() (string, error)
}

// FixEverything checks each part Cluster needs, repairs what it can without
// touching data, and says what's left.
func (c *windowsServerController) FixEverything() {
	if c.busy() { return }
	c.setBusy(true)
	go func() {
		var fixed, left []string
		for _, step := range c.fixSteps() {
			c.ui.setWorking(step.name)
			changed, err := step.run()
			if err != nil { left = append(left, strings.TrimSuffix(err.Error(), ".")); fmt.Fprintf(os.Stderr, "%s failed: %v\n", step.name, err) } else if changed != "" { fixed = append(fixed, changed) }
		}
		c.ui.setWorking("")
		c.setBusy(false)
		c.refreshServiceState()
		c.ui.refreshFacts()
		switch {
		case len(left) > 0:
			text := "Still needs you: " + strings.Join(left, ". ") + "."
			if len(fixed) > 0 { text = "Fixed: " + strings.Join(fixed, ", ") + ".\r\n" + text }
			c.ui.say(toneWarn, text)
		case len(fixed) > 0: c.ui.say(toneOK, "Fixed: "+strings.Join(fixed, ", ")+".")
		default: c.ui.say(toneOK, "Everything checks out.")
		}
	}()
}

func (c *windowsServerController) fixSteps() []fixStep {
	root := c.options.root
	state, _ := c.snapshot()
	c.mu.Lock()
	managed := c.serviceManaged
	c.mu.Unlock()
	steps := []fixStep{}
	if managed {
		steps = append(steps, fixStep{"Checking the updater", func() (string, error) {
			changed := []string{}
			status := readWebUpdateStatus(root)
			if leftovers := blockingServerUpdateArtifacts(root); len(leftovers) > 0 && !serverUpdateWorkerRunning() && status.State != "blocked" {
				err := clearStaleServerUpdate(root)
				if isAccessDenied(err) { err = runSelfElevatedAndWait(c.ui.hwnd, "--root", root, "--update-clear") }
				if err != nil { return "", fmt.Errorf("an update that never finished couldn't be cleared: %w", err) }
				changed = append(changed, "an update that never finished")
			}
			if status.State == "blocked" { return "", errors.New("the last update stopped partway, and Cluster is paused so nothing is lost: "+status.Message) }
			if requireOwnedUpdateBroker(root) != nil || updateBrokerStale(root) {
				if err := setUpUpdateBroker(c.ui.hwnd, root); err != nil { return "", fmt.Errorf("automatic updates aren't set up: %w", err) }
				changed = append(changed, "automatic updates")
			}
			return strings.Join(changed, ", "), nil
		}})
	}
	if state != panelRunning {
		steps = append(steps, fixStep{"Checking ports", func() (string, error) { return "", portConflict(root) }})
		if fileExists(filepath.Join(root, ".cluster-installer-managed.json")) {
			steps = append(steps, fixStep{"Checking Cluster's files", func() (string, error) {
				report, err := repairManagedInstallation(root)
				repaired := 0
				for _, action := range report.Actions {
					fmt.Printf("%s: %s (%s)\n", action.Name, action.Detail, action.Status)
					if action.Status == "repaired" || action.Status == "restored" { repaired++ }
				}
				if err != nil || !report.Ready { return "", errors.New("some of Cluster's files are missing: run Cluster-Installer.exe again over this folder; your data stays") }
				if repaired > 0 { return plural(repaired, "file"), nil }
				return "", nil
			}})
		}
		steps = append(steps, fixStep{"Checking the database files", func() (string, error) {
			for _, check := range collectNativeOfflineDiagnostics(root).Checks { if check.Status == "fail" { return "", fmt.Errorf("%s: %s", check.Name, check.Detail) } }
			return "", nil
		}}, fixStep{"Starting Cluster", func() (string, error) {
			if !managed { c.setBusy(false); c.Start(false); c.setBusy(true); return "Cluster is starting", nil }
			err := startClusterService()
			if isAccessDenied(err) { err = runSelfElevatedAndWait(c.ui.hwnd, "--root", root, "--service-control", "start") }
			if err == nil { err = waitClusterService(serviceRunning, 2*time.Minute) }
			if err != nil { return "", fmt.Errorf("Cluster didn't start: %s", firstText(serviceFailure(filepath.Join(root, "data", "system", "logs", "windows-service.log")), err.Error())) }
			return "Cluster is running again", nil
		}})
		return steps
	}
	return append(steps, fixStep{"Checking the database", func() (string, error) {
		node, _, cleanup, err := preparePlatformRuntime(root)
		if cleanup != nil { defer cleanup() }
		if err == nil { err = runManagedDatabaseCommandContext(context.Background(), root, node, readEnvFile(filepath.Join(root, "apps", "server", ".env")), "doctor") }
		if err != nil { return "", errors.New("the database check found a problem, see the server log") }
		return "", nil
	}})
}

// portConflict names the program holding a port Cluster needs.
func portConflict(root string) error {
	plan, err := configuredNativeNetwork(root)
	if err != nil { return fmt.Errorf("the network settings aren't valid: %w", err) }
	owners, err := nativeListenerOwners()
	if err != nil { return nil }
	for _, port := range []int{plan.WebPort, plan.PublicAPIPort} {
		for _, listener := range owners { if listener.Port == port { return fmt.Errorf("port %d is used by %s", port, programName(int(listener.PID))) } }
	}
	return nil
}

func programName(pid int) string {
	command := exec.Command("tasklist", "/FI", fmt.Sprintf("PID eq %d", pid), "/FO", "CSV", "/NH")
	configureChildProcess(command)
	out, err := command.Output()
	if name, _, found := strings.Cut(strings.TrimPrefix(strings.TrimSpace(string(out)), `"`), `"`); err == nil && found { return name }
	return fmt.Sprintf("another program (process %d)", pid)
}
