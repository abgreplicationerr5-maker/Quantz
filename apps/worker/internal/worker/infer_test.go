package worker

import (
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

/* ------------------------------ helpers ------------------------------ */

func testInferRecord() LocalModelRecord {
	return LocalModelRecord{
		ID:           "mdl_test",
		RepoID:       "acme/Fake-GGUF",
		Filename:     "fake-Q4_K_M.gguf",
		DisplayName:  "fake-Q4_K_M",
		Status:       "downloaded",
		DownloadedAt: 1,
	}
}

// attachFakeModel registers an already "loaded" model that points at the given endpoint.
func attachFakeModel(t *testing.T, w *Worker, endpoint string) LocalModelRecord {
	t.Helper()
	rec := testInferRecord()
	done := make(chan struct{})
	close(done)
	lm := &loadedModel{record: rec, endpoint: endpoint, done: done, loadedAt: time.Now().UnixMilli()}
	w.models.mu.Lock()
	w.models.loaded[rec.ID] = lm
	w.models.mu.Unlock()
	t.Cleanup(func() {
		w.models.mu.Lock()
		if w.models.loaded[rec.ID] == lm {
			delete(w.models.loaded, rec.ID)
		}
		w.models.mu.Unlock()
	})
	return rec
}

func writeSSE(w http.ResponseWriter, lines ...string) {
	flusher, _ := w.(http.Flusher)
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.WriteHeader(http.StatusOK)
	for _, line := range lines {
		_, _ = fmt.Fprintf(w, "data: %s\n\n", line)
		if flusher != nil {
			flusher.Flush()
		}
	}
}

func collectEvents(t *testing.T, p *Peer, timeout time.Duration, stop func(protocol.Envelope) bool) []protocol.Envelope {
	t.Helper()
	var out []protocol.Envelope
	deadline := time.After(timeout)
	for {
		select {
		case data := <-p.send:
			env, err := protocol.Decode(data)
			if err != nil || env.Type != "event" {
				continue
			}
			out = append(out, env)
			if stop == nil {
				continue
			}
			if stop(env) {
				return out
			}
		case <-deadline:
			t.Fatalf("timed out waiting for events; got %d: %+v", len(out), out)
			return out
		}
	}
}

func eventPayload[T any](t *testing.T, env protocol.Envelope) T {
	t.Helper()
	var v T
	if err := json.Unmarshal(env.Payload, &v); err != nil {
		t.Fatalf("decode %s payload: %v (%s)", env.Event, err, string(env.Payload))
	}
	return v
}

func isTerminal(env protocol.Envelope) bool {
	return env.Event == "infer.done" || env.Event == "infer.error"
}

func startInferRPC(t *testing.T, w *Worker, params any) {
	t.Helper()
	b, err := json.Marshal(params)
	if err != nil {
		t.Fatalf("marshal params: %v", err)
	}
	res, rpcErr := w.Handle("infer.chat", b)
	if rpcErr != nil {
		t.Fatalf("infer.chat failed: %s", rpcErr.Error())
	}
	m, ok := res.(map[string]any)
	if !ok || m["started"] != true {
		t.Fatalf("unexpected infer.chat result: %#v", res)
	}
}

func waitActiveZero(t *testing.T, w *Worker) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if w.inferences.activeCount() == 0 {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("inference requests still active: %d", w.inferences.activeCount())
}

func baseChatParams(requestID string, rec LocalModelRecord) map[string]any {
	return map[string]any{
		"requestId": requestID,
		"modelId":   rec.ID,
		"messages": []map[string]any{
			{"role": "system", "content": "be brief"},
			{"role": "user", "content": "hi"},
		},
	}
}

func TestInferStreamTextReasoningUsageAndRequest(t *testing.T) {
	w := newTestWorker(t)
	p := attachTestPeer(t, w)
	reqCh := make(chan map[string]any, 1)
	var gotPath, gotCT string
	srv := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotCT = r.Header.Get("Content-Type")
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		reqCh <- body
		writeSSE(rw,
			`{"choices":[{"index":0,"delta":{"role":"assistant","content":"Hello"}}]}`,
			`{"choices":[{"index":0,"delta":{"content":" world"}}]}`,
			`{"choices":[{"index":0,"delta":{"reasoning_content":"thinking "}}]}`,
			`{"choices":[{"index":0,"delta":{"reasoning":"more"}}]}`,
			`{"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}`,
			`{"choices":[],"usage":{"prompt_tokens":11,"completion_tokens":7,"total_tokens":18,"completion_tokens_details":{"reasoning_tokens":3}}}`,
			`[DONE]`,
		)
	}))
	defer srv.Close()
	rec := attachFakeModel(t, w, srv.URL+"/v1")

	params := baseChatParams("req-text", rec)
	params["temperature"] = 0.2
	params["topP"] = 0.9
	params["maxTokens"] = 128
	params["stop"] = []string{"STOP"}
	params["messages"] = []map[string]any{
		{"role": "system", "content": "be brief"},
		{"role": "user", "content": "hi"},
		{"role": "assistant", "content": "", "toolCalls": []map[string]any{
			{"id": "call_1", "name": "read_file", "arguments": `{"path":"a.txt"}`},
		}},
		{"role": "tool", "content": "file body", "toolCallId": "call_1", "name": "read_file"},
	}
	params["tools"] = []map[string]any{{
		"name":        "read_file",
		"description": "Read a file",
		"parameters":  map[string]any{"type": "object", "properties": map[string]any{"path": map[string]any{"type": "string"}}},
	}}
	params["toolChoice"] = map[string]any{"name": "read_file"}
	startInferRPC(t, w, params)

	events := collectEvents(t, p, 5*time.Second, isTerminal)
	var text, reasoning strings.Builder
	var usage *InferUsage
	var finish string
	for _, env := range events {
		switch env.Event {
		case "infer.delta":
			text.WriteString(eventPayload[InferDeltaEvent](t, env).Delta)
		case "infer.reasoning":
			reasoning.WriteString(eventPayload[InferReasoningEvent](t, env).Delta)
		case "infer.usage":
			u := eventPayload[InferUsageEvent](t, env).Usage
			usage = &u
		case "infer.done":
			finish = eventPayload[InferDoneEvent](t, env).FinishReason
		case "infer.error":
			t.Fatalf("unexpected infer.error: %s", string(env.Payload))
		}
	}
	if text.String() != "Hello world" {
		t.Fatalf("text mismatch: %q", text.String())
	}
	if reasoning.String() != "thinking more" {
		t.Fatalf("reasoning mismatch: %q", reasoning.String())
	}
	if usage == nil || usage.InputTokens != 11 || usage.OutputTokens != 7 || usage.TotalTokens != 18 || usage.ReasoningTokens != 3 {
		t.Fatalf("unexpected usage: %+v", usage)
	}
	if finish != "stop" {
		t.Fatalf("expected finishReason stop, got %q", finish)
	}
	if gotPath != "/v1/chat/completions" {
		t.Fatalf("unexpected upstream path: %s", gotPath)
	}
	if !strings.HasPrefix(gotCT, "application/json") {
		t.Fatalf("unexpected upstream content type: %s", gotCT)
	}
	var body map[string]any
	select {
	case body = <-reqCh:
	case <-time.After(time.Second):
		t.Fatal("upstream request not received")
	}
	if body["model"] != "fake-Q4_K_M" {
		t.Fatalf("model not forwarded: %v", body["model"])
	}
	if body["stream"] != true {
		t.Fatalf("stream not enabled: %v", body["stream"])
	}
	so, _ := body["stream_options"].(map[string]any)
	if so == nil || so["include_usage"] != true {
		t.Fatalf("stream_options.include_usage missing: %v", body["stream_options"])
	}
	if body["temperature"] != 0.2 || body["top_p"] != 0.9 || body["max_tokens"] != float64(128) {
		t.Fatalf("sampling params not forwarded: %v", body)
	}
	stop, _ := body["stop"].([]any)
	if len(stop) != 1 || stop[0] != "STOP" {
		t.Fatalf("stop not forwarded: %v", body["stop"])
	}
	tools, _ := body["tools"].([]any)
	if len(tools) != 1 {
		t.Fatalf("tools not forwarded: %v", body["tools"])
	}
	tool0, _ := tools[0].(map[string]any)
	fn0, _ := tool0["function"].(map[string]any)
	if tool0["type"] != "function" || fn0["name"] != "read_file" || fn0["description"] != "Read a file" {
		t.Fatalf("tool mapping wrong: %v", tool0)
	}
	if _, ok := fn0["parameters"].(map[string]any); !ok {
		t.Fatalf("tool parameters missing: %v", fn0)
	}
	tc, _ := body["tool_choice"].(map[string]any)
	tcFn, _ := tc["function"].(map[string]any)
	if tc["type"] != "function" || tcFn["name"] != "read_file" {
		t.Fatalf("tool_choice mapping wrong: %v", body["tool_choice"])
	}
	msgs, _ := body["messages"].([]any)
	if len(msgs) != 4 {
		t.Fatalf("expected 4 messages, got %d: %v", len(msgs), msgs)
	}
	asst, _ := msgs[2].(map[string]any)
	asstCalls, _ := asst["tool_calls"].([]any)
	if len(asstCalls) != 1 {
		t.Fatalf("assistant tool_calls missing: %v", asst)
	}
	call0, _ := asstCalls[0].(map[string]any)
	call0Fn, _ := call0["function"].(map[string]any)
	if call0["id"] != "call_1" || call0["type"] != "function" || call0Fn["name"] != "read_file" || call0Fn["arguments"] != `{"path":"a.txt"}` {
		t.Fatalf("assistant tool call mapping wrong: %v", call0)
	}
	toolMsg, _ := msgs[3].(map[string]any)
	if toolMsg["role"] != "tool" || toolMsg["tool_call_id"] != "call_1" || toolMsg["content"] != "file body" {
		t.Fatalf("tool result message mapping wrong: %v", toolMsg)
	}
	waitActiveZero(t, w)
}

func TestInferToolCallsStreamed(t *testing.T) {
	w := newTestWorker(t)
	p := attachTestPeer(t, w)
	srv := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		writeSSE(rw,
			`{"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_abc","type":"function","function":{"name":"read_file","arguments":"{\"pa"}}]}}]}`,
			`{"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"th\":\"x\"}"}}]}}]}`,
			`{"choices":[{"index":0,"delta":{"tool_calls":[{"index":1,"id":"call_def","type":"function","function":{"name":"run_command","arguments":"{}"}}]}}]}`,
			`{"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}`,
			`[DONE]`,
		)
	}))
	defer srv.Close()
	rec := attachFakeModel(t, w, srv.URL+"/v1")
	startInferRPC(t, w, baseChatParams("req-tools", rec))

	events := collectEvents(t, p, 5*time.Second, isTerminal)
	var calls []InferToolCall
	var finish string
	for _, env := range events {
		switch env.Event {
		case "infer.tool_call":
			calls = append(calls, eventPayload[InferToolCallEvent](t, env).Call)
		case "infer.done":
			finish = eventPayload[InferDoneEvent](t, env).FinishReason
		case "infer.error":
			t.Fatalf("unexpected infer.error: %s", string(env.Payload))
		}
	}
	if len(calls) != 2 {
		t.Fatalf("expected 2 tool calls, got %d: %+v", len(calls), calls)
	}
	if calls[0].ID != "call_abc" || calls[0].Name != "read_file" || calls[0].Arguments != `{"path":"x"}` {
		t.Fatalf("first tool call wrong: %+v", calls[0])
	}
	if calls[1].ID != "call_def" || calls[1].Name != "run_command" || calls[1].Arguments != "{}" {
		t.Fatalf("second tool call wrong: %+v", calls[1])
	}
	if finish != "tool_calls" {
		t.Fatalf("expected finishReason tool_calls, got %q", finish)
	}
	waitActiveZero(t, w)
}

func TestInferHTTPError(t *testing.T) {
	w := newTestWorker(t)
	p := attachTestPeer(t, w)
	srv := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		rw.Header().Set("Content-Type", "application/json")
		rw.WriteHeader(http.StatusServiceUnavailable)
		_, _ = rw.Write([]byte(`{"error":{"message":"model is busy","code":503}}`))
	}))
	defer srv.Close()
	rec := attachFakeModel(t, w, srv.URL+"/v1")
	startInferRPC(t, w, baseChatParams("req-err", rec))

	events := collectEvents(t, p, 5*time.Second, isTerminal)
	last := events[len(events)-1]
	if last.Event != "infer.error" {
		t.Fatalf("expected terminal infer.error, got %s", last.Event)
	}
	payload := eventPayload[InferErrorEvent](t, last)
	if payload.RequestID != "req-err" || payload.Status != 503 {
		t.Fatalf("unexpected error payload: %+v", payload)
	}
	if !strings.Contains(payload.Message, "model is busy") || !strings.Contains(payload.Message, "503") {
		t.Fatalf("error message should include status and upstream message: %q", payload.Message)
	}
	for _, env := range events[:len(events)-1] {
		if env.Event == "infer.done" {
			t.Fatalf("done must not be emitted after an error")
		}
	}
	waitActiveZero(t, w)
}

func TestInferNonStreamFallback(t *testing.T) {
	w := newTestWorker(t)
	p := attachTestPeer(t, w)
	srv := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		rw.Header().Set("Content-Type", "application/json")
		_, _ = rw.Write([]byte(`{
			"choices":[{"index":0,"message":{"role":"assistant","content":"Hi there","reasoning_content":"hmm","tool_calls":[
				{"id":"call_9","type":"function","function":{"name":"list_dir","arguments":"{\"path\":\".\"}"}}
			]},"finish_reason":"tool_calls"}],
			"usage":{"prompt_tokens":5,"completion_tokens":6,"total_tokens":11}
		}`))
	}))
	defer srv.Close()
	rec := attachFakeModel(t, w, srv.URL+"/v1")
	startInferRPC(t, w, baseChatParams("req-json", rec))

	events := collectEvents(t, p, 5*time.Second, isTerminal)
	var text, reasoning string
	var calls []InferToolCall
	var usage *InferUsage
	var finish string
	for _, env := range events {
		switch env.Event {
		case "infer.delta":
			text += eventPayload[InferDeltaEvent](t, env).Delta
		case "infer.reasoning":
			reasoning += eventPayload[InferReasoningEvent](t, env).Delta
		case "infer.tool_call":
			calls = append(calls, eventPayload[InferToolCallEvent](t, env).Call)
		case "infer.usage":
			u := eventPayload[InferUsageEvent](t, env).Usage
			usage = &u
		case "infer.done":
			finish = eventPayload[InferDoneEvent](t, env).FinishReason
		case "infer.error":
			t.Fatalf("unexpected infer.error: %s", string(env.Payload))
		}
	}
	if text != "Hi there" || reasoning != "hmm" {
		t.Fatalf("unexpected text/reasoning: %q / %q", text, reasoning)
	}
	if len(calls) != 1 || calls[0].ID != "call_9" || calls[0].Name != "list_dir" || calls[0].Arguments != `{"path":"."}` {
		t.Fatalf("unexpected tool calls: %+v", calls)
	}
	if usage == nil || usage.InputTokens != 5 || usage.OutputTokens != 6 || usage.TotalTokens != 11 {
		t.Fatalf("unexpected usage: %+v", usage)
	}
	if finish != "tool_calls" {
		t.Fatalf("expected finishReason tool_calls, got %q", finish)
	}
	waitActiveZero(t, w)
}

func TestInferCancel(t *testing.T) {
	w := newTestWorker(t)
	p := attachTestPeer(t, w)
	serverDone := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		flusher, _ := rw.(http.Flusher)
		rw.Header().Set("Content-Type", "text/event-stream")
		rw.WriteHeader(http.StatusOK)
		_, _ = fmt.Fprint(rw, "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"partial\"}}]}\n\n")
		if flusher != nil {
			flusher.Flush()
		}
		<-r.Context().Done()
		close(serverDone)
	}))
	defer srv.Close()
	rec := attachFakeModel(t, w, srv.URL+"/v1")
	startInferRPC(t, w, baseChatParams("req-cancel", rec))

	first := collectEvents(t, p, 5*time.Second, func(env protocol.Envelope) bool { return env.Event == "infer.delta" })
	if got := eventPayload[InferDeltaEvent](t, first[0]).Delta; got != "partial" {
		t.Fatalf("expected partial delta, got %q", got)
	}
	// Give the goroutine a moment to settle into the blocking read.
	time.Sleep(30 * time.Millisecond)
	if _, rpcErr := w.Handle("infer.cancel", json.RawMessage(`{"requestId":"req-cancel"}`)); rpcErr != nil {
		t.Fatalf("infer.cancel failed: %s", rpcErr.Error())
	}
	rest := collectEvents(t, p, 5*time.Second, isTerminal)
	last := rest[len(rest)-1]
	if last.Event != "infer.done" {
		t.Fatalf("expected done after cancel, got %s (%s)", last.Event, string(last.Payload))
	}
	done := eventPayload[InferDoneEvent](t, last)
	if done.FinishReason != "cancelled" {
		t.Fatalf("expected finishReason cancelled, got %q", done.FinishReason)
	}
	for _, env := range rest {
		if env.Event == "infer.error" {
			t.Fatalf("cancellation must not emit an error: %s", string(env.Payload))
		}
	}
	select {
	case <-serverDone:
	case <-time.After(3 * time.Second):
		t.Fatal("cancel did not propagate to the upstream request")
	}
	waitActiveZero(t, w)
	// Cancelling an unknown/finished request is idempotent.
	res := call[map[string]any](t, w, "infer.cancel", map[string]any{"requestId": "req-cancel"})
	if res["ok"] != true {
		t.Fatalf("unexpected cancel result: %v", res)
	}
}

func TestInferValidationAndNotLoaded(t *testing.T) {
	w := newTestWorker(t)
	// No model loaded.
	callErr(t, w, "infer.chat", map[string]any{"requestId": "r1", "modelId": "active", "messages": []map[string]any{{"role": "user", "content": "hi"}}}, "model_not_loaded")
	callErr(t, w, "infer.chat", map[string]any{"requestId": "r1", "modelId": "mdl_missing", "messages": []map[string]any{{"role": "user", "content": "hi"}}}, "model_not_loaded")
	// Invalid params.
	callErr(t, w, "infer.chat", map[string]any{"requestId": "", "modelId": "active", "messages": []map[string]any{{"role": "user", "content": "hi"}}}, "invalid_params")
	callErr(t, w, "infer.chat", map[string]any{"requestId": "r1", "modelId": "active", "messages": []map[string]any{}}, "invalid_params")
	callErr(t, w, "infer.chat", map[string]any{"requestId": "r1", "modelId": "active", "messages": []map[string]any{{"role": ""}}}, "invalid_params")
	callErr(t, w, "infer.chat", `{"requestId": 5}`, "invalid_params")

	// Duplicate request id while one is active.
	w2 := newTestWorker(t)
	release := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		rw.Header().Set("Content-Type", "text/event-stream")
		rw.WriteHeader(http.StatusOK)
		if fl, ok := rw.(http.Flusher); ok {
			fl.Flush()
		}
		select {
		case <-release:
		case <-r.Context().Done():
		}
	}))
	defer srv.Close()
	defer close(release)
	rec := attachFakeModel(t, w2, srv.URL+"/v1")
	startInferRPC(t, w2, baseChatParams("dup", rec))
	callErr(t, w2, "infer.chat", baseChatParams("dup", rec), "duplicate_request")
	call[map[string]any](t, w2, "infer.cancel", map[string]any{"requestId": "dup"})
	waitActiveZero(t, w2)
}

func TestInferUnloadCancelsInflight(t *testing.T) {
	w := newTestWorker(t)
	p := attachTestPeer(t, w)
	serverDone := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		flusher, _ := rw.(http.Flusher)
		rw.Header().Set("Content-Type", "text/event-stream")
		rw.WriteHeader(http.StatusOK)
		_, _ = fmt.Fprint(rw, "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"x\"}}]}\n\n")
		if flusher != nil {
			flusher.Flush()
		}
		<-r.Context().Done()
		close(serverDone)
	}))
	defer srv.Close()
	rec := attachFakeModel(t, w, srv.URL+"/v1")
	startInferRPC(t, w, baseChatParams("req-unload", rec))
	collectEvents(t, p, 5*time.Second, func(env protocol.Envelope) bool { return env.Event == "infer.delta" })
	time.Sleep(20 * time.Millisecond)

	call[map[string]any](t, w, "models.unload", map[string]any{"modelId": rec.ID})
	rest := collectEvents(t, p, 5*time.Second, isTerminal)
	last := rest[len(rest)-1]
	if last.Event != "infer.done" {
		t.Fatalf("expected done after unload, got %s (%s)", last.Event, string(last.Payload))
	}
	if done := eventPayload[InferDoneEvent](t, last); done.FinishReason != "cancelled" {
		t.Fatalf("expected cancelled after unload, got %q", done.FinishReason)
	}
	select {
	case <-serverDone:
	case <-time.After(3 * time.Second):
		t.Fatal("unload did not cancel the upstream request")
	}
	waitActiveZero(t, w)
}

func TestInferServerUnavailable(t *testing.T) {
	w := newTestWorker(t)
	p := attachTestPeer(t, w)
	srv := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {}))
	endpoint := srv.URL + "/v1"
	srv.Close() // nothing is listening now
	rec := attachFakeModel(t, w, endpoint)
	startInferRPC(t, w, baseChatParams("req-gone", rec))
	events := collectEvents(t, p, 5*time.Second, isTerminal)
	last := events[len(events)-1]
	if last.Event != "infer.error" {
		t.Fatalf("expected infer.error for unreachable server, got %s", last.Event)
	}
	payload := eventPayload[InferErrorEvent](t, last)
	if payload.RequestID != "req-gone" || !strings.Contains(payload.Message, "llama-server request failed") {
		t.Fatalf("unexpected payload: %+v", payload)
	}
	waitActiveZero(t, w)
}

func TestInferMalformedStreamChunk(t *testing.T) {
	w := newTestWorker(t)
	p := attachTestPeer(t, w)
	srv := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		writeSSE(rw, `{"choices":[{"index":0,"delta":{"content":"ok"}}]}`, `{not valid json`, `[DONE]`)
	}))
	defer srv.Close()
	rec := attachFakeModel(t, w, srv.URL+"/v1")
	startInferRPC(t, w, baseChatParams("req-bad", rec))
	events := collectEvents(t, p, 5*time.Second, isTerminal)
	last := events[len(events)-1]
	if last.Event != "infer.error" {
		t.Fatalf("expected infer.error for malformed chunk, got %s", last.Event)
	}
	if payload := eventPayload[InferErrorEvent](t, last); !strings.Contains(payload.Message, "invalid stream chunk") {
		t.Fatalf("unexpected message: %q", payload.Message)
	}
	waitActiveZero(t, w)
}

func TestInferActiveModelSelectionAndAuthHeader(t *testing.T) {
	w := newTestWorker(t)
	p := attachTestPeer(t, w)
	var authSeen string
	srv := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		authSeen = r.Header.Get("Authorization")
		writeSSE(rw,
			`{"choices":[{"index":0,"delta":{"content":"from active"}}]}`,
			`{"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}`,
			`[DONE]`,
		)
	}))
	defer srv.Close()
	rec := attachFakeModel(t, w, srv.URL+"/v1")
	t.Setenv("QUANTZ_LLAMA_API_KEY", "local-secret-key")

	params := baseChatParams("req-active", rec)
	params["modelId"] = "active"
	startInferRPC(t, w, params)
	events := collectEvents(t, p, 5*time.Second, isTerminal)
	var text string
	for _, env := range events {
		if env.Event == "infer.delta" {
			text += eventPayload[InferDeltaEvent](t, env).Delta
		}
	}
	if text != "from active" {
		t.Fatalf("expected active model text, got %q", text)
	}
	if authSeen != "Bearer local-secret-key" {
		t.Fatalf("expected bearer header from QUANTZ_LLAMA_API_KEY, got %q", authSeen)
	}
	waitActiveZero(t, w)
}

func TestInferOverWebSocket(t *testing.T) {
	w := newTestWorker(t)
	srv := httptest.NewServer(w.Handler("ws-token"))
	defer srv.Close()
	fake := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		writeSSE(rw,
			`{"choices":[{"index":0,"delta":{"content":"over ws"}}]}`,
			`{"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}`,
			`{"choices":[],"usage":{"prompt_tokens":2,"completion_tokens":2,"total_tokens":4}}`,
			`[DONE]`,
		)
	}))
	defer fake.Close()
	rec := attachFakeModel(t, w, fake.URL+"/v1")

	h := http.Header{}
	h.Set("Authorization", "Bearer ws-token")
	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http")
	conn, _, err := websocket.DefaultDialer.Dial(wsURL, h)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer conn.Close()
	// hello frame
	_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	if _, data, err := conn.ReadMessage(); err != nil {
		t.Fatalf("read hello: %v", err)
	} else if env, derr := protocol.Decode(data); derr != nil || env.Type != "hello" {
		t.Fatalf("expected hello, got %s", data)
	}

	params := baseChatParams("ws-req", rec)
	reqBytes, _ := json.Marshal(map[string]any{"type": "req", "id": "inf-1", "method": "infer.chat", "params": params})
	if err := conn.WriteMessage(websocket.TextMessage, reqBytes); err != nil {
		t.Fatalf("write infer.chat: %v", err)
	}
	var gotRes bool
	var text strings.Builder
	var terminal string
	deadline := time.Now().Add(6 * time.Second)
	for terminal == "" {
		_ = conn.SetReadDeadline(deadline)
		_, data, rerr := conn.ReadMessage()
		if rerr != nil {
			t.Fatalf("read ws frame: %v", rerr)
		}
		env, derr := protocol.Decode(data)
		if derr != nil {
			continue
		}
		switch env.Type {
		case "res":
			if env.ID != "inf-1" {
				continue
			}
			if env.OK == nil || !*env.OK {
				t.Fatalf("infer.chat RPC failed: %+v", env.Error)
			}
			gotRes = true
		case "event":
			switch env.Event {
			case "infer.delta":
				text.WriteString(eventPayload[InferDeltaEvent](t, env).Delta)
			case "infer.error":
				t.Fatalf("unexpected infer.error over ws: %s", string(env.Payload))
			case "infer.done":
				terminal = eventPayload[InferDoneEvent](t, env).FinishReason
			}
		}
	}
	if !gotRes {
		t.Fatal("never received the infer.chat RPC response")
	}
	if text.String() != "over ws" {
		t.Fatalf("unexpected text over ws: %q", text.String())
	}
	if terminal != "stop" {
		t.Fatalf("unexpected finish reason over ws: %q", terminal)
	}
	waitActiveZero(t, w)
}
