// Command quantz-worker connects a machine to Quantz as a development environment.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/abgreplicationerr5-maker/quantz/apps/worker/internal/protocol"
	"github.com/abgreplicationerr5-maker/quantz/apps/worker/internal/worker"
)

// version is stamped from the git tag by the release workflow (defaults to the module version).
var version = "0.1.0"

type savedConfig struct {
	API      string `json:"api"`
	RelayURL string `json:"relayUrl,omitempty"`
	DeviceID string `json:"deviceId"`
	Token    string `json:"token"`
	Name     string `json:"name"`
}

func configPath(dataDir string) string {
	return filepath.Join(dataDir, "worker.json")
}

func loadSavedConfig(dataDir string) savedConfig {
	var cfg savedConfig
	data, err := os.ReadFile(configPath(dataDir))
	if err == nil {
		_ = json.Unmarshal(data, &cfg)
	}
	return cfg
}

func saveSavedConfig(dataDir string, cfg savedConfig) error {
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return err
	}
	data, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(configPath(dataDir), data, 0o600)
}

func defaultDataDir() string {
	if v := os.Getenv("QUANTZ_WORKER_DATA_DIR"); v != "" {
		return v
	}
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return ".quantz-worker"
	}
	return filepath.Join(home, ".quantz-worker")
}

func defaultWorkspace() string {
	if v := os.Getenv("QUANTZ_WORKER_WORKSPACE"); v != "" {
		return v
	}
	wd, err := os.Getwd()
	if err != nil {
		return "."
	}
	return wd
}

func usage() {
	fmt.Fprintf(os.Stderr, `quantz-worker %s — connect a machine to Quantz

Usage:
  quantz-worker serve    --listen 127.0.0.1:8790 [--token TOKEN] [--workspace DIR] [--data-dir DIR] [--name NAME] [--llama-server PATH]
  quantz-worker enroll   --api URL --code PAIRING_CODE [--name NAME] [--data-dir DIR] [--workspace DIR]
  quantz-worker connect  [--relay URL] [--token TOKEN] [--device-id ID] [--workspace DIR] [--data-dir DIR] [--name NAME]
  quantz-worker doctor   [--workspace DIR] [--data-dir DIR]
  quantz-worker version

Environment:
  QUANTZ_RELAY_URL, QUANTZ_WORKER_WORKSPACE, QUANTZ_WORKER_DATA_DIR, QUANTZ_LLAMA_SERVER, HF_TOKEN
`, version)
}

func main() {
	if len(os.Args) < 2 {
		usage()
		os.Exit(2)
	}
	cmd := os.Args[1]
	args := os.Args[2:]
	switch cmd {
	case "version", "--version", "-v":
		fmt.Println("quantz-worker " + version)
	case "help", "--help", "-h":
		usage()
	case "serve":
		os.Exit(runServe(args))
	case "enroll":
		os.Exit(runEnroll(args))
	case "connect":
		os.Exit(runConnect(args))
	case "doctor":
		os.Exit(runDoctor(args))
	default:
		fmt.Fprintf(os.Stderr, "unknown command %q\n\n", cmd)
		usage()
		os.Exit(2)
	}
}

func newWorker(name, workspace, dataDir, llamaServer, workerID string) (*worker.Worker, error) {
	if dataDir == "" {
		dataDir = defaultDataDir()
	}
	if workspace == "" {
		workspace = defaultWorkspace()
	}
	if llamaServer == "" {
		llamaServer = os.Getenv("QUANTZ_LLAMA_SERVER")
	}
	if name == "" {
		name = os.Getenv("QUANTZ_WORKER_NAME")
	}
	if name == "" {
		host, _ := os.Hostname()
		if host != "" {
			name = "Quantz worker (" + host + ")"
		} else {
			name = "Quantz worker"
		}
	}
	return worker.New(worker.Config{
		Name:        name,
		WorkerID:    workerID,
		Version:     version,
		Workspace:   workspace,
		DataDir:     dataDir,
		LlamaServer: llamaServer,
	})
}

func signalContext() (context.Context, context.CancelFunc) {
	return signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
}

func runServe(args []string) int {
	fs := flag.NewFlagSet("serve", flag.ContinueOnError)
	listen := fs.String("listen", "127.0.0.1:8790", "address to listen on")
	token := fs.String("token", "", "bearer token clients must present (random when omitted)")
	workspace := fs.String("workspace", "", "workspace root directory")
	dataDir := fs.String("data-dir", "", "worker data directory")
	name := fs.String("name", "", "worker display name")
	llamaServer := fs.String("llama-server", "", "path to llama-server")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	w, err := newWorker(*name, *workspace, *dataDir, *llamaServer, "")
	if err != nil {
		fmt.Fprintln(os.Stderr, "error:", err)
		return 1
	}
	defer w.Close()
	ctx, cancel := signalContext()
	defer cancel()
	actualToken := *token
	if actualToken == "" {
		actualToken = randomToken()
	}
	info := w.SystemInfo()
	fmt.Fprintf(os.Stderr, "quantz-worker %s\n  worker id: %s\n  workspace: %s\n  listen:    ws://%s\n  token:     %s\n", version, info.WorkerID, info.WorkspaceRoot, *listen, actualToken)
	done := make(chan struct{})
	go func() {
		<-ctx.Done()
		w.Close()
		close(done)
	}()
	if _, err := w.Serve(ctx, *listen, actualToken); err != nil {
		fmt.Fprintln(os.Stderr, "serve error:", err)
		return 1
	}
	return 0
}

func randomToken() string {
	w, err := worker.New(worker.Config{DataDir: os.TempDir(), Workspace: os.TempDir()})
	if err == nil {
		defer w.Close()
	}
	// Reuse crypto/rand through enrollment-independent helper.
	b := make([]byte, 24)
	f, ferr := os.Open("/dev/urandom")
	if ferr == nil {
		_, _ = io.ReadFull(f, b)
		_ = f.Close()
		return fmt.Sprintf("%x", b)
	}
	return fmt.Sprintf("%d", time.Now().UnixNano())
}

func runEnroll(args []string) int {
	fs := flag.NewFlagSet("enroll", flag.ContinueOnError)
	apiURL := fs.String("api", "", "Quantz API base URL, e.g. https://api.example.com")
	code := fs.String("code", "", "one-time pairing code from the Quantz app")
	name := fs.String("name", "", "worker display name")
	workspace := fs.String("workspace", "", "workspace root directory")
	dataDir := fs.String("data-dir", "", "worker data directory")
	llamaServer := fs.String("llama-server", "", "path to llama-server")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if strings.TrimSpace(*apiURL) == "" || strings.TrimSpace(*code) == "" {
		fmt.Fprintln(os.Stderr, "enroll requires --api and --code")
		return 2
	}
	if *dataDir == "" {
		*dataDir = defaultDataDir()
	}
	w, err := newWorker(*name, *workspace, *dataDir, *llamaServer, "")
	if err != nil {
		fmt.Fprintln(os.Stderr, "error:", err)
		return 1
	}
	info := w.SystemInfo()
	defer w.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	out, err := worker.Enroll(ctx, *apiURL, *code, info.Name, info)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	cfg := savedConfig{API: strings.TrimRight(*apiURL, "/"), DeviceID: out.DeviceID, Token: out.Token, Name: info.Name}
	if err := saveSavedConfig(*dataDir, cfg); err != nil {
		fmt.Fprintln(os.Stderr, "warning: could not save worker config:", err)
	}
	fmt.Printf("Enrolled.\n  device id:    %s\n  workspace id: %s\n  config:       %s\n  token:        %s\n\nStart the worker with:\n  quantz-worker connect --workspace %q\n", out.DeviceID, out.WorkspaceID, configPath(*dataDir), out.Token, info.WorkspaceRoot)
	return 0
}

func runConnect(args []string) int {
	fs := flag.NewFlagSet("connect", flag.ContinueOnError)
	relay := fs.String("relay", "", "relay WebSocket URL (ws://host/relay or wss://host/relay)")
	token := fs.String("token", "", "device token from enrollment")
	deviceID := fs.String("device-id", "", "device id from enrollment")
	workspace := fs.String("workspace", "", "workspace root directory")
	dataDir := fs.String("data-dir", "", "worker data directory")
	name := fs.String("name", "", "worker display name")
	llamaServer := fs.String("llama-server", "", "path to llama-server")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if *dataDir == "" {
		*dataDir = defaultDataDir()
	}
	saved := loadSavedConfig(*dataDir)
	if *token == "" {
		*token = saved.Token
	}
	if *deviceID == "" {
		*deviceID = saved.DeviceID
	}
	if *relay == "" {
		*relay = saved.RelayURL
	}
	if *relay == "" {
		if env := os.Getenv("QUANTZ_RELAY_URL"); env != "" {
			*relay = env
		} else if saved.API != "" {
			*relay = strings.Replace(strings.Replace(saved.API, "https://", "wss://", 1), "http://", "ws://", 1) + "/relay"
		}
	}
	if *name == "" && saved.Name != "" {
		*name = saved.Name
	}
	if *relay == "" || *token == "" || *deviceID == "" {
		fmt.Fprintln(os.Stderr, "connect requires --relay, --token and --device-id (or a saved enrollment from `quantz-worker enroll`)")
		return 2
	}
	w, err := newWorker(*name, *workspace, *dataDir, *llamaServer, *deviceID)
	if err != nil {
		fmt.Fprintln(os.Stderr, "error:", err)
		return 1
	}
	ctx, cancel := signalContext()
	defer cancel()
	go func() {
		<-ctx.Done()
		w.Close()
	}()
	info := w.SystemInfo()
	fmt.Fprintf(os.Stderr, "quantz-worker %s connecting to %s as %s\n  workspace: %s\n", version, *relay, *deviceID, info.WorkspaceRoot)
	if err := w.RunRelay(ctx, *relay, *token, *deviceID); err != nil {
		fmt.Fprintln(os.Stderr, "connect error:", err)
		w.Close()
		return 1
	}
	w.Close()
	return 0
}

func runDoctor(args []string) int {
	fs := flag.NewFlagSet("doctor", flag.ContinueOnError)
	workspace := fs.String("workspace", "", "workspace root directory")
	dataDir := fs.String("data-dir", "", "worker data directory")
	llamaServer := fs.String("llama-server", "", "path to llama-server")
	jsonOut := fs.Bool("json", false, "print sys.info JSON")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	w, err := newWorker("", *workspace, *dataDir, *llamaServer, "")
	if err != nil {
		fmt.Fprintln(os.Stderr, "error:", err)
		return 1
	}
	defer w.Close()
	info := w.SystemInfo()
	if *jsonOut {
		data, _ := json.MarshalIndent(info, "", "  ")
		fmt.Println(string(data))
		return 0
	}
	fmt.Printf("quantz-worker %s (protocol %s)\n", version, protocol.Version)
	fmt.Printf("Host:      %s / %s %s (%s)\n", info.Hostname, info.OS, info.OSVersion, info.Arch)
	fmt.Printf("CPU:       %s (%d threads)\n", info.CPUModel, info.CPUCount)
	fmt.Printf("Memory:    %d MB free of %d MB\n", info.FreeMemMb, info.TotalMemMb)
	if info.GPU != "" {
		fmt.Printf("GPU:       %s (%d MB VRAM)\n", info.GPU, info.VramMb)
	}
	fmt.Printf("Storage:   %d MB free of %d MB\n", info.StorageFreeMb, info.StorageTotalMb)
	fmt.Printf("Workspace: %s\n", info.WorkspaceRoot)
	if info.LlamaServer != "" {
		fmt.Printf("llama.cpp: %s\n", info.LlamaServer)
	} else {
		fmt.Println("llama.cpp: llama-server not found (Local AI Model mode needs it on this worker)")
	}
	tools := make([]string, 0, len(info.Tools))
	for name := range info.Tools {
		tools = append(tools, name)
	}
	fmt.Printf("Tools (%d): %s\n", len(tools), strings.Join(tools, ", "))
	return 0
}

var _ = errors.Is
