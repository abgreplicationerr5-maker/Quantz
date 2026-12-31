// Package ignore implements gitignore-style path matching for search and indexing.
package ignore

import (
	"bufio"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
)

// DefaultPatterns are always ignored in addition to repository ignore files.
var DefaultPatterns = []string{
	".git/", "node_modules/", "dist/", "build/", "out/", "target/", "coverage/", ".next/", ".nuxt/", ".turbo/",
	".cache/", ".vercel/", ".idea/", ".vscode/", "__pycache__/", ".venv/", "venv/", "vendor/", "bin/", "obj/",
	".quantz/", "*.min.js", "*.map", "*.lock", "package-lock.json", "pnpm-lock.yaml", "yarn.lock", "*.log",
}

// HeavyDirs are skipped when recursively walking a workspace.
var HeavyDirs = map[string]bool{
	".git": true, "node_modules": true, ".venv": true, "venv": true, "target": true, "dist": true, "build": true,
	".next": true, "__pycache__": true, ".cache": true, ".turbo": true, "vendor": true, "coverage": true,
}

type rule struct {
	re      *regexp.Regexp
	negated bool
}

// Matcher evaluates a set of ignore patterns.
type Matcher struct {
	rules []rule
}

// New builds a matcher from gitignore-style patterns.
func New(patterns []string) *Matcher {
	m := &Matcher{}
	for _, raw := range patterns {
		line := strings.TrimSpace(raw)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		negated := false
		if strings.HasPrefix(line, "!") {
			negated = true
			line = line[1:]
		}
		dirOnly := strings.HasSuffix(line, "/")
		line = strings.TrimSuffix(line, "/")
		anchored := strings.HasPrefix(line, "/")
		line = strings.TrimPrefix(line, "/")
		if line == "" {
			continue
		}
		hasSlash := strings.Contains(line, "/")
		body := globToRegexp(line)
		var expr string
		if anchored || hasSlash {
			expr = "^" + body + "(?:/.*)?$"
		} else {
			expr = "(?:^|/)" + body + "(?:/.*)?$"
		}
		_ = dirOnly
		re, err := regexp.Compile(expr)
		if err != nil {
			continue
		}
		m.rules = append(m.rules, rule{re: re, negated: negated})
	}
	return m
}

// Ignored reports whether relPath (slash-separated, relative to the root) is ignored.
func (m *Matcher) Ignored(relPath string, isDir bool) bool {
	p := strings.TrimPrefix(filepath.ToSlash(relPath), "./")
	if p == "" || p == "." {
		return false
	}
	ignored := false
	for _, r := range m.rules {
		if r.re.MatchString(p) {
			ignored = !r.negated
		}
	}
	if !ignored {
		parts := strings.Split(p, "/")
		for i := 1; i < len(parts); i++ {
			prefix := strings.Join(parts[:i], "/")
			dirIgnored := false
			for _, r := range m.rules {
				if r.re.MatchString(prefix) {
					dirIgnored = !r.negated
				}
			}
			if dirIgnored {
				ignored = true
				break
			}
		}
	}
	return ignored
}

// Load reads .gitignore and .quantzignore from root and combines them with defaults.
func Load(root string) *Matcher {
	patterns := make([]string, 0, len(DefaultPatterns)+32)
	patterns = append(patterns, DefaultPatterns...)
	for _, name := range []string{".gitignore", ".quantzignore"} {
		patterns = append(patterns, readLines(filepath.Join(root, name))...)
	}
	return New(patterns)
}

func readLines(file string) []string {
	f, err := os.Open(file)
	if err != nil {
		return nil
	}
	defer f.Close()
	var out []string
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	for sc.Scan() {
		out = append(out, sc.Text())
	}
	return out
}

// globToRegexp translates a glob supporting **, *, ? and character classes.
func globToRegexp(glob string) string {
	var b strings.Builder
	i := 0
	for i < len(glob) {
		ch := glob[i]
		switch ch {
		case '*':
			if i+1 < len(glob) && glob[i+1] == '*' {
				if i+2 < len(glob) && glob[i+2] == '/' {
					b.WriteString("(?:.*/)?")
					i += 3
					continue
				}
				b.WriteString(".*")
				i += 2
				continue
			}
			b.WriteString("[^/]*")
			i++
		case '?':
			b.WriteString("[^/]")
			i++
		case '[':
			end := strings.IndexByte(glob[i+1:], ']')
			if end != -1 {
				b.WriteString(glob[i : i+end+2])
				i += end + 2
				continue
			}
			b.WriteString(`\[`)
			i++
		default:
			b.WriteString(regexp.QuoteMeta(string(ch)))
			i++
		}
	}
	return b.String()
}

// MatchSimple matches a slash path against a simple glob (used for include/exclude filters).
func MatchSimple(pattern, relPath string) bool {
	pattern = strings.TrimSpace(pattern)
	if pattern == "" {
		return true
	}
	ok, err := path.Match(pattern, path.Base(relPath))
	if err == nil && ok {
		return true
	}
	ok, err = path.Match(pattern, relPath)
	return err == nil && ok
}
