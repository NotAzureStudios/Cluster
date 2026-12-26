package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Backups run psql, pg_dump and pg_restore by name. Until 3.0.1 the server was
// never told where they are, so no backup could work on an installed server.
func TestTheServerFindsItsOwnPostgreSQLTools(t *testing.T) {
	root := t.TempDir()
	tools := filepath.Join(root, "runtime", "postgresql", "bin")
	for _, dir := range []string{tools, filepath.Join(root, "bin")} {
		if err := os.MkdirAll(dir, 0o755); err != nil { t.Fatal(err) }
	}
	if err := os.WriteFile(filepath.Join(root, "bin", platformHostName()), []byte("host"), 0o755); err != nil { t.Fatal(err) }
	cmd, err := managedHostCommand(launcherOptions{root: root}, filepath.Join(root, "runtime", "node", "node"), nil, "")
	if err != nil { t.Fatal(err) }
	path := ""
	for _, item := range cmd.Env { if strings.HasPrefix(strings.ToUpper(item), "PATH=") { path = item[5:] } }
	ours, theirs := -1, -1
	for i, dir := range filepath.SplitList(path) {
		if dir == tools { ours = i }
		if theirs < 0 && dir == filepath.SplitList(os.Getenv("PATH"))[0] { theirs = i }
	}
	if ours < 0 || theirs < ours { t.Fatalf("tools at %d, the PC's own programs at %d: %s", ours, theirs, path) }
}

func TestAnUpdateThatIsAlreadyInstalledNeedsNothing(t *testing.T) {
	for _, state := range []webServerUpdateStatus{
		{State: "verified", Release: "3.0.0", Sequence: 300000000},
		{State: "verified", Release: "2.8.51", Sequence: 200800051},
		{State: "failed", Release: "2.8.51", FailedSequence: 200800051},
		{State: "recovered", Release: "2.8.51", FailedSequence: 200800051},
	} {
		if got := settledUpdate(state, 300000000, "3.0.0"); got.State != "installed" || !got.OK || got.Release != "3.0.0" || got.Available { t.Errorf("%+v became %+v", state, got) }
	}
	for _, state := range []webServerUpdateStatus{
		{State: "verified", Sequence: 300000001},
		{State: "recovered", FailedSequence: 300000001, WentBack: true},
		{State: "failed"}, {State: "installing", Sequence: 300000000}, {State: "blocked", FailedSequence: 300000000},
	} {
		if got := settledUpdate(state, 300000000, "3.0.0"); got != state { t.Errorf("%+v became %+v", state, got) }
	}
}
