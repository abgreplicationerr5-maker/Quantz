package worker

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/abgreplicationerr5-maker/quantz/apps/worker/internal/protocol"
)

const (
	defaultExecTimeout = 120 * time.Second
	maxExecTimeout     = 30 * time.Minute
	maxCapturedOutput  = 4 * 1024 * 1024
)

type execParams struct {
	Command   string            `json:"command"`
	Cwd       string            `json:"cwd"`
	Env       map[string]string `json:"env"`
	TimeoutMs int               `json:"timeoutMs"`
}

type execResult struct {
	ExitCode   int    `json:"exitCode"`
	Stdout     string `json:"stdout"`
	Stderr     string `json:"stderr"`
	DurationMs int64  `json:"durationMs"`
	TimedOut   bool   `json:"timedOut,omitempty"`
}

type execOutputEvent struct {
	ID     string `json:"id"`
	Stream string `json:"stream"`
	Data   string `json:"data"`
}

type execExitEvent struct {
	ID         string `json:"id"`
	ExitCode   int    `json:"exitCode"`
	DurationMs int64  `json:"durationMs"`
}

type limitedBuffer struct {
	buf       bytes.Buffer
	limit     int
	truncated bool
}

func (l *limitedBuffer) Write(p []byte) (int, error) {
	remaining := l.limit - l.buf.Len()
	if remaining > 0 {
		if len(p) > remaining {
			l.buf.Write(p[:remaining])
			l.truncated = true
		} else {
			l.buf.Write(p)
		}
	} else if len(p) > 0 {
		l.truncated = true
	}
	return len(p), nil
}

func (l *limitedBuffer) String() string {
	if l.truncated {
		return l.buf.String() + "\n… [output truncated]"
	}
	return l.buf.String()
}

func shellCommand(command string) (string, []string) {
	if isWindows() {
		comspec := os.Getenv("COMSPEC")
		if comspec == "" {
			comspec = "cmd.exe"
		}
		return comspec, []string{"/C", command}
	}
	shell := os.Getenv("SHELL")
	if shell == "" {
		shell = "/bin/sh"
	}
	return shell, []string{"-c", command}
}

func mergedEnv(extra map[string]string) []string {
	env := os.Environ()
	if len(extra) == 0 {
		return env
	}
	keys := make([]string, 0, len(extra))
	for k := range extra {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		env = append(env, k+"="+extra[k])
	}
	return env
}

func (w *Worker) execRun(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[execParams](raw)
	if perr != nil {
		return nil, perr
	}
	if strings.TrimSpace(params.Command) == "" {
		return nil, &protocol.RPCError{Code: "invalid_params", Message: "command is required"}
	}
	cwd := w.jail.Root()
	if params.Cwd != "" {
		resolved, err := w.jail.Resolve(params.Cwd)
		if err != nil {
			return nil, jailErr(err)
		}
		cwd = resolved
	}
	timeout := defaultExecTimeout
	if params.TimeoutMs > 0 {
		timeout = time.Duration(params.TimeoutMs) * time.Millisecond
	}
	if timeout > maxExecTimeout {
		timeout = maxExecTimeout
	}
	name, args := shellCommand(params.Command)
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Dir = cwd
	cmd.Env = mergedEnv(params.Env)
	stdout := &limitedBuffer{limit: maxCapturedOutput}
	stderr := &limitedBuffer{limit: maxCapturedOutput}
	cmd.Stdout = stdout
	cmd.Stderr = stderr
	cmd.Stdin = nil
	configureCommand(cmd)
	cmd.WaitDelay = 2 * time.Second
	cmd.Cancel = func() error { return killProcessGroup(cmd) }
	start := time.Now()
	err := cmd.Run()
	duration := time.Since(start)
	res := execResult{Stdout: stdout.String(), Stderr: stderr.String(), DurationMs: duration.Milliseconds()}
	if ctx.Err() == context.DeadlineExceeded {
		res.TimedOut = true
		res.ExitCode = -1
		if res.Stderr == "" {
			res.Stderr = "command timed out after " + timeout.String()
		}
		return res, nil
	}
	if err != nil {
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) {
			res.ExitCode = exitErr.ExitCode()
			return res, nil
		}
		// Shell could not be started at all.
		return nil, &protocol.RPCError{Code: "exec_error", Message: err.Error()}
	}
	res.ExitCode = 0
	return res, nil
}

type execSession struct {
	id       string
	cmd      *exec.Cmd
	cancel   context.CancelFunc
	mu       sync.Mutex
	finished bool
}

func (s *execSession) kill() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.finished || s.cmd == nil || s.cmd.Process == nil {
		return
	}
	_ = killProcessGroup(s.cmd)
}

func (w *Worker) execStart(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[struct {
		Command string            `json:"command"`
		Cwd     string            `json:"cwd"`
		Env     map[string]string `json:"env"`
		Label   string            `json:"label"`
	}](raw)
	if perr != nil {
		return nil, perr
	}
	if strings.TrimSpace(params.Command) == "" {
		return nil, &protocol.RPCError{Code: "invalid_params", Message: "command is required"}
	}
	cwd := w.jail.Root()
	if params.Cwd != "" {
		resolved, err := w.jail.Resolve(params.Cwd)
		if err != nil {
			return nil, jailErr(err)
		}
		cwd = resolved
	}
	name, args := shellCommand(params.Command)
	_, cancel := context.WithCancel(context.Background())
	cmd := exec.Command(name, args...)
	cmd.Dir = cwd
	cmd.Env = mergedEnv(params.Env)
	configureCommand(cmd)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		cancel()
		return nil, &protocol.RPCError{Code: "exec_error", Message: err.Error()}
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		cancel()
		return nil, &protocol.RPCError{Code: "exec_error", Message: err.Error()}
	}
	if err := cmd.Start(); err != nil {
		cancel()
		return nil, &protocol.RPCError{Code: "exec_error", Message: err.Error()}
	}
	id := "ex_" + randomHex(6)
	session := &execSession{id: id, cmd: cmd, cancel: cancel}
	w.execMu.Lock()
	w.execs[id] = session
	w.execMu.Unlock()
	started := time.Now()
	var wg sync.WaitGroup
	stream := func(r io.Reader, streamName string) {
		defer wg.Done()
		reader := bufio.NewReaderSize(r, 32*1024)
		for {
			line, readErr := reader.ReadString('\n')
			if len(line) > 0 {
				w.emit("exec.output", execOutputEvent{ID: id, Stream: streamName, Data: line})
			}
			if readErr != nil {
				return
			}
		}
	}
	wg.Add(2)
	go stream(stdout, "stdout")
	go stream(stderr, "stderr")
	go func() {
		wg.Wait()
		waitErr := cmd.Wait()
		exitCode := 0
		if waitErr != nil {
			var exitErr *exec.ExitError
			if errors.As(waitErr, &exitErr) {
				exitCode = exitErr.ExitCode()
			} else {
				exitCode = -1
			}
		}
		session.mu.Lock()
		session.finished = true
		session.mu.Unlock()
		cancel()
		w.execMu.Lock()
		delete(w.execs, id)
		w.execMu.Unlock()
		w.emit("exec.exit", execExitEvent{ID: id, ExitCode: exitCode, DurationMs: time.Since(started).Milliseconds()})
	}()
	return map[string]any{"id": id}, nil
}

func (w *Worker) execKill(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[struct {
		ID string `json:"id"`
	}](raw)
	if perr != nil {
		return nil, perr
	}
	w.execMu.Lock()
	session := w.execs[params.ID]
	w.execMu.Unlock()
	if session == nil {
		return nil, &protocol.RPCError{Code: "not_found", Message: "no such running command"}
	}
	session.kill()
	return map[string]any{"ok": true}, nil
}
