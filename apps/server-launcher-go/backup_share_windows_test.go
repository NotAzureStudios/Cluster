//go:build windows

package main

import (
	"strings"
	"testing"
)

func TestSigningInToANASExplainsWhatWentWrong(t *testing.T) {
	for code, want := range map[uintptr]string{53: "nas didn't answer", 67: "nas has no folder called backups", 1326: "didn't accept that user and password"} {
		if err := shareProblem(`\\nas\backups`, code); err == nil || !strings.Contains(err.Error(), want) { t.Errorf("%d: %v", code, err) }
	}
	if err := shareProblem(`\\nas\backups`, 0); err != nil { t.Fatal(err) }
	for _, input := range []string{`{}`, `{"share":"C:\\Windows"}`, `{"share":"\\\\nas\\backups\\deep"}`, `nonsense`} {
		if err := openShare(strings.NewReader(input)); err == nil { t.Errorf("%s was tried", input) }
	}
	if err := openShare(strings.NewReader(`{"share":"\\\\cluster-test.invalid\\backups","username":"u","password":"p"}`)); err == nil || strings.Contains(err.Error(), "p\"") { t.Fatalf("%v", err) }
}
