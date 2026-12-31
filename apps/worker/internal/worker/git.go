package worker

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/abgreplicationerr5-maker/quantz/apps/worker/internal/protocol"
)

type cwdParams struct {
	Cwd string `json:"cwd"`
}

func (w *Worker) gitCwd(cwd string) (string, *protocol.RPCError) {
	if strings.TrimSpace(cwd) == "" {
		return w.jail.Root(), nil
	}
	dir, err := w.jail.Resolve(cwd)
	if err != nil {
		return "", jailErr(err)
	}
	return dir, nil
}

// runGit executes git with a timeout and returns stdout, stderr, exit code and error.
func (w *Worker) runGit(cwd string, timeout time.Duration, args ...string) (string, string, int, error) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	full := append([]string{"-C", cwd}, args...)
	cmd := exec.CommandContext(ctx, "git", full...)
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0", "GIT_PAGER=cat", "GIT_EDITOR=true", "GIT_MERGE_AUTOEDIT=no", "LC_ALL=C")
	var out, errb bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = &errb
	err := cmd.Run()
	code := 0
	if err != nil {
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) {
			code = exitErr.ExitCode()
		} else {
			code = -1
		}
	}
	if ctx.Err() == context.DeadlineExceeded {
		return out.String(), errb.String(), -1, errors.New("git command timed out")
	}
	return out.String(), errb.String(), code, err
}

func gitRPCError(stderr string, err error) *protocol.RPCError {
	msg := strings.TrimSpace(stderr)
	if msg == "" && err != nil {
		msg = err.Error()
	}
	if len(msg) > 4000 {
		msg = msg[:4000] + "…"
	}
	code := "git_error"
	lower := strings.ToLower(msg)
	if strings.Contains(lower, "not a git repository") {
		code = "not_a_repo"
	}
	return &protocol.RPCError{Code: code, Message: msg}
}

func combined(out, errOut string) string {
	return strings.TrimSpace(out + errOut)
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}

var (
	reAhead   = regexp.MustCompile(`ahead (\d+)`)
	reBehind  = regexp.MustCompile(`behind (\d+)`)
	reColor   = regexp.MustCompile(`\x1b\[[0-9;]*m`)
	reHunkRef = regexp.MustCompile(`^([0-9a-f]{7,40}) `)
)

func (w *Worker) gitHandle(method string, raw json.RawMessage) (any, *protocol.RPCError) {
	switch method {
	case "git.status":
		return w.gitStatus(raw)
	case "git.diff":
		return w.gitDiff(raw)
	case "git.log":
		return w.gitLog(raw)
	case "git.branches":
		return w.gitBranches(raw)
	case "git.branch.create":
		return w.gitBranchCreate(raw)
	case "git.checkout":
		return w.gitCheckout(raw)
	case "git.add":
		return w.gitAdd(raw)
	case "git.unstage":
		return w.gitUnstage(raw)
	case "git.commit":
		return w.gitCommit(raw)
	case "git.push":
		return w.gitPush(raw)
	case "git.pull":
		return w.gitPull(raw)
	case "git.fetch":
		return w.gitFetch(raw)
	case "git.clone":
		return w.gitClone(raw)
	case "git.init":
		return w.gitInit(raw)
	case "git.show":
		return w.gitShow(raw)
	case "git.blame":
		return w.gitBlame(raw)
	case "git.merge":
		return w.gitMerge(raw)
	case "git.remotes":
		return w.gitRemotes(raw)
	}
	return nil, &protocol.RPCError{Code: "unknown_method", Message: "unknown git method: " + method}
}

type gitChange struct {
	Path    string `json:"path"`
	Status  string `json:"status"`
	Staged  bool   `json:"staged"`
	OldPath string `json:"oldPath,omitempty"`
}

func (w *Worker) gitStatus(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[cwdParams](raw)
	if perr != nil {
		return nil, perr
	}
	dir, rpcErr := w.gitCwd(params.Cwd)
	if rpcErr != nil {
		return nil, rpcErr
	}
	out, errOut, code, err := w.runGit(dir, 30*time.Second, "status", "--porcelain=v1", "-b", "-uall")
	if err != nil && code != 0 {
		return nil, gitRPCError(errOut, err)
	}
	res := struct {
		Branch   string      `json:"branch"`
		Upstream string      `json:"upstream,omitempty"`
		Ahead    int         `json:"ahead"`
		Behind   int         `json:"behind"`
		Changes  []gitChange `json:"changes"`
		Clean    bool        `json:"clean"`
		RepoRoot string      `json:"repoRoot,omitempty"`
	}{Changes: make([]gitChange, 0)}
	if root, _, _, rerr := w.runGit(dir, 10*time.Second, "rev-parse", "--show-toplevel"); rerr == nil {
		res.RepoRoot = strings.TrimSpace(root)
	}
	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimRight(line, "\r")
		if line == "" {
			continue
		}
		if strings.HasPrefix(line, "## ") {
			header := strings.TrimPrefix(line, "## ")
			header = strings.TrimPrefix(header, "No commits yet on ")
			header = strings.TrimPrefix(header, "Initial commit on ")
			if strings.HasPrefix(header, "HEAD (no branch)") {
				res.Branch = "HEAD"
				continue
			}
			branchPart := header
			if idx := strings.Index(header, " ["); idx != -1 {
				track := header[idx:]
				branchPart = header[:idx]
				if m := reAhead.FindStringSubmatch(track); len(m) == 2 {
					res.Ahead, _ = strconv.Atoi(m[1])
				}
				if m := reBehind.FindStringSubmatch(track); len(m) == 2 {
					res.Behind, _ = strconv.Atoi(m[1])
				}
			}
			if idx := strings.Index(branchPart, "..."); idx != -1 {
				res.Branch = branchPart[:idx]
				res.Upstream = branchPart[idx+3:]
			} else {
				res.Branch = branchPart
			}
			continue
		}
		if len(line) < 4 {
			continue
		}
		x, y := line[0], line[1]
		pathPart := line[3:]
		if x == '!' && y == '!' {
			continue
		}
		if x == '?' && y == '?' {
			res.Changes = append(res.Changes, gitChange{Path: pathPart, Status: "??", Staged: false})
			continue
		}
		oldPath := ""
		if x == 'R' || x == 'C' || y == 'R' || y == 'C' {
			if parts := strings.SplitN(pathPart, " -> ", 2); len(parts) == 2 {
				oldPath = parts[0]
				pathPart = parts[1]
			}
		}
		if x != ' ' {
			res.Changes = append(res.Changes, gitChange{Path: pathPart, Status: string(x), Staged: true, OldPath: oldPath})
		}
		if y != ' ' {
			res.Changes = append(res.Changes, gitChange{Path: pathPart, Status: string(y), Staged: false, OldPath: oldPath})
		}
	}
	res.Clean = len(res.Changes) == 0
	return res, nil
}

func (w *Worker) gitDiff(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[struct {
		Cwd    string `json:"cwd"`
		Path   string `json:"path"`
		Staged bool   `json:"staged"`
	}](raw)
	if perr != nil {
		return nil, perr
	}
	dir, rpcErr := w.gitCwd(params.Cwd)
	if rpcErr != nil {
		return nil, rpcErr
	}
	args := []string{"diff", "--no-color"}
	nameArgs := []string{"diff", "--name-only"}
	if params.Staged {
		args = append(args, "--cached")
		nameArgs = append(nameArgs, "--cached")
	}
	if params.Path != "" {
		args = append(args, "--", params.Path)
		nameArgs = append(nameArgs, "--", params.Path)
	}
	out, errOut, code, err := w.runGit(dir, 60*time.Second, args...)
	if err != nil && code != 0 {
		return nil, gitRPCError(errOut, err)
	}
	files := make([]string, 0)
	if names, _, _, nerr := w.runGit(dir, 30*time.Second, nameArgs...); nerr == nil {
		for _, f := range strings.Split(names, "\n") {
			f = strings.TrimSpace(f)
			if f != "" {
				files = append(files, f)
			}
		}
	}
	return map[string]any{"diff": out, "files": files}, nil
}

type gitLogEntry struct {
	Hash      string `json:"hash"`
	ShortHash string `json:"shortHash"`
	Author    string `json:"author"`
	Email     string `json:"email"`
	Date      string `json:"date"`
	Subject   string `json:"subject"`
	Refs      string `json:"refs,omitempty"`
}

func (w *Worker) gitLog(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[struct {
		Cwd   string `json:"cwd"`
		Limit int    `json:"limit"`
	}](raw)
	if perr != nil {
		return nil, perr
	}
	dir, rpcErr := w.gitCwd(params.Cwd)
	if rpcErr != nil {
		return nil, rpcErr
	}
	limit := params.Limit
	if limit <= 0 {
		limit = 30
	}
	if limit > 200 {
		limit = 200
	}
	out, errOut, code, err := w.runGit(dir, 30*time.Second, "log", "-n", strconv.Itoa(limit), "--pretty=format:%H%x1f%h%x1f%an%x1f%ae%x1f%aI%x1f%s%x1f%D%x1e")
	entries := make([]gitLogEntry, 0, limit)
	if err != nil && code != 0 {
		lower := strings.ToLower(errOut)
		if strings.Contains(lower, "does not have any commits yet") || strings.Contains(lower, "unknown revision") {
			return map[string]any{"entries": entries}, nil
		}
		return nil, gitRPCError(errOut, err)
	}
	for _, rec := range strings.Split(out, "\x1e") {
		rec = strings.TrimLeft(rec, "\r\n")
		if strings.TrimSpace(rec) == "" {
			continue
		}
		f := strings.Split(rec, "\x1f")
		if len(f) < 6 {
			continue
		}
		e := gitLogEntry{Hash: f[0], ShortHash: f[1], Author: f[2], Email: f[3], Date: f[4], Subject: f[5]}
		if len(f) > 6 {
			e.Refs = strings.TrimSpace(f[6])
		}
		entries = append(entries, e)
	}
	return map[string]any{"entries": entries}, nil
}

type gitBranch struct {
	Name     string `json:"name"`
	Current  bool   `json:"current"`
	Remote   bool   `json:"remote,omitempty"`
	Commit   string `json:"commit,omitempty"`
	Upstream string `json:"upstream,omitempty"`
	Ahead    int    `json:"ahead"`
	Behind   int    `json:"behind"`
}

func parseTrack(track string, b *gitBranch) {
	if m := reAhead.FindStringSubmatch(track); len(m) == 2 {
		b.Ahead, _ = strconv.Atoi(m[1])
	}
	if m := reBehind.FindStringSubmatch(track); len(m) == 2 {
		b.Behind, _ = strconv.Atoi(m[1])
	}
}

func (w *Worker) gitBranches(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[cwdParams](raw)
	if perr != nil {
		return nil, perr
	}
	dir, rpcErr := w.gitCwd(params.Cwd)
	if rpcErr != nil {
		return nil, rpcErr
	}
	branches := make([]gitBranch, 0, 8)
	local, errOut, code, err := w.runGit(dir, 30*time.Second, "for-each-ref", "--format=%(refname:short)%00%(HEAD)%00%(objectname:short)%00%(upstream:short)%00%(upstream:track)", "refs/heads")
	if err != nil && code != 0 {
		return nil, gitRPCError(errOut, err)
	}
	for _, line := range strings.Split(local, "\n") {
		line = strings.TrimRight(line, "\r")
		if strings.TrimSpace(line) == "" {
			continue
		}
		f := strings.Split(line, "\x00")
		if len(f) < 3 {
			continue
		}
		b := gitBranch{Name: f[0], Current: strings.TrimSpace(f[1]) == "*", Commit: f[2]}
		if len(f) > 3 {
			b.Upstream = f[3]
		}
		if len(f) > 4 {
			parseTrack(f[4], &b)
		}
		branches = append(branches, b)
	}
	remote, _, rcode, rerr := w.runGit(dir, 30*time.Second, "for-each-ref", "--format=%(refname:short)%00%(objectname:short)", "refs/remotes")
	if rerr == nil || rcode == 0 {
		for _, line := range strings.Split(remote, "\n") {
			line = strings.TrimRight(line, "\r")
			if strings.TrimSpace(line) == "" {
				continue
			}
			f := strings.Split(line, "\x00")
			if len(f) < 2 {
				continue
			}
			name := f[0]
			if strings.HasSuffix(name, "/HEAD") || name == "HEAD" {
				continue
			}
			branches = append(branches, gitBranch{Name: name, Remote: true, Commit: f[1]})
		}
	}
	return map[string]any{"branches": branches}, nil
}

func validateRefName(name string) *protocol.RPCError {
	if strings.TrimSpace(name) == "" {
		return &protocol.RPCError{Code: "invalid_params", Message: "branch name is required"}
	}
	if strings.HasPrefix(name, "-") || strings.ContainsAny(name, " \t\n~^:?*[\\") || strings.Contains(name, "..") {
		return &protocol.RPCError{Code: "invalid_params", Message: "invalid branch name"}
	}
	return nil
}

func (w *Worker) gitBranchCreate(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[struct {
		Cwd      string `json:"cwd"`
		Name     string `json:"name"`
		Checkout *bool  `json:"checkout"`
	}](raw)
	if perr != nil {
		return nil, perr
	}
	if rpcErr := validateRefName(params.Name); rpcErr != nil {
		return nil, rpcErr
	}
	dir, rpcErr := w.gitCwd(params.Cwd)
	if rpcErr != nil {
		return nil, rpcErr
	}
	checkout := true
	if params.Checkout != nil {
		checkout = *params.Checkout
	}
	args := []string{"branch", params.Name}
	if checkout {
		args = []string{"checkout", "-b", params.Name}
	}
	_, errOut, code, err := w.runGit(dir, 30*time.Second, args...)
	if err != nil && code != 0 {
		return nil, gitRPCError(errOut, err)
	}
	return map[string]any{"ok": true}, nil
}

func (w *Worker) gitCheckout(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[struct {
		Cwd  string `json:"cwd"`
		Name string `json:"name"`
	}](raw)
	if perr != nil {
		return nil, perr
	}
	if strings.TrimSpace(params.Name) == "" || strings.HasPrefix(params.Name, "-") {
		return nil, &protocol.RPCError{Code: "invalid_params", Message: "invalid branch name"}
	}
	dir, rpcErr := w.gitCwd(params.Cwd)
	if rpcErr != nil {
		return nil, rpcErr
	}
	_, errOut, code, err := w.runGit(dir, 60*time.Second, "checkout", params.Name)
	if err != nil && code != 0 {
		return nil, gitRPCError(errOut, err)
	}
	return map[string]any{"ok": true}, nil
}

func (w *Worker) gitAdd(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[struct {
		Cwd   string   `json:"cwd"`
		Paths []string `json:"paths"`
	}](raw)
	if perr != nil {
		return nil, perr
	}
	dir, rpcErr := w.gitCwd(params.Cwd)
	if rpcErr != nil {
		return nil, rpcErr
	}
	args := []string{"add", "--"}
	if len(params.Paths) == 0 {
		args = []string{"add", "-A"}
	} else {
		args = append(args, params.Paths...)
	}
	_, errOut, code, err := w.runGit(dir, 60*time.Second, args...)
	if err != nil && code != 0 {
		return nil, gitRPCError(errOut, err)
	}
	return map[string]any{"ok": true}, nil
}

func (w *Worker) gitUnstage(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[struct {
		Cwd   string   `json:"cwd"`
		Paths []string `json:"paths"`
	}](raw)
	if perr != nil {
		return nil, perr
	}
	dir, rpcErr := w.gitCwd(params.Cwd)
	if rpcErr != nil {
		return nil, rpcErr
	}
	args := []string{"reset", "-q", "HEAD", "--"}
	if len(params.Paths) == 0 {
		args = []string{"reset", "-q", "HEAD"}
	} else {
		args = append(args, params.Paths...)
	}
	_, errOut, code, err := w.runGit(dir, 30*time.Second, args...)
	if err != nil && code != 0 {
		// No HEAD yet (initial commit): remove from index instead.
		rmArgs := []string{"rm", "-r", "--cached", "-q", "--"}
		if len(params.Paths) == 0 {
			rmArgs = []string{"rm", "-r", "--cached", "-q", "."}
		} else {
			rmArgs = append(rmArgs, params.Paths...)
		}
		_, errOut2, code2, err2 := w.runGit(dir, 30*time.Second, rmArgs...)
		if err2 != nil && code2 != 0 {
			return nil, gitRPCError(firstNonEmpty(errOut2, errOut), err2)
		}
	}
	return map[string]any{"ok": true}, nil
}

func (w *Worker) gitCommit(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[struct {
		Cwd     string `json:"cwd"`
		Message string `json:"message"`
		All     bool   `json:"all"`
	}](raw)
	if perr != nil {
		return nil, perr
	}
	if strings.TrimSpace(params.Message) == "" {
		return nil, &protocol.RPCError{Code: "invalid_params", Message: "commit message is required"}
	}
	dir, rpcErr := w.gitCwd(params.Cwd)
	if rpcErr != nil {
		return nil, rpcErr
	}
	args := []string{"commit", "-m", params.Message}
	if params.All {
		args = append(args, "-a")
	}
	_, errOut, code, err := w.runGit(dir, 120*time.Second, args...)
	if err != nil && code != 0 {
		return nil, gitRPCError(firstNonEmpty(errOut), err)
	}
	hash := ""
	if h, _, _, herr := w.runGit(dir, 10*time.Second, "rev-parse", "HEAD"); herr == nil {
		hash = strings.TrimSpace(h)
	}
	summary := ""
	if s, _, _, serr := w.runGit(dir, 10*time.Second, "log", "-1", "--pretty=%s"); serr == nil {
		summary = strings.TrimSpace(s)
	}
	if summary == "" {
		summary = strings.Split(strings.TrimSpace(params.Message), "\n")[0]
	}
	return map[string]any{"hash": hash, "summary": summary}, nil
}

func (w *Worker) currentBranch(dir string) string {
	if out, _, _, err := w.runGit(dir, 10*time.Second, "rev-parse", "--abbrev-ref", "HEAD"); err == nil {
		return strings.TrimSpace(out)
	}
	return ""
}

func (w *Worker) gitPush(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[struct {
		Cwd         string `json:"cwd"`
		Remote      string `json:"remote"`
		Branch      string `json:"branch"`
		SetUpstream bool   `json:"setUpstream"`
	}](raw)
	if perr != nil {
		return nil, perr
	}
	dir, rpcErr := w.gitCwd(params.Cwd)
	if rpcErr != nil {
		return nil, rpcErr
	}
	remote := firstNonEmpty(params.Remote, "origin")
	branch := firstNonEmpty(params.Branch, w.currentBranch(dir))
	if branch == "" {
		return nil, &protocol.RPCError{Code: "git_error", Message: "could not determine the current branch"}
	}
	args := []string{"push"}
	if params.SetUpstream {
		args = append(args, "--set-upstream")
	}
	args = append(args, remote, branch)
	out, errOut, code, err := w.runGit(dir, 300*time.Second, args...)
	if err != nil && code != 0 {
		return nil, gitRPCError(firstNonEmpty(errOut, out), err)
	}
	return map[string]any{"output": combined(out, errOut)}, nil
}

func (w *Worker) gitPull(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[cwdParams](raw)
	if perr != nil {
		return nil, perr
	}
	dir, rpcErr := w.gitCwd(params.Cwd)
	if rpcErr != nil {
		return nil, rpcErr
	}
	out, errOut, code, err := w.runGit(dir, 300*time.Second, "pull")
	if err != nil && code != 0 {
		return nil, gitRPCError(firstNonEmpty(errOut, out), err)
	}
	return map[string]any{"output": combined(out, errOut)}, nil
}

func (w *Worker) gitFetch(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[cwdParams](raw)
	if perr != nil {
		return nil, perr
	}
	dir, rpcErr := w.gitCwd(params.Cwd)
	if rpcErr != nil {
		return nil, rpcErr
	}
	out, errOut, code, err := w.runGit(dir, 300*time.Second, "fetch")
	if err != nil && code != 0 {
		return nil, gitRPCError(firstNonEmpty(errOut, out), err)
	}
	return map[string]any{"output": combined(out, errOut)}, nil
}

func (w *Worker) gitClone(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[struct {
		Cwd    string `json:"cwd"`
		URL    string `json:"url"`
		Dir    string `json:"dir"`
		Branch string `json:"branch"`
	}](raw)
	if perr != nil {
		return nil, perr
	}
	if strings.TrimSpace(params.URL) == "" || strings.TrimSpace(params.Dir) == "" {
		return nil, &protocol.RPCError{Code: "invalid_params", Message: "url and dir are required"}
	}
	if strings.HasPrefix(strings.TrimSpace(params.URL), "-") {
		return nil, &protocol.RPCError{Code: "invalid_params", Message: "invalid repository url"}
	}
	base, rpcErr := w.gitCwd(params.Cwd)
	if rpcErr != nil {
		return nil, rpcErr
	}
	target := params.Dir
	if !strings.HasPrefix(target, "/") && params.Cwd != "" {
		target = strings.TrimSuffix(params.Cwd, "/") + "/" + target
	}
	dir, err := w.jail.Resolve(target)
	if err != nil {
		return nil, jailErr(err)
	}
	if dir == w.jail.Root() {
		return nil, &protocol.RPCError{Code: "invalid_params", Message: "clone destination must be a subdirectory of the workspace"}
	}
	if entries, rerr := os.ReadDir(dir); rerr == nil && len(entries) > 0 {
		return nil, &protocol.RPCError{Code: "git_error", Message: "destination directory is not empty"}
	}
	args := []string{"clone"}
	if params.Branch != "" {
		args = append(args, "--branch", params.Branch)
	}
	args = append(args, "--", params.URL, dir)
	out, errOut, code, err := w.runGit(base, 600*time.Second, args...)
	if err != nil && code != 0 {
		return nil, gitRPCError(firstNonEmpty(errOut, out), err)
	}
	return map[string]any{"dir": w.jail.Rel(dir), "output": combined(out, errOut)}, nil
}

func (w *Worker) gitInit(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[struct {
		Cwd    string `json:"cwd"`
		Branch string `json:"branch"`
	}](raw)
	if perr != nil {
		return nil, perr
	}
	dir, rpcErr := w.gitCwd(params.Cwd)
	if rpcErr != nil {
		return nil, rpcErr
	}
	args := []string{"init"}
	if params.Branch != "" {
		if rpcErr := validateRefName(params.Branch); rpcErr != nil {
			return nil, rpcErr
		}
		args = append(args, "-b", params.Branch)
	}
	_, errOut, code, err := w.runGit(dir, 30*time.Second, args...)
	if err != nil && code != 0 {
		return nil, gitRPCError(errOut, err)
	}
	return map[string]any{"ok": true}, nil
}

func (w *Worker) gitShow(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[struct {
		Cwd  string `json:"cwd"`
		Ref  string `json:"ref"`
		Path string `json:"path"`
	}](raw)
	if perr != nil {
		return nil, perr
	}
	if strings.TrimSpace(params.Ref) == "" || strings.HasPrefix(params.Ref, "-") {
		return nil, &protocol.RPCError{Code: "invalid_params", Message: "invalid ref"}
	}
	if strings.HasPrefix(params.Path, "-") {
		return nil, &protocol.RPCError{Code: "invalid_params", Message: "invalid path"}
	}
	dir, rpcErr := w.gitCwd(params.Cwd)
	if rpcErr != nil {
		return nil, rpcErr
	}
	spec := params.Ref
	if params.Path != "" {
		spec = params.Ref + ":" + params.Path
	}
	out, errOut, code, err := w.runGit(dir, 30*time.Second, "show", "--no-color", spec)
	if err != nil && code != 0 {
		return nil, gitRPCError(errOut, err)
	}
	return map[string]any{"content": out}, nil
}

type gitBlameLine struct {
	Line    int    `json:"line"`
	Hash    string `json:"hash"`
	Author  string `json:"author"`
	Date    string `json:"date"`
	Content string `json:"content"`
}

func (w *Worker) gitBlame(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[struct {
		Cwd  string `json:"cwd"`
		Path string `json:"path"`
	}](raw)
	if perr != nil {
		return nil, perr
	}
	if strings.TrimSpace(params.Path) == "" || strings.HasPrefix(params.Path, "-") {
		return nil, &protocol.RPCError{Code: "invalid_params", Message: "path is required"}
	}
	dir, rpcErr := w.gitCwd(params.Cwd)
	if rpcErr != nil {
		return nil, rpcErr
	}
	out, errOut, code, err := w.runGit(dir, 60*time.Second, "blame", "--line-porcelain", "--", params.Path)
	if err != nil && code != 0 {
		return nil, gitRPCError(errOut, err)
	}
	lines := make([]gitBlameLine, 0, 64)
	var hash, author string
	var authorTime int64
	var lineNo int
	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimRight(line, "\r")
		if strings.HasPrefix(line, "\t") {
			lines = append(lines, gitBlameLine{
				Line:    lineNo,
				Hash:    hash,
				Author:  author,
				Date:    time.Unix(authorTime, 0).UTC().Format(time.RFC3339),
				Content: line[1:],
			})
			continue
		}
		if m := reHunkRef.FindStringSubmatch(line); m != nil {
			fields := strings.Fields(line)
			hash = fields[0]
			if len(fields) >= 3 {
				lineNo, _ = strconv.Atoi(fields[2])
			}
			author = ""
			authorTime = 0
			continue
		}
		if strings.HasPrefix(line, "author ") {
			author = strings.TrimPrefix(line, "author ")
		} else if strings.HasPrefix(line, "author-time ") {
			authorTime, _ = strconv.ParseInt(strings.TrimPrefix(line, "author-time "), 10, 64)
		}
	}
	return map[string]any{"lines": lines}, nil
}

func (w *Worker) gitMerge(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[struct {
		Cwd    string `json:"cwd"`
		Branch string `json:"branch"`
	}](raw)
	if perr != nil {
		return nil, perr
	}
	if rpcErr := validateRefName(params.Branch); rpcErr != nil {
		return nil, rpcErr
	}
	dir, rpcErr := w.gitCwd(params.Cwd)
	if rpcErr != nil {
		return nil, rpcErr
	}
	out, errOut, code, err := w.runGit(dir, 120*time.Second, "merge", "--no-edit", params.Branch)
	conflicts := make([]string, 0)
	if c, _, _, cerr := w.runGit(dir, 30*time.Second, "diff", "--name-only", "--diff-filter=U"); cerr == nil {
		for _, f := range strings.Split(c, "\n") {
			f = strings.TrimSpace(f)
			if f != "" {
				conflicts = append(conflicts, f)
			}
		}
	}
	if err != nil && code != 0 && len(conflicts) == 0 {
		return nil, gitRPCError(firstNonEmpty(errOut, out), err)
	}
	return map[string]any{"output": combined(out, errOut), "conflicts": conflicts}, nil
}

func (w *Worker) gitRemotes(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[cwdParams](raw)
	if perr != nil {
		return nil, perr
	}
	dir, rpcErr := w.gitCwd(params.Cwd)
	if rpcErr != nil {
		return nil, rpcErr
	}
	out, errOut, code, err := w.runGit(dir, 30*time.Second, "remote", "-v")
	if err != nil && code != 0 {
		return nil, gitRPCError(errOut, err)
	}
	remotes := make([]map[string]string, 0, 2)
	seen := make(map[string]bool)
	for _, line := range strings.Split(out, "\n") {
		fields := strings.Fields(strings.TrimSpace(line))
		if len(fields) >= 3 && fields[2] == "(fetch)" && !seen[fields[0]] {
			seen[fields[0]] = true
			remotes = append(remotes, map[string]string{"name": fields[0], "url": fields[1]})
		}
	}
	return map[string]any{"remotes": remotes}, nil
}

var _ = reColor
