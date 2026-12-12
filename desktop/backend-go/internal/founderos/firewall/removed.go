package firewall

import "strings"

// Removed are the dangerous upstream surfaces from research 06 that stay 404
// whatever the allow-list says (W01-SEC-01b). Each is a path prefix on the
// matched pattern. A later remount (W13) deletes its line here in the same
// commit as its upstream tenancy case (SEC-04), and TestRemovedUpstreamPathsAre404
// changes with it.
var Removed = map[string]string{
	"/api/v1/sync/":           "F-02: pull returns every user's rows of six tables; push updates or deletes any row by id",
	"/api/v1/filesystem/":     "F-03: the server user's home directory for any account (CR3: never remounted in 2.1)",
	"/api/v1/terminal/":       "F-04: a host shell for any account (CR3: never remounted in 2.1; the local owner's terminal is Electron's PTY)",
	"/api/v1/mobile/":         "F-07: mobile chat reads and writes any conversation by id (MOB-01 fixes the handler in P9)",
	"/api/v1/crm/":            "F-08: CRM relation tables with no workspace check (SEC-04c if W13 remounts CRM)",
	"/api/v1/optimal/":        "F-05: OptimalEngine proxy with no auth outside production; attaches a workspace's stored key",
	"/api/v1/optimal-engine/": "F-05: the same proxy under its other name",
	"/api/v1/osa/deployment/": "F-11: npm/pip of generated apps on the host with every server secret",
	"/api/v1/computer":        "F-25: billable MIOSA computers outside the spend gate; delete by id",
	"/uploads/":               "static files from ./uploads with no auth",
	"/health/detailed":        "detailed health: internal component state, unauthenticated",
}

// IsRemoved reports whether a route pattern is under a removed prefix (or is
// one). Legacy /api/... forms are already 404 because only /api/v1 is
// allowed; their /api/v1 twin is what is listed.
func IsRemoved(pattern string) bool {
	for p := range Removed {
		base := strings.TrimSuffix(p, "/")
		if pattern == base || strings.HasPrefix(pattern, base+"/") {
			return true
		}
	}
	return false
}
