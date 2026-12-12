package platform

import (
	"bytes"
	"io"
	"net/http"
	"regexp"
	"strings"
)

// Redacted replaces a credential in provider text (SPEC §6.8).
const Redacted = "[redacted]"

// minSecret is the shortest value treated as a credential; shorter ones
// ("Bearer", a region code) would redact ordinary words.
const minSecret = 8

// RedactSecrets returns s with every secret of 8 or more bytes replaced by
// [redacted].
func RedactSecrets(s string, secrets ...string) string {
	for _, sec := range secrets {
		if len(sec) >= minSecret {
			s = strings.ReplaceAll(s, sec, Redacted)
		}
	}
	return s
}

// RedactingClient returns a copy of hc (a plain client when nil) whose
// transport strips the request's own credentials out of every non-2xx
// response: the body and the header values. Provider errors are quoted into
// API responses, logs and stored status rows, and some providers echo the
// key they were sent; this keeps the key out of all three (SPEC §6.8, X30).
// The credentials come from the request itself, so a client that changes
// keys per call (oe.Client.WithKey) is covered too. 2xx responses, including
// streams, pass through untouched.
func RedactingClient(hc *http.Client) *http.Client {
	if hc == nil {
		hc = &http.Client{}
	}
	if _, ok := hc.Transport.(*redactTransport); ok {
		return hc
	}
	cp := *hc
	base := hc.Transport
	if base == nil {
		base = http.DefaultTransport
	}
	cp.Transport = &redactTransport{base: base}
	return &cp
}

type redactTransport struct{ base http.RoundTripper }

// credentialHeaders are request headers that carry a key.
var credentialHeaders = []string{"Authorization", "X-Api-Key", "Api-Key", "X-Internal-Key", "X-Auth-Token", "Proxy-Authorization"}

func requestSecrets(r *http.Request) []string {
	var out []string
	for _, h := range credentialHeaders {
		for _, v := range r.Header.Values(h) {
			v = strings.TrimSpace(v)
			if i := strings.IndexByte(v, ' '); i > 0 && (strings.EqualFold(v[:i], "bearer") || strings.EqualFold(v[:i], "basic") || strings.EqualFold(v[:i], "token")) {
				v = strings.TrimSpace(v[i+1:])
			}
			if v != "" {
				out = append(out, v)
			}
		}
	}
	return out
}

func (t *redactTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	resp, err := t.base.RoundTrip(r)
	if err != nil || resp == nil || (resp.StatusCode >= 200 && resp.StatusCode < 300) {
		return resp, err
	}
	secrets := requestSecrets(r)
	if len(secrets) == 0 {
		return resp, nil
	}
	body, rerr := io.ReadAll(io.LimitReader(resp.Body, 32<<20))
	_ = resp.Body.Close()
	for _, s := range secrets {
		if len(s) >= minSecret {
			body = bytes.ReplaceAll(body, []byte(s), []byte(Redacted))
		}
	}
	resp.Body = io.NopCloser(bytes.NewReader(body))
	resp.ContentLength = int64(len(body))
	resp.Header.Del("Content-Length")
	for k, vs := range resp.Header {
		for i, v := range vs {
			vs[i] = RedactSecrets(v, secrets...)
		}
		resp.Header[k] = vs
	}
	return resp, rerr
}

// mediaPathRe matches a media link's capability in a request path, on either
// prefix (the /api form is 404, but its path still reaches the logs).
var mediaPathRe = regexp.MustCompile(`(/api(?:/v1)?/fos/media/)[^/?#\s"]+`)

// RedactLogPath replaces a media link's token in p with REDACTED, for logs
// (W01-SEC-11c, research 06 F-27): the token is a bearer capability, so a log
// line that keeps it hands out the file for the link's lifetime.
func RedactLogPath(p string) string {
	return mediaPathRe.ReplaceAllString(p, "${1}REDACTED")
}
