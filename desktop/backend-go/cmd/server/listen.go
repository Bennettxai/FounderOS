package main

import (
	"errors"
	"fmt"
	"log/slog"
	"net"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/config"
	"github.com/rhl/businessos-backend/internal/founderos/security"
)

// listenAddr is the API's bind address. An empty host means 127.0.0.1, so a
// developer machine is never reachable from its network by default; a
// container or hosted server opts in with SERVER_HOST=0.0.0.0.
func listenAddr(host, port string) string {
	host = strings.TrimSpace(host)
	if host == "" {
		host = "127.0.0.1"
	}
	return net.JoinHostPort(host, port)
}

// errBindRefused is the boot refusal for an exposed bind (W01-SEC-02a).
var errBindRefused = errors.New("refusing a non-loopback bind")

// checkBind refuses to start on a non-loopback SERVER_HOST unless either
//   - this is a hosted server: ENVIRONMENT=production, BASE_URL is https://
//     and FOS_TRUSTED_PROXIES names the TLS proxy in front of it; or
//   - FOS_BIND_ANY_OK=1, for container development, where the compose files
//     publish the port on 127.0.0.1 only (scripts/fos/compose-lint).
//
// It returns a warning line for the second case.
func checkBind(cfg *config.Config) (warning string, err error) {
	if security.IsLoopbackHost(cfg.ServerHost) {
		return "", nil
	}
	hosted := cfg.IsProduction() && strings.HasPrefix(strings.ToLower(strings.TrimSpace(cfg.BaseURL)), "https://") &&
		strings.TrimSpace(cfg.TrustedProxies) != ""
	if hosted {
		return "", nil
	}
	if cfg.BindAnyOK {
		return fmt.Sprintf("SERVER_HOST=%s binds beyond loopback because FOS_BIND_ANY_OK=1 (container development); publish the port on 127.0.0.1 only", cfg.ServerHost), nil
	}
	return "", fmt.Errorf("%w: SERVER_HOST=%s. A hosted server needs ENVIRONMENT=production, an https:// BASE_URL and FOS_TRUSTED_PROXIES; a container in development sets FOS_BIND_ANY_OK=1 and publishes the port on 127.0.0.1. On this machine, leave SERVER_HOST unset (127.0.0.1)",
		errBindRefused, cfg.ServerHost)
}

// trustedProxies parses FOS_TRUSTED_PROXIES: a comma-separated list of IPs
// or CIDRs. Empty trusts none (W01-SEC-02d).
func trustedProxies(v string) []string {
	var out []string
	for _, p := range strings.Split(v, ",") {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}

// applyTrustedProxies makes gin's c.ClientIP() the only client IP: the
// rightmost X-Forwarded-For hop that isn't a trusted proxy, or the TCP peer
// when no proxy is trusted. gin trusts every proxy until this is called.
func applyTrustedProxies(r *gin.Engine, cfg *config.Config) error {
	list := trustedProxies(cfg.TrustedProxies)
	if err := r.SetTrustedProxies(list); err != nil {
		return fmt.Errorf("FOS_TRUSTED_PROXIES: %w", err)
	}
	if len(list) > 0 {
		slog.Info("trusted proxies set", "count", len(list))
	}
	return nil
}
