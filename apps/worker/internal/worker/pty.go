package worker

import (
	"encoding/json"
	"strconv"
	"sync"
	"time"

	"github.com/abgreplicationerr5-maker/quantz/apps/worker/internal/protocol"
)

func itoa(n int) string { return strconv.Itoa(n) }

type ptyDataEvent struct {
	ID   string `json:"id"`
	Data string `json:"data"`
}

type ptyExitEvent struct {
	ID       string `json:"id"`
	ExitCode int    `json:"exitCode"`
}

type ptySession struct {
	id   string
	proc ptyProcess
	w    *Worker
}

func (w *Worker) ptyOpen(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[struct {
		Cwd   string            `json:"cwd"`
		Cols  int               `json:"cols"`
		Rows  int               `json:"rows"`
		Shell string            `json:"shell"`
		Env   map[string]string `json:"env"`
	}](raw)
	if perr != nil {
		return nil, perr
	}
	cwd := w.jail.Root()
	if params.Cwd != "" {
		resolved, err := w.jail.Resolve(params.Cwd)
		if err != nil {
			return nil, jailErr(err)
		}
		cwd = resolved
	}
	cols, rows := params.Cols, params.Rows
	if cols <= 0 {
		cols = 100
	}
	if rows <= 0 {
		rows = 30
	}
	shell := params.Shell
	if shell == "" {
		shell = w.cfg.Shell
	}
	if shell == "" {
		shell = defaultShell()
	}
	env := map[string]string{"TERM": "xterm-256color", "COLORTERM": "truecolor"}
	for k, v := range params.Env {
		env[k] = v
	}
	proc, usedShell, err := startPTY(shell, cwd, mergedEnv(env), cols, rows)
	if err != nil {
		return nil, &protocol.RPCError{Code: "pty_error", Message: err.Error()}
	}
	id := "pty_" + randomHex(6)
	sess := &ptySession{id: id, proc: proc, w: w}
	w.ptyMu.Lock()
	w.ptys[id] = sess
	w.ptyMu.Unlock()
	go func() {
		defer func() {
			w.ptyMu.Lock()
			delete(w.ptys, id)
			w.ptyMu.Unlock()
		}()
		buf := make([]byte, 32*1024)
		for {
			n, readErr := proc.Read(buf)
			if n > 0 {
				w.emit("pty.data", ptyDataEvent{ID: id, Data: string(buf[:n])})
			}
			if readErr != nil {
				break
			}
		}
		code, _ := proc.Wait()
		w.emit("pty.exit", ptyExitEvent{ID: id, ExitCode: code})
	}()
	return map[string]any{"id": id, "shell": usedShell}, nil
}

func (w *Worker) ptyWrite(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[struct {
		ID   string `json:"id"`
		Data string `json:"data"`
	}](raw)
	if perr != nil {
		return nil, perr
	}
	w.ptyMu.Lock()
	sess := w.ptys[params.ID]
	w.ptyMu.Unlock()
	if sess == nil {
		return nil, &protocol.RPCError{Code: "not_found", Message: "no such terminal session"}
	}
	if _, err := sess.proc.Write([]byte(params.Data)); err != nil {
		return nil, &protocol.RPCError{Code: "pty_error", Message: err.Error()}
	}
	return map[string]any{"ok": true}, nil
}

func (w *Worker) ptyResize(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[struct {
		ID   string `json:"id"`
		Cols int    `json:"cols"`
		Rows int    `json:"rows"`
	}](raw)
	if perr != nil {
		return nil, perr
	}
	w.ptyMu.Lock()
	sess := w.ptys[params.ID]
	w.ptyMu.Unlock()
	if sess == nil {
		return nil, &protocol.RPCError{Code: "not_found", Message: "no such terminal session"}
	}
	if params.Cols <= 0 || params.Rows <= 0 {
		return map[string]any{"ok": true}, nil
	}
	if err := sess.proc.Resize(params.Cols, params.Rows); err != nil {
		return nil, &protocol.RPCError{Code: "pty_error", Message: err.Error()}
	}
	return map[string]any{"ok": true}, nil
}

func (w *Worker) ptyClose(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[struct {
		ID string `json:"id"`
	}](raw)
	if perr != nil {
		return nil, perr
	}
	w.ptyMu.Lock()
	sess := w.ptys[params.ID]
	delete(w.ptys, params.ID)
	w.ptyMu.Unlock()
	if sess != nil {
		_ = sess.proc.Close()
	}
	return map[string]any{"ok": true}, nil
}

var _ = time.Second
var _ sync.Mutex
