package worker

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/abgreplicationerr5-maker/quantz/apps/worker/internal/protocol"
)

func newTestWorker(t *testing.T) *Worker {
	t.Helper()
	ws := t.TempDir()
	data := t.TempDir()
	w, err := New(Config{Name: "test-worker", Workspace: ws, DataDir: data})
	if err != nil {
		t.Fatalf("new worker: %v", err)
	}
	t.Cleanup(w.Close)
	return w
}

func call[T any](t *testing.T, w *Worker, method string, params any) T {
	t.Helper()
	var raw json.RawMessage
	if params != nil {
		b, err := json.Marshal(params)
		if err != nil {
			t.Fatalf("marshal params: %v", err)
		}
		raw = b
	}
	res, rpcErr := w.Handle(method, raw)
	if rpcErr != nil {
		t.Fatalf("%s failed: %s", method, rpcErr.Error())
	}
	data, err := json.Marshal(res)
	if err != nil {
		t.Fatalf("marshal result: %v", err)
	}
	var out T
	if err := json.Unmarshal(data, &out); err != nil {
		t.Fatalf("unmarshal result for %s: %v (%s)", method, err, string(data))
	}
	return out
}

func callErr(t *testing.T, w *Worker, method string, params any, wantCode string) *protocol.RPCError {
	t.Helper()
	b, _ := json.Marshal(params)
	_, rpcErr := w.Handle(method, b)
	if rpcErr == nil {
		t.Fatalf("%s: expected error %s, got success", method, wantCode)
	}
	if wantCode != "" && rpcErr.Code != wantCode {
		t.Fatalf("%s: expected error code %s, got %s (%s)", method, wantCode, rpcErr.Code, rpcErr.Message)
	}
	return rpcErr
}

// testPeer is a Peer without a websocket connection; TrySend delivers to send.
func attachTestPeer(t *testing.T, w *Worker) *Peer {
	t.Helper()
	p := &Peer{w: w, send: make(chan []byte, 2048), done: make(chan struct{})}
	w.registerPeer(p)
	t.Cleanup(func() {
		w.unregisterPeer(p)
		p.close()
	})
	return p
}

func waitForEvent(t *testing.T, p *Peer, name string, timeout time.Duration, match func(payload json.RawMessage) bool) json.RawMessage {
	t.Helper()
	deadline := time.After(timeout)
	for {
		select {
		case data := <-p.send:
			env, err := protocol.Decode(data)
			if err != nil {
				continue
			}
			if env.Type == "event" && env.Event == name {
				if match == nil || match(env.Payload) {
					return env.Payload
				}
			}
		case <-deadline:
			t.Fatalf("timed out waiting for event %s", name)
		}
	}
}

func TestPing(t *testing.T) {
	w := newTestWorker(t)
	res := call[map[string]any](t, w, "ping", nil)
	if res["pong"] != true {
		t.Fatalf("expected pong true, got %v", res)
	}
	if _, ok := res["time"].(float64); !ok {
		t.Fatalf("expected numeric time, got %v", res["time"])
	}
}

func TestSystemInfo(t *testing.T) {
	w := newTestWorker(t)
	info := call[protocol.SystemInfo](t, w, "sys.info", nil)
	if info.WorkerID == "" || info.OS == "" || info.CPUCount == 0 || info.WorkspaceRoot == "" {
		t.Fatalf("incomplete sys.info: %+v", info)
	}
	if info.Protocol != protocol.Version {
		t.Fatalf("protocol mismatch: %s", info.Protocol)
	}
}

func TestJailBlocksEscapes(t *testing.T) {
	root := t.TempDir()
	outside := t.TempDir()
	jail, err := NewJail(root)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := jail.Resolve("src/main.go"); err != nil {
		t.Fatalf("expected valid path, got %v", err)
	}
	for _, bad := range []string{"../secret", "a/../../secret", outside, "/etc/passwd"} {
		if _, err := jail.Resolve(bad); err == nil {
			t.Fatalf("expected escape %q to be blocked", bad)
		}
	}
	// Symlink inside workspace pointing outside must be rejected.
	outsideFile := filepath.Join(outside, "loot.txt")
	if err := os.WriteFile(outsideFile, []byte("nope"), 0o644); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(root, "escape")
	if err := os.Symlink(outside, link); err != nil {
		t.Skipf("cannot create symlink: %v", err)
	}
	if _, err := jail.Resolve("escape/loot.txt"); err == nil {
		t.Fatalf("expected symlink escape to be blocked")
	}
	if _, err := jail.Resolve("escape/new-file.txt"); err == nil {
		t.Fatalf("expected write through symlink escape to be blocked")
	}
}

func TestFsOperations(t *testing.T) {
	w := newTestWorker(t)
	ws := w.jail.Root()

	// write + read
	content := "export const x = 1;\n"
	wr := call[map[string]any](t, w, "fs.write", map[string]any{"path": "src/app.ts", "content": content})
	if int(wr["size"].(float64)) != len(content) {
		t.Fatalf("unexpected size: %v", wr["size"])
	}
	rd := call[struct {
		Content  string `json:"content"`
		Encoding string `json:"encoding"`
		Size     int64  `json:"size"`
	}](t, w, "fs.read", map[string]any{"path": "src/app.ts"})
	if rd.Encoding != "utf8" || !strings.Contains(rd.Content, "export const x") {
		t.Fatalf("unexpected read: %+v", rd)
	}

	// binary round trip via base64
	bin := []byte{0x00, 0x01, 0x02, 0xff, 0xfe}
	call[map[string]any](t, w, "fs.write", map[string]any{"path": "data/blob.bin", "content": encodeB64(bin), "encoding": "base64"})
	rbin := call[struct {
		Content  string `json:"content"`
		Encoding string `json:"encoding"`
	}](t, w, "fs.read", map[string]any{"path": "data/blob.bin"})
	if rbin.Encoding != "base64" || rbin.Content != encodeB64(bin) {
		t.Fatalf("expected base64 content, got %+v", rbin)
	}

	// mkdir + list (one level)
	call[map[string]any](t, w, "fs.mkdir", map[string]any{"path": "empty/dir"})
	list := call[struct {
		Entries []fsEntry `json:"entries"`
	}](t, w, "fs.list", map[string]any{"path": ""})
	names := map[string]string{}
	for _, e := range list.Entries {
		names[e.Name] = e.Type
	}
	if names["src"] != "dir" || names["data"] != "dir" || names["empty"] != "dir" {
		t.Fatalf("unexpected root listing: %+v", list.Entries)
	}
	// recursive list includes nested file
	deep := call[struct {
		Entries   []fsEntry `json:"entries"`
		Truncated bool      `json:"truncated"`
	}](t, w, "fs.list", map[string]any{"path": "src", "depth": 3})
	if len(deep.Entries) != 1 || deep.Entries[0].Path != "src/app.ts" {
		t.Fatalf("unexpected nested listing: %+v", deep)
	}

	// rename + delete
	call[map[string]any](t, w, "fs.rename", map[string]any{"from": "src/app.ts", "to": "src/main.ts"})
	if _, err := os.Stat(filepath.Join(ws, "src/main.ts")); err != nil {
		t.Fatalf("rename failed: %v", err)
	}
	call[map[string]any](t, w, "fs.delete", map[string]any{"path": "data/blob.bin"})
	if _, err := os.Stat(filepath.Join(ws, "data/blob.bin")); !os.IsNotExist(err) {
		t.Fatalf("delete failed")
	}
	call[map[string]any](t, w, "fs.delete", map[string]any{"path": "empty", "recursive": true})

	// jail violations
	callErr(t, w, "fs.read", map[string]any{"path": "../outside.txt"}, "outside_workspace")
	callErr(t, w, "fs.write", map[string]any{"path": "../evil.txt", "content": "x"}, "outside_workspace")
	callErr(t, w, "fs.delete", map[string]any{"path": ".", "recursive": true}, "invalid_params")
	callErr(t, w, "fs.read", map[string]any{"path": "does-not-exist.txt"}, "not_found")
}

func encodeB64(b []byte) string {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	_ = enc
	const table = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
	_ = table
	// base64.StdEncoding is used elsewhere; keep this helper tiny and dependency free.
	out := make([]byte, 0, (len(b)+2)/3*4)
	for i := 0; i < len(b); i += 3 {
		var n, k int
		n = int(b[i]) << 16
		k = 1
		if i+1 < len(b) {
			n |= int(b[i+1]) << 8
			k++
		}
		if i+2 < len(b) {
			n |= int(b[i+2])
			k++
		}
		out = append(out, table[(n>>18)&63], table[(n>>12)&63])
		if k > 1 {
			out = append(out, table[(n>>6)&63])
		} else {
			out = append(out, '=')
		}
		if k > 2 {
			out = append(out, table[n&63])
		} else {
			out = append(out, '=')
		}
	}
	return string(out)
}

func TestFsWatch(t *testing.T) {
	w := newTestWorker(t)
	p := attachTestPeer(t, w)
	res := call[map[string]any](t, w, "fs.watch", map[string]any{"enable": true})
	if res["watching"] != true {
		t.Fatalf("expected watching true")
	}
	go func() {
		time.Sleep(150 * time.Millisecond)
		_ = os.WriteFile(filepath.Join(w.jail.Root(), "watched.txt"), []byte("hello"), 0o644)
	}()
	payload := waitForEvent(t, p, "fs.changed", 5*time.Second, nil)
	var ev fsChangedEvent
	_ = json.Unmarshal(payload, &ev)
	if ev.Path != "watched.txt" {
		t.Fatalf("unexpected watch event: %+v", ev)
	}
	call[map[string]any](t, w, "fs.watch", map[string]any{"enable": false})
}

func TestGrep(t *testing.T) {
	w := newTestWorker(t)
	root := w.jail.Root()
	mustWrite := func(rel, content string) {
		full := filepath.Join(root, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	mustWrite(".gitignore", "ignored-dir/\n*.gen.ts\n")
	mustWrite("src/a.ts", "const needle = 1;\n// NEEDLE two\n")
	mustWrite("src/b.py", "needle = 'yes'\n")
	mustWrite("ignored-dir/c.ts", "needle\n")
	mustWrite("src/x.gen.ts", "needle\n")
	mustWrite("node_modules/pkg/index.js", "needle\n")
	mustWrite("image.bin", "\x00needle")

	// literal, case-insensitive default
	res := call[grepResult](t, w, "search.grep", map[string]any{"query": "needle"})
	if len(res.Matches) != 3 {
		t.Fatalf("expected 3 matches, got %d: %+v", len(res.Matches), res.Matches)
	}
	seen := map[string]bool{}
	for _, m := range res.Matches {
		seen[fmt.Sprintf("%s:%d", m.Path, m.Line)] = true
	}
	for _, want := range []string{"src/a.ts:1", "src/a.ts:2", "src/b.py:1"} {
		if !seen[want] {
			t.Fatalf("missing match %s in %+v", want, res.Matches)
		}
	}

	// case sensitive regex
	res2 := call[grepResult](t, w, "search.grep", map[string]any{"query": "NEEDLE\\s+\\w+", "regex": true, "caseSensitive": true})
	if len(res2.Matches) != 1 || res2.Matches[0].Line != 2 {
		t.Fatalf("expected one case-sensitive regex match on line 2, got %+v", res2.Matches)
	}

	// include filter + max results
	res3 := call[grepResult](t, w, "search.grep", map[string]any{"query": "needle", "include": "*.py"})
	if len(res3.Matches) != 1 || res3.Matches[0].Path != "src/b.py" {
		t.Fatalf("include filter failed: %+v", res3.Matches)
	}
	res4 := call[grepResult](t, w, "search.grep", map[string]any{"query": "needle", "maxResults": 1})
	if len(res4.Matches) != 1 || !res4.Truncated {
		t.Fatalf("expected truncated result, got %+v", res4)
	}
	callErr(t, w, "search.grep", map[string]any{"query": "(", "regex": true}, "invalid_params")
	callErr(t, w, "search.grep", map[string]any{"query": ""}, "invalid_params")
}

func TestExec(t *testing.T) {
	w := newTestWorker(t)
	res := call[execResult](t, w, "exec", map[string]any{"command": "echo hello && echo err >&2"})
	if res.ExitCode != 0 || strings.TrimSpace(res.Stdout) != "hello" || strings.TrimSpace(res.Stderr) != "err" {
		t.Fatalf("unexpected exec result: %+v", res)
	}
	fail := call[execResult](t, w, "exec", map[string]any{"command": "exit 7"})
	if fail.ExitCode != 7 {
		t.Fatalf("expected exit code 7, got %+v", fail)
	}
	slow := call[execResult](t, w, "exec", map[string]any{"command": "sleep 5", "timeoutMs": 300})
	if !slow.TimedOut {
		t.Fatalf("expected timeout, got %+v", slow)
	}
	// cwd inside workspace is honored
	_ = os.MkdirAll(filepath.Join(w.jail.Root(), "sub"), 0o755)
	cwdRes := call[execResult](t, w, "exec", map[string]any{"command": "pwd", "cwd": "sub"})
	if !strings.HasSuffix(strings.TrimSpace(cwdRes.Stdout), "/sub") {
		t.Fatalf("expected cwd sub, got %q", cwdRes.Stdout)
	}
	callErr(t, w, "exec", map[string]any{"command": "pwd", "cwd": "../"}, "outside_workspace")
	// env injection
	envRes := call[execResult](t, w, "exec", map[string]any{"command": "printf %s \"$QZ_TEST\"", "env": map[string]string{"QZ_TEST": "quantz-env"}})
	if strings.TrimSpace(envRes.Stdout) != "quantz-env" {
		t.Fatalf("env not applied: %q", envRes.Stdout)
	}
}

func TestExecStartStreamingAndKill(t *testing.T) {
	w := newTestWorker(t)
	p := attachTestPeer(t, w)
	start := call[struct {
		ID string `json:"id"`
	}](t, w, "exec.start", map[string]any{"command": "printf 'line1\\n'; printf 'line2\\n'; exit 3"})
	if start.ID == "" {
		t.Fatal("missing exec id")
	}
	var mu sync.Mutex
	var out strings.Builder
	exitCode := -1
	deadline := time.After(6 * time.Second)
	for exitCode == -1 {
		select {
		case data := <-p.send:
			env, _ := protocol.Decode(data)
			if env.Type != "event" {
				continue
			}
			switch env.Event {
			case "exec.output":
				var ev execOutputEvent
				_ = json.Unmarshal(env.Payload, &ev)
				if ev.ID == start.ID {
					mu.Lock()
					out.WriteString(ev.Data)
					mu.Unlock()
				}
			case "exec.exit":
				var ev execExitEvent
				_ = json.Unmarshal(env.Payload, &ev)
				if ev.ID == start.ID {
					exitCode = ev.ExitCode
				}
			}
		case <-deadline:
			t.Fatalf("timed out waiting for exec.exit")
		}
	}
	if exitCode != 3 {
		t.Fatalf("expected exit code 3, got %d", exitCode)
	}
	if !strings.Contains(out.String(), "line1") || !strings.Contains(out.String(), "line2") {
		t.Fatalf("missing streamed output: %q", out.String())
	}

	long := call[struct {
		ID string `json:"id"`
	}](t, w, "exec.start", map[string]any{"command": "sleep 30"})
	call[map[string]any](t, w, "exec.kill", map[string]any{"id": long.ID})
	payload := waitForEvent(t, p, "exec.exit", 6*time.Second, func(raw json.RawMessage) bool {
		var ev execExitEvent
		_ = json.Unmarshal(raw, &ev)
		return ev.ID == long.ID
	})
	var ev execExitEvent
	_ = json.Unmarshal(payload, &ev)
	if ev.ExitCode == 0 {
		t.Fatalf("expected non-zero exit after kill, got %+v", ev)
	}
	callErr(t, w, "exec.kill", map[string]any{"id": "nope"}, "not_found")
}

func TestGitWorkflow(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not installed")
	}
	w := newTestWorker(t)
	call[map[string]any](t, w, "fs.write", map[string]any{"path": "README.md", "content": "# demo\n"})
	// git status before init → not_a_repo
	callErr(t, w, "git.status", map[string]any{}, "not_a_repo")

	call[map[string]any](t, w, "git.init", map[string]any{"branch": "main"})
	dir := w.jail.Root()
	runGitCmd(t, dir, "config", "user.name", "Quantz Test")
	runGitCmd(t, dir, "config", "user.email", "test@example.com")

	st := call[struct {
		Branch  string      `json:"branch"`
		Changes []gitChange `json:"changes"`
		Clean   bool        `json:"clean"`
	}](t, w, "git.status", map[string]any{})
	if st.Branch != "main" || st.Clean || len(st.Changes) != 1 || st.Changes[0].Status != "??" {
		t.Fatalf("unexpected initial status: %+v", st)
	}
	call[map[string]any](t, w, "git.add", map[string]any{"paths": []string{"README.md"}})
	st2 := call[struct {
		Changes []gitChange `json:"changes"`
	}](t, w, "git.status", map[string]any{})
	if len(st2.Changes) != 1 || !st2.Changes[0].Staged || st2.Changes[0].Status != "A" {
		t.Fatalf("expected staged add, got %+v", st2.Changes)
	}
	call[map[string]any](t, w, "git.unstage", map[string]any{"paths": []string{"README.md"}})
	st3 := call[struct {
		Changes []gitChange `json:"changes"`
	}](t, w, "git.status", map[string]any{})
	if len(st3.Changes) != 1 || st3.Changes[0].Staged {
		t.Fatalf("expected unstaged file, got %+v", st3.Changes)
	}
	call[map[string]any](t, w, "git.add", map[string]any{"paths": []string{"README.md"}})
	commit := call[struct {
		Hash    string `json:"hash"`
		Summary string `json:"summary"`
	}](t, w, "git.commit", map[string]any{"message": "Initial commit"})
	if len(commit.Hash) < 7 || commit.Summary != "Initial commit" {
		t.Fatalf("unexpected commit result: %+v", commit)
	}

	// diff after edit
	call[map[string]any](t, w, "fs.write", map[string]any{"path": "README.md", "content": "# demo\nmore\n"})
	diff := call[struct {
		Diff  string   `json:"diff"`
		Files []string `json:"files"`
	}](t, w, "git.diff", map[string]any{})
	if !strings.Contains(diff.Diff, "+more") || len(diff.Files) != 1 {
		t.Fatalf("unexpected diff: %+v", diff)
	}

	// branch create + checkout
	call[map[string]any](t, w, "git.branch.create", map[string]any{"name": "feature/x"})
	branches := call[struct {
		Branches []gitBranch `json:"branches"`
	}](t, w, "git.branches", map[string]any{})
	foundCurrent := false
	foundMain := false
	for _, b := range branches.Branches {
		if b.Name == "feature/x" && b.Current {
			foundCurrent = true
		}
		if b.Name == "main" && !b.Current {
			foundMain = true
		}
	}
	if !foundCurrent || !foundMain {
		t.Fatalf("unexpected branches: %+v", branches.Branches)
	}
	call[map[string]any](t, w, "git.checkout", map[string]any{"name": "main"})
	callErr(t, w, "git.branch.create", map[string]any{"name": "-bad"}, "invalid_params")
	callErr(t, w, "git.show", map[string]any{"ref": "--help"}, "invalid_params")

	// log
	log := call[struct {
		Entries []gitLogEntry `json:"entries"`
	}](t, w, "git.log", map[string]any{"limit": 5})
	if len(log.Entries) != 1 || log.Entries[0].Subject != "Initial commit" || log.Entries[0].Author != "Quantz Test" {
		t.Fatalf("unexpected log: %+v", log.Entries)
	}
	// show file at ref
	show := call[struct {
		Content string `json:"content"`
	}](t, w, "git.show", map[string]any{"ref": "HEAD", "path": "README.md"})
	if strings.TrimSpace(show.Content) != "# demo" {
		t.Fatalf("unexpected git show: %q", show.Content)
	}
	// blame
	blame := call[struct {
		Lines []gitBlameLine `json:"lines"`
	}](t, w, "git.blame", map[string]any{"path": "README.md"})
	if len(blame.Lines) < 1 || blame.Lines[0].Author != "Quantz Test" || blame.Lines[0].Content != "# demo" || blame.Lines[0].Line != 1 {
		t.Fatalf("unexpected blame: %+v", blame.Lines)
	}

	// clone into subdirectory via worker
	src := filepath.Join(t.TempDir(), "origin")
	if err := os.MkdirAll(src, 0o755); err != nil {
		t.Fatal(err)
	}
	runGitCmd(t, src, "init", "-b", "main")
	runGitCmd(t, src, "config", "user.name", "Quantz Test")
	runGitCmd(t, src, "config", "user.email", "test@example.com")
	_ = os.WriteFile(filepath.Join(src, "hello.txt"), []byte("hi\n"), 0o644)
	runGitCmd(t, src, "add", "-A")
	runGitCmd(t, src, "commit", "-m", "origin commit")
	cloned := call[struct {
		Dir string `json:"dir"`
	}](t, w, "git.clone", map[string]any{"url": src, "dir": "clones/origin"})
	if cloned.Dir != "clones/origin" {
		t.Fatalf("unexpected clone dir: %q", cloned.Dir)
	}
	if _, err := os.Stat(filepath.Join(w.jail.Root(), "clones/origin/hello.txt")); err != nil {
		t.Fatalf("clone did not produce file: %v", err)
	}
	remotes := call[struct {
		Remotes []map[string]string `json:"remotes"`
	}](t, w, "git.remotes", map[string]any{"cwd": "clones/origin"})
	if len(remotes.Remotes) != 1 || remotes.Remotes[0]["name"] != "origin" {
		t.Fatalf("unexpected remotes: %+v", remotes.Remotes)
	}
	callErr(t, w, "git.clone", map[string]any{"url": src, "dir": "../escape"}, "outside_workspace")
}

func runGitCmd(t *testing.T, dir string, args ...string) {
	t.Helper()
	cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0")
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v failed: %v\n%s", args, err, out)
	}
}

func TestModelsDownloadResumeAndVerify(t *testing.T) {
	// Deterministic 1 MiB payload.
	payload := make([]byte, 1<<20)
	for i := range payload {
		payload[i] = byte((i*31 + 7) % 251)
	}
	sumHex, _, _ := func() (string, int64, error) {
		f := filepath.Join(t.TempDir(), "p")
		if err := os.WriteFile(f, payload, 0o644); err != nil {
			return "", 0, err
		}
		return sha256File(f)
	}()
	var mu sync.Mutex
	var ranges []string
	srv := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		mu.Lock()
		ranges = append(ranges, r.Header.Get("Range"))
		mu.Unlock()
		rng := r.Header.Get("Range")
		if strings.HasPrefix(rng, "bytes=") {
			var start int
			_, _ = fmt.Sscanf(strings.TrimPrefix(rng, "bytes="), "%d-", &start)
			if start >= len(payload) {
				rw.WriteHeader(http.StatusRequestedRangeNotSatisfiable)
				return
			}
			rw.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, len(payload)-1, len(payload)))
			rw.Header().Set("Content-Length", fmt.Sprintf("%d", len(payload)-start))
			rw.WriteHeader(http.StatusPartialContent)
			_, _ = rw.Write(payload[start:])
			return
		}
		rw.Header().Set("Content-Length", fmt.Sprintf("%d", len(payload)))
		_, _ = rw.Write(payload)
	}))
	defer srv.Close()

	w := newTestWorker(t)
	p := attachTestPeer(t, w)
	repoID := "acme/Demo-Coder-GGUF"
	filename := "demo-coder-Q4_K_M.gguf"
	finalPath := filepath.Join(w.dataDir, "models", "acme__Demo-Coder-GGUF", filename)
	partPath := finalPath + ".part"
	// Pre-seed half of the file to exercise Range resume.
	if err := os.MkdirAll(filepath.Dir(partPath), 0o755); err != nil {
		t.Fatal(err)
	}
	half := len(payload) / 2
	if err := os.WriteFile(partPath, payload[:half], 0o644); err != nil {
		t.Fatal(err)
	}

	start := call[struct {
		DownloadID string `json:"downloadId"`
	}](t, w, "models.download", map[string]any{
		"repoId": repoID, "filename": filename, "url": srv.URL + "/" + filename, "sha256": sumHex, "sizeBytes": len(payload),
	})
	if start.DownloadID == "" {
		t.Fatal("missing downloadId")
	}
	// Wait for completion event.
	var completed ModelDownloadState
	deadline := time.After(15 * time.Second)
	for completed.State != "completed" {
		payloadRaw := waitForEvent(t, p, "models.download", 15*time.Second, func(raw json.RawMessage) bool {
			var st ModelDownloadState
			_ = json.Unmarshal(raw, &st)
			return st.DownloadID == start.DownloadID && (st.State == "completed" || st.State == "error")
		})
		_ = json.Unmarshal(payloadRaw, &completed)
		select {
		case <-deadline:
			t.Fatalf("timed out")
		default:
		}
	}
	if completed.State != "completed" {
		t.Fatalf("download failed: %+v", completed)
	}
	if completed.Sha256 != sumHex || completed.ReceivedBytes != int64(len(payload)) {
		t.Fatalf("unexpected completed state: %+v", completed)
	}
	mu.Lock()
	gotRanges := append([]string{}, ranges...)
	mu.Unlock()
	if len(gotRanges) == 0 || gotRanges[0] != fmt.Sprintf("bytes=%d-", half) {
		t.Fatalf("expected resume Range header, got %v", gotRanges)
	}
	if _, err := os.Stat(partPath); !os.IsNotExist(err) {
		t.Fatalf("part file should be renamed away")
	}
	got, err := os.ReadFile(finalPath)
	if err != nil || !bytes.Equal(got, payload) {
		t.Fatalf("downloaded file mismatch (err=%v)", err)
	}
	// Sidecar + list
	list := call[struct {
		Models []LocalModelRecord `json:"models"`
	}](t, w, "models.list", nil)
	if len(list.Models) != 1 {
		t.Fatalf("expected 1 model record, got %d", len(list.Models))
	}
	rec := list.Models[0]
	if rec.RepoID != repoID || rec.Filename != filename || rec.Quantization != "Q4_K_M" || rec.Sha256 != sumHex || rec.Status != "downloaded" {
		t.Fatalf("unexpected record: %+v", rec)
	}

	// SHA mismatch → error state, part removed.
	bad := call[struct {
		DownloadID string `json:"downloadId"`
	}](t, w, "models.download", map[string]any{
		"repoId": repoID, "filename": "bad-Q4_K_M.gguf", "url": srv.URL + "/bad", "sha256": strings.Repeat("0", 64),
	})
	var badState ModelDownloadState
	for badState.State != "error" {
		raw := waitForEvent(t, p, "models.download", 15*time.Second, func(raw json.RawMessage) bool {
			var st ModelDownloadState
			_ = json.Unmarshal(raw, &st)
			return st.DownloadID == bad.DownloadID && (st.State == "error" || st.State == "completed")
		})
		_ = json.Unmarshal(raw, &badState)
	}
	if !strings.Contains(badState.Error, "SHA-256 mismatch") {
		t.Fatalf("expected mismatch error, got %+v", badState)
	}

	// Remove the good model.
	call[map[string]any](t, w, "models.remove", map[string]any{"modelId": rec.ID})
	if _, err := os.Stat(finalPath); !os.IsNotExist(err) {
		t.Fatalf("model file still exists after remove")
	}
	callErr(t, w, "models.remove", map[string]any{"modelId": rec.ID}, "not_found")
}

func TestModelsValidation(t *testing.T) {
	w := newTestWorker(t)
	callErr(t, w, "models.download", map[string]any{"repoId": "../evil/repo", "filename": "a.gguf"}, "invalid_params")
	callErr(t, w, "models.download", map[string]any{"repoId": "acme/demo", "filename": "../../evil.gguf"}, "invalid_params")
	callErr(t, w, "models.download", map[string]any{"repoId": "acme/demo", "filename": "notes.txt"}, "invalid_params")
	callErr(t, w, "models.download", map[string]any{"repoId": "acme/demo", "filename": "a.gguf", "url": "ftp://x/a.gguf"}, "invalid_params")
	callErr(t, w, "models.load", map[string]any{"modelId": "missing"}, "not_found")
}

func TestModelDownloadPauseResumeCancel(t *testing.T) {
	// Slow streaming server.
	chunk := bytes.Repeat([]byte("a"), 16*1024)
	srv := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		rw.Header().Set("Content-Length", fmt.Sprintf("%d", len(chunk)*200))
		if fl, ok := rw.(http.Flusher); ok {
			for i := 0; i < 200; i++ {
				if _, err := rw.Write(chunk); err != nil {
					return
				}
				fl.Flush()
				time.Sleep(25 * time.Millisecond)
			}
		}
	}))
	defer srv.Close()
	w := newTestWorker(t)
	p := attachTestPeer(t, w)
	start := call[struct {
		DownloadID string `json:"downloadId"`
	}](t, w, "models.download", map[string]any{"repoId": "acme/Slow-GGUF", "filename": "slow-Q4_0.gguf", "url": srv.URL + "/slow"})

	waitState := func(want string) ModelDownloadState {
		var st ModelDownloadState
		for st.State != want {
			raw := waitForEvent(t, p, "models.download", 10*time.Second, func(raw json.RawMessage) bool {
				var s ModelDownloadState
				_ = json.Unmarshal(raw, &s)
				return s.DownloadID == start.DownloadID && s.State == want
			})
			_ = json.Unmarshal(raw, &st)
		}
		return st
	}
	// Wait until some bytes have arrived.
	waitForEvent(t, p, "models.download", 10*time.Second, func(raw json.RawMessage) bool {
		var s ModelDownloadState
		_ = json.Unmarshal(raw, &s)
		return s.DownloadID == start.DownloadID && s.State == "downloading" && s.ReceivedBytes > 0
	})
	call[map[string]any](t, w, "models.pause", map[string]any{"downloadId": start.DownloadID})
	paused := waitState("paused")
	if paused.ReceivedBytes == 0 {
		t.Fatalf("expected partial bytes before pause, got %+v", paused)
	}
	call[map[string]any](t, w, "models.resume", map[string]any{"downloadId": start.DownloadID})
	waitForEvent(t, p, "models.download", 10*time.Second, func(raw json.RawMessage) bool {
		var s ModelDownloadState
		_ = json.Unmarshal(raw, &s)
		return s.DownloadID == start.DownloadID && s.State == "downloading" && s.ReceivedBytes > paused.ReceivedBytes
	})
	call[map[string]any](t, w, "models.cancel", map[string]any{"downloadId": start.DownloadID})
	cancelled := waitState("cancelled")
	if cancelled.ReceivedBytes != 0 {
		t.Fatalf("expected reset counters after cancel, got %+v", cancelled)
	}
}

func TestModelsLoadWithFakeLlamaServer(t *testing.T) {
	if _, err := exec.LookPath("python3"); err != nil {
		t.Skip("python3 not installed; cannot run fake llama-server")
	}
	w := newTestWorker(t)
	// Create a fake model record.
	finalPath := filepath.Join(w.dataDir, "models", "acme__Fake-GGUF", "fake-Q4_K_M.gguf")
	if err := os.MkdirAll(filepath.Dir(finalPath), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(finalPath, []byte("GGUF-FAKE"), 0o644); err != nil {
		t.Fatal(err)
	}
	rec := LocalModelRecord{ID: modelID("acme/Fake-GGUF", "fake-Q4_K_M.gguf"), RepoID: "acme/Fake-GGUF", Filename: "fake-Q4_K_M.gguf", DisplayName: "fake-Q4_K_M", Path: finalPath, SizeBytes: 9, Status: "downloaded", DownloadedAt: time.Now().UnixMilli()}
	sidecar, _ := json.Marshal(rec)
	if err := os.WriteFile(finalPath+".quantz.json", sidecar, 0o644); err != nil {
		t.Fatal(err)
	}

	// Without llama-server configured → clear error.
	callErr(t, w, "models.load", map[string]any{"modelId": rec.ID}, "")

	// Fake llama-server that answers /health with 200.
	script := filepath.Join(t.TempDir(), "llama-server")
	py := `import http.server, sys, json
port = int(sys.argv[sys.argv.index("--port")+1])
model = sys.argv[sys.argv.index("-m")+1]
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        body = json.dumps({"status": "ok", "model": model}).encode()
        self.send_response(200); self.send_header("Content-Type","application/json"); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
    def log_message(self, *a): pass
http.server.HTTPServer(("127.0.0.1", port), H).serve_forever()
`
	pyPath := filepath.Join(t.TempDir(), "fake_llama.py")
	if err := os.WriteFile(pyPath, []byte(py), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(script, []byte("#!/bin/sh\nexec python3 \""+pyPath+"\" \"$@\"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	w.llamaPath = script

	loaded := call[struct {
		ModelID  string `json:"modelId"`
		Endpoint string `json:"endpoint"`
		Port     int    `json:"port"`
	}](t, w, "models.load", map[string]any{"modelId": rec.ID, "contextSize": 2048, "threads": 2})
	if loaded.Endpoint == "" || loaded.Port == 0 || loaded.ModelID != rec.ID {
		t.Fatalf("unexpected load result: %+v", loaded)
	}
	resp, err := http.Get(fmt.Sprintf("http://127.0.0.1:%d/health", loaded.Port))
	if err != nil || resp.StatusCode != 200 {
		t.Fatalf("fake llama health failed: err=%v resp=%v", err, resp)
	}
	resp.Body.Close()
	list := call[struct {
		Models []LocalModelRecord `json:"models"`
	}](t, w, "models.list", nil)
	if len(list.Models) != 1 || !list.Models[0].Loaded || list.Models[0].Endpoint != loaded.Endpoint {
		t.Fatalf("expected loaded model in list: %+v", list.Models)
	}
	call[map[string]any](t, w, "models.unload", map[string]any{"modelId": rec.ID})
	time.Sleep(150 * time.Millisecond)
	list2 := call[struct {
		Models []LocalModelRecord `json:"models"`
	}](t, w, "models.list", nil)
	if list2.Models[0].Loaded {
		t.Fatalf("model should be unloaded")
	}
}

func TestDBQueryErrorRedactsPassword(t *testing.T) {
	w := newTestWorker(t)
	err := callErr(t, w, "db.query", map[string]any{
		"connectionUrl": "postgres://user:supersecretpw@127.0.0.1:1/nonexistent?sslmode=disable&connect_timeout=1",
		"sql":           "select 1",
	}, "db_error")
	if strings.Contains(err.Message, "supersecretpw") {
		t.Fatalf("password leaked in error: %s", err.Message)
	}
}

func TestUnknownMethod(t *testing.T) {
	w := newTestWorker(t)
	callErr(t, w, "nope.method", map[string]any{}, "unknown_method")
	callErr(t, w, "fs.read", map[string]any{"path": 123}, "invalid_params")
}
