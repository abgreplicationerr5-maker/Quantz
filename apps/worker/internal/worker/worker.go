// Package worker implements the Quantz worker RPC surface and transports.
package worker

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"github.com/abgreplicationerr5-maker/quantz/apps/worker/internal/protocol"
)

// Config holds worker runtime settings.
type Config struct {
	Name        string
	WorkerID    string
	Version     string
	Workspace   string
	DataDir     string
	Shell       string
	LlamaServer string
}

// Worker executes RPC methods for one workspace.
type Worker struct {
	cfg       Config
	jail      *Jail
	llamaPath string
	dataDir   string

	peersMu sync.RWMutex
	peers   map[*Peer]struct{}

	execMu sync.Mutex
	execs  map[string]*execSession

	ptyMu sync.Mutex
	ptys  map[string]*ptySession

	watchMu sync.Mutex
	watcher *watchState

	models     *ModelManager
	inferences *InferenceManager
}

// New creates a worker bound to the configured workspace.
func New(cfg Config) (*Worker, error) {
	if cfg.Version == "" {
		cfg.Version = "0.1.0"
	}
	if cfg.Name == "" {
		cfg.Name = "Quantz worker"
	}
	if cfg.WorkerID == "" {
		cfg.WorkerID = "wk_" + randomHex(6)
	}
	if cfg.DataDir == "" {
		cfg.DataDir = ".quantz-worker"
	}
	dataDir, err := filepath.Abs(cfg.DataDir)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		return nil, fmt.Errorf("create data dir: %w", err)
	}
	jail, err := NewJail(cfg.Workspace)
	if err != nil {
		return nil, fmt.Errorf("workspace: %w", err)
	}
	cfg.DataDir = dataDir
	w := &Worker{
		cfg:       cfg,
		jail:      jail,
		dataDir:   dataDir,
		llamaPath: findLlamaServer(cfg.LlamaServer),
		peers:     make(map[*Peer]struct{}),
		execs:     make(map[string]*execSession),
		ptys:      make(map[string]*ptySession),
	}
	w.models = NewModelManager(w)
	w.inferences = newInferenceManager(w)
	return w, nil
}

// Config returns a copy of the runtime config.
func (w *Worker) Config() Config { return w.cfg }

// DataDir returns the absolute data directory.
func (w *Worker) DataDir() string { return w.dataDir }

func randomHex(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return fmt.Sprintf("%x", os.Getpid())
	}
	return hex.EncodeToString(b)
}

// Handle dispatches one RPC method. It is safe for concurrent use.
func (w *Worker) Handle(method string, params json.RawMessage) (result any, rpcErr *protocol.RPCError) {
	defer func() {
		if r := recover(); r != nil {
			result = nil
			rpcErr = &protocol.RPCError{Code: "internal", Message: fmt.Sprintf("panic in %s: %v", method, r)}
		}
	}()
	switch method {
	case "ping":
		return map[string]any{"pong": true, "time": nowMillis()}, nil
	case "sys.info":
		return w.SystemInfo(), nil

	case "fs.list":
		return w.fsList(params)
	case "fs.read":
		return w.fsRead(params)
	case "fs.write":
		return w.fsWrite(params)
	case "fs.mkdir":
		return w.fsMkdir(params)
	case "fs.rename":
		return w.fsRename(params)
	case "fs.delete":
		return w.fsDelete(params)
	case "fs.watch":
		return w.fsWatch(params)

	case "exec":
		return w.execRun(params)
	case "exec.start":
		return w.execStart(params)
	case "exec.kill":
		return w.execKill(params)

	case "pty.open":
		return w.ptyOpen(params)
	case "pty.write":
		return w.ptyWrite(params)
	case "pty.resize":
		return w.ptyResize(params)
	case "pty.close":
		return w.ptyClose(params)

	case "search.grep":
		return w.searchGrep(params)

	case "git.status", "git.diff", "git.log", "git.branches", "git.branch.create", "git.checkout",
		"git.add", "git.unstage", "git.commit", "git.push", "git.pull", "git.fetch", "git.clone",
		"git.init", "git.show", "git.blame", "git.merge", "git.remotes":
		return w.gitHandle(method, params)

	case "models.list", "models.download", "models.pause", "models.resume", "models.cancel",
		"models.remove", "models.load", "models.unload":
		return w.models.handle(method, params)

	case "db.query":
		return w.dbQuery(params)

	case "infer.chat":
		return w.inferences.start(params)
	case "infer.cancel":
		return w.inferences.cancelRPC(params)
	}
	return nil, &protocol.RPCError{Code: "unknown_method", Message: "unknown method: " + method}
}

func decodeParams[T any](raw json.RawMessage) (T, *protocol.RPCError) {
	var v T
	if len(raw) == 0 || string(raw) == "null" {
		return v, nil
	}
	if err := json.Unmarshal(raw, &v); err != nil {
		return v, &protocol.RPCError{Code: "invalid_params", Message: err.Error()}
	}
	return v, nil
}

func (w *Worker) emit(event string, payload any) {
	env := protocol.NewEvent(event, payload)
	data, err := env.Encode()
	if err != nil {
		return
	}
	w.peersMu.RLock()
	peers := make([]*Peer, 0, len(w.peers))
	for p := range w.peers {
		peers = append(peers, p)
	}
	w.peersMu.RUnlock()
	for _, p := range peers {
		p.TrySend(data)
	}
}

// emitReliable broadcasts an event without dropping it. It applies backpressure to the
// inference stream when a peer's send buffer is full. Used for model output where lost
// tokens would corrupt the response.
func (w *Worker) emitReliable(event string, payload any) {
	env := protocol.NewEvent(event, payload)
	data, err := env.Encode()
	if err != nil {
		return
	}
	w.peersMu.RLock()
	peers := make([]*Peer, 0, len(w.peers))
	for p := range w.peers {
		peers = append(peers, p)
	}
	w.peersMu.RUnlock()
	for _, p := range peers {
		p.Send(data)
	}
}

func (w *Worker) registerPeer(p *Peer) {
	w.peersMu.Lock()
	w.peers[p] = struct{}{}
	w.peersMu.Unlock()
}

func (w *Worker) unregisterPeer(p *Peer) {
	w.peersMu.Lock()
	delete(w.peers, p)
	w.peersMu.Unlock()
}

// Close stops watchers, terminals, background commands and loaded models.
func (w *Worker) Close() {
	w.watchMu.Lock()
	if w.watcher != nil {
		w.watcher.close()
		w.watcher = nil
	}
	w.watchMu.Unlock()

	w.execMu.Lock()
	for _, ex := range w.execs {
		ex.kill()
	}
	w.execMu.Unlock()

	w.ptyMu.Lock()
	for _, p := range w.ptys {
		_ = p.proc.Close()
	}
	w.ptyMu.Unlock()

	if w.inferences != nil {
		w.inferences.cancelAll()
	}
	if w.models != nil {
		w.models.close()
	}

	w.peersMu.RLock()
	for p := range w.peers {
		p.close()
	}
	w.peersMu.RUnlock()
}

// ToolSummary returns a compact list of detected tools (used by the doctor command).
func (w *Worker) ToolSummary() string {
	info := w.SystemInfo()
	names := make([]string, 0, len(info.Tools))
	for name := range info.Tools {
		names = append(names, name)
	}
	return strings.Join(names, ", ")
}
