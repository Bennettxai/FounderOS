//go:build !fos_hosted

// Package canopy reaches Canopy (Miosa-osa/canopy, vendored in
// services/canopy), the coding-agents workspace, from FounderOS (W13 §4.4,
// master D7, D8, CR4). Canopy runs as a Phoenix sidecar on loopback with its
// own database and role. Nothing reaches it except through this package:
//
//   - GET /api/v1/fos/canopy/status, POST and DELETE /api/v1/fos/canopy/instance;
//   - /canopy/** on the API's listener: the patched SPA, and a proxy for its
//     API and socket that runs FounderOS's session, local operator, workspace
//     and origin checks first, strips FounderOS's cookies and headers, and adds
//     the shared secret Canopy's RequireSharedSecret plug checks.
//
// Canopy's terminals and agent runtimes run as the host user (R03 §4.5), so
// reaching it is reaching a host shell: every path requires local operator
// mode (Electron on this Mac), not just an owner or admin. The hosted build
// (-tags fos_hosted) has none of this, and a production or non-loopback server
// answers 404 on every /canopy path.
package canopy

import (
	"net"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/rhl/businessos-backend/internal/founderos/security"
	"github.com/rhl/businessos-backend/internal/founderos/spa"
)

// Module owns the Canopy routes; "canopy" is also its switchable launcher.
const Module = "canopy"

// DefaultURL is Canopy's dev-stack address.
const DefaultURL = "http://127.0.0.1:9190"

// Config is Canopy's wiring, from the environment (W13 §9).
type Config struct {
	URL        string // CANOPY_URL
	Secret     string // CANOPY_SHARED_SECRET: never logged, never sent to a browser
	Off        bool   // FOS_CANOPY=off
	SPADir     string // FOS_CANOPY_SPA_DIR: the patched SPA build
	Version    string // the vendored commit (services/canopy/UPSTREAM)
	Production bool   // ENVIRONMENT=production
	Loopback   bool   // SERVER_HOST is loopback
}

var shaPattern = regexp.MustCompile(`\b[0-9a-f]{40}\b`)

// repoPath finds a repo-relative path from the server's working directory
// (desktop/backend-go in the dev stack).
func repoPath(rel string) string {
	for _, base := range []string{".", "..", "../.."} {
		p := filepath.Join(base, rel)
		if _, err := os.Stat(p); err == nil {
			abs, _ := filepath.Abs(p)
			return abs
		}
	}
	return ""
}

// ConfigFromEnv reads Config.
func ConfigFromEnv(getenv func(string) string) Config {
	c := Config{
		URL:        strings.TrimRight(strings.TrimSpace(getenv("CANOPY_URL")), "/"),
		Secret:     strings.TrimSpace(getenv("CANOPY_SHARED_SECRET")),
		Off:        strings.EqualFold(strings.TrimSpace(getenv("FOS_CANOPY")), "off"),
		SPADir:     strings.TrimSpace(getenv("FOS_CANOPY_SPA_DIR")),
		Version:    strings.TrimSpace(getenv("FOS_CANOPY_VERSION")),
		Production: strings.EqualFold(strings.TrimSpace(getenv("ENVIRONMENT")), "production"),
		Loopback:   security.IsLoopbackHost(getenv("SERVER_HOST")),
	}
	if c.URL == "" {
		c.URL = DefaultURL
	}
	if c.SPADir == "" {
		c.SPADir = repoPath("services/canopy/desktop/build")
	}
	if c.Version == "" {
		if p := repoPath("services/canopy/UPSTREAM"); p != "" {
			if b, err := os.ReadFile(p); err == nil {
				c.Version = shaPattern.FindString(string(b))
			}
		}
	}
	return c
}

// Hosted reports whether this server may never reach Canopy: a production
// or non-loopback server (W13-34).
func (c Config) Hosted() bool { return c.Production || !c.Loopback }

// LoopbackURL reports whether u is an http URL on a loopback address: the
// only kind of base_url a local instance may have.
func LoopbackURL(u string) bool {
	p, err := url.Parse(u)
	if err != nil || p.Scheme != "http" || p.User != nil || (p.Path != "" && p.Path != "/") || p.RawQuery != "" {
		return false
	}
	host := p.Hostname()
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// Installed reports whether this install has a Canopy to reach, and if not,
// why, in a plain sentence.
func (c Config) Installed() (bool, string) {
	switch {
	case c.Off:
		return false, "Canopy is switched off on this install (FOS_CANOPY=off)."
	case !LoopbackURL(c.URL):
		return false, "CANOPY_URL must be a loopback address, such as http://127.0.0.1:9190."
	case len(c.Secret) < 32:
		return false, "Canopy isn't set up on this Mac: CANOPY_SHARED_SECRET is missing. Run make fos-canopy-dev."
	case !spa.HasBuild(c.SPADir):
		return false, "Canopy's app isn't built on this Mac. Run make fos-canopy-dev."
	}
	return true, ""
}
