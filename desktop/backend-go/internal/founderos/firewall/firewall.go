// Package firewall is the route firewall (W01-SEC-01a and 01b, research 06
// SEC-01). The same Go process serves about 1,200 upstream BusinessOS route
// registrations, mounted on both /api and /api/v1, on tables with no RLS.
// FounderOS's web app uses about 25 of them. gin can't unregister a route,
// and rewriting every register*Routes function is a diff every upstream
// merge would fight, so one middleware at the top of the chain keys on gin's
// matched pattern: a matched route that isn't on the allow-list gets the same
// 404 as an unknown path, before CORS, auth or the handler run.
//
// The allow-list is:
//   - every FounderOS prefix: /api/v1/fos/**, /api/v1/fos-worker/**,
//     /api/v1/fos-hooks/**, /api/v1/fos-fake/** (the last is registered only
//     when the fake is on);
//   - every non-fos path in the bundled contract, docs/founderos/openapi.yaml
//     (allow_gen.go, written by scripts/fos/firewall-gen.mjs);
//   - extras.go, each entry with its reason.
//
// Only /api/v1/... forms are allowed, so every legacy /api/... duplicate is
// 404. Removed (removed.go) wins over everything: those paths stay 404
// whatever the allow-list says. An unmatched request (empty FullPath) falls
// through to gin's NoRoute, where CORS still answers preflights.
package firewall

import (
	"net/http"
	"sort"
	"strings"

	"github.com/gin-gonic/gin"
)

// FounderOS's own prefixes. A route under one is FounderOS's, guarded by its
// default-deny registry and the tenancy suite.
var Prefixes = []string{"/api/v1/fos/", "/api/v1/fos-worker/", "/api/v1/fos-hooks/", "/api/v1/fos-fake/"}

// Normalize turns a gin pattern (/a/:id/*rest) or an OpenAPI path
// (/a/{id}) into one comparable form: each parameter segment becomes {} and
// a catch-all becomes {*}. Parameter names differ between the two, so they
// are dropped.
func Normalize(path string) string {
	segs := strings.Split(path, "/")
	for i, s := range segs {
		switch {
		case strings.HasPrefix(s, ":"), strings.HasPrefix(s, "{") && strings.HasSuffix(s, "}") && !strings.HasPrefix(s, "{*"):
			segs[i] = "{}"
		case strings.HasPrefix(s, "*"), strings.HasPrefix(s, "{*"):
			segs[i] = "{*}"
		}
	}
	return strings.Join(segs, "/")
}

// Key is the allow-list key for one method and route pattern.
func Key(method, pattern string) string { return strings.ToUpper(method) + " " + Normalize(pattern) }

// IsFounderOS reports whether a route pattern is under a FounderOS prefix.
func IsFounderOS(pattern string) bool {
	for _, p := range Prefixes {
		if strings.HasPrefix(pattern, p) {
			return true
		}
	}
	return false
}

// List is one allow-list: Key(method, pattern) to why it is allowed.
type List map[string]string

// Default is the allow-list the server runs with: the contract's upstream
// paths and the extras.
func Default() List {
	l := List{}
	for _, k := range contractRoutes {
		l[k] = "docs/founderos/openapi.yaml (the web app's contract)"
	}
	for k, why := range Extras {
		l[k] = why
	}
	return l
}

// Allows reports whether a matched route may run.
func (l List) Allows(method, pattern string) bool {
	if IsRemoved(pattern) {
		return false
	}
	if IsFounderOS(pattern) {
		return true
	}
	_, ok := l[Key(method, pattern)]
	return ok
}

// Keys lists the allow-list in order (tests).
func (l List) Keys() []string {
	out := make([]string, 0, len(l))
	for k := range l {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// notFoundBody is gin's own NoRoute body, so a blocked route and an unknown
// path can't be told apart.
var notFoundBody = []byte("404 page not found")

// Middleware is the firewall. Install it first, right after gin.Default(),
// so nothing else in the chain runs for a blocked route.
func Middleware(l List) gin.HandlerFunc {
	return func(c *gin.Context) {
		pattern := c.FullPath()
		if pattern == "" {
			c.Next() // unmatched: gin's NoRoute answers 404 (CORS still handles preflights)
			return
		}
		if l.Allows(c.Request.Method, pattern) {
			// W12 §3.4: an upstream route naming a demo workspace runs only
			// under its demo policy (allow, shim or refuse).
			if !IsFounderOS(pattern) && gateDemo(c, Key(c.Request.Method, pattern)) {
				c.Abort()
				return
			}
			c.Next()
			return
		}
		c.Header("Content-Type", "text/plain")
		c.AbortWithStatus(http.StatusNotFound)
		_, _ = c.Writer.Write(notFoundBody)
	}
}
