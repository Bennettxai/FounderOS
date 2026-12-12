package webserve

import (
	"crypto/sha256"
	"encoding/base64"
	"net/url"
	"regexp"
	"strings"
)

// The Content Security Policy for the Go-served web build (W01-SEC-05c under
// D9). It is web/csp.ts's contentSecurityPolicy in Go, directive for
// directive, so the page has the same policy whichever of the three servers
// (app://, Vite, Go) sends it. testdata/csp-golden.txt pins both: this
// package's TestCSPMatchesWebPolicy and web's tests/unit/csp-parity.test.ts
// build the same input and must both produce the golden line.
//
// Under D9 the page, the API, its SSE and its WebSockets share one origin, so
// no API origin is named: 'self' covers it (CSP3 matches same-origin ws: and
// wss: under 'self').

var inlineScript = regexp.MustCompile(`(?is)<script\b([^>]*)>(.*?)</script\s*>`)
var srcAttr = regexp.MustCompile(`(?i)\bsrc\s*=`)

// InlineScriptHashes is `'sha256-…'` for every inline script in html, in
// document order (web/csp.ts inlineScriptHashes).
func InlineScriptHashes(html string) []string {
	var out []string
	seen := map[string]bool{}
	for _, m := range inlineScript.FindAllStringSubmatch(html, -1) {
		if srcAttr.MatchString(m[1]) {
			continue
		}
		sum := sha256.Sum256([]byte(m[2]))
		source := "'sha256-" + base64.StdEncoding.EncodeToString(sum[:]) + "'"
		if !seen[source] {
			seen[source] = true
			out = append(out, source)
		}
	}
	return out
}

// httpOrigin is the origin of an http(s) URL, or "".
func httpOrigin(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Host == "" {
		return ""
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return ""
	}
	host := strings.ToLower(u.Hostname())
	if strings.Contains(host, ":") {
		host = "[" + host + "]"
	}
	// Like the WHATWG URL origin: the scheme's default port is dropped.
	if p := u.Port(); p != "" && !(scheme == "http" && p == "80") && !(scheme == "https" && p == "443") {
		host += ":" + p
	}
	return scheme + "://" + host
}

// ParseFrameSrc reads FOS_CSP_FRAME_SRC: http(s) origins separated by spaces
// or commas; anything else is dropped (web/csp.ts parseFrameSrc).
func ParseFrameSrc(raw string) []string {
	var out []string
	for _, s := range regexp.MustCompile(`[\s,]+`).Split(raw, -1) {
		if o := httpOrigin(s); o != "" {
			out = append(out, o)
		}
	}
	return out
}

// CSPInput mirrors web/csp.ts CspInput.
type CSPInput struct {
	API          string // an API origin other than the page's own; "" under D9
	ScriptHashes []string
	FrameSrc     []string
	ConnectExtra []string
}

func socketOrigin(origin string) string {
	if strings.HasPrefix(origin, "https://") {
		return "wss://" + strings.TrimPrefix(origin, "https://")
	}
	return "ws://" + strings.TrimPrefix(origin, "http://")
}

// ContentSecurityPolicy builds the policy line (web/csp.ts
// contentSecurityPolicy).
func ContentSecurityPolicy(in CSPInput) string {
	var apiSources, apiSockets []string
	if o := httpOrigin(in.API); o != "" {
		apiSources = []string{o}
		apiSockets = []string{socketOrigin(o)}
	}
	cat := func(parts ...[]string) []string {
		var out []string
		for _, p := range parts {
			out = append(out, p...)
		}
		return out
	}
	frames := cat(apiSources, in.FrameSrc)
	directives := []struct {
		name    string
		sources []string
	}{
		{"default-src", []string{"'self'"}},
		{"script-src", cat([]string{"'self'"}, in.ScriptHashes)},
		{"style-src", []string{"'self'", "'unsafe-inline'"}},
		{"img-src", cat([]string{"'self'", "data:", "blob:"}, apiSources)},
		{"media-src", cat([]string{"'self'", "blob:"}, apiSources)},
		{"font-src", []string{"'self'", "data:"}},
		{"connect-src", cat([]string{"'self'"}, apiSources, apiSockets, in.ConnectExtra)},
		{"frame-src", cat([]string{"'self'"}, frames)},
		{"worker-src", []string{"'self'", "blob:"}},
		{"object-src", []string{"'none'"}},
		{"base-uri", []string{"'none'"}},
		{"form-action", []string{"'self'"}},
		{"frame-ancestors", []string{"'none'"}},
	}
	parts := make([]string, 0, len(directives))
	for _, d := range directives {
		seen := map[string]bool{}
		var uniq []string
		for _, s := range d.sources {
			if !seen[s] {
				seen[s] = true
				uniq = append(uniq, s)
			}
		}
		parts = append(parts, d.name+" "+strings.Join(uniq, " "))
	}
	return strings.Join(parts, "; ")
}
