package security

import (
	"crypto/subtle"
	"net"
	"net/http"
)

// operatorExemptRoutes are the two routes Electron main calls for itself
// that a cold page load must not starve: the operator check (main asks it
// before every local IPC, W01-SEC-07a) and This Mac's registration for
// Terminals (Q-T-8, M06's POST /compute/machines). The page's own requests
// on a cold load from loopback spend the per-IP burst (middleware/
// rate_limiter.go); without this, main reads the 429 as "not the operator"
// and Terminals refuses.
var operatorExemptRoutes = map[string]bool{
	http.MethodGet + " /api/v1/fos/local/operator":    true,
	http.MethodPost + " /api/v1/fos/compute/machines": true,
}

// RateLimitExempt reports whether this request skips the global per-IP
// count. All of these must hold, or it is counted like any other:
//   - operator mode can exist on this server (loopback bind, not
//     production, a secret of at least 32 characters);
//   - the method and path are one of operatorExemptRoutes, exactly;
//   - both the client IP (gin's ClientIP, after trusted proxies) and the
//     socket's peer are loopback;
//   - X-FOS-Operator equals FOS_OPERATOR_SECRET, compared in constant time.
//
// It exempts nothing else: the route still needs a session and the install
// operator (Allows), the per-user limit still applies, and every other
// limiter (auth, credentials, the route classes) still counts it. Only main
// holds the secret (installOperatorHeader drops a page's own copy), so a
// page or another local process can't use this to skip the limit.
func (o Operator) RateLimitExempt(r *http.Request, clientIP string) bool {
	if r == nil || !o.Available() {
		return false
	}
	if !operatorExemptRoutes[r.Method+" "+r.URL.Path] {
		return false
	}
	if !loopbackIP(clientIP) {
		return false
	}
	peer, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil || !loopbackIP(peer) {
		return false
	}
	got := r.Header.Get(OperatorHeader)
	if got == "" {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(got), []byte(o.Secret)) == 1
}

// RateLimitExempt is the installed operator mode's RateLimitExempt; false
// before FounderOS boots (the zero Operator is never available).
func RateLimitExempt(r *http.Request, clientIP string) bool {
	return CurrentOperator().RateLimitExempt(r, clientIP)
}

func loopbackIP(s string) bool {
	ip := net.ParseIP(s)
	return ip != nil && ip.IsLoopback()
}
