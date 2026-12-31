package worker

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
)

var (
	ErrOutsideWorkspace = errors.New("path is outside the workspace")
	ErrInvalidPath      = errors.New("invalid path")
)

// Jail confines all file operations to a workspace root directory.
type Jail struct {
	root string
}

func NewJail(root string) (*Jail, error) {
	if strings.TrimSpace(root) == "" {
		root = "."
	}
	abs, err := filepath.Abs(root)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(abs, 0o755); err != nil {
		return nil, err
	}
	if resolved, err := filepath.EvalSymlinks(abs); err == nil {
		abs = resolved
	}
	return &Jail{root: filepath.Clean(abs)}, nil
}

func (j *Jail) Root() string { return j.root }

func within(root, target string) bool {
	rel, err := filepath.Rel(root, target)
	if err != nil {
		return false
	}
	if rel == "." {
		return true
	}
	if rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
		return false
	}
	return true
}

// Resolve maps a workspace-relative (or absolute) path to a host path and verifies that it stays
// inside the workspace, including through symlinks.
func (j *Jail) Resolve(p string) (string, error) {
	if strings.ContainsRune(p, 0) {
		return "", ErrInvalidPath
	}
	p = strings.TrimSpace(p)
	if p == "" || p == "." {
		return j.root, nil
	}
	var abs string
	if filepath.IsAbs(p) {
		abs = filepath.Clean(p)
	} else {
		abs = filepath.Clean(filepath.Join(j.root, filepath.FromSlash(strings.ReplaceAll(p, "\\", "/"))))
	}
	if !within(j.root, abs) {
		return "", ErrOutsideWorkspace
	}
	// Existing target: resolve symlinks fully.
	if resolved, err := filepath.EvalSymlinks(abs); err == nil {
		if !within(j.root, resolved) {
			return "", ErrOutsideWorkspace
		}
		return resolved, nil
	}
	// Non-existing target: resolve the nearest existing ancestor.
	cur := abs
	var rest []string
	for {
		parent := filepath.Dir(cur)
		if parent == cur {
			break
		}
		rest = append([]string{filepath.Base(cur)}, rest...)
		cur = parent
		if resolved, err := filepath.EvalSymlinks(cur); err == nil {
			if !within(j.root, resolved) {
				return "", ErrOutsideWorkspace
			}
			candidate := filepath.Join(append([]string{resolved}, rest...)...)
			if !within(j.root, candidate) {
				return "", ErrOutsideWorkspace
			}
			return candidate, nil
		}
	}
	return abs, nil
}

// Rel converts a host path to a workspace-relative slash path.
func (j *Jail) Rel(abs string) string {
	rel, err := filepath.Rel(j.root, abs)
	if err != nil {
		return filepath.ToSlash(abs)
	}
	if rel == "." {
		return ""
	}
	return filepath.ToSlash(rel)
}
