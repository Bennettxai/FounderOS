//go:build egressaudit

package platform

// The SEC-10 suite's dial audit (W12 §3.3): built only with -tags
// egressaudit. Every non-loopback dial, through the guarded dialer or
// http.DefaultTransport (which upstream code uses), is appended to the file
// $FOS_EGRESS_AUDIT as one JSON line. The suite fails if a demo run leaves
// any line; its control run, on a real workspace, must leave at least one.

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"os"
	"sync"
	"syscall"
	"time"
)

var auditMu sync.Mutex

func auditDial(network, address string) {
	path := os.Getenv("FOS_EGRESS_AUDIT")
	if path == "" {
		return
	}
	host, _, err := net.SplitHostPort(address)
	if err != nil {
		host = address
	}
	if ip := net.ParseIP(host); ip != nil && ip.IsLoopback() {
		return
	}
	b, _ := json.Marshal(map[string]string{"at": time.Now().UTC().Format(time.RFC3339Nano), "network": network, "address": address})
	auditMu.Lock()
	defer auditMu.Unlock()
	f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return
	}
	defer f.Close()
	_, _ = f.Write(append(b, '\n'))
}

func init() {
	auditScopeHeader = func(ctx context.Context) http.Header {
		h := http.Header{}
		s, ok := ScopeFrom(ctx)
		switch {
		case !ok:
			h.Set("X-Fos-Egress-Scope", "install")
		case ScopeInDemo(ctx):
			h.Set("X-Fos-Egress-Scope", "demo "+s.WorkspaceID.String())
		default:
			h.Set("X-Fos-Egress-Scope", "real "+s.WorkspaceID.String())
		}
		return h
	}
	control := func(network, address string, _ syscall.RawConn) error {
		auditDial(network, address)
		return nil
	}
	guardedDialer.Control = control
	d := &net.Dialer{Timeout: 30 * time.Second, KeepAlive: 30 * time.Second, Control: control}
	if t, ok := http.DefaultTransport.(*http.Transport); ok {
		t.DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
			return d.DialContext(ctx, network, addr)
		}
	}
}
