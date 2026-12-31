//go:build !windows

package worker

import (
	"os"
	"runtime"
	"strconv"
	"strings"
	"syscall"
)

func memInfo() (totalMB int64, freeMB int64) {
	if runtime.GOOS == "linux" {
		data, err := os.ReadFile("/proc/meminfo")
		if err != nil {
			return 0, 0
		}
		var totalKB, availKB, freeKB, buffersKB, cachedKB int64
		for _, line := range strings.Split(string(data), "\n") {
			fields := strings.Fields(line)
			if len(fields) < 2 {
				continue
			}
			val, err := strconv.ParseInt(fields[1], 10, 64)
			if err != nil {
				continue
			}
			switch fields[0] {
			case "MemTotal:":
				totalKB = val
			case "MemAvailable:":
				availKB = val
			case "MemFree:":
				freeKB = val
			case "Buffers:":
				buffersKB = val
			case "Cached:":
				cachedKB = val
			}
		}
		if availKB == 0 {
			availKB = freeKB + buffersKB + cachedKB
		}
		return totalKB / 1024, availKB / 1024
	}
	// Darwin and other unix: use sysctl for total memory and vm_stat for approximate free memory.
	if out := runOutput("sysctl", "-n", "hw.memsize"); out != "" {
		if bytes, err := strconv.ParseInt(out, 10, 64); err == nil {
			totalMB = bytes / (1024 * 1024)
		}
	}
	if out := runOutput("vm_stat"); out != "" {
		pageSize := int64(4096)
		var freePages, inactivePages, speculativePages int64
		for _, line := range strings.Split(out, "\n") {
			if strings.Contains(line, "page size of") {
				fields := strings.Fields(line)
				for i, f := range fields {
					if f == "size" && i+2 < len(fields) {
						if v, err := strconv.ParseInt(strings.Trim(fields[i+2], "."), 10, 64); err == nil {
							pageSize = v
						}
					}
				}
			}
			kv := strings.SplitN(line, ":", 2)
			if len(kv) != 2 {
				continue
			}
			num, _ := strconv.ParseInt(strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(kv[1]), ".")), 10, 64)
			switch strings.TrimSpace(kv[0]) {
			case "Pages free":
				freePages = num
			case "Pages inactive":
				inactivePages = num
			case "Pages speculative":
				speculativePages = num
			}
		}
		freeMB = (freePages + inactivePages + speculativePages) * pageSize / (1024 * 1024)
	}
	return totalMB, freeMB
}

func diskInfo(path string) (freeMB int64, totalMB int64) {
	var st syscall.Statfs_t
	if err := syscall.Statfs(path, &st); err != nil {
		return 0, 0
	}
	bsize := int64(st.Bsize)
	totalMB = int64(st.Blocks) * bsize / (1024 * 1024)
	freeMB = int64(st.Bavail) * bsize / (1024 * 1024)
	return freeMB, totalMB
}

func osVersion() string {
	if runtime.GOOS == "linux" {
		if data, err := os.ReadFile("/etc/os-release"); err == nil {
			for _, line := range strings.Split(string(data), "\n") {
				if strings.HasPrefix(line, "PRETTY_NAME=") {
					return strings.Trim(strings.TrimPrefix(line, "PRETTY_NAME="), `"`)
				}
			}
		}
		return strings.TrimSpace(runOutput("uname", "-sr"))
	}
	if runtime.GOOS == "darwin" {
		v := runOutput("sw_vers", "-productVersion")
		name := runOutput("sw_vers", "-productName")
		if v != "" {
			if name != "" {
				return name + " " + v
			}
			return "macOS " + v
		}
	}
	return runtime.GOOS
}

func cpuModel() string {
	if runtime.GOOS == "linux" {
		data, err := os.ReadFile("/proc/cpuinfo")
		if err == nil {
			for _, line := range strings.Split(string(data), "\n") {
				if strings.HasPrefix(line, "model name") || strings.HasPrefix(line, "Model") {
					if idx := strings.Index(line, ":"); idx != -1 {
						return strings.TrimSpace(line[idx+1:])
					}
				}
			}
		}
	}
	if runtime.GOOS == "darwin" {
		return runOutput("sysctl", "-n", "machdep.cpu.brand_string")
	}
	return ""
}
