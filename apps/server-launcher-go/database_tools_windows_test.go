//go:build windows

package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

// The PostgreSQL that installs with Cluster really has what a backup runs.
func TestTheInstalledPostgreSQLCanBackUp(t *testing.T) {
	if os.Getenv("GITHUB_ACTIONS") == "" { t.Skip("downloads PostgreSQL") }
	root := t.TempDir()
	if err := installPostgresRuntime(root, filepath.Join(root, "runtime", "postgresql")); err != nil { t.Fatal(err) }
	for _, tool := range []string{"psql", "pg_dump", "pg_restore"} {
		out, err := exec.Command(filepath.Join(root, "runtime", "postgresql", "bin", tool+".exe"), "--version").CombinedOutput()
		if err != nil { t.Fatalf("%s: %v %s", tool, err, out) }
		t.Logf("%s", out)
	}
}
