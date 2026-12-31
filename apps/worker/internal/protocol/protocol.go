// Package protocol defines the JSON frames exchanged between the Quantz IDE and the worker.
// It mirrors packages/shared/src/protocol.ts.
package protocol

import (
	"encoding/json"
	"fmt"
)

const Version = "1.0"

type RPCError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (e *RPCError) Error() string {
	return e.Code + ": " + e.Message
}

// SystemInfo is returned by sys.info and included in the hello frame.
type SystemInfo struct {
	WorkerID       string            `json:"workerId"`
	Name           string            `json:"name"`
	Version        string            `json:"version"`
	Protocol       string            `json:"protocol"`
	OS             string            `json:"os"`
	OSVersion      string            `json:"osVersion"`
	Arch           string            `json:"arch"`
	Hostname       string            `json:"hostname"`
	CPUModel       string            `json:"cpuModel"`
	CPUCount       int               `json:"cpuCount"`
	TotalMemMb     int64             `json:"totalMemMb"`
	FreeMemMb      int64             `json:"freeMemMb"`
	GPU            string            `json:"gpu,omitempty"`
	VramMb         int64             `json:"vramMb,omitempty"`
	StorageFreeMb  int64             `json:"storageFreeMb"`
	StorageTotalMb int64             `json:"storageTotalMb"`
	WorkspaceRoot  string            `json:"workspaceRoot"`
	Tools          map[string]string `json:"tools"`
	LlamaServer    string            `json:"llamaServer,omitempty"`
	LastSeen       int64             `json:"lastSeen,omitempty"`
}

// Envelope is the union frame used on the wire.
type Envelope struct {
	Type     string          `json:"type"`
	ID       string          `json:"id,omitempty"`
	Method   string          `json:"method,omitempty"`
	Params   json.RawMessage `json:"params,omitempty"`
	OK       *bool           `json:"ok,omitempty"`
	Result   json.RawMessage `json:"result,omitempty"`
	Error    *RPCError       `json:"error,omitempty"`
	Event    string          `json:"event,omitempty"`
	Payload  json.RawMessage `json:"payload,omitempty"`
	WorkerID string          `json:"workerId,omitempty"`
	Name     string          `json:"name,omitempty"`
	Version  string          `json:"version,omitempty"`
	Protocol string          `json:"protocol,omitempty"`
	Info     *SystemInfo     `json:"info,omitempty"`
}

func mustMarshal(v any) json.RawMessage {
	b, err := json.Marshal(v)
	if err != nil {
		return json.RawMessage(`null`)
	}
	return b
}

func NewHello(workerID, name, version string, info SystemInfo) Envelope {
	return Envelope{
		Type:     "hello",
		WorkerID: workerID,
		Name:     name,
		Version:  version,
		Protocol: Version,
		Info:     &info,
	}
}

func NewResult(id string, result any) Envelope {
	ok := true
	return Envelope{Type: "res", ID: id, OK: &ok, Result: mustMarshal(result)}
}

func NewError(id, code, message string) Envelope {
	ok := false
	return Envelope{Type: "res", ID: id, OK: &ok, Error: &RPCError{Code: code, Message: message}}
}

func NewEvent(event string, payload any) Envelope {
	return Envelope{Type: "event", Event: event, Payload: mustMarshal(payload)}
}

// Encode serializes an envelope to JSON bytes.
func (e Envelope) Encode() ([]byte, error) {
	b, err := json.Marshal(e)
	if err != nil {
		return nil, fmt.Errorf("encode frame: %w", err)
	}
	return b, nil
}

// Decode parses a JSON frame.
func Decode(data []byte) (Envelope, error) {
	var env Envelope
	if err := json.Unmarshal(data, &env); err != nil {
		return env, fmt.Errorf("decode frame: %w", err)
	}
	return env, nil
}
