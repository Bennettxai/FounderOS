package connections

import (
	"regexp"
	"sort"
	"strings"
)

// Redactor replaces every known credential value of a workspace (and the
// install's) before a check's detail is stored or returned (§6). It also
// strips bearer tokens and key-shaped strings a provider echoes back.
type Redactor struct{ values []string }

// minRedactLen keeps short, common strings (a location id "1") from
// shredding a sentence; such values aren't secrets.
const minRedactLen = 6

// NewRedactor builds one over values (empty and short values are ignored).
func NewRedactor(values ...string) *Redactor {
	r := &Redactor{}
	seen := map[string]bool{}
	for _, v := range values {
		v = strings.TrimSpace(v)
		if len(v) < minRedactLen || seen[v] {
			continue
		}
		seen[v] = true
		r.values = append(r.values, v)
	}
	// Longest first, so a value that contains another is replaced whole.
	sort.Slice(r.values, func(i, j int) bool { return len(r.values[i]) > len(r.values[j]) })
	return r
}

var (
	bearerRe = regexp.MustCompile(`(?i)(bearer|basic|token|x-api-key|api[_-]?key|authorization)(["':=\s]+)[A-Za-z0-9._~+/=-]{8,}`)
	keyRe    = regexp.MustCompile(`\b(sk|rk|pk|whsec|xox[abpr]|ghp|gho|fosm|oe|ntn|lin_api|pat)[-_][A-Za-z0-9_-]{8,}\b`)
)

// Redact returns s with every credential replaced by "[redacted]", capped
// at 500 characters.
func (r *Redactor) Redact(s string) string {
	if r != nil {
		for _, v := range r.values {
			s = strings.ReplaceAll(s, v, "[redacted]")
		}
	}
	s = bearerRe.ReplaceAllString(s, "$1$2[redacted]")
	s = keyRe.ReplaceAllString(s, "[redacted]")
	s = strings.TrimSpace(s)
	if len(s) > 500 {
		s = s[:497] + "..."
	}
	return s
}
