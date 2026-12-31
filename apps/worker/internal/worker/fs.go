package worker

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/abgreplicationerr5-maker/quantz/apps/worker/internal/ignore"
	"github.com/abgreplicationerr5-maker/quantz/apps/worker/internal/protocol"
)

func nowMillis() int64 { return time.Now().UnixMilli() }

func jailErr(err error) *protocol.RPCError {
	switch {
	case errors.Is(err, ErrOutsideWorkspace):
		return &protocol.RPCError{Code: "outside_workspace", Message: err.Error()}
	case errors.Is(err, ErrInvalidPath):
		return &protocol.RPCError{Code: "invalid_params", Message: err.Error()}
	case errors.Is(err, os.ErrNotExist):
		return &protocol.RPCError{Code: "not_found", Message: "path does not exist"}
	case errors.Is(err, os.ErrPermission):
		return &protocol.RPCError{Code: "permission_denied", Message: "permission denied"}
	default:
		return &protocol.RPCError{Code: "fs_error", Message: err.Error()}
	}
}

type fsEntry struct {
	Path    string `json:"path"`
	Name    string `json:"name"`
	Type    string `json:"type"`
	Size    int64  `json:"size,omitempty"`
	MtimeMs int64  `json:"mtimeMs,omitempty"`
}

func (w *Worker) fsList(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[struct {
		Path       string `json:"path"`
		Depth      int    `json:"depth"`
		MaxEntries int    `json:"maxEntries"`
	}](raw)
	if perr != nil {
		return nil, perr
	}
	dir, err := w.jail.Resolve(params.Path)
	if err != nil {
		return nil, jailErr(err)
	}
	st, err := os.Stat(dir)
	if err != nil {
		return nil, jailErr(err)
	}
	if !st.IsDir() {
		return nil, &protocol.RPCError{Code: "invalid_params", Message: "path is not a directory"}
	}
	depth := params.Depth
	if depth == 0 {
		depth = 1
	}
	maxEntries := params.MaxEntries
	if maxEntries <= 0 {
		maxEntries = 5000
	}
	if maxEntries > 50000 {
		maxEntries = 50000
	}
	recursive := depth > 1
	_ = recursive
	entries := make([]fsEntry, 0, 64)
	truncated := false
	err = filepath.WalkDir(dir, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			if p == dir {
				return walkErr
			}
			if d != nil && d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if p == dir {
			return nil
		}
		relFromStart, _ := filepath.Rel(dir, p)
		relFromStart = filepath.ToSlash(relFromStart)
		level := strings.Count(relFromStart, "/") + 1
		if level > depth {
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		name := d.Name()
		if d.IsDir() {
			if name == ".git" || ignore.HeavyDirs[name] {
				return filepath.SkipDir
			}
			if len(entries) >= maxEntries {
				truncated = true
				return filepath.SkipAll
			}
			info, _ := d.Info()
			e := fsEntry{Name: name, Type: "dir", Path: w.jail.Rel(p)}
			if info != nil {
				e.MtimeMs = info.ModTime().UnixMilli()
			}
			entries = append(entries, e)
			if level >= depth {
				return filepath.SkipDir
			}
			return nil
		}
		if len(entries) >= maxEntries {
			truncated = true
			return filepath.SkipAll
		}
		info, _ := d.Info()
		e := fsEntry{Name: name, Type: "file", Path: w.jail.Rel(p)}
		if info != nil {
			e.Size = info.Size()
			e.MtimeMs = info.ModTime().UnixMilli()
		}
		entries = append(entries, e)
		return nil
	})
	if err != nil {
		return nil, jailErr(err)
	}
	sort.SliceStable(entries, func(i, j int) bool {
		if entries[i].Type != entries[j].Type {
			return entries[i].Type == "dir"
		}
		return strings.ToLower(entries[i].Name) < strings.ToLower(entries[j].Name)
	})
	return map[string]any{"entries": entries, "truncated": truncated}, nil
}

func looksBinary(data []byte) bool {
	limit := len(data)
	if limit > 8192 {
		limit = 8192
	}
	for i := 0; i < limit; i++ {
		if data[i] == 0 {
			return true
		}
	}
	return false
}

func (w *Worker) fsRead(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[struct {
		Path     string `json:"path"`
		MaxBytes int64  `json:"maxBytes"`
	}](raw)
	if perr != nil {
		return nil, perr
	}
	if strings.TrimSpace(params.Path) == "" {
		return nil, &protocol.RPCError{Code: "invalid_params", Message: "path is required"}
	}
	path, err := w.jail.Resolve(params.Path)
	if err != nil {
		return nil, jailErr(err)
	}
	st, err := os.Stat(path)
	if err != nil {
		return nil, jailErr(err)
	}
	if st.IsDir() {
		return nil, &protocol.RPCError{Code: "invalid_params", Message: "path is a directory"}
	}
	maxBytes := params.MaxBytes
	if maxBytes <= 0 {
		maxBytes = 2 * 1024 * 1024
	}
	if maxBytes > 32*1024*1024 {
		maxBytes = 32 * 1024 * 1024
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, jailErr(err)
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxBytes))
	if err != nil {
		return nil, jailErr(err)
	}
	result := map[string]any{
		"size":     st.Size(),
		"mtimeMs":  st.ModTime().UnixMilli(),
		"encoding": "utf8",
	}
	if looksBinary(data) || !utf8.Valid(data) {
		result["encoding"] = "base64"
		result["content"] = base64.StdEncoding.EncodeToString(data)
	} else {
		result["content"] = string(data)
	}
	return result, nil
}

func (w *Worker) fsWrite(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[struct {
		Path     string `json:"path"`
		Content  string `json:"content"`
		Encoding string `json:"encoding"`
	}](raw)
	if perr != nil {
		return nil, perr
	}
	if strings.TrimSpace(params.Path) == "" {
		return nil, &protocol.RPCError{Code: "invalid_params", Message: "path is required"}
	}
	path, err := w.jail.Resolve(params.Path)
	if err != nil {
		return nil, jailErr(err)
	}
	if path == w.jail.Root() {
		return nil, &protocol.RPCError{Code: "invalid_params", Message: "cannot write to the workspace root"}
	}
	var data []byte
	if params.Encoding == "base64" {
		data, err = base64.StdEncoding.DecodeString(params.Content)
		if err != nil {
			return nil, &protocol.RPCError{Code: "invalid_params", Message: "invalid base64 content"}
		}
	} else {
		data = []byte(params.Content)
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, jailErr(err)
	}
	if st, err := os.Stat(path); err == nil && st.IsDir() {
		return nil, &protocol.RPCError{Code: "invalid_params", Message: "path is a directory"}
	}
	tmp, err := os.CreateTemp(dir, ".quantz-tmp-*")
	if err != nil {
		return nil, jailErr(err)
	}
	tmpName := tmp.Name()
	cleanup := func() { _ = os.Remove(tmpName) }
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		cleanup()
		return nil, jailErr(err)
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		cleanup()
		return nil, jailErr(err)
	}
	if err := tmp.Close(); err != nil {
		cleanup()
		return nil, jailErr(err)
	}
	_ = os.Chmod(tmpName, 0o644)
	if err := os.Rename(tmpName, path); err != nil {
		cleanup()
		return nil, jailErr(err)
	}
	st, _ := os.Stat(path)
	res := map[string]any{"size": int64(len(data))}
	if st != nil {
		res["size"] = st.Size()
		res["mtimeMs"] = st.ModTime().UnixMilli()
	}
	return res, nil
}

func (w *Worker) fsMkdir(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[struct {
		Path string `json:"path"`
	}](raw)
	if perr != nil {
		return nil, perr
	}
	path, err := w.jail.Resolve(params.Path)
	if err != nil {
		return nil, jailErr(err)
	}
	if err := os.MkdirAll(path, 0o755); err != nil {
		return nil, jailErr(err)
	}
	return map[string]any{"ok": true}, nil
}

func (w *Worker) fsRename(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[struct {
		From string `json:"from"`
		To   string `json:"to"`
	}](raw)
	if perr != nil {
		return nil, perr
	}
	from, err := w.jail.Resolve(params.From)
	if err != nil {
		return nil, jailErr(err)
	}
	to, err := w.jail.Resolve(params.To)
	if err != nil {
		return nil, jailErr(err)
	}
	if from == w.jail.Root() || to == w.jail.Root() {
		return nil, &protocol.RPCError{Code: "invalid_params", Message: "cannot rename the workspace root"}
	}
	if err := os.MkdirAll(filepath.Dir(to), 0o755); err != nil {
		return nil, jailErr(err)
	}
	if err := os.Rename(from, to); err != nil {
		return nil, jailErr(err)
	}
	return map[string]any{"ok": true}, nil
}

func (w *Worker) fsDelete(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[struct {
		Path      string `json:"path"`
		Recursive bool   `json:"recursive"`
	}](raw)
	if perr != nil {
		return nil, perr
	}
	if strings.TrimSpace(params.Path) == "" {
		return nil, &protocol.RPCError{Code: "invalid_params", Message: "path is required"}
	}
	path, err := w.jail.Resolve(params.Path)
	if err != nil {
		return nil, jailErr(err)
	}
	if path == w.jail.Root() {
		return nil, &protocol.RPCError{Code: "invalid_params", Message: "cannot delete the workspace root"}
	}
	if params.Recursive {
		if err := os.RemoveAll(path); err != nil {
			return nil, jailErr(err)
		}
	} else if err := os.Remove(path); err != nil {
		return nil, jailErr(err)
	}
	return map[string]any{"ok": true}, nil
}
