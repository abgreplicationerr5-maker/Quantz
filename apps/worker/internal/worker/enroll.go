package worker

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/abgreplicationerr5-maker/quantz/apps/worker/internal/protocol"
)

// EnrollResult is returned by the Quantz API when a pairing code is redeemed.
type EnrollResult struct {
	DeviceID    string `json:"deviceId"`
	Token       string `json:"token"`
	WorkspaceID string `json:"workspaceId"`
}

// Enroll redeems a one-time pairing code for a device token.
func Enroll(ctx context.Context, apiURL, code, name string, info protocol.SystemInfo) (EnrollResult, error) {
	var out EnrollResult
	payload, err := json.Marshal(map[string]any{"code": strings.TrimSpace(code), "name": name, "info": info})
	if err != nil {
		return out, err
	}
	endpoint := strings.TrimRight(apiURL, "/") + "/v1/workers/enroll"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(payload))
	if err != nil {
		return out, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "quantz-worker/0.1.0")
	client := &http.Client{Timeout: 30 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return out, fmt.Errorf("enrollment request failed: %w", err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return out, fmt.Errorf("enrollment failed (HTTP %d): %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	if err := json.Unmarshal(body, &out); err != nil {
		return out, fmt.Errorf("unexpected enrollment response: %w", err)
	}
	if out.DeviceID == "" || out.Token == "" {
		return out, fmt.Errorf("enrollment response is missing deviceId or token")
	}
	return out, nil
}
