// Package origins is the one WebSocket Origin rule for every shell-like
// stream on the server: upstream's terminal and FounderOS's compute exec
// stream (W01-SEC-07b). It has no dependencies, so upstream packages can use
// it without importing FounderOS.
//
// The rule:
//   - always: the request's own host (same origin), and the exact entries
//     of ALLOWED_ORIGINS;
//   - development only: http(s)://localhost and http(s)://127.0.0.1 on the
//     exact web and desktop ports (FOS_WEB_PORT, FOS_DESKTOP_PORT), and the
//     Electron app's app://localhost.
//
// Production never accepts a loopback origin or app://localhost unless it is
// written into ALLOWED_ORIGINS. The production session cookie was
// SameSite=None until W01-SEC-15a; it is Lax now, but a page on another port
// of the same host is same-site and still sends Lax cookies, so a page on the
// user's own 127.0.0.1:5300 could otherwise open the stream.
package origins

import (
	"net/url"
	"strconv"
	"strings"
)

// Default development ports: the web app (Vite preview) and BusinessOS's
// desktop build.
const (
	DefaultWebPort     = 5300
	DefaultDesktopPort = 5273
)

// Policy decides which browser origins may open a stream.
type Policy struct {
	Production bool
	Allowed    []string // ALLOWED_ORIGINS, exact origins
	DevPorts   []int    // loopback ports allowed outside production
}

// FromEnv reads ENVIRONMENT, ALLOWED_ORIGINS, FOS_WEB_PORT and
// FOS_DESKTOP_PORT through getenv.
func FromEnv(getenv func(string) string) Policy {
	p := Policy{Production: strings.TrimSpace(getenv("ENVIRONMENT")) == "production"}
	p.Allowed = SplitList(getenv("ALLOWED_ORIGINS"))
	p.DevPorts = []int{port(getenv("FOS_WEB_PORT"), DefaultWebPort), port(getenv("FOS_DESKTOP_PORT"), DefaultDesktopPort)}
	return p
}

// SplitList parses a comma-separated origin list.
func SplitList(v string) []string {
	var out []string
	for _, a := range strings.Split(v, ",") {
		if a = strings.TrimRight(strings.TrimSpace(a), "/"); a != "" {
			out = append(out, a)
		}
	}
	return out
}

func port(v string, def int) int {
	if n, err := strconv.Atoi(strings.TrimSpace(v)); err == nil && n > 0 && n < 65536 {
		return n
	}
	return def
}

// Allow reports whether a browser on origin may open a stream to a server
// reached as requestHost (the request's Host header). An empty origin is
// refused here; a caller that accepts non-browser clients checks that first.
func (p Policy) Allow(origin, requestHost string) bool {
	origin = strings.TrimRight(strings.TrimSpace(origin), "/")
	if origin == "" {
		return false
	}
	u, err := url.Parse(origin)
	if err != nil || u.Host == "" {
		return false
	}
	for _, a := range p.Allowed {
		if strings.EqualFold(a, origin) {
			return true
		}
	}
	if (u.Scheme == "http" || u.Scheme == "https") && requestHost != "" && strings.EqualFold(u.Host, requestHost) {
		return true
	}
	if p.Production {
		return false
	}
	if u.Scheme == "app" && u.Host == "localhost" {
		return true
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return false
	}
	if h := u.Hostname(); h != "localhost" && h != "127.0.0.1" {
		return false
	}
	n, err := strconv.Atoi(u.Port())
	if err != nil {
		return false
	}
	for _, d := range p.DevPorts {
		if n == d {
			return true
		}
	}
	return false
}
