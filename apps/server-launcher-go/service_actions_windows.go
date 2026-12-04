//go:build windows

package main

import "fmt"

func runPlatformServiceAction(root string, service, install, remove bool) error {
	count := 0
	for _, v := range []bool{service, install, remove} {
		if v {
			count++
		}
	}
	if count != 1 {
		return fmt.Errorf("select exactly one Windows Service mode")
	}
	if service {
		return runWindowsService(root)
	}
	relaunched, err := ensureWindowsAdministrator()
	if err != nil {
		return err
	}
	if relaunched {
		return nil
	}
	if install {
		if err := installClusterService(root); err != nil { return err }
		// Explicit local UAC service installation is the trusted moment to
		// provision the independent, protected LocalSystem update broker.
		return installUpdateBroker(root)
	}
	return removeClusterService()
}

func runPlatformServiceControl(action string) error { return runServiceControl(action) }
