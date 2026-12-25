//go:build !windows

package main

import "errors"

func beginGoBack(string) error { return errors.New("going back a version needs Windows") }
func runGoBack(string) error   { return errors.New("going back a version needs Windows") }
