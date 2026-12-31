//go:build windows

package worker

import (
	"os"
	"strings"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

type memoryStatusEx struct {
	Length               uint32
	MemoryLoad           uint32
	TotalPhys            uint64
	AvailPhys            uint64
	TotalPageFile        uint64
	AvailPageFile        uint64
	TotalVirtual         uint64
	AvailVirtual         uint64
	AvailExtendedVirtual uint64
}

var (
	kernel32               = syscall.NewLazyDLL("kernel32.dll")
	procGlobalMemoryStatus = kernel32.NewProc("GlobalMemoryStatusEx")
)

func memInfo() (totalMB int64, freeMB int64) {
	var st memoryStatusEx
	st.Length = uint32(unsafe.Sizeof(st))
	r1, _, _ := procGlobalMemoryStatus.Call(uintptr(unsafe.Pointer(&st)))
	if r1 == 0 {
		return 0, 0
	}
	return int64(st.TotalPhys / (1024 * 1024)), int64(st.AvailPhys / (1024 * 1024))
}

func diskInfo(path string) (freeMB int64, totalMB int64) {
	p, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return 0, 0
	}
	var freeAvail, total, totalFree uint64
	if err := windows.GetDiskFreeSpaceEx(p, &freeAvail, &total, &totalFree); err != nil {
		return 0, 0
	}
	return int64(freeAvail / (1024 * 1024)), int64(total / (1024 * 1024))
}

func osVersion() string {
	if out := runOutput("cmd", "/c", "ver"); out != "" {
		return strings.TrimSpace(out)
	}
	return "Windows"
}

func cpuModel() string {
	if v := os.Getenv("PROCESSOR_IDENTIFIER"); v != "" {
		return v
	}
	return runOutput("powershell", "-NoProfile", "-Command", "(Get-CimInstance Win32_Processor | Select-Object -First 1 -ExpandProperty Name)")
}
