package security

import (
	"context"
	"crypto/subtle"
	"net"
	"strings"
	"sync/atomic"

	"github.com/jackc/pgx/v5/pgxpool"
)

// OperatorHeader carries FOS_OPERATOR_SECRET. Electron main adds it to
// requests for the host-shell paths (session.webRequest), so the renderer
// never holds the secret (W01-SEC-07a, §6.3).
const OperatorHeader = "X-FOS-Operator"

// Operator is local operator mode: the only way a host shell or the host's
// files are reachable (master D8). It holds when all four are true:
//   - the server binds loopback only (SERVER_HOST);
//   - ENVIRONMENT isn't production (hosted installs never have it);
//   - the caller is the install operator (fos_is_operator, migration 220),
//     not just any owner: another account signed in on the same Mac stays out;
//   - the request carries X-FOS-Operator equal to FOS_OPERATOR_SECRET,
//     compared in constant time. The secret is generated per launch.
//
// The source address is never trusted on its own: Tailscale Serve's requests
// also arrive from 127.0.0.1 (CR4).
type Operator struct {
	Secret       string        // FOS_OPERATOR_SECRET
	Production   bool          // ENVIRONMENT=production
	LoopbackBind bool          // SERVER_HOST is a loopback address
	DB           *pgxpool.Pool // the FounderOS pool (fos_app may execute fos_is_operator)
}

// Available reports whether operator mode can exist on this server at all.
// When it can't, the host-shell routes aren't registered.
func (o Operator) Available() bool {
	return !o.Production && o.LoopbackBind && len(o.Secret) >= 32
}

// Allows reports whether this request is in operator mode.
func (o Operator) Allows(ctx context.Context, userID, headerSecret string) bool {
	if !o.Available() || userID == "" || o.DB == nil {
		return false
	}
	if subtle.ConstantTimeCompare([]byte(headerSecret), []byte(o.Secret)) != 1 {
		return false
	}
	var ok bool
	if err := o.DB.QueryRow(ctx, `SELECT fos_is_operator($1)`, userID).Scan(&ok); err != nil {
		return false
	}
	return ok
}

var operator atomic.Pointer[Operator]

// InstallOperator makes o the operator mode the host-shell routes consult.
func InstallOperator(o Operator) { operator.Store(&o) }

// CurrentOperator is the installed operator mode; the zero value (never
// available) before FounderOS boots.
func CurrentOperator() Operator {
	if o := operator.Load(); o != nil {
		return *o
	}
	return Operator{}
}

// IsLoopbackHost reports whether a bind host is loopback only. Empty means
// the default, 127.0.0.1.
func IsLoopbackHost(host string) bool {
	host = strings.Trim(strings.TrimSpace(host), "[]")
	if host == "" || strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// MachineOnly reports whether only this machine can reach the server, the
// condition local operator mode, the Usage reader and Canopy need in place
// of a loopback bind. It holds for a loopback SERVER_HOST, and for a
// non-production container with FOS_BIND_ANY_OK=1: that flag states the
// compose file publishes the port on the host's 127.0.0.1 only
// (scripts/fos/compose-lint), as deploy/local does. It never holds in
// production, and operator mode still needs the per-launch secret and the
// install operator on every request.
func MachineOnly(serverHost string, bindAnyOK, production bool) bool {
	if production {
		return false
	}
	return IsLoopbackHost(serverHost) || bindAnyOK
}

// MachineOnlyFromEnv is MachineOnly over SERVER_HOST, FOS_BIND_ANY_OK and
// ENVIRONMENT.
func MachineOnlyFromEnv(getenv func(string) string) bool {
	return MachineOnly(
		getenv("SERVER_HOST"),
		strings.TrimSpace(getenv("FOS_BIND_ANY_OK")) == "1",
		strings.EqualFold(strings.TrimSpace(getenv("ENVIRONMENT")), "production"),
	)
}
