//go:build !windows

package main

import "errors"

func beginGoBack(string, string) error { return errors.New("going back a version needs Windows") }
func runGoBack(string, string) error   { return errors.New("going back a version needs Windows") }
func resetSignIn(string, string) error { return errors.New("resetting a sign-in from here needs Windows") }
