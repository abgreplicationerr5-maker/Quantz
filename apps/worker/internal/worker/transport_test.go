package worker

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/abgreplicationerr5-maker/quantz/apps/worker/internal/protocol"
	"github.com/gorilla/websocket"
)

func TestDirectWebSocketAuthAndRPC(t *testing.T) {
	w := newTestWorker(t)
	srv := httptest.NewServer(w.Handler("secret-token"))
	defer srv.Close()
	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http")

	// Missing token → 401.
	_, resp, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err == nil {
		t.Fatalf("expected unauthorized dial to fail")
	}
	if resp == nil || resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected HTTP 401, got %v", resp)
	}
	// Wrong token → 401.
	h := http.Header{}
	h.Set("Authorization", "Bearer wrong")
	if _, resp, err := websocket.DefaultDialer.Dial(wsURL, h); err == nil || resp == nil || resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 for wrong token")
	}

	// Correct bearer token → hello frame then RPC.
	h = http.Header{}
	h.Set("Authorization", "Bearer secret-token")
	conn, _, err := websocket.DefaultDialer.Dial(wsURL, h)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer conn.Close()
	_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	_, data, err := conn.ReadMessage()
	if err != nil {
		t.Fatalf("read hello: %v", err)
	}
	hello, err := protocol.Decode(data)
	if err != nil || hello.Type != "hello" || hello.Protocol != protocol.Version || hello.Info == nil {
		t.Fatalf("unexpected hello: %s (err=%v)", data, err)
	}

	// ping
	_ = conn.WriteMessage(websocket.TextMessage, []byte(`{"type":"req","id":"1","method":"ping","params":{}}`))
	env := readUntilRes(t, conn, "1")
	ok, _ := env.OK, env.Error
	if env.OK == nil || !*ok || env.Error != nil {
		t.Fatalf("unexpected ping response: %+v", env)
	}
	var pong map[string]any
	_ = json.Unmarshal(env.Result, &pong)
	if pong["pong"] != true {
		t.Fatalf("unexpected ping result: %s", env.Result)
	}

	// fs.write then fs.read
	_ = conn.WriteMessage(websocket.TextMessage, []byte(`{"type":"req","id":"2","method":"fs.write","params":{"path":"hello.txt","content":"hi ws"}}`))
	env2 := readUntilRes(t, conn, "2")
	if env2.OK == nil || !*env2.OK {
		t.Fatalf("write failed: %+v", env2)
	}
	_ = conn.WriteMessage(websocket.TextMessage, []byte(`{"type":"req","id":"3","method":"fs.read","params":{"path":"hello.txt"}}`))
	env3 := readUntilRes(t, conn, "3")
	var rd struct {
		Content string `json:"content"`
	}
	_ = json.Unmarshal(env3.Result, &rd)
	if rd.Content != "hi ws" {
		t.Fatalf("unexpected read result: %s", env3.Result)
	}

	// error response
	_ = conn.WriteMessage(websocket.TextMessage, []byte(`{"type":"req","id":"4","method":"fs.read","params":{"path":"../nope"}}`))
	env4 := readUntilRes(t, conn, "4")
	if env4.OK == nil || *env4.OK || env4.Error == nil || env4.Error.Code != "outside_workspace" {
		t.Fatalf("expected outside_workspace error, got %+v", env4)
	}
}

func readUntilRes(t *testing.T, conn *websocket.Conn, id string) protocol.Envelope {
	t.Helper()
	for i := 0; i < 20; i++ {
		_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
		_, data, err := conn.ReadMessage()
		if err != nil {
			t.Fatalf("read: %v", err)
		}
		env, err := protocol.Decode(data)
		if err != nil {
			continue
		}
		if env.Type == "res" && env.ID == id {
			return env
		}
	}
	t.Fatalf("no response for id %s", id)
	return protocol.Envelope{}
}

func TestRelayModeConnectsAndAnswers(t *testing.T) {
	w := newTestWorker(t)
	type relayResult struct {
		role      string
		deviceID  string
		token     string
		gotHello  bool
		res       protocol.Envelope
		parseErr  error
		authError string
	}
	resultCh := make(chan relayResult, 1)
	upgrader := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}
	hub := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		if q.Get("token") != "device-token" || q.Get("role") != "worker" || q.Get("deviceId") != "dev-1" {
			http.Error(rw, "bad relay credentials", http.StatusUnauthorized)
			return
		}
		conn, err := upgrader.Upgrade(rw, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		res := relayResult{role: q.Get("role"), deviceID: q.Get("deviceId"), token: q.Get("token")}
		// First frame should be hello.
		_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
		_, data, err := conn.ReadMessage()
		if err != nil {
			resultCh <- res
			return
		}
		env, err := protocol.Decode(data)
		if err == nil && env.Type == "hello" {
			res.gotHello = true
		}
		// Send a request to the worker through the relay socket.
		_ = conn.WriteMessage(websocket.TextMessage, []byte(`{"type":"req","id":"relay-1","method":"sys.info","params":{}}`))
		for i := 0; i < 5; i++ {
			_, data, err := conn.ReadMessage()
			if err != nil {
				break
			}
			resp, derr := protocol.Decode(data)
			if derr != nil {
				res.parseErr = derr
				continue
			}
			if resp.Type == "res" && resp.ID == "relay-1" {
				res.res = resp
				break
			}
		}
		resultCh <- res
	}))
	defer hub.Close()
	relayURL := "ws" + strings.TrimPrefix(hub.URL, "http") + "/relay"

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- w.RunRelay(ctx, relayURL, "device-token", "dev-1") }()

	select {
	case res := <-resultCh:
		if res.role != "worker" || res.deviceID != "dev-1" || res.token != "device-token" {
			t.Fatalf("relay query params wrong: %+v", res)
		}
		if !res.gotHello {
			t.Fatalf("worker did not send hello frame")
		}
		if res.res.OK == nil || !*res.res.OK {
			t.Fatalf("relay RPC failed: %+v (parseErr=%v)", res.res, res.parseErr)
		}
		var info protocol.SystemInfo
		if err := json.Unmarshal(res.res.Result, &info); err != nil || info.WorkerID == "" {
			t.Fatalf("unexpected sys.info result: %s (%v)", res.res.Result, err)
		}
	case <-time.After(8 * time.Second):
		t.Fatal("timed out waiting for relay exchange")
	}
	cancel()
	w.Close()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("RunRelay returned error: %v", err)
		}
	case <-time.After(6 * time.Second):
		t.Fatal("RunRelay did not stop after context cancellation")
	}
}

func TestRunRelayRejectsBadURL(t *testing.T) {
	w := newTestWorker(t)
	if err := w.RunRelay(context.Background(), "http://example.com/relay", "tok", "dev"); err == nil {
		t.Fatal("expected error for non-ws relay url")
	}
}

func TestEnrollClient(t *testing.T) {
	var gotPath string
	var gotBody map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		if r.Method != http.MethodPost {
			http.Error(rw, "method", http.StatusMethodNotAllowed)
			return
		}
		_ = json.NewDecoder(r.Body).Decode(&gotBody)
		if gotBody["code"] == "BADCODE" {
			http.Error(rw, `{"error":"invalid_code"}`, http.StatusForbidden)
			return
		}
		rw.Header().Set("Content-Type", "application/json")
		_, _ = rw.Write([]byte(`{"deviceId":"dev-42","token":"tok-abc","workspaceId":"ws-1"}`))
	}))
	defer srv.Close()

	w := newTestWorker(t)
	info := w.SystemInfo()
	res, err := Enroll(context.Background(), srv.URL+"/", "PAIR-1234", "My Worker", info)
	if err != nil {
		t.Fatalf("enroll: %v", err)
	}
	if gotPath != "/v1/workers/enroll" {
		t.Fatalf("unexpected path %s", gotPath)
	}
	if gotBody["code"] != "PAIR-1234" || gotBody["name"] != "My Worker" {
		t.Fatalf("unexpected body: %+v", gotBody)
	}
	infoMap, _ := gotBody["info"].(map[string]any)
	if infoMap == nil || infoMap["workerId"] == "" {
		t.Fatalf("info missing in enroll body: %+v", gotBody)
	}
	if res.DeviceID != "dev-42" || res.Token != "tok-abc" || res.WorkspaceID != "ws-1" {
		t.Fatalf("unexpected enroll result: %+v", res)
	}
	if _, err := Enroll(context.Background(), srv.URL, "BADCODE", "x", info); err == nil || !strings.Contains(err.Error(), "403") {
		t.Fatalf("expected forbidden error, got %v", err)
	}
	if _, err := Enroll(context.Background(), "http://127.0.0.1:1", "C", "x", info); err == nil {
		t.Fatal("expected network error")
	}
	_ = fmt.Sprintf
}
