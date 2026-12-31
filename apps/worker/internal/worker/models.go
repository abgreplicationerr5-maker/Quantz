package worker

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/abgreplicationerr5-maker/quantz/apps/worker/internal/protocol"
)

// LocalModelRecord is the sidecar metadata stored next to each downloaded GGUF file.
type LocalModelRecord struct {
	ID           string `json:"id"`
	RepoID       string `json:"repoId"`
	Filename     string `json:"filename"`
	DisplayName  string `json:"displayName"`
	Path         string `json:"path"`
	SizeBytes    int64  `json:"sizeBytes"`
	Sha256       string `json:"sha256,omitempty"`
	Quantization string `json:"quantization,omitempty"`
	Parameters   string `json:"parameters,omitempty"`
	License      string `json:"license,omitempty"`
	DownloadedAt int64  `json:"downloadedAt"`
	Status       string `json:"status"`
	Loaded       bool   `json:"loaded,omitempty"`
	Endpoint     string `json:"endpoint,omitempty"`
}

// ModelDownloadState is emitted as models.download events and listed by models.list.
type ModelDownloadState struct {
	DownloadID    string  `json:"downloadId"`
	RepoID        string  `json:"repoId"`
	Filename      string  `json:"filename"`
	State         string  `json:"state"`
	ReceivedBytes int64   `json:"receivedBytes"`
	TotalBytes    int64   `json:"totalBytes"`
	SpeedBps      float64 `json:"speedBps,omitempty"`
	Sha256        string  `json:"sha256,omitempty"`
	Error         string  `json:"error,omitempty"`
	Target        string  `json:"target"`
}

type downloadTask struct {
	mu          sync.Mutex
	id          string
	repoID      string
	filename    string
	url         string
	expectedSha string
	sizeHint    int64
	partPath    string
	finalPath   string
	sidecarPath string
	state       string
	received    int64
	total       int64
	speed       float64
	sha256      string
	errMsg      string
	cancelReq   bool
	pauseReq    bool
	cancel      context.CancelFunc
	lastEmit    time.Time
}

func (t *downloadTask) snapshotLocked() ModelDownloadState {
	total := t.total
	if total < 0 {
		total = 0
	}
	return ModelDownloadState{
		DownloadID:    t.id,
		RepoID:        t.repoID,
		Filename:      t.filename,
		State:         t.state,
		ReceivedBytes: t.received,
		TotalBytes:    total,
		SpeedBps:      t.speed,
		Sha256:        t.sha256,
		Error:         t.errMsg,
		Target:        "worker",
	}
}

func (t *downloadTask) snapshot() ModelDownloadState {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.snapshotLocked()
}

type loadedModel struct {
	record    LocalModelRecord
	cmd       *exec.Cmd
	port      int
	endpoint  string
	logFile   *os.File
	logPath   string
	done      chan struct{}
	loadedAt  int64
	mu        sync.Mutex
	exited    bool
	exitErr   error
	unloading bool
}

// ModelManager owns local model downloads and llama-server processes for one worker.
type ModelManager struct {
	w         *Worker
	dir       string
	mu        sync.Mutex
	tasks     map[string]*downloadTask
	taskOrder []string
	loaded    map[string]*loadedModel
}

func NewModelManager(w *Worker) *ModelManager {
	dir := filepath.Join(w.dataDir, "models")
	_ = os.MkdirAll(dir, 0o755)
	return &ModelManager{
		w:      w,
		dir:    dir,
		tasks:  make(map[string]*downloadTask),
		loaded: make(map[string]*loadedModel),
	}
}

var (
	reRepoID    = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]*(/[A-Za-z0-9][A-Za-z0-9._-]*)+$`)
	reQuant     = regexp.MustCompile(`(?i)(IQ[1-4]_[A-Z]+|Q[2-8]_K_[SML]|Q[2-8]_K|Q[2-8]_[01]|BF16|F16|F32)`)
	reParams    = regexp.MustCompile(`(?i)(?:^|[^A-Za-z0-9])(\d+(?:\.\d+)?B)(?:[^A-Za-z0-9]|$)`)
	reModelName = regexp.MustCompile(`[^A-Za-z0-9._-]+`)
)

func modelID(repoID, filename string) string {
	sum := sha256.Sum256([]byte(repoID + "::" + filename))
	return "mdl_" + hex.EncodeToString(sum[:8])
}

func validateModelSpec(repoID, filename string) *protocol.RPCError {
	if !reRepoID.MatchString(repoID) || strings.Contains(repoID, "..") {
		return &protocol.RPCError{Code: "invalid_params", Message: "invalid repository id"}
	}
	if filename == "" || strings.Contains(filename, "\\") || strings.HasPrefix(filename, "/") {
		return &protocol.RPCError{Code: "invalid_params", Message: "invalid file name"}
	}
	clean := path.Clean(filename)
	if clean != filename || clean == "." || clean == ".." || strings.HasPrefix(clean, "../") {
		return &protocol.RPCError{Code: "invalid_params", Message: "invalid file name"}
	}
	for _, seg := range strings.Split(clean, "/") {
		if seg == "" || seg == "." || seg == ".." {
			return &protocol.RPCError{Code: "invalid_params", Message: "invalid file name"}
		}
	}
	lower := strings.ToLower(clean)
	if !strings.HasSuffix(lower, ".gguf") && !strings.HasSuffix(lower, ".ggml") {
		return &protocol.RPCError{Code: "invalid_params", Message: "only GGUF model files can be downloaded"}
	}
	return nil
}

func hfDownloadURL(repoID, filename string) string {
	repoParts := strings.Split(repoID, "/")
	for i, p := range repoParts {
		repoParts[i] = url.PathEscape(p)
	}
	fileParts := strings.Split(filename, "/")
	for i, p := range fileParts {
		fileParts[i] = url.PathEscape(p)
	}
	return "https://huggingface.co/" + strings.Join(repoParts, "/") + "/resolve/main/" + strings.Join(fileParts, "/") + "?download=true"
}

func detectQuantization(filename string) string {
	if m := reQuant.FindStringSubmatch(filename); len(m) == 2 {
		return strings.ToUpper(m[1])
	}
	return ""
}

func detectParameters(names ...string) string {
	for _, n := range names {
		if m := reParams.FindStringSubmatch(n); len(m) == 2 {
			return strings.ToUpper(m[1])
		}
	}
	return ""
}

func displayNameFor(filename string) string {
	base := path.Base(filename)
	base = strings.TrimSuffix(base, ".gguf")
	base = strings.TrimSuffix(base, ".ggml")
	return base
}

func (m *ModelManager) emitTask(t *downloadTask, force bool) {
	t.mu.Lock()
	now := time.Now()
	if !force && now.Sub(t.lastEmit) < 120*time.Millisecond {
		t.mu.Unlock()
		return
	}
	t.lastEmit = now
	snap := t.snapshotLocked()
	t.mu.Unlock()
	m.w.emit("models.download", snap)
}

func (m *ModelManager) progressTick(t *downloadTask) { m.emitTask(t, false) }

func (m *ModelManager) failTask(t *downloadTask, msg string) {
	t.mu.Lock()
	t.state = "error"
	t.errMsg = msg
	t.speed = 0
	t.cancel = nil
	t.mu.Unlock()
	m.emitTask(t, true)
}

func (m *ModelManager) interrupt(t *downloadTask) {
	t.mu.Lock()
	switch {
	case t.cancelReq:
		t.state = "cancelled"
		t.speed = 0
		t.cancelReq = false
		t.pauseReq = false
		_ = os.Remove(t.partPath)
		t.received = 0
	case t.pauseReq:
		t.state = "paused"
		t.speed = 0
		t.pauseReq = false
	default:
		t.state = "error"
		t.errMsg = "download interrupted"
		t.speed = 0
	}
	t.cancel = nil
	t.mu.Unlock()
	m.emitTask(t, true)
}

func (m *ModelManager) handle(method string, raw json.RawMessage) (any, *protocol.RPCError) {
	switch method {
	case "models.list":
		return m.list(), nil
	case "models.download":
		return m.download(raw)
	case "models.pause":
		return m.pause(raw)
	case "models.resume":
		return m.resume(raw)
	case "models.cancel":
		return m.cancel(raw)
	case "models.remove":
		return m.remove(raw)
	case "models.load":
		return m.load(raw)
	case "models.unload":
		return m.unload(raw)
	}
	return nil, &protocol.RPCError{Code: "unknown_method", Message: "unknown models method: " + method}
}

func (m *ModelManager) download(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[struct {
		RepoID    string `json:"repoId"`
		Filename  string `json:"filename"`
		URL       string `json:"url"`
		Sha256    string `json:"sha256"`
		SizeBytes int64  `json:"sizeBytes"`
	}](raw)
	if perr != nil {
		return nil, perr
	}
	if rpcErr := validateModelSpec(params.RepoID, params.Filename); rpcErr != nil {
		return nil, rpcErr
	}
	finalPath := filepath.Join(m.dir, strings.ReplaceAll(params.RepoID, "/", "__"), filepath.FromSlash(params.Filename))
	rel, err := filepath.Rel(m.dir, finalPath)
	if err != nil || strings.HasPrefix(rel, "..") {
		return nil, &protocol.RPCError{Code: "invalid_params", Message: "model path escapes the models directory"}
	}
	downloadURL := strings.TrimSpace(params.URL)
	if downloadURL == "" {
		downloadURL = hfDownloadURL(params.RepoID, params.Filename)
	} else {
		u, uerr := url.Parse(downloadURL)
		if uerr != nil || (u.Scheme != "https" && u.Scheme != "http") {
			return nil, &protocol.RPCError{Code: "invalid_params", Message: "url must be an http(s) URL"}
		}
	}
	id := "dl_" + randomHex(6)
	t := &downloadTask{
		id:          id,
		repoID:      params.RepoID,
		filename:    params.Filename,
		url:         downloadURL,
		expectedSha: strings.ToLower(strings.TrimSpace(params.Sha256)),
		sizeHint:    params.SizeBytes,
		partPath:    finalPath + ".part",
		finalPath:   finalPath,
		sidecarPath: finalPath + ".quantz.json",
		state:       "queued",
	}
	m.mu.Lock()
	m.tasks[id] = t
	m.taskOrder = append(m.taskOrder, id)
	m.mu.Unlock()
	m.emitTask(t, true)
	go m.runDownload(t)
	return map[string]any{"downloadId": id}, nil
}

func parseContentRangeTotal(header string) int64 {
	// Example: "bytes 100-199/1000"
	idx := strings.LastIndex(header, "/")
	if idx == -1 {
		return -1
	}
	totalPart := strings.TrimSpace(header[idx+1:])
	if totalPart == "*" {
		return -1
	}
	total, err := strconv.ParseInt(totalPart, 10, 64)
	if err != nil {
		return -1
	}
	return total
}

func fetchHFSha(repoID, filename string) (string, int64) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	parts := strings.Split(repoID, "/")
	for i, p := range parts {
		parts[i] = url.PathEscape(p)
	}
	apiURL := "https://huggingface.co/api/models/" + strings.Join(parts, "/") + "?blobs=true"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, apiURL, nil)
	if err != nil {
		return "", 0
	}
	req.Header.Set("User-Agent", "quantz-worker/0.1.0")
	if token := os.Getenv("HF_TOKEN"); token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	client := &http.Client{Timeout: 15 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return "", 0
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", 0
	}
	var payload struct {
		Siblings []struct {
			Rfilename string `json:"rfilename"`
			Size      int64  `json:"size"`
			Lfs       *struct {
				Oid  string `json:"oid"`
				Size int64  `json:"size"`
			} `json:"lfs"`
		} `json:"siblings"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 32*1024*1024)).Decode(&payload); err != nil {
		return "", 0
	}
	for _, sib := range payload.Siblings {
		if sib.Rfilename == filename {
			if sib.Lfs != nil && sib.Lfs.Oid != "" {
				size := sib.Lfs.Size
				if size == 0 {
					size = sib.Size
				}
				return strings.ToLower(sib.Lfs.Oid), size
			}
			return "", sib.Size
		}
	}
	return "", 0
}

func sha256File(path string) (string, int64, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", 0, err
	}
	defer f.Close()
	h := sha256.New()
	n, err := io.Copy(h, f)
	if err != nil {
		return "", 0, err
	}
	return hex.EncodeToString(h.Sum(nil)), n, nil
}

func shortHash(h string) string {
	if len(h) > 12 {
		return h[:12]
	}
	return h
}

func (m *ModelManager) runDownload(t *downloadTask) {
	t.mu.Lock()
	if t.cancelReq {
		t.state = "cancelled"
		t.cancelReq = false
		t.pauseReq = false
		_ = os.Remove(t.partPath)
		t.received = 0
		t.cancel = nil
		t.mu.Unlock()
		m.emitTask(t, true)
		return
	}
	if t.pauseReq {
		t.state = "paused"
		t.pauseReq = false
		t.mu.Unlock()
		m.emitTask(t, true)
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	t.cancel = cancel
	t.state = "downloading"
	t.errMsg = ""
	t.pauseReq = false
	t.sha256 = ""
	httpURL := t.url
	expected := t.expectedSha
	partPath := t.partPath
	finalPath := t.finalPath
	sidecarPath := t.sidecarPath
	repoID := t.repoID
	filename := t.filename
	sizeHint := t.sizeHint
	t.mu.Unlock()
	defer cancel()

	if expected == "" {
		if sha, size := fetchHFSha(repoID, filename); sha != "" {
			expected = sha
			t.mu.Lock()
			t.expectedSha = sha
			if t.total == 0 && size > 0 {
				t.total = size
			}
			t.mu.Unlock()
		}
	}
	if sizeHint > 0 {
		t.mu.Lock()
		if t.total == 0 {
			t.total = sizeHint
		}
		t.mu.Unlock()
	}
	if err := os.MkdirAll(filepath.Dir(partPath), 0o755); err != nil {
		m.failTask(t, "cannot create models directory: "+err.Error())
		return
	}
	var offset int64
	if st, err := os.Stat(partPath); err == nil {
		offset = st.Size()
	}
	t.mu.Lock()
	t.received = offset
	t.mu.Unlock()
	m.emitTask(t, true)

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, httpURL, nil)
	if err != nil {
		m.failTask(t, err.Error())
		return
	}
	req.Header.Set("User-Agent", "quantz-worker/0.1.0")
	if token := os.Getenv("HF_TOKEN"); token != "" && strings.Contains(httpURL, "huggingface.co") {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if offset > 0 {
		req.Header.Set("Range", fmt.Sprintf("bytes=%d-", offset))
	}
	client := &http.Client{
		Transport: &http.Transport{
			Proxy:                 http.ProxyFromEnvironment,
			ResponseHeaderTimeout: 45 * time.Second,
			IdleConnTimeout:       90 * time.Second,
		},
	}
	resp, err := client.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			m.interrupt(t)
			return
		}
		m.failTask(t, "download failed: "+err.Error())
		return
	}
	defer resp.Body.Close()

	switch {
	case resp.StatusCode == http.StatusPartialContent:
		total := parseContentRangeTotal(resp.Header.Get("Content-Range"))
		if total <= 0 {
			if resp.ContentLength > 0 {
				total = offset + resp.ContentLength
			} else {
				total = -1
			}
		}
		t.mu.Lock()
		t.total = total
		t.mu.Unlock()
	case resp.StatusCode == http.StatusOK:
		offset = 0
		total := resp.ContentLength
		if total <= 0 {
			total = -1
		}
		t.mu.Lock()
		t.received = 0
		t.total = total
		t.mu.Unlock()
	case resp.StatusCode == http.StatusRequestedRangeNotSatisfiable:
		// The .part file already holds the full file.
		t.mu.Lock()
		if t.total <= 0 {
			t.total = offset
		}
		t.mu.Unlock()
	default:
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 300))
		msg := fmt.Sprintf("HTTP %d %s", resp.StatusCode, strings.TrimSpace(string(body)))
		if len(msg) > 400 {
			msg = msg[:400]
		}
		m.failTask(t, msg)
		return
	}

	if resp.StatusCode != http.StatusRequestedRangeNotSatisfiable {
		flags := os.O_CREATE | os.O_WRONLY
		if offset == 0 {
			flags |= os.O_TRUNC
		} else {
			flags |= os.O_APPEND
		}
		f, err := os.OpenFile(partPath, flags, 0o644)
		if err != nil {
			m.failTask(t, "cannot open partial file: "+err.Error())
			return
		}
		m.emitTask(t, true)
		buf := make([]byte, 64*1024)
		lastBytes := offset
		lastTime := time.Now()
		var readErr error
		for {
			n, rerr := resp.Body.Read(buf)
			if n > 0 {
				if _, werr := f.Write(buf[:n]); werr != nil {
					_ = f.Close()
					m.failTask(t, "write failed: "+werr.Error())
					return
				}
				offset += int64(n)
				now := time.Now()
				speed := 0.0
				if el := now.Sub(lastTime).Seconds(); el >= 0.25 {
					speed = float64(offset-lastBytes) / el
					lastBytes = offset
					lastTime = now
				}
				t.mu.Lock()
				t.received = offset
				if speed > 0 {
					t.speed = speed
				}
				t.mu.Unlock()
				m.progressTick(t)
			}
			if rerr != nil {
				readErr = rerr
				break
			}
		}
		closeErr := f.Close()
		if readErr != nil && readErr != io.EOF {
			if ctx.Err() != nil {
				m.interrupt(t)
				return
			}
			m.failTask(t, "download interrupted: "+readErr.Error())
			return
		}
		if closeErr != nil {
			m.failTask(t, "write failed: "+closeErr.Error())
			return
		}
	}
	if ctx.Err() != nil {
		m.interrupt(t)
		return
	}

	t.mu.Lock()
	t.state = "verifying"
	t.speed = 0
	t.mu.Unlock()
	m.emitTask(t, true)

	hash, size, err := sha256File(partPath)
	if err != nil {
		m.failTask(t, "cannot read downloaded file: "+err.Error())
		return
	}
	if expected != "" && !strings.EqualFold(hash, expected) {
		_ = os.Remove(partPath)
		t.mu.Lock()
		t.received = 0
		t.mu.Unlock()
		m.failTask(t, fmt.Sprintf("SHA-256 mismatch (expected %s…, got %s…)", shortHash(expected), shortHash(hash)))
		return
	}
	if err := os.MkdirAll(filepath.Dir(finalPath), 0o755); err != nil {
		m.failTask(t, "cannot create model directory: "+err.Error())
		return
	}
	if err := os.Rename(partPath, finalPath); err != nil {
		m.failTask(t, "cannot finalize model file: "+err.Error())
		return
	}
	st, _ := os.Stat(finalPath)
	rec := LocalModelRecord{
		ID:           modelID(repoID, filename),
		RepoID:       repoID,
		Filename:     filename,
		DisplayName:  displayNameFor(filename),
		Path:         finalPath,
		SizeBytes:    size,
		Sha256:       hash,
		Quantization: detectQuantization(filename),
		Parameters:   detectParameters(filename, repoID),
		DownloadedAt: time.Now().UnixMilli(),
		Status:       "downloaded",
	}
	if st != nil {
		rec.SizeBytes = st.Size()
	}
	sidecar, _ := json.MarshalIndent(rec, "", "  ")
	if err := os.WriteFile(sidecarPath, sidecar, 0o644); err != nil {
		m.failTask(t, "cannot write model metadata: "+err.Error())
		return
	}
	t.mu.Lock()
	t.state = "completed"
	t.sha256 = hash
	t.received = rec.SizeBytes
	t.total = rec.SizeBytes
	t.speed = 0
	t.cancel = nil
	t.mu.Unlock()
	m.emitTask(t, true)
}

func (m *ModelManager) pause(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[struct {
		DownloadID string `json:"downloadId"`
	}](raw)
	if perr != nil {
		return nil, perr
	}
	m.mu.Lock()
	t := m.tasks[params.DownloadID]
	m.mu.Unlock()
	if t == nil {
		return nil, &protocol.RPCError{Code: "not_found", Message: "no such download"}
	}
	t.mu.Lock()
	switch t.state {
	case "completed", "cancelled", "error", "paused":
		t.mu.Unlock()
		return map[string]any{"ok": true}, nil
	}
	t.pauseReq = true
	cancel := t.cancel
	t.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	return map[string]any{"ok": true}, nil
}

func (m *ModelManager) resume(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[struct {
		DownloadID string `json:"downloadId"`
	}](raw)
	if perr != nil {
		return nil, perr
	}
	m.mu.Lock()
	t := m.tasks[params.DownloadID]
	m.mu.Unlock()
	if t == nil {
		return nil, &protocol.RPCError{Code: "not_found", Message: "no such download"}
	}
	t.mu.Lock()
	if t.state == "completed" || t.state == "cancelled" {
		t.mu.Unlock()
		return nil, &protocol.RPCError{Code: "invalid_state", Message: "download already " + t.state}
	}
	if t.state == "paused" || t.state == "error" {
		t.state = "queued"
		t.pauseReq = false
		t.cancelReq = false
		t.errMsg = ""
		t.mu.Unlock()
		m.emitTask(t, true)
		go m.runDownload(t)
		return map[string]any{"ok": true}, nil
	}
	t.mu.Unlock()
	return map[string]any{"ok": true}, nil
}

func (m *ModelManager) cancel(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[struct {
		DownloadID string `json:"downloadId"`
	}](raw)
	if perr != nil {
		return nil, perr
	}
	m.mu.Lock()
	t := m.tasks[params.DownloadID]
	m.mu.Unlock()
	if t == nil {
		return nil, &protocol.RPCError{Code: "not_found", Message: "no such download"}
	}
	t.mu.Lock()
	switch t.state {
	case "completed":
		t.mu.Unlock()
		return nil, &protocol.RPCError{Code: "invalid_state", Message: "download already completed"}
	case "paused", "error", "cancelled":
		t.state = "cancelled"
		t.cancelReq = false
		t.pauseReq = false
		t.speed = 0
		t.cancel = nil
		_ = os.Remove(t.partPath)
		t.received = 0
		t.mu.Unlock()
		m.emitTask(t, true)
		return map[string]any{"ok": true}, nil
	}
	t.cancelReq = true
	t.pauseReq = false
	cancel := t.cancel
	t.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	return map[string]any{"ok": true}, nil
}

func (m *ModelManager) scanRecords() []LocalModelRecord {
	records := make([]LocalModelRecord, 0)
	_ = filepath.WalkDir(m.dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		if !strings.HasSuffix(d.Name(), ".gguf.quantz.json") && !strings.HasSuffix(d.Name(), ".ggml.quantz.json") && !strings.HasSuffix(d.Name(), ".quantz.json") {
			return nil
		}
		data, rerr := os.ReadFile(p)
		if rerr != nil {
			return nil
		}
		var rec LocalModelRecord
		if jerr := json.Unmarshal(data, &rec); jerr != nil || rec.ID == "" {
			return nil
		}
		if rec.Status == "" {
			rec.Status = "downloaded"
		}
		records = append(records, rec)
		return nil
	})
	sort.SliceStable(records, func(i, j int) bool { return records[i].DownloadedAt > records[j].DownloadedAt })
	return records
}

func (m *ModelManager) findRecord(id string) (LocalModelRecord, *protocol.RPCError) {
	for _, rec := range m.scanRecords() {
		if rec.ID == id {
			return rec, nil
		}
	}
	return LocalModelRecord{}, &protocol.RPCError{Code: "not_found", Message: "no such local model"}
}

func (m *ModelManager) list() any {
	records := m.scanRecords()
	m.mu.Lock()
	downloads := make([]ModelDownloadState, 0, len(m.taskOrder))
	for _, id := range m.taskOrder {
		if t := m.tasks[id]; t != nil {
			downloads = append(downloads, t.snapshot())
		}
	}
	loadedCopy := make(map[string]*loadedModel, len(m.loaded))
	for k, v := range m.loaded {
		loadedCopy[k] = v
	}
	m.mu.Unlock()
	for i := range records {
		if _, err := os.Stat(records[i].Path); err != nil {
			records[i].Status = "missing"
		}
		if lm, ok := loadedCopy[records[i].ID]; ok {
			records[i].Loaded = true
			records[i].Endpoint = lm.endpoint
		}
	}
	return map[string]any{"models": records, "downloads": downloads, "llamaServer": m.w.llamaPath}
}

func freePort() int {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return 8080
	}
	defer l.Close()
	if addr, ok := l.Addr().(*net.TCPAddr); ok {
		return addr.Port
	}
	return 8080
}

func readTail(path string, maxBytes int64) string {
	f, err := os.Open(path)
	if err != nil {
		return "(no log available)"
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return "(no log available)"
	}
	start := st.Size() - maxBytes
	if start < 0 {
		start = 0
	}
	buf := make([]byte, st.Size()-start)
	if _, err := f.ReadAt(buf, start); err != nil && err != io.EOF {
		return "(no log available)"
	}
	return strings.TrimSpace(string(buf))
}

func (m *ModelManager) load(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[struct {
		ModelID     string `json:"modelId"`
		ContextSize int    `json:"contextSize"`
		GpuLayers   *int   `json:"gpuLayers"`
		Threads     int    `json:"threads"`
		Port        int    `json:"port"`
	}](raw)
	if perr != nil {
		return nil, perr
	}
	if strings.TrimSpace(params.ModelID) == "" {
		return nil, &protocol.RPCError{Code: "invalid_params", Message: "modelId is required"}
	}
	record, rpcErr := m.findRecord(params.ModelID)
	if rpcErr != nil {
		return nil, rpcErr
	}
	if _, err := os.Stat(record.Path); err != nil {
		return nil, &protocol.RPCError{Code: "not_found", Message: "model file is missing from disk"}
	}
	m.mu.Lock()
	if lm, ok := m.loaded[params.ModelID]; ok {
		res := map[string]any{"modelId": record.ID, "endpoint": lm.endpoint, "port": lm.port, "pid": lm.cmd.Process.Pid, "loadedAt": lm.loadedAt}
		m.mu.Unlock()
		return res, nil
	}
	m.mu.Unlock()

	llama := m.w.llamaPath
	if llama == "" {
		llama = findLlamaServer(m.w.cfg.LlamaServer)
		m.w.llamaPath = llama
	}
	if llama == "" {
		return nil, &protocol.RPCError{
			Code:    "llama_unavailable",
			Message: "llama-server was not found. Install llama.cpp, add llama-server to PATH, or start the worker with --llama-server /path/to/llama-server.",
		}
	}
	port := params.Port
	if port <= 0 || port > 65535 {
		port = freePort()
	}
	ctxSize := params.ContextSize
	if ctxSize <= 0 {
		ctxSize = 4096
	}
	if ctxSize < 256 {
		ctxSize = 256
	}
	threads := params.Threads
	if threads <= 0 {
		threads = runtime.NumCPU()
	}
	if threads > 128 {
		threads = 128
	}
	gpuLayers := 0
	if params.GpuLayers != nil {
		gpuLayers = *params.GpuLayers
	}
	args := []string{
		"-m", record.Path,
		"--host", "127.0.0.1",
		"--port", strconv.Itoa(port),
		"-c", strconv.Itoa(ctxSize),
		"-t", strconv.Itoa(threads),
	}
	if gpuLayers != 0 {
		args = append(args, "-ngl", strconv.Itoa(gpuLayers))
	}
	logDir := filepath.Join(m.w.dataDir, "logs")
	_ = os.MkdirAll(logDir, 0o755)
	logPath := filepath.Join(logDir, fmt.Sprintf("llama-%d.log", port))
	logFile, lerr := os.Create(logPath)
	cmd := exec.Command(llama, args...)
	cmd.Dir = m.dir
	configureCommand(cmd)
	if lerr == nil {
		cmd.Stdout = logFile
		cmd.Stderr = logFile
	}
	if err := cmd.Start(); err != nil {
		if logFile != nil {
			_ = logFile.Close()
		}
		return nil, &protocol.RPCError{Code: "llama_error", Message: "failed to start llama-server: " + err.Error()}
	}
	lm := &loadedModel{
		record:   record,
		cmd:      cmd,
		port:     port,
		endpoint: fmt.Sprintf("http://127.0.0.1:%d/v1", port),
		logFile:  logFile,
		logPath:  logPath,
		done:     make(chan struct{}),
		loadedAt: time.Now().UnixMilli(),
	}
	m.mu.Lock()
	m.loaded[record.ID] = lm
	m.mu.Unlock()
	go func() {
		werr := cmd.Wait()
		lm.mu.Lock()
		lm.exited = true
		lm.exitErr = werr
		lm.mu.Unlock()
		close(lm.done)
		if logFile != nil {
			_ = logFile.Close()
		}
		m.mu.Lock()
		if cur := m.loaded[record.ID]; cur == lm {
			lm.mu.Lock()
			unloading := lm.unloading
			lm.mu.Unlock()
			if !unloading {
				delete(m.loaded, record.ID)
			}
		}
		m.mu.Unlock()
	}()

	removeLoaded := func() {
		m.mu.Lock()
		if m.loaded[record.ID] == lm {
			delete(m.loaded, record.ID)
		}
		m.mu.Unlock()
	}
	deadline := time.Now().Add(90 * time.Second)
	client := &http.Client{Timeout: 1500 * time.Millisecond}
	healthURL := fmt.Sprintf("http://127.0.0.1:%d/health", port)
	for {
		lm.mu.Lock()
		exited := lm.exited
		lm.mu.Unlock()
		if exited {
			removeLoaded()
			return nil, &protocol.RPCError{Code: "llama_error", Message: "llama-server exited during startup: " + readTail(logPath, 1500)}
		}
		resp, err := client.Get(healthURL)
		if err == nil {
			_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
			_ = resp.Body.Close()
			if resp.StatusCode == http.StatusOK {
				break
			}
		}
		if time.Now().After(deadline) {
			lm.mu.Lock()
			lm.unloading = true
			lm.mu.Unlock()
			_ = killProcessGroup(cmd)
			removeLoaded()
			return nil, &protocol.RPCError{Code: "llama_error", Message: "llama-server did not become ready within 90s: " + readTail(logPath, 800)}
		}
		select {
		case <-lm.done:
			continue
		case <-time.After(350 * time.Millisecond):
		}
	}
	return map[string]any{
		"modelId":  record.ID,
		"endpoint": lm.endpoint,
		"port":     lm.port,
		"pid":      cmd.Process.Pid,
		"loadedAt": lm.loadedAt,
	}, nil
}

func (m *ModelManager) unloadInternal(id string) {
	// Stop inference requests bound to this model before its process goes away.
	if m.w != nil && m.w.inferences != nil {
		m.w.inferences.cancelModel(id)
	}
	m.mu.Lock()
	lm := m.loaded[id]
	delete(m.loaded, id)
	m.mu.Unlock()
	if lm == nil {
		return
	}
	lm.mu.Lock()
	lm.unloading = true
	lm.mu.Unlock()
	if lm.cmd != nil && lm.cmd.Process != nil {
		_ = killProcessGroup(lm.cmd)
	}
	if lm.done != nil {
		select {
		case <-lm.done:
		case <-time.After(6 * time.Second):
		}
	}
}

func (m *ModelManager) unload(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[struct {
		ModelID string `json:"modelId"`
	}](raw)
	if perr != nil {
		return nil, perr
	}
	m.unloadInternal(params.ModelID)
	return map[string]any{"ok": true}, nil
}

func (m *ModelManager) remove(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[struct {
		ModelID string `json:"modelId"`
	}](raw)
	if perr != nil {
		return nil, perr
	}
	record, rpcErr := m.findRecord(params.ModelID)
	if rpcErr != nil {
		return nil, rpcErr
	}
	m.unloadInternal(record.ID)
	if err := os.Remove(record.Path); err != nil && !os.IsNotExist(err) {
		return nil, &protocol.RPCError{Code: "fs_error", Message: "cannot remove model file: " + err.Error()}
	}
	_ = os.Remove(record.Path + ".quantz.json")
	// Remove empty directories up to the models directory.
	dir := filepath.Dir(record.Path)
	for dir != m.dir && strings.HasPrefix(dir, m.dir) {
		if err := os.Remove(dir); err != nil {
			break
		}
		dir = filepath.Dir(dir)
	}
	return map[string]any{"ok": true}, nil
}

func (m *ModelManager) close() {
	if m.w != nil && m.w.inferences != nil {
		m.w.inferences.cancelAll()
	}
	m.mu.Lock()
	ids := make([]string, 0, len(m.loaded))
	for id := range m.loaded {
		ids = append(ids, id)
	}
	m.mu.Unlock()
	for _, id := range ids {
		m.unloadInternal(id)
	}
}

var _ = reModelName
