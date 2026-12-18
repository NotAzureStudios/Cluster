//go:build !windows

package main

import (
	"os"
	"path/filepath"
	"strings"
)

// editorHasProjectOpen looks for a process whose command line names the project.
func editorHasProjectOpen(_, projectFile string) bool {
	entries, _ := os.ReadDir("/proc")
	for _, entry := range entries {
		data, err := os.ReadFile(filepath.Join("/proc", entry.Name(), "cmdline"))
		if err == nil && strings.Contains(string(data), projectFile) && strings.Contains(string(data), "UnrealEditor") {
			return true
		}
	}
	return false
}

// registeredEngines: source builds register in ~/.config/Epic/UnrealEngine/Install.ini.
func registeredEngines() map[string]string {
	engines := map[string]string{}
	home, _ := os.UserHomeDir()
	data, err := os.ReadFile(filepath.Join(home, ".config", "Epic", "UnrealEngine", "Install.ini"))
	if err != nil {
		return engines
	}
	inSection := false
	for _, line := range strings.Split(string(data), "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "[") {
			inSection = line == "[Installations]"
			continue
		}
		if name, dir, ok := strings.Cut(line, "="); ok && inSection {
			engines[name] = dir
		}
	}
	return engines
}
