package worker

import (
	"encoding/json"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"github.com/abgreplicationerr5-maker/quantz/apps/worker/internal/ignore"
	"github.com/abgreplicationerr5-maker/quantz/apps/worker/internal/protocol"
	"github.com/fsnotify/fsnotify"
)

type watchState struct {
	watcher *fsnotify.Watcher
	stop    chan struct{}
	once    sync.Once
}

func (s *watchState) close() {
	s.once.Do(func() {
		close(s.stop)
		_ = s.watcher.Close()
	})
}

type fsChangedEvent struct {
	Path string `json:"path"`
	Kind string `json:"kind"`
}

func (w *Worker) addWatchDirs(watcher *fsnotify.Watcher, root string) {
	_ = filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			if d != nil && d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if !d.IsDir() {
			return nil
		}
		name := d.Name()
		if p != root && (name == ".git" || ignore.HeavyDirs[name]) {
			return filepath.SkipDir
		}
		_ = watcher.Add(p)
		return nil
	})
}

func (w *Worker) fsWatch(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[struct {
		Enable bool   `json:"enable"`
		Path   string `json:"path"`
	}](raw)
	if perr != nil {
		return nil, perr
	}
	if !params.Enable {
		w.watchMu.Lock()
		if w.watcher != nil {
			w.watcher.close()
			w.watcher = nil
		}
		w.watchMu.Unlock()
		return map[string]any{"watching": false}, nil
	}
	base := w.jail.Root()
	if params.Path != "" {
		resolved, err := w.jail.Resolve(params.Path)
		if err != nil {
			return nil, jailErr(err)
		}
		base = resolved
	}
	w.watchMu.Lock()
	defer w.watchMu.Unlock()
	if w.watcher != nil {
		w.watcher.close()
		w.watcher = nil
	}
	watcher, err := fsnotify.NewWatcher()
	if err != nil {
		return nil, &protocol.RPCError{Code: "fs_error", Message: err.Error()}
	}
	w.addWatchDirs(watcher, base)
	state := &watchState{watcher: watcher, stop: make(chan struct{})}
	w.watcher = state
	go func() {
		for {
			select {
			case <-state.stop:
				return
			case ev, ok := <-watcher.Events:
				if !ok {
					return
				}
				abs := ev.Name
				// Register new directories so nested changes are observed.
				if ev.Has(fsnotify.Create) {
					if st, err := os.Stat(abs); err == nil && st.IsDir() {
						name := st.Name()
						if name != ".git" && !ignore.HeavyDirs[name] {
							w.addWatchDirs(watcher, abs)
						}
					}
				}
				rel := w.jail.Rel(abs)
				if rel == "" || strings.HasPrefix(rel, "..") {
					continue
				}
				if isWatchIgnored(rel) {
					continue
				}
				var kind string
				switch {
				case ev.Has(fsnotify.Create):
					kind = "created"
				case ev.Has(fsnotify.Remove), ev.Has(fsnotify.Rename):
					kind = "deleted"
				case ev.Has(fsnotify.Write):
					kind = "changed"
				default:
					continue
				}
				w.emit("fs.changed", fsChangedEvent{Path: rel, Kind: kind})
			case _, ok := <-watcher.Errors:
				if !ok {
					return
				}
			}
		}
	}()
	return map[string]any{"watching": true}, nil
}

func isWatchIgnored(rel string) bool {
	parts := strings.Split(rel, "/")
	for _, part := range parts {
		if part == ".git" || ignore.HeavyDirs[part] {
			return true
		}
	}
	base := parts[len(parts)-1]
	if strings.HasPrefix(base, ".quantz-tmp-") {
		return true
	}
	if strings.HasSuffix(base, ".quantz-download") || strings.HasSuffix(base, ".part") {
		return true
	}
	return false
}
