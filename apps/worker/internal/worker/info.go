package worker

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/abgreplicationerr5-maker/quantz/apps/worker/internal/protocol"
)

var trackedTools = []string{
	"git", "node", "npm", "pnpm", "yarn", "bun", "deno", "python3", "python", "pip3", "pip",
	"go", "cargo", "rustc", "gcc", "cc", "g++", "clang", "make", "cmake", "java", "javac",
	"dotnet", "php", "composer", "ruby", "lua", "psql", "sqlite3", "docker", "kubectl",
	"terraform", "gh", "llama-server", "ollama", "vercel", "code", "pwsh", "powershell",
}

func findLlamaServer(configured string) string {
	if configured != "" {
		if abs, err := filepath.Abs(configured); err == nil {
			if st, err := os.Stat(abs); err == nil && !st.IsDir() {
				return abs
			}
		}
	}
	if p, err := exec.LookPath("llama-server"); err == nil {
		return p
	}
	return ""
}

// SystemInfo collects live host information.
func (w *Worker) SystemInfo() protocol.SystemInfo {
	host, _ := os.Hostname()
	total, free := memInfo()
	diskFree, diskTotal := diskInfo(w.jail.Root())
	gpu, vram := gpuInfo()
	tools := make(map[string]string)
	for _, name := range trackedTools {
		if p, err := exec.LookPath(name); err == nil {
			tools[name] = p
		}
	}
	info := protocol.SystemInfo{
		WorkerID:       w.cfg.WorkerID,
		Name:           w.cfg.Name,
		Version:        w.cfg.Version,
		Protocol:       protocol.Version,
		OS:             runtime.GOOS,
		OSVersion:      osVersion(),
		Arch:           runtime.GOARCH,
		Hostname:       host,
		CPUModel:       cpuModel(),
		CPUCount:       runtime.NumCPU(),
		TotalMemMb:     total,
		FreeMemMb:      free,
		GPU:            gpu,
		VramMb:         vram,
		StorageFreeMb:  diskFree,
		StorageTotalMb: diskTotal,
		WorkspaceRoot:  w.jail.Root(),
		Tools:          tools,
		LlamaServer:    w.llamaPath,
		LastSeen:       time.Now().UnixMilli(),
	}
	return info
}

func gpuInfo() (string, int64) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "nvidia-smi", "--query-gpu=name,memory.total", "--format=csv,noheader,nounits").Output()
	if err != nil {
		return "", 0
	}
	line := strings.TrimSpace(strings.Split(string(out), "\n")[0])
	parts := strings.Split(line, ",")
	if len(parts) < 2 {
		return "", 0
	}
	name := strings.TrimSpace(parts[0])
	vram, err := strconv.ParseFloat(strings.TrimSpace(parts[1]), 64)
	if err != nil {
		return name, 0
	}
	return name, int64(vram)
}

func runOutput(name string, args ...string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, name, args...).Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}
