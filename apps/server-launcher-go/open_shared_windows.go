//go:build windows

package main

import (
	"os"
	"syscall"
)

// openShared reads a file without holding it: the service can still rotate its
// log while the Manager follows it.
func openShared(path string) (*os.File, error) {
	name, err := syscall.UTF16PtrFromString(path)
	if err != nil { return nil, err }
	handle, err := syscall.CreateFile(name, syscall.GENERIC_READ, syscall.FILE_SHARE_READ|syscall.FILE_SHARE_WRITE|syscall.FILE_SHARE_DELETE, nil, syscall.OPEN_EXISTING, syscall.FILE_ATTRIBUTE_NORMAL, 0)
	if err != nil { return nil, &os.PathError{Op: "open", Path: path, Err: err} }
	return os.NewFile(uintptr(handle), path), nil
}
