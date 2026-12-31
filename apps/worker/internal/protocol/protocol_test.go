package protocol

import (
	"encoding/json"
	"testing"
)

func TestFrameRoundTrips(t *testing.T) {
	res := NewResult("id-1", map[string]any{"pong": true, "time": 123})
	data, err := res.Encode()
	if err != nil {
		t.Fatal(err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(data, &decoded); err != nil {
		t.Fatal(err)
	}
	if decoded["type"] != "res" || decoded["id"] != "id-1" || decoded["ok"] != true {
		t.Fatalf("unexpected result frame: %s", data)
	}
	env, err := Decode(data)
	if err != nil || env.OK == nil || !*env.OK || env.Error != nil {
		t.Fatalf("decode failed: %+v %v", env, err)
	}

	errFrame := NewError("id-2", "invalid_params", "bad input")
	data, _ = errFrame.Encode()
	env, err = Decode(data)
	if err != nil || env.OK == nil || *env.OK || env.Error == nil || env.Error.Code != "invalid_params" || env.Error.Message != "bad input" {
		t.Fatalf("unexpected error frame: %s", data)
	}
	if env.Result != nil {
		t.Fatalf("error frame must not carry a result")
	}

	ev := NewEvent("pty.data", map[string]string{"id": "pty_1", "data": "hi"})
	data, _ = ev.Encode()
	env, _ = Decode(data)
	if env.Type != "event" || env.Event != "pty.data" || string(env.Payload) != `{"data":"hi","id":"pty_1"}` {
		t.Fatalf("unexpected event frame: %s", data)
	}

	info := SystemInfo{WorkerID: "wk_1", Name: "w", Version: "0.1.0", Protocol: Version, OS: "linux", Tools: map[string]string{}}
	hello := NewHello("wk_1", "w", "0.1.0", info)
	data, _ = hello.Encode()
	env, _ = Decode(data)
	if env.Type != "hello" || env.Protocol != Version || env.Info == nil || env.Info.WorkerID != "wk_1" || env.WorkerID != "wk_1" {
		t.Fatalf("unexpected hello frame: %s", data)
	}
}

func TestDecodeRejectsGarbage(t *testing.T) {
	if _, err := Decode([]byte("not-json")); err == nil {
		t.Fatal("expected decode error")
	}
}
