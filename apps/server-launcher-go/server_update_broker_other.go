//go:build !windows

package main

import "errors"

func runUpdateBrokerService(root string) error {
	return errors.New("Cluster Update Broker requires Windows SCM")
}
func installUpdateBroker(root string) error {
	return errors.New("Cluster Update Broker installation requires Windows SCM")
}
func clearStaleServerUpdate(root string) error {
	return errors.New("Cluster Server updates are cleared on Windows")
}
func removeUpdateBroker(root string) error {
	return errors.New("Cluster Update Broker removal requires Windows SCM")
}

func ensureWindowsAdministrator() (bool,error) {
	return false,errors.New("Windows administrator elevation is unavailable on this platform")
}
