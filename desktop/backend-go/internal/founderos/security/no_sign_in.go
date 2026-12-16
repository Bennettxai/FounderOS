package security

// No sign-in on a local install. Unless FOS_SIGN_IN=1, a request from this
// machine is the install's owner: POST /api/v1/auth/local signs it in with no
// password, and two-step and fresh sign-in don't apply to it. Any process on
// the machine can do the same, which is the trade (THREAT-MODEL.md). Anything
// else, another machine or a proxy, gets sign-in as before, so a hosted
// install is never left open. FOS_SIGN_IN=1 (tests, hosted installs) turns
// the mode off.

import (
	"net"
	"net/http"
	"os"
	"strings"
)

// SignInOn is FOS_SIGN_IN=1: accounts and sign-in as before, everywhere.
func SignInOn() bool { return strings.TrimSpace(os.Getenv("FOS_SIGN_IN")) == "1" }

// LocalNoSignIn reports whether r may skip sign-in. All of:
//   - FOS_SIGN_IN isn't 1;
//   - r's socket peer (RemoteAddr, not a forwarded address) is loopback;
//   - r carries no proxy headers: a proxy on this machine (Caddy, Tailscale
//     Serve) forwards other machines' requests from 127.0.0.1;
//   - its Host is 127.0.0.1, localhost or [::1], any port, so a DNS
//     rebinding page (its own name, resolved to 127.0.0.1) is refused;
//   - its Origin, when it has one, is in ALLOWED_ORIGINS or is r's own
//     origin (the packaged app's page is served by this server).
func LocalNoSignIn(r *http.Request) bool {
	if SignInOn() || !loopbackPeer(r.RemoteAddr) {
		return false
	}
	for _, h := range []string{"X-Forwarded-For", "X-Forwarded-Host", "X-Real-Ip", "Forwarded"} {
		if r.Header.Get(h) != "" {
			return false
		}
	}
	host := r.Host
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	switch strings.ToLower(strings.Trim(host, "[]")) {
	case "127.0.0.1", "localhost", "::1":
	default:
		return false
	}
	origin := r.Header.Get("Origin")
	if origin == "" || origin == "http://"+r.Host {
		return true
	}
	for _, o := range strings.Split(os.Getenv("ALLOWED_ORIGINS"), ",") {
		if o = strings.TrimSpace(o); o != "" && o == origin {
			return true
		}
	}
	return false
}

func loopbackPeer(addr string) bool {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		host = addr
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}
