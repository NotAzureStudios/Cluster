//go:build !windows

package main

import "errors"

func openShareFromStdin() error { return errors.New("signing in to a network folder needs Windows") }
