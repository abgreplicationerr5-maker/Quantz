package worker

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/abgreplicationerr5-maker/quantz/apps/worker/internal/protocol"
)

/*
 * Inference forwarding for Local AI Model / Cloud Environment modes.
 *
 * `infer.chat` resolves a model that is already loaded by the ModelManager (i.e. a running
 * llama-server process), forwards an OpenAI-compatible streaming chat completion request to it
 * and translates the stream into normalized worker events:
 *
 *   infer.delta      { requestId, delta }
 *   infer.reasoning  { requestId, delta }
 *   infer.tool_call  { requestId, call: { id, name, arguments } }
 *   infer.usage      { requestId, usage: { inputTokens, outputTokens, totalTokens?, reasoningTokens? } }
 *   infer.done       { requestId, finishReason? }
 *   infer.error      { requestId, message, status? }
 *
 * The RPC returns immediately with { started: true }; exactly one terminal event (done or error)
 * is emitted per request. The selected model weights are always the ones answering: nothing here
 * falls back to a hosted API.
 */

// InferToolCall mirrors ToolCall in packages/shared/src/types.ts.
type InferToolCall struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Arguments string `json:"arguments"`
}

// InferMessage mirrors ProviderMessage in packages/shared/src/types.ts.
type InferMessage struct {
	Role       string          `json:"role"`
	Content    string          `json:"content"`
	ToolCalls  []InferToolCall `json:"toolCalls,omitempty"`
	ToolCallID string          `json:"toolCallId,omitempty"`
	Name       string          `json:"name,omitempty"`
	Images     []string        `json:"images,omitempty"`
}

// InferToolDef mirrors ToolDefinition in packages/shared/src/types.ts.
type InferToolDef struct {
	Name        string          `json:"name"`
	Description string          `json:"description,omitempty"`
	Parameters  json.RawMessage `json:"parameters,omitempty"`
}

// InferChatParams mirrors InferChatParams in packages/shared/src/protocol.ts.
type InferChatParams struct {
	RequestID   string          `json:"requestId"`
	ModelID     string          `json:"modelId"`
	Messages    []InferMessage  `json:"messages"`
	Temperature *float64        `json:"temperature,omitempty"`
	TopP        *float64        `json:"topP,omitempty"`
	MaxTokens   *int            `json:"maxTokens,omitempty"`
	Stop        []string        `json:"stop,omitempty"`
	Tools       []InferToolDef  `json:"tools,omitempty"`
	ToolChoice  json.RawMessage `json:"toolChoice,omitempty"`
}

type InferDeltaEvent struct {
	RequestID string `json:"requestId"`
	Delta     string `json:"delta"`
}

type InferReasoningEvent struct {
	RequestID string `json:"requestId"`
	Delta     string `json:"delta"`
}

type InferToolCallEvent struct {
	RequestID string        `json:"requestId"`
	Call      InferToolCall `json:"call"`
}

type InferUsage struct {
	InputTokens     int `json:"inputTokens"`
	OutputTokens    int `json:"outputTokens"`
	TotalTokens     int `json:"totalTokens,omitempty"`
	ReasoningTokens int `json:"reasoningTokens,omitempty"`
}

type InferUsageEvent struct {
	RequestID string     `json:"requestId"`
	Usage     InferUsage `json:"usage"`
}

type InferDoneEvent struct {
	RequestID    string `json:"requestId"`
	FinishReason string `json:"finishReason,omitempty"`
}

type InferErrorEvent struct {
	RequestID string `json:"requestId"`
	Message   string `json:"message"`
	Status    int    `json:"status,omitempty"`
}

/* ------------------------------------------------------------------ */
/* OpenAI-compatible wire types (llama-server)                         */
/* ------------------------------------------------------------------ */

type oaiStreamOptions struct {
	IncludeUsage bool `json:"include_usage"`
}

type oaiRequestFunction struct {
	Name        string          `json:"name"`
	Description string          `json:"description,omitempty"`
	Parameters  json.RawMessage `json:"parameters,omitempty"`
}

type oaiTool struct {
	Type     string             `json:"type"`
	Function oaiRequestFunction `json:"function"`
}

type oaiFunctionCall struct {
	Name      string `json:"name"`
	Arguments string `json:"arguments"`
}

type oaiToolCall struct {
	ID       string          `json:"id"`
	Type     string          `json:"type"`
	Function oaiFunctionCall `json:"function"`
}

type oaiContentPart struct {
	Type     string       `json:"type"`
	Text     string       `json:"text,omitempty"`
	ImageURL *oaiImageURL `json:"image_url,omitempty"`
}

type oaiImageURL struct {
	URL string `json:"url"`
}

type oaiMessage struct {
	Role       string        `json:"role"`
	Content    any           `json:"content"`
	ToolCalls  []oaiToolCall `json:"tool_calls,omitempty"`
	ToolCallID string        `json:"tool_call_id,omitempty"`
	Name       string        `json:"name,omitempty"`
}

type oaiRequest struct {
	Model         string            `json:"model"`
	Messages      []oaiMessage      `json:"messages"`
	Temperature   *float64          `json:"temperature,omitempty"`
	TopP          *float64          `json:"top_p,omitempty"`
	MaxTokens     *int              `json:"max_tokens,omitempty"`
	Stop          []string          `json:"stop,omitempty"`
	Tools         []oaiTool         `json:"tools,omitempty"`
	ToolChoice    any               `json:"tool_choice,omitempty"`
	Stream        bool              `json:"stream"`
	StreamOptions *oaiStreamOptions `json:"stream_options,omitempty"`
}

type oaiUsageDetails struct {
	ReasoningTokens int `json:"reasoning_tokens"`
}

type oaiUsage struct {
	PromptTokens            int              `json:"prompt_tokens"`
	CompletionTokens        int              `json:"completion_tokens"`
	TotalTokens             int              `json:"total_tokens"`
	CompletionTokensDetails *oaiUsageDetails `json:"completion_tokens_details,omitempty"`
}

type oaiToolCallDelta struct {
	Index    int             `json:"index"`
	ID       string          `json:"id"`
	Type     string          `json:"type"`
	Function oaiFunctionCall `json:"function"`
}

type oaiDelta struct {
	Role             string             `json:"role"`
	Content          string             `json:"content"`
	ReasoningContent string             `json:"reasoning_content"`
	Reasoning        string             `json:"reasoning"`
	ToolCalls        []oaiToolCallDelta `json:"tool_calls"`
}

type oaiReplyToolCall struct {
	ID       string          `json:"id"`
	Type     string          `json:"type"`
	Function oaiFunctionCall `json:"function"`
}

type oaiReply struct {
	Role             string             `json:"role"`
	Content          string             `json:"content"`
	ReasoningContent string             `json:"reasoning_content"`
	Reasoning        string             `json:"reasoning"`
	ToolCalls        []oaiReplyToolCall `json:"tool_calls"`
}

type oaiChoice struct {
	Index        int       `json:"index"`
	Message      *oaiReply `json:"message,omitempty"`
	Delta        *oaiDelta `json:"delta,omitempty"`
	FinishReason *string   `json:"finish_reason"`
}

type oaiError struct {
	Message string `json:"message"`
	Code    any    `json:"code"`
}

type oaiChunk struct {
	Choices []oaiChoice `json:"choices"`
	Usage   *oaiUsage   `json:"usage,omitempty"`
	Error   *oaiError   `json:"error,omitempty"`
}

/* ------------------------------------------------------------------ */
/* Manager                                                             */
/* ------------------------------------------------------------------ */

type inferRequest struct {
	id      string
	modelID string
	cancel  context.CancelFunc
}

// InferenceManager tracks in-flight inference requests for one worker.
type InferenceManager struct {
	w      *Worker
	mu     sync.Mutex
	reqs   map[string]*inferRequest
	client *http.Client
}

func newInferenceManager(w *Worker) *InferenceManager {
	return &InferenceManager{
		w:    w,
		reqs: make(map[string]*inferRequest),
		client: &http.Client{
			Transport: &http.Transport{
				Proxy:                 http.ProxyFromEnvironment,
				MaxIdleConns:          16,
				IdleConnTimeout:       90 * time.Second,
				ResponseHeaderTimeout: 0,
				ForceAttemptHTTP2:     true,
			},
		},
	}
}

// resolveLoaded returns the requested loaded model, or the most recently loaded model when
// modelID is "active" (or empty).
func (m *ModelManager) resolveLoaded(modelID string) (*loadedModel, *protocol.RPCError) {
	id := strings.TrimSpace(modelID)
	m.mu.Lock()
	var chosen *loadedModel
	if id == "" || id == "active" {
		var latest int64 = -1
		for _, lm := range m.loaded {
			lm.mu.Lock()
			alive := !lm.exited && !lm.unloading
			lm.mu.Unlock()
			if alive && lm.loadedAt > latest {
				latest = lm.loadedAt
				chosen = lm
			}
		}
	} else if lm, ok := m.loaded[id]; ok {
		lm.mu.Lock()
		alive := !lm.exited && !lm.unloading
		lm.mu.Unlock()
		if alive {
			chosen = lm
		}
	}
	m.mu.Unlock()
	if chosen == nil {
		if id == "" || id == "active" {
			return nil, &protocol.RPCError{Code: "model_not_loaded", Message: "no local model is loaded on this worker; load a model first"}
		}
		return nil, &protocol.RPCError{Code: "model_not_loaded", Message: "local model " + id + " is not loaded on this worker"}
	}
	return chosen, nil
}

func (m *InferenceManager) start(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[InferChatParams](raw)
	if perr != nil {
		return nil, perr
	}
	params.RequestID = strings.TrimSpace(params.RequestID)
	if params.RequestID == "" {
		return nil, &protocol.RPCError{Code: "invalid_params", Message: "requestId is required"}
	}
	if len(params.Messages) == 0 {
		return nil, &protocol.RPCError{Code: "invalid_params", Message: "messages are required"}
	}
	for i, msg := range params.Messages {
		if strings.TrimSpace(msg.Role) == "" {
			return nil, &protocol.RPCError{Code: "invalid_params", Message: fmt.Sprintf("messages[%d].role is required", i)}
		}
	}
	if params.MaxTokens != nil && *params.MaxTokens < 0 {
		return nil, &protocol.RPCError{Code: "invalid_params", Message: "maxTokens must not be negative"}
	}
	lm, rpcErr := m.w.models.resolveLoaded(params.ModelID)
	if rpcErr != nil {
		return nil, rpcErr
	}
	ctx, cancel := context.WithCancel(context.Background())
	req := &inferRequest{id: params.RequestID, modelID: lm.record.ID, cancel: cancel}
	m.mu.Lock()
	if _, exists := m.reqs[params.RequestID]; exists {
		m.mu.Unlock()
		cancel()
		return nil, &protocol.RPCError{Code: "duplicate_request", Message: "a request with this requestId is already running"}
	}
	m.reqs[params.RequestID] = req
	m.mu.Unlock()
	go m.run(ctx, req, lm, params)
	return map[string]any{"started": true}, nil
}

func (m *InferenceManager) cancelRPC(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[struct {
		RequestID string `json:"requestId"`
	}](raw)
	if perr != nil {
		return nil, perr
	}
	m.cancelRequest(params.RequestID)
	return map[string]any{"ok": true}, nil
}

// cancelRequest aborts one in-flight request. It is idempotent: an unknown or finished request
// is not an error.
func (m *InferenceManager) cancelRequest(id string) bool {
	id = strings.TrimSpace(id)
	if id == "" {
		return false
	}
	m.mu.Lock()
	req := m.reqs[id]
	m.mu.Unlock()
	if req == nil {
		return false
	}
	req.cancel()
	return true
}

// cancelModel aborts every in-flight request that uses the given local model.
func (m *InferenceManager) cancelModel(modelID string) {
	m.mu.Lock()
	var cancels []context.CancelFunc
	for _, r := range m.reqs {
		if r.modelID == modelID {
			cancels = append(cancels, r.cancel)
		}
	}
	m.mu.Unlock()
	for _, c := range cancels {
		c()
	}
}

// cancelAll aborts every in-flight request (worker shutdown).
func (m *InferenceManager) cancelAll() {
	m.mu.Lock()
	cancels := make([]context.CancelFunc, 0, len(m.reqs))
	for _, r := range m.reqs {
		cancels = append(cancels, r.cancel)
	}
	m.mu.Unlock()
	for _, c := range cancels {
		c()
	}
}

// activeCount reports the number of in-flight inference requests (used by tests).
func (m *InferenceManager) activeCount() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return len(m.reqs)
}

func llamaAPIKey() string {
	if key := strings.TrimSpace(os.Getenv("QUANTZ_LLAMA_API_KEY")); key != "" {
		return key
	}
	return strings.TrimSpace(os.Getenv("LLAMA_API_KEY"))
}

func buildInferRequest(record LocalModelRecord, params InferChatParams) ([]byte, error) {
	modelName := record.DisplayName
	if modelName == "" {
		modelName = record.ID
	}
	messages := make([]oaiMessage, 0, len(params.Messages))
	for _, msg := range params.Messages {
		om := oaiMessage{
			Role:       msg.Role,
			ToolCallID: msg.ToolCallID,
			Name:       msg.Name,
		}
		switch {
		case msg.Role == "assistant" && len(msg.ToolCalls) > 0:
			// Assistant turns that requested tools: content may be empty.
			om.Content = msg.Content
			for i, tc := range msg.ToolCalls {
				id := tc.ID
				if id == "" {
					id = fmt.Sprintf("call_%d", i)
				}
				args := tc.Arguments
				if strings.TrimSpace(args) == "" {
					args = "{}"
				}
				om.ToolCalls = append(om.ToolCalls, oaiToolCall{
					ID:       id,
					Type:     "function",
					Function: oaiFunctionCall{Name: tc.Name, Arguments: args},
				})
			}
		case msg.Role != "tool" && len(msg.Images) > 0:
			parts := make([]oaiContentPart, 0, len(msg.Images)+1)
			if msg.Content != "" {
				parts = append(parts, oaiContentPart{Type: "text", Text: msg.Content})
			}
			for _, img := range msg.Images {
				if img == "" {
					continue
				}
				parts = append(parts, oaiContentPart{Type: "image_url", ImageURL: &oaiImageURL{URL: img}})
			}
			om.Content = parts
		default:
			om.Content = msg.Content
		}
		messages = append(messages, om)
	}
	req := oaiRequest{
		Model:         modelName,
		Messages:      messages,
		Temperature:   params.Temperature,
		TopP:          params.TopP,
		MaxTokens:     params.MaxTokens,
		Stop:          params.Stop,
		Stream:        true,
		StreamOptions: &oaiStreamOptions{IncludeUsage: true},
	}
	for _, tool := range params.Tools {
		name := strings.TrimSpace(tool.Name)
		if name == "" {
			continue
		}
		paramsSchema := tool.Parameters
		if len(paramsSchema) == 0 || string(paramsSchema) == "null" {
			paramsSchema = json.RawMessage(`{"type":"object","properties":{}}`)
		}
		req.Tools = append(req.Tools, oaiTool{
			Type: "function",
			Function: oaiRequestFunction{
				Name:        name,
				Description: tool.Description,
				Parameters:  paramsSchema,
			},
		})
	}
	if len(req.Tools) > 0 && len(params.ToolChoice) > 0 && string(params.ToolChoice) != "null" {
		trimmed := strings.TrimSpace(string(params.ToolChoice))
		if strings.HasPrefix(trimmed, "\"") {
			// 'auto' | 'none' | 'required'
			var s string
			if err := json.Unmarshal(params.ToolChoice, &s); err == nil && s != "" {
				req.ToolChoice = s
			}
		} else if strings.HasPrefix(trimmed, "{") {
			// { name: "tool_name" } → { type: "function", function: { name } }
			var obj struct {
				Name string `json:"name"`
			}
			if err := json.Unmarshal(params.ToolChoice, &obj); err == nil && obj.Name != "" {
				req.ToolChoice = map[string]any{
					"type":     "function",
					"function": map[string]string{"name": obj.Name},
				}
			}
		}
	}
	return json.Marshal(req)
}

type inferToolAcc struct {
	id   string
	name string
	args strings.Builder
}

type inferAccum struct {
	tools        map[int]*inferToolAcc
	order        []int
	finishReason string
	usage        *InferUsage
	usageSent    bool
}

func newInferAccum() *inferAccum {
	return &inferAccum{tools: make(map[int]*inferToolAcc)}
}

func (a *inferAccum) addDeltaToolCalls(calls []oaiToolCallDelta) {
	for _, tc := range calls {
		acc := a.tools[tc.Index]
		if acc == nil {
			acc = &inferToolAcc{}
			a.tools[tc.Index] = acc
			a.order = append(a.order, tc.Index)
		}
		if tc.ID != "" {
			acc.id = tc.ID
		}
		if tc.Function.Name != "" {
			acc.name += tc.Function.Name
		}
		if tc.Function.Arguments != "" {
			acc.args.WriteString(tc.Function.Arguments)
		}
	}
}

func toInferUsage(u *oaiUsage) InferUsage {
	out := InferUsage{
		InputTokens:  u.PromptTokens,
		OutputTokens: u.CompletionTokens,
		TotalTokens:  u.TotalTokens,
	}
	if u.CompletionTokensDetails != nil && u.CompletionTokensDetails.ReasoningTokens > 0 {
		out.ReasoningTokens = u.CompletionTokensDetails.ReasoningTokens
	}
	if out.TotalTokens == 0 {
		out.TotalTokens = out.InputTokens + out.OutputTokens
	}
	return out
}

func (m *InferenceManager) emitUsage(reqID string, acc *inferAccum, u *oaiUsage) {
	usage := toInferUsage(u)
	acc.usage = &usage
	if acc.usageSent {
		return
	}
	acc.usageSent = true
	m.w.emitReliable("infer.usage", InferUsageEvent{RequestID: reqID, Usage: usage})
}

func normalizeToolCall(id, name, args string, seq int) InferToolCall {
	if strings.TrimSpace(name) == "" {
		name = "tool"
	}
	if id == "" {
		id = fmt.Sprintf("call_%s_%d", randomHex(4), seq)
	}
	if strings.TrimSpace(args) == "" {
		args = "{}"
	}
	return InferToolCall{ID: id, Name: name, Arguments: args}
}

// handleChunk translates one OpenAI-compatible chunk (or full non-stream response) into events.
func (m *InferenceManager) handleChunk(reqID string, ch *oaiChunk, acc *inferAccum) error {
	if ch.Error != nil && ch.Error.Message != "" {
		return fmt.Errorf("llama-server error: %s", ch.Error.Message)
	}
	if ch.Usage != nil {
		m.emitUsage(reqID, acc, ch.Usage)
	}
	for _, choice := range ch.Choices {
		if choice.FinishReason != nil && *choice.FinishReason != "" {
			acc.finishReason = *choice.FinishReason
		}
		if d := choice.Delta; d != nil {
			if d.Content != "" {
				m.w.emitReliable("infer.delta", InferDeltaEvent{RequestID: reqID, Delta: d.Content})
			}
			reasoning := d.ReasoningContent
			if reasoning == "" {
				reasoning = d.Reasoning
			}
			if reasoning != "" {
				m.w.emitReliable("infer.reasoning", InferReasoningEvent{RequestID: reqID, Delta: reasoning})
			}
			if len(d.ToolCalls) > 0 {
				acc.addDeltaToolCalls(d.ToolCalls)
			}
		}
		if msg := choice.Message; msg != nil {
			if msg.Content != "" {
				m.w.emitReliable("infer.delta", InferDeltaEvent{RequestID: reqID, Delta: msg.Content})
			}
			reasoning := msg.ReasoningContent
			if reasoning == "" {
				reasoning = msg.Reasoning
			}
			if reasoning != "" {
				m.w.emitReliable("infer.reasoning", InferReasoningEvent{RequestID: reqID, Delta: reasoning})
			}
			for i, tc := range msg.ToolCalls {
				call := normalizeToolCall(tc.ID, tc.Function.Name, tc.Function.Arguments, i)
				m.w.emitReliable("infer.tool_call", InferToolCallEvent{RequestID: reqID, Call: call})
			}
		}
	}
	return nil
}

// flushToolCalls emits tool calls that were streamed as deltas. It returns the number emitted.
func (m *InferenceManager) flushToolCalls(reqID string, acc *inferAccum) int {
	if len(acc.order) == 0 {
		return 0
	}
	order := append([]int(nil), acc.order...)
	sort.Ints(order)
	emitted := 0
	for _, idx := range order {
		tc := acc.tools[idx]
		if tc == nil || strings.TrimSpace(tc.name) == "" {
			continue
		}
		call := normalizeToolCall(tc.id, tc.name, tc.args.String(), idx)
		m.w.emitReliable("infer.tool_call", InferToolCallEvent{RequestID: reqID, Call: call})
		emitted++
	}
	acc.order = nil
	acc.tools = make(map[int]*inferToolAcc)
	return emitted
}

func upstreamErrorMessage(status int, body []byte) string {
	msg := strings.TrimSpace(string(body))
	var parsed struct {
		Error   *oaiError `json:"error"`
		Message string    `json:"message"`
	}
	if json.Unmarshal(body, &parsed) == nil {
		if parsed.Error != nil && parsed.Error.Message != "" {
			msg = parsed.Error.Message
		} else if parsed.Message != "" {
			msg = parsed.Message
		}
	}
	if len(msg) > 600 {
		msg = msg[:600] + "…"
	}
	if msg == "" {
		return fmt.Sprintf("llama-server returned HTTP %d", status)
	}
	return fmt.Sprintf("llama-server returned HTTP %d: %s", status, msg)
}

func (m *InferenceManager) run(ctx context.Context, req *inferRequest, lm *loadedModel, params InferChatParams) {
	var terminalSent bool

	finish := func(event string, payload any) {
		if terminalSent {
			return
		}
		terminalSent = true
		m.mu.Lock()
		if m.reqs[req.id] == req {
			delete(m.reqs, req.id)
		}
		m.mu.Unlock()
		m.w.emitReliable(event, payload)
	}
	sendDone := func(reason string) {
		finish("infer.done", InferDoneEvent{RequestID: req.id, FinishReason: reason})
	}
	sendError := func(message string, status int) {
		finish("infer.error", InferErrorEvent{RequestID: req.id, Message: message, Status: status})
	}

	defer func() {
		if r := recover(); r != nil {
			sendError(fmt.Sprintf("inference failed: %v", r), 0)
		}
		req.cancel()
		m.mu.Lock()
		if m.reqs[req.id] == req {
			delete(m.reqs, req.id)
		}
		m.mu.Unlock()
	}()

	body, err := buildInferRequest(lm.record, params)
	if err != nil {
		sendError("invalid inference request: "+err.Error(), 0)
		return
	}
	endpoint := strings.TrimRight(lm.endpoint, "/")
	if endpoint == "" {
		sendError("loaded model has no endpoint", 0)
		return
	}
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint+"/chat/completions", bytes.NewReader(body))
	if err != nil {
		sendError("cannot create llama-server request: "+err.Error(), 0)
		return
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Accept", "text/event-stream, application/json")
	httpReq.Header.Set("User-Agent", "quantz-worker/"+m.w.cfg.Version)
	if key := llamaAPIKey(); key != "" {
		httpReq.Header.Set("Authorization", "Bearer "+key)
	}

	resp, err := m.client.Do(httpReq)
	if err != nil {
		if ctx.Err() != nil {
			sendDone("cancelled")
			return
		}
		sendError("llama-server request failed: "+err.Error(), 0)
		return
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 8192))
		sendError(upstreamErrorMessage(resp.StatusCode, raw), resp.StatusCode)
		return
	}

	acc := newInferAccum()
	contentType := strings.ToLower(resp.Header.Get("Content-Type"))
	if strings.Contains(contentType, "text/event-stream") {
		m.consumeStream(ctx, req.id, resp.Body, acc, sendDone, sendError)
		return
	}

	// Non-streaming JSON response (servers or proxies that ignore stream:true).
	raw, rerr := io.ReadAll(io.LimitReader(resp.Body, 64<<20))
	if rerr != nil {
		if ctx.Err() != nil {
			sendDone("cancelled")
			return
		}
		sendError("failed to read llama-server response: "+rerr.Error(), 0)
		return
	}
	if ctx.Err() != nil {
		sendDone("cancelled")
		return
	}
	var chunk oaiChunk
	if jerr := json.Unmarshal(raw, &chunk); jerr != nil {
		snippet := strings.TrimSpace(string(raw))
		if len(snippet) > 200 {
			snippet = snippet[:200] + "…"
		}
		sendError("invalid JSON response from llama-server: "+jerr.Error()+" ("+snippet+")", 0)
		return
	}
	if herr := m.handleChunk(req.id, &chunk, acc); herr != nil {
		sendError(herr.Error(), 0)
		return
	}
	if n := m.flushToolCalls(req.id, acc); n > 0 && acc.finishReason == "" {
		acc.finishReason = "tool_calls"
	}
	if acc.usage != nil && !acc.usageSent {
		acc.usageSent = true
		m.w.emitReliable("infer.usage", InferUsageEvent{RequestID: req.id, Usage: *acc.usage})
	}
	sendDone(acc.finishReason)
}

func (m *InferenceManager) consumeStream(ctx context.Context, reqID string, body io.Reader, acc *inferAccum, sendDone func(string), sendError func(string, int)) {
	reader := bufio.NewReaderSize(body, 64*1024)
	var readErr error
	var streamErr error
	for {
		if ctx.Err() != nil {
			sendDone("cancelled")
			return
		}
		line, rerr := reader.ReadString('\n')
		if len(line) > 0 {
			trimmed := strings.TrimSpace(line)
			if strings.HasPrefix(trimmed, "data:") {
				payload := strings.TrimSpace(strings.TrimPrefix(trimmed, "data:"))
				if payload == "[DONE]" {
					break
				}
				if payload != "" {
					var chunk oaiChunk
					if jerr := json.Unmarshal([]byte(payload), &chunk); jerr != nil {
						snippet := payload
						if len(snippet) > 160 {
							snippet = snippet[:160] + "…"
						}
						streamErr = fmt.Errorf("invalid stream chunk from llama-server: %v (%s)", jerr, snippet)
						break
					}
					if herr := m.handleChunk(reqID, &chunk, acc); herr != nil {
						streamErr = herr
						break
					}
				}
			}
			// Other SSE fields (event:, id:, retry:, comments starting with ":") and blank lines are ignored.
		}
		if rerr != nil {
			if !errors.Is(rerr, io.EOF) {
				readErr = rerr
			}
			break
		}
	}
	if ctx.Err() != nil {
		sendDone("cancelled")
		return
	}
	if streamErr != nil {
		sendError(streamErr.Error(), 0)
		return
	}
	if readErr != nil {
		sendError("stream from llama-server was interrupted: "+readErr.Error(), 0)
		return
	}
	if n := m.flushToolCalls(reqID, acc); n > 0 && acc.finishReason == "" {
		acc.finishReason = "tool_calls"
	}
	if acc.usage != nil && !acc.usageSent {
		acc.usageSent = true
		m.w.emitReliable("infer.usage", InferUsageEvent{RequestID: reqID, Usage: *acc.usage})
	}
	sendDone(acc.finishReason)
}
