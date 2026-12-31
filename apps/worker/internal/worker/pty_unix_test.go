//go:build !windows

package worker

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/abgreplicationerr5-maker/quantz/apps/worker/internal/protocol"
)

func TestPTYInteractiveSession(t *testing.T) {
	w := newTestWorker(t)
	p := attachTestPeer(t, w)
	open := call[struct {
		ID    string `json:"id"`
		Shell string `json:"shell"`
	}](t, w, "pty.open", map[string]any{"cols": 100, "rows": 30})
	if open.ID == "" || open.Shell == "" {
		t.Fatalf("unexpected pty.open result: %+v", open)
	}
	if res := call[map[string]any](t, w, "pty.resize", map[string]any{"id": open.ID, "cols": 120, "rows": 40}); res["ok"] != true {
		t.Fatalf("resize failed: %+v", res)
	}
	call[map[string]any](t, w, "pty.write", map[string]any{"id": open.ID, "data": "echo quantz-pty-ok; exit 0\n"})

	var output strings.Builder
	var exitCode = -1
	deadline := time.After(10 * time.Second)
	for exitCode == -1 {
		select {
		case data := <-p.send:
			env, err := protocol.Decode(data)
			if err != nil || env.Type != "event" {
				continue
			}
			switch env.Event {
			case "pty.data":
				var ev ptyDataEvent
				_ = json.Unmarshal(env.Payload, &ev)
				if ev.ID == open.ID {
					output.WriteString(ev.Data)
				}
			case "pty.exit":
				var ev ptyExitEvent
				_ = json.Unmarshal(env.Payload, &ev)
				if ev.ID == open.ID {
					exitCode = ev.ExitCode
				}
			}
		case <-deadline:
			t.Fatalf("timed out waiting for pty session; output so far: %q", output.String())
		}
	}
	if exitCode != 0 {
		t.Fatalf("expected exit code 0, got %d (output %q)", exitCode, output.String())
	}
	if !strings.Contains(output.String(), "quantz-pty-ok") {
		t.Fatalf("expected command output in PTY stream, got %q", output.String())
	}
	callErr(t, w, "pty.write", map[string]any{"id": "missing", "data": "x"}, "not_found")
	callErr(t, w, "pty.resize", map[string]any{"id": "missing", "cols": 1, "rows": 1}, "not_found")

	// Close should terminate an interactive shell.
	open2 := call[struct {
		ID string `json:"id"`
	}](t, w, "pty.open", map[string]any{"cols": 80, "rows": 24})
	call[map[string]any](t, w, "pty.close", map[string]any{"id": open2.ID})
	payload := waitForEvent(t, p, "pty.exit", 6*time.Second, func(raw json.RawMessage) bool {
		var ev ptyExitEvent
		_ = json.Unmarshal(raw, &ev)
		return ev.ID == open2.ID
	})
	var ev ptyExitEvent
	_ = json.Unmarshal(payload, &ev)
	if ev.ID != open2.ID {
		t.Fatalf("unexpected pty exit: %+v", ev)
	}
}
