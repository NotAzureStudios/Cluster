//go:build windows

package main

import (
	"context"
	"encoding/binary"
	"encoding/base64"
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"syscall"
	"time"
	utf "unicode/utf16"
	"unsafe"
)

const driveQuery = `$ErrorActionPreference='SilentlyContinue'
$ProgressPreference='SilentlyContinue'
$soon=@{}
$failing=@(Get-CimInstance -Namespace root/wmi -ClassName MSStorageDriver_FailurePredictStatus | Where-Object PredictFailure | ForEach-Object { $_.InstanceName })
Get-CimInstance Win32_DiskDrive | ForEach-Object { $disk=$_; foreach($name in $failing){ if($name.StartsWith($disk.PNPDeviceID,[StringComparison]::OrdinalIgnoreCase)){ $soon[[string]$disk.Index]=$true } } }
$all=@(Get-PhysicalDisk | ForEach-Object {
  $count=$_ | Get-StorageReliabilityCounter
  $letters=-join @(Get-Partition -DiskNumber $_.DeviceId | Where-Object DriveLetter | ForEach-Object { [string]$_.DriveLetter })
  [pscustomobject]@{ name=[string]$_.FriendlyName; letters=$letters; media=[string]$_.MediaType; size=[double]$_.Size
    health=[int]$_.CimInstanceProperties['HealthStatus'].Value; predicted=[bool]$soon[[string]$_.DeviceId]
    temperature=$count.Temperature; wear=$count.Wear; uncorrected=$count.ReadErrorsUncorrected }
})
[Console]::OutputEncoding=[Text.Encoding]::UTF8
ConvertTo-Json -Compress -InputObject $all`

func readDrives() ([]driveHealth, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	encoded := []byte{}
	for _, unit := range utf.Encode([]rune(driveQuery)) { encoded = binary.LittleEndian.AppendUint16(encoded, unit) }
	command := exec.CommandContext(ctx, "powershell.exe", "-NoProfile", "-NonInteractive", "-EncodedCommand", base64.StdEncoding.EncodeToString(encoded))
	command.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: createNoWindow}
	output, err := command.Output()
	if err != nil { return nil, fmt.Errorf("the drives couldn't be read: %w", err) }
	return judgeDrives(output)
}

func windowsRestartWaiting() bool {
	for _, path := range []string{`SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending`, `SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired`} {
		var key syscall.Handle
		if syscall.RegOpenKeyEx(syscall.HKEY_LOCAL_MACHINE, syscall.StringToUTF16Ptr(path), 0, syscall.KEY_READ, &key) == nil { syscall.RegCloseKey(key); return true }
	}
	return false
}

// pcHealthKeeper runs in the updater service, beside the tray icon.
type pcHealthKeeper struct {
	checked, drives time.Time
	busy            chan struct{}
}

func (k *pcHealthKeeper) check(root string) {
	if time.Since(k.checked) < 10*time.Minute { return }
	k.checked = time.Now()
	if k.busy == nil { k.busy = make(chan struct{}, 1) }
	select { case k.busy <- struct{}{}: default: return }
	readAll := time.Since(k.drives) >= time.Hour
	if readAll { k.drives = k.checked }
	// Asking a sleeping drive can take a while, and updates mustn't wait for it.
	go func() {
		defer func() { <-k.busy }()
		var health pcHealth
		_ = readPCFile(pcHealthPath(root), &health)
		health.Schema, health.WrittenAt = 1, time.Now().UTC()
		if readAll {
			if drives, err := readDrives(); err == nil { health.Drives = drives } else { fmt.Fprintln(os.Stderr, err) }
		}
		if !windowsRestartWaiting() { health.RestartSince = nil } else if health.RestartSince == nil { now := health.WrittenAt; health.RestartSince = &now }
		if err := writePCFile(pcHealthPath(root), health); err != nil { fmt.Fprintln(os.Stderr, "PC health:", err) }
	}()
}

func readPower() powerReading {
	var status struct {
		Line, Flag, Percent, Saver byte
		Life, Full                 uint32
	}
	if ok, _, _ := kernel32.NewProc("GetSystemPowerStatus").Call(uintptr(unsafe.Pointer(&status))); ok == 0 { return powerReading{} }
	reading := powerReading{Battery: status.Flag != 255 && status.Flag&128 == 0 && status.Line != 255, Plugged: status.Line == 1, Percent: -1, Seconds: -1}
	if status.Percent <= 100 { reading.Percent = int(status.Percent) }
	if status.Life != 0xffffffff { reading.Seconds = int(status.Life) }
	return reading
}

// keepAwake stops Windows from putting the PC to sleep while Cluster runs.
// Turning the screen off, or sleeping by hand, still works.
func keepAwake(stop <-chan struct{}) {
	go func() {
		// It belongs to the thread that asked.
		runtime.LockOSThread()
		defer runtime.UnlockOSThread()
		set := kernel32.NewProc("SetThreadExecutionState")
		set.Call(0x80000001) // ES_CONTINUOUS | ES_SYSTEM_REQUIRED
		<-stop
		set.Call(0x80000000)
	}()
}
