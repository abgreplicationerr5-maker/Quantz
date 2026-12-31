package worker

import (
	"encoding/json"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/abgreplicationerr5-maker/quantz/apps/worker/internal/ignore"
	"github.com/abgreplicationerr5-maker/quantz/apps/worker/internal/protocol"
)

type grepMatch struct {
	Path   string `json:"path"`
	Line   int    `json:"line"`
	Column int    `json:"column"`
	Text   string `json:"text"`
}

type grepResult struct {
	Matches      []grepMatch `json:"matches"`
	Truncated    bool        `json:"truncated"`
	FilesScanned int         `json:"filesScanned"`
}

func splitList(s string) []string {
	var out []string
	for _, part := range strings.Split(s, ",") {
		part = strings.TrimSpace(part)
		if part != "" {
			out = append(out, part)
		}
	}
	return out
}

func truncateRunes(s string, max int) string {
	if utf8.RuneCountInString(s) <= max {
		return s
	}
	runes := []rune(s)
	return string(runes[:max]) + "…"
}

func (w *Worker) searchGrep(raw json.RawMessage) (any, *protocol.RPCError) {
	params, perr := decodeParams[struct {
		Query         string `json:"query"`
		Regex         bool   `json:"regex"`
		CaseSensitive bool   `json:"caseSensitive"`
		Include       string `json:"include"`
		Exclude       string `json:"exclude"`
		MaxResults    int    `json:"maxResults"`
		Cwd           string `json:"cwd"`
	}](raw)
	if perr != nil {
		return nil, perr
	}
	if params.Query == "" {
		return nil, &protocol.RPCError{Code: "invalid_params", Message: "query is required"}
	}
	base := w.jail.Root()
	if params.Cwd != "" {
		resolved, err := w.jail.Resolve(params.Cwd)
		if err != nil {
			return nil, jailErr(err)
		}
		base = resolved
	}
	pattern := params.Query
	if !params.Regex {
		pattern = regexp.QuoteMeta(params.Query)
	}
	if !params.CaseSensitive {
		pattern = "(?i)" + pattern
	}
	re, err := regexp.Compile(pattern)
	if err != nil {
		return nil, &protocol.RPCError{Code: "invalid_params", Message: "invalid regular expression: " + err.Error()}
	}
	maxResults := params.MaxResults
	if maxResults <= 0 {
		maxResults = 200
	}
	if maxResults > 2000 {
		maxResults = 2000
	}
	includes := splitList(params.Include)
	excludes := splitList(params.Exclude)
	matcher := ignore.Load(w.jail.Root())

	res := grepResult{Matches: make([]grepMatch, 0, 32)}
	walkErr := filepath.WalkDir(base, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			if d != nil && d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		relFromBase, _ := filepath.Rel(base, p)
		relFromBase = filepath.ToSlash(relFromBase)
		rel := w.jail.Rel(p)
		if d.IsDir() {
			if p == base {
				return nil
			}
			if ignore.HeavyDirs[d.Name()] && d.Name() != "bin" || d.Name() == ".git" {
				return filepath.SkipDir
			}
			if matcher.Ignored(rel, true) {
				return filepath.SkipDir
			}
			return nil
		}
		if matcher.Ignored(rel, false) {
			return nil
		}
		target := relFromBase
		if len(includes) > 0 {
			ok := false
			for _, inc := range includes {
				if ignore.MatchSimple(inc, target) {
					ok = true
					break
				}
			}
			if !ok {
				return nil
			}
		}
		for _, exc := range excludes {
			if ignore.MatchSimple(exc, target) {
				return nil
			}
		}
		info, err := d.Info()
		if err != nil || info.Size() == 0 || info.Size() > 2*1024*1024 {
			return nil
		}
		data, err := os.ReadFile(p)
		if err != nil {
			return nil
		}
		if looksBinary(data) {
			return nil
		}
		res.FilesScanned++
		lines := strings.Split(string(data), "\n")
		for i, line := range lines {
			line = strings.TrimSuffix(line, "\r")
			loc := re.FindStringIndex(line)
			if loc == nil {
				continue
			}
			if len(res.Matches) >= maxResults {
				res.Truncated = true
				return filepath.SkipAll
			}
			res.Matches = append(res.Matches, grepMatch{
				Path:   rel,
				Line:   i + 1,
				Column: loc[0] + 1,
				Text:   truncateRunes(strings.TrimSpace(line), 500),
			})
		}
		return nil
	})
	if walkErr != nil {
		return nil, &protocol.RPCError{Code: "fs_error", Message: walkErr.Error()}
	}
	return res, nil
}
