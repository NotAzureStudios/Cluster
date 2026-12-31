package main

// Every committed update leaves a full application copy (Rollback\previous-*),
// a cold database copy (UpdateRecovery\<id>), the signed installer and a
// one-shot worker beside the install. Left alone they pile up until the next
// update fails its recovery-space check. Keep the newest few, drop the rest.
import (
	"errors"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

const keptUpdateRecoveries = 3

func updateBrokerDirectory(root string) string {
	return filepath.Join(filepath.Dir(root), "UpdateBroker")
}

// pruneUpdateHistory never runs while an update holds the Server, and never
// removes anything belonging to activeID (the update that just committed).
func pruneUpdateHistory(root, activeID string) error {
	if _, err := os.Lstat(nativeServerUpdateHoldPath(root)); err == nil {
		return errors.New("an update is holding the Server; history left in place")
	}
	parent := filepath.Dir(root)
	isDir := func(prefix string) func(os.FileInfo) bool {
		return func(info os.FileInfo) bool { return info.IsDir() && strings.HasPrefix(info.Name(), prefix) }
	}
	isFile := func(prefix, suffix string) func(os.FileInfo) bool {
		return func(info os.FileInfo) bool {
			name := strings.ToLower(info.Name())
			return info.Mode().IsRegular() && strings.HasPrefix(name, strings.ToLower(prefix)) && strings.HasSuffix(name, suffix)
		}
	}
	recovery := func(info os.FileInfo) bool { return info.IsDir() && serverUpdateIDPattern.MatchString(info.Name()) }
	var errs []error
	for _, rule := range []struct {
		dir   string
		match func(os.FileInfo) bool
		keep  int
	}{
		{filepath.Join(parent, "Rollback"), isDir("previous-"), keptUpdateRecoveries},
		{filepath.Join(parent, "UpdateRecovery"), recovery, keptUpdateRecoveries},
		{filepath.Join(parent, "UpdateProgress"), isFile("", ".jsonl"), 20},
		{parent, isFile("Cluster-Update-", ".exe"), 0},
		{updateBrokerDirectory(root), isFile("Cluster-Update-Worker-", ".exe"), 0},
		{updateBrokerDirectory(root), isFile("ClusterUpdateBroker.exe.old", ""), 0},
	} {
		if err := pruneOldest(rule.dir, rule.match, rule.keep, activeID); err != nil { errs = append(errs, err) }
	}
	return errors.Join(errs...)
}

func pruneOldest(dir string, match func(os.FileInfo) bool, keep int, activeID string) error {
	entries, err := os.ReadDir(dir)
	if os.IsNotExist(err) { return nil }
	if err != nil { return err }
	var found []os.FileInfo
	for _, entry := range entries {
		info, err := entry.Info()
		if err != nil || info.Mode()&(os.ModeSymlink|os.ModeIrregular) != 0 || !match(info) { continue }
		found = append(found, info)
	}
	sort.Slice(found, func(a, b int) bool { return found[a].ModTime().After(found[b].ModTime()) })
	active := func(info os.FileInfo) bool { return activeID != "" && strings.Contains(info.Name(), activeID) }
	kept := 0
	for _, info := range found {
		if active(info) { kept++ }
	}
	var errs []error
	for _, info := range found {
		if active(info) { continue }
		if kept < keep {
			kept++
			continue
		}
		if err := removeTreeNoFollow(filepath.Join(dir, info.Name())); err != nil && !os.IsNotExist(err) { errs = append(errs, err) }
	}
	return errors.Join(errs...)
}

// Snapshots contain workspace junctions that point into the live install.
// Unlink links and junctions; only descend into real directories.
func removeTreeNoFollow(path string) error {
	info, err := os.Lstat(path)
	if err != nil { return err }
	if info.IsDir() && info.Mode()&(os.ModeSymlink|os.ModeIrregular) == 0 {
		entries, err := os.ReadDir(path)
		if err != nil { return err }
		for _, entry := range entries {
			if err := removeTreeNoFollow(filepath.Join(path, entry.Name())); err != nil { return err }
		}
	}
	return os.Remove(path)
}
