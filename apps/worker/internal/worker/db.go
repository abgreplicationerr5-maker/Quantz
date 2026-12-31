package worker

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"strings"
	"time"

	"github.com/abgreplicationerr5-maker/quantz/apps/worker/internal/protocol"
	"github.com/jackc/pgx/v5"
)

func sanitizeDBError(msg, connURL string) string {
	redacted := msg
	if u, err := url.Parse(connURL); err == nil && u.User != nil {
		if pw, ok := u.User.Password(); ok && pw != "" {
			redacted = strings.ReplaceAll(redacted, pw, "***")
			redacted = strings.ReplaceAll(redacted, url.QueryEscape(pw), "***")
		}
		redacted = strings.ReplaceAll(redacted, connURL, u.Redacted())
	}
	return redacted
}

func normalizeDBValue(v any) any {
	if v == nil {
		return nil
	}
	if t, ok := v.(time.Time); ok {
		return t.UTC().Format(time.RFC3339Nano)
	}
	if b, ok := v.([]byte); ok {
		return string(b)
	}
	j, err := json.Marshal(v)
	if err != nil {
		return fmt.Sprintf("%v", v)
	}
	return json.RawMessage(j)
}

func (w *Worker) dbQuery(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[struct {
		ConnectionURL string `json:"connectionUrl"`
		SQL           string `json:"sql"`
		Params        []any  `json:"params"`
		MaxRows       int    `json:"maxRows"`
	}](raw)
	if perr != nil {
		return nil, perr
	}
	if strings.TrimSpace(params.ConnectionURL) == "" {
		return nil, &protocol.RPCError{Code: "invalid_params", Message: "connectionUrl is required"}
	}
	if strings.TrimSpace(params.SQL) == "" {
		return nil, &protocol.RPCError{Code: "invalid_params", Message: "sql is required"}
	}
	if len(params.Params) > 0 {
		// Convert JSON numbers and nested values into driver-friendly arguments.
		for i, p := range params.Params {
			if m, ok := p.(map[string]any); ok {
				if b, err := json.Marshal(m); err == nil {
					params.Params[i] = b
				}
			}
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	conn, err := pgx.Connect(ctx, params.ConnectionURL)
	if err != nil {
		return nil, &protocol.RPCError{Code: "db_error", Message: sanitizeDBError(err.Error(), params.ConnectionURL)}
	}
	defer conn.Close(context.Background())

	start := time.Now()
	rows, err := conn.Query(ctx, params.SQL, params.Params...)
	if err != nil {
		return nil, &protocol.RPCError{Code: "db_error", Message: sanitizeDBError(err.Error(), params.ConnectionURL)}
	}
	defer rows.Close()

	fields := rows.FieldDescriptions()
	columns := make([]string, len(fields))
	for i, f := range fields {
		columns[i] = string(f.Name)
	}
	maxRows := params.MaxRows
	if maxRows <= 0 {
		maxRows = 500
	}
	if maxRows > 10000 {
		maxRows = 10000
	}
	result := make([][]any, 0, 64)
	truncated := false
	for rows.Next() {
		if len(result) >= maxRows {
			truncated = true
			break
		}
		vals, verr := rows.Values()
		if verr != nil {
			return nil, &protocol.RPCError{Code: "db_error", Message: sanitizeDBError(verr.Error(), params.ConnectionURL)}
		}
		row := make([]any, len(vals))
		for i, v := range vals {
			row[i] = normalizeDBValue(v)
		}
		result = append(result, row)
	}
	if !truncated {
		if rerr := rows.Err(); rerr != nil {
			return nil, &protocol.RPCError{Code: "db_error", Message: sanitizeDBError(rerr.Error(), params.ConnectionURL)}
		}
	}
	return map[string]any{
		"columns":    columns,
		"rows":       result,
		"rowCount":   len(result),
		"durationMs": time.Since(start).Milliseconds(),
		"truncated":  truncated,
	}, nil
}
