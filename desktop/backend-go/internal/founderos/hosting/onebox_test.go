//go:build onebox

package hosting

// go test -tags onebox ./internal/founderos/hosting -run 'TestOneBoxLoopback|TestOneBoxBackupRestore'
//
// TestOneBoxLoopback (W15-20) runs the probes of W15-02 to W15-14 through the
// proxy of the process-mode one box (onebox_stack_test.go). Subtests run in
// order and share the two accounts the sign-up subtest makes.
// TestOneBoxBackupRestore (W15-17) backs the smoke database up with the
// recipe's backup.sh and restores it with restore.sh.

import (
	"bufio"
	"bytes"
	"crypto/sha256"
	"encoding/base32"
	"encoding/base64"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/security"
)

// A 1x1 PNG (the logo upload sniffs the type).
var onePixelPNG = []byte{
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
	0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
	0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0xf8, 0xcf, 0xc0, 0xf0,
	0x1f, 0x00, 0x05, 0x00, 0x01, 0xff, 0x89, 0x99, 0x3d, 0x1d, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45,
	0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
}

func TestOneBoxLoopback(t *testing.T) {
	b := stack(t)
	owner, second := newUser("owner"), newUser("second")
	var secrets []string // values that must never reach a log
	var markers []string // text typed into forms
	var mediaToken string
	stop := false
	step := func(name string, fn func(t *testing.T)) {
		if stop {
			t.Run(name, func(t *testing.T) { t.Skip("an earlier step failed") })
			return
		}
		if !t.Run(name, fn) && (name == "second_signup_needs_invite" || name == "health_through_proxy") {
			stop = true
		}
	}

	step("preflight", func(t *testing.T) {
		out, err := exec.Command(filepath.Join(b.root, "scripts/fos/onebox-preflight"), "--loopback", b.envFile).CombinedOutput()
		if err != nil {
			t.Fatalf("onebox-preflight --loopback refused the smoke's env file: %v\n%s", err, out)
		}
	})

	step("health_through_proxy", func(t *testing.T) {
		r := b.do(t, nil, http.MethodGet, "/health", nil, nil)
		if r.status != http.StatusOK {
			t.Fatalf("/health through the proxy: %d %.200s", r.status, r.body)
		}
	})

	step("web_index_has_csp", func(t *testing.T) {
		r := b.do(t, nil, http.MethodGet, "/", nil, map[string]string{"Accept": "text/html"})
		if r.status != http.StatusOK || !strings.HasPrefix(r.header.Get("Content-Type"), "text/html") {
			t.Fatalf("GET /: %d %s", r.status, r.header.Get("Content-Type"))
		}
		csp := r.header.Get("Content-Security-Policy")
		m := regexp.MustCompile(`(?s)<script id="fos-appearance-init"[^>]*>(.*?)</script>`).FindSubmatch(r.body)
		if m == nil {
			t.Fatal("the served index.html has no fos-appearance-init script")
		}
		sum := sha256.Sum256(m[1])
		hash := "'sha256-" + base64.StdEncoding.EncodeToString(sum[:]) + "'"
		for _, want := range []string{"default-src 'self'", "script-src 'self' " + hash, "frame-ancestors 'none'", "object-src 'none'", "base-uri 'none'"} {
			if !strings.Contains(csp, want) {
				t.Errorf("the page's CSP lacks %q: %s", want, csp)
			}
		}
		if cc := r.header.Get("Cache-Control"); !strings.Contains(cc, "no-cache") || strings.Contains(cc, "no-store") {
			t.Errorf("index.html Cache-Control %q, want no-cache", cc)
		}
		if coep := r.header.Get("Cross-Origin-Embedder-Policy"); coep == "require-corp" {
			t.Error("index.html carries COEP require-corp, which blocks the MIOSA viewer")
		}
		if !strings.Contains(string(r.body), `name="fos-api" content="same-origin"`) {
			t.Error("the page doesn't say its API is its own origin")
		}
	})

	step("single_hsts_header", func(t *testing.T) {
		for _, p := range []string{"/", "/api/v1/auth/csrf", "/health"} {
			r := b.do(t, nil, http.MethodGet, p, nil, nil)
			v := r.header.Values("Strict-Transport-Security")
			if len(v) != 1 || strings.Count(v[0], "max-age") != 1 {
				t.Errorf("%s: Strict-Transport-Security %q, want exactly one", p, v)
			}
		}
	})

	step("cookies_secure", func(t *testing.T) {
		r := b.signUp(t, owner, "")
		if r.status != http.StatusOK && r.status != http.StatusCreated {
			t.Fatalf("the first sign-up: %d %.300s", r.status, r.body)
		}
		var session int
		for _, c := range r.header.Values("Set-Cookie") {
			name := strings.SplitN(c, "=", 2)[0]
			low := strings.ToLower(c)
			if !strings.Contains(low, "; secure") {
				t.Errorf("cookie %s isn't Secure", name)
			}
			if strings.Contains(strings.ToLower(name), "session") {
				session++
				if !strings.Contains(low, "; httponly") {
					t.Errorf("session cookie %s isn't HttpOnly", name)
				}
				// W01-SEC-15a: Lax under D9 (every client is same-site).
				if !strings.Contains(low, "; samesite=lax") {
					t.Errorf("session cookie %s isn't SameSite=Lax", name)
				}
			}
		}
		if session == 0 {
			t.Fatal("the sign-up set no session cookie")
		}
		csrf := b.do(t, nil, http.MethodGet, "/api/v1/auth/csrf", nil, nil)
		for _, c := range csrf.header.Values("Set-Cookie") {
			if !strings.Contains(strings.ToLower(c), "; secure") {
				t.Errorf("csrf cookie isn't Secure: %s", strings.SplitN(c, "=", 2)[0])
			}
		}
		secrets = append(secrets, owner.password)
		markers = append(markers, owner.name)
		o, _ := url.Parse(b.origin)
		for _, c := range owner.jar.Cookies(o) {
			if len(c.Value) >= 16 {
				secrets = append(secrets, c.Value)
			}
		}
		ws := b.do(t, owner, http.MethodPost, "/api/v1/workspaces", strings.NewReader(fmt.Sprintf(`{"name":"W15 one box","slug":"w15-%s"}`, randHex(3))), nil)
		m := ws.json(t)
		id, _ := m["id"].(string)
		if id == "" {
			if w, ok := m["workspace"].(map[string]any); ok {
				id, _ = w["id"].(string)
			}
		}
		if id == "" {
			t.Fatalf("no workspace (%d): %.300s", ws.status, ws.body)
		}
		owner.workspace = id
		// W01-SEC-06b (D26): an owner sets up two-step sign-in before any
		// workspace route answers them.
		if r := b.do(t, owner, http.MethodGet, "/api/v1/fos/settings/members", nil, map[string]string{"X-Workspace-ID": id}); r.status != http.StatusForbidden || !strings.Contains(string(r.body), `"mfa_required"`) {
			t.Fatalf("an owner without MFA: %d %.300s, want 403 mfa_required", r.status, r.body)
		}
		begin := b.do(t, owner, http.MethodPost, "/api/v1/fos/account/mfa/totp", strings.NewReader(`{}`), nil)
		sec, _ := begin.json(t)["secret"].(string)
		key, err := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(sec)
		if begin.status != http.StatusOK || err != nil {
			t.Fatalf("start MFA: %d %.300s", begin.status, begin.body)
		}
		conf := b.do(t, owner, http.MethodPost, "/api/v1/fos/account/mfa/totp/confirm", strings.NewReader(fmt.Sprintf(`{"code":%q}`, security.TOTP(key, time.Now()))), nil)
		if conf.status != http.StatusOK {
			t.Fatalf("confirm MFA: %d %.300s", conf.status, conf.body)
		}
		secrets = append(secrets, sec)
	})

	step("second_signup_needs_invite", func(t *testing.T) {
		time.Sleep(time.Second) // the auth routes share one strict per-IP limiter
		r := b.signUp(t, second, "")
		if r.status != http.StatusForbidden {
			t.Fatalf("a second sign-up without an invite: %d %.300s, want 403", r.status, r.body)
		}
		note := "W15 NOTE " + randHex(6)
		markers = append(markers, note)
		inv := b.do(t, owner, http.MethodPost, "/api/v1/fos/settings/invites", strings.NewReader(fmt.Sprintf(`{"role":"member","email":%q,"note":%q}`, second.email, note)), nil)
		if inv.status != http.StatusCreated {
			t.Fatalf("create an invite: %d %.300s", inv.status, inv.body)
		}
		link, _ := inv.json(t)["link"].(string)
		token := strings.TrimPrefix(link, "founderos://join/")
		if token == "" || token == link {
			t.Fatalf("invite link %q", link)
		}
		secrets = append(secrets, token)
		time.Sleep(time.Second)
		r = b.signUp(t, second, token)
		if r.status != http.StatusOK && r.status != http.StatusCreated {
			t.Fatalf("a second sign-up with the invite: %d %.300s", r.status, r.body)
		}
		secrets = append(secrets, second.password)
		markers = append(markers, second.name)
	})

	step("spoofed_xff_ignored", func(t *testing.T) {
		time.Sleep(time.Second)
		body := fmt.Sprintf(`{"email":%q,"password":"wrong-%s"}`, owner.email, randHex(4))
		var limited int
		b.burst = true
		defer func() { b.burst = false }()
		start := time.Now()
		for i := 0; i < 30; i++ {
			r := b.do(t, owner, http.MethodPost, "/api/v1/auth/sign-in/email", strings.NewReader(body), map[string]string{
				"X-Forwarded-For": fmt.Sprintf("203.0.113.%d", i+1),
				"X-Real-IP":       fmt.Sprintf("198.51.100.%d", i+1),
			})
			if r.status == http.StatusTooManyRequests {
				limited++
			}
		}
		if took := time.Since(start); took > 3*time.Second {
			t.Logf("30 requests took %s", took)
		}
		if limited == 0 {
			t.Fatal("30 sign-ins in about a second, each with its own X-Forwarded-For, never hit the per-IP limit: the spoofed header changed the key")
		}
		t.Logf("%d of 30 answered 429", limited)
		time.Sleep(1500 * time.Millisecond)
	})

	step("exec_stream_foreign_origin_refused", func(t *testing.T) {
		path := "/api/v1/fos/compute/computers/" + "6a0f7c2e-1b7d-4d8e-9a51-3c2f0e8b9d41" + "/exec/stream"
		upgrade := func(origin string) reply {
			return b.do(t, owner, http.MethodGet, path, nil, map[string]string{
				"Origin": origin, "Connection": "Upgrade", "Upgrade": "websocket",
				"Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": base64.StdEncoding.EncodeToString([]byte(randHex(8))),
			})
		}
		foreign := upgrade("https://evil.example")
		if foreign.status != http.StatusForbidden {
			t.Fatalf("an upgrade from https://evil.example: %d %.200s, want 403 before the upgrade", foreign.status, foreign.body)
		}
		own := upgrade(b.origin)
		if own.status == http.StatusSwitchingProtocols || own.status == http.StatusForbidden {
			t.Fatalf("the same upgrade from the public origin: %d; it should pass the origin check and stop at the machine lookup", own.status)
		}
	})

	step("firewall_probe_404", func(t *testing.T) {
		id := "4b1f2d6e-8c3a-4e5f-9a7b-1c2d3e4f5a6b"
		var paths []string
		for _, p := range []string{"pull", "push", "status"} {
			paths = append(paths, "/api/v1/sync/"+p)
		}
		for _, pre := range []string{"/api/", "/api/v1/"} {
			for _, p := range []string{"list", "read", "download", "upload", "delete"} {
				paths = append(paths, pre+"filesystem/"+p)
			}
			paths = append(paths, pre+"terminal/ws", pre+"terminal/sessions", pre+"mobile/v1/chat/history/"+id,
				pre+"crm/companies/"+id+"/contacts", pre+"optimal/x", pre+"optimal-engine/x", pre+"osa/deployment/"+id+"/deploy", pre+"computer")
		}
		paths = append(paths, "/uploads/x", "/health/detailed")
		for _, p := range paths {
			for _, m := range []string{http.MethodGet, http.MethodPost} {
				if r := b.do(t, owner, m, p, strings.NewReader(`{}`), nil); r.status != http.StatusNotFound {
					t.Errorf("%s %s through the proxy: %d, want 404", m, p, r.status)
				}
			}
		}
	})

	step("mobile_routes_404", func(t *testing.T) {
		id := "9c8b7a6f-5e4d-4c3b-8a2f-1e0d9c8b7a6f"
		for _, pre := range []string{"/api/mobile/v1", "/api/v1/mobile/v1"} {
			for _, p := range []string{"/chat/history/" + id, "/chat/conversations", "/dashboard", "/tasks", "/projects", "/sync", "/notifications", "/me"} {
				if r := b.do(t, owner, http.MethodGet, pre+p, nil, nil); r.status != http.StatusNotFound {
					t.Errorf("GET %s%s: %d, want 404", pre, p, r.status)
				}
			}
		}
	})

	step("sse_through_proxy", func(t *testing.T) {
		req, _ := http.NewRequest(http.MethodGet, b.origin+"/api/v1/notifications/stream", nil)
		req.Header.Set("Origin", b.origin)
		req.Header.Set("Accept", "text/event-stream")
		client := *b.client
		client.Jar = owner.jar
		client.Timeout = 0
		resp, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK || !strings.HasPrefix(resp.Header.Get("Content-Type"), "text/event-stream") {
			t.Fatalf("the stream: %d %s", resp.StatusCode, resp.Header.Get("Content-Type"))
		}
		if enc := resp.Header.Get("Content-Encoding"); enc != "" {
			t.Errorf("the stream is %s-encoded, which buffers frames", enc)
		}
		// The handler writes its "connected" frame and flushes the moment the
		// stream opens (handlers/notifications.go). Behind a buffering proxy it
		// would sit in the buffer; through this one it must arrive within 2 s.
		frame, err := readSSE(bufio.NewReader(resp.Body), 2*time.Second)
		if err != nil {
			t.Fatalf("no frame within 2 s of the stream opening (%v): the proxy buffers it", err)
		}
		if !strings.Contains(frame, "event:connected") {
			t.Fatalf("first frame %q, want the connected event", frame)
		}
	})

	step("extensions_present", func(t *testing.T) {
		out, err := b.psql("founderos", "SELECT string_agg(extname, ',' ORDER BY extname) FROM pg_extension WHERE extname IN ('vector','pg_trgm','pgcrypto')")
		if err != nil {
			t.Fatal(err)
		}
		if strings.TrimSpace(out) != "pg_trgm,pgcrypto,vector" {
			t.Fatalf("extensions: %q", out)
		}
	})

	step("roles_on_the_smoke_database", func(t *testing.T) {
		// W01-SEC-03a's role rules, on the smoke database itself.
		out, err := b.psql("founderos", `SELECT rolname, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolinherit, rolcanlogin,
			(SELECT count(*) FROM pg_auth_members m WHERE m.member = r.oid),
			(SELECT count(*) FROM pg_class c WHERE c.relowner = r.oid)
			FROM pg_roles r WHERE rolname IN ('fos_app','bos_app') ORDER BY 1`)
		if err != nil {
			t.Fatal(err)
		}
		want := "bos_app|f|f|f|f|f|t|0|0\nfos_app|f|f|f|f|f|t|0|0"
		if strings.TrimSpace(out) != want {
			t.Fatalf("roles:\n%s\nwant\n%s", out, want)
		}
		// W01 (2026-11-25): the API migrated as fos_migrator, not the
		// superuser: it owns the database and every table, holds no
		// superuser, CREATEROLE or CREATEDB, and is a member of nothing.
		out, err = b.psql("founderos", `SELECT r.rolsuper, r.rolbypassrls, r.rolcreaterole, r.rolcreatedb,
			(SELECT count(*) FROM pg_auth_members m WHERE m.member = r.oid),
			(SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = 'founderos'),
			(SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
			  WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relowner <> r.oid),
			(SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = 'schema_migrations'::regclass)
			FROM pg_roles r WHERE r.rolname = 'fos_migrator'`)
		if err != nil {
			t.Fatal(err)
		}
		if want := "f|t|f|f|0|fos_migrator|0|fos_migrator"; strings.TrimSpace(out) != want {
			t.Fatalf("the migrator: %s, want %s (superuser, bypassrls, createrole, createdb, memberships, database owner, tables it doesn't own, schema_migrations owner)", strings.TrimSpace(out), want)
		}
		out, err = b.psql("founderos", `SELECT count(*) FROM pg_hba_file_rules WHERE type = 'host' AND auth_method <> 'scram-sha-256'`)
		if err != nil {
			t.Fatal(err)
		}
		if strings.TrimSpace(out) != "0" {
			t.Fatalf("%s host lines in pg_hba.conf aren't SCRAM", out)
		}
		out, err = b.psql("founderos", `SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
			WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname LIKE 'fos\_%' AND has_table_privilege('bos_app', c.oid, 'SELECT')`)
		if err != nil {
			t.Fatal(err)
		}
		if strings.TrimSpace(out) != "0" {
			t.Fatalf("bos_app can read %s fos_ tables", out)
		}
	})

	step("role_catalog", func(t *testing.T) {
		// W01's TestRoleCatalog on this cluster: its template is built by the
		// same migrations, with the logins 02-roles.sh made.
		cmd := exec.Command("go", "test", "./internal/founderos/platform", "-run", "^TestRoleCatalog$", "-count=1")
		cmd.Dir = filepath.Join(b.root, "desktop/backend-go")
		cmd.Env = append(os.Environ(),
			fmt.Sprintf("FOS_TEST_DATABASE_URL=postgres://postgres:%s@127.0.0.1:%d/postgres?sslmode=disable", b.pgPassword, portPG),
			"FOS_TEST_FOS_APP_PASSWORD="+b.fosPassword, "FOS_TEST_BOS_APP_PASSWORD="+b.bosPassword,
			"FOS_TEST_DB_PREFIX=fos_w15_onebox")
		out, err := cmd.CombinedOutput()
		if err != nil || !strings.Contains(string(out), "ok") {
			t.Fatalf("TestRoleCatalog on the smoke cluster: %v\n%s", err, tailString(string(out), 30))
		}
	})

	step("oe_refuses_anonymous", func(t *testing.T) {
		if s := httpStatus(b.oeURL+"/api/health", ""); s != http.StatusUnauthorized {
			t.Fatalf("OptimalEngine without a key: %d, want 401", s)
		}
		if s := httpStatus(b.oeURL+"/api/health", "oe_"+randHex(12)+"_"+randHex(24)); s != http.StatusUnauthorized {
			t.Fatalf("OptimalEngine with a wrong key: %d, want 401", s)
		}
		secrets = append(secrets, b.oeKey)
	})

	step("oe_through_api", func(t *testing.T) {
		r := b.do(t, owner, http.MethodPost, "/api/v1/fos/connections/optimalengine/test", strings.NewReader(`{}`), nil)
		if r.status != http.StatusOK {
			t.Fatalf("the OptimalEngine check: %d %.300s", r.status, r.body)
		}
		if ok, _ := r.json(t)["ok"].(bool); !ok {
			t.Fatalf("the OptimalEngine check through the API: %.400s", r.body)
		}
	})

	step("media_via_signed_route", func(t *testing.T) {
		var buf bytes.Buffer
		mw := multipart.NewWriter(&buf)
		fw, _ := mw.CreateFormFile("file", "logo.png")
		_, _ = fw.Write(onePixelPNG)
		_ = mw.Close()
		r := b.do(t, owner, http.MethodPost, "/api/v1/fos/settings/profile/logo", &buf, map[string]string{"Content-Type": mw.FormDataContentType()})
		if r.status != http.StatusOK {
			t.Fatalf("logo upload: %d %.300s", r.status, r.body)
		}
		logo, _ := r.json(t)["logo_url"].(string)
		u, err := url.Parse(logo)
		if err != nil || !strings.HasPrefix(u.Path, "/api/v1/fos/media/") {
			t.Fatalf("logo_url %q isn't the signed media route", logo)
		}
		mediaToken = strings.TrimPrefix(u.Path, "/api/v1/fos/media/")
		// It landed in the bucket.
		list, err := b.s3mem.ListBucket(bucket, nil, gofakes3ListPage())
		if err != nil {
			t.Fatal(err)
		}
		found := false
		for _, c := range list.Contents {
			obj, err := b.s3mem.GetObject(bucket, c.Key, nil)
			if err != nil {
				continue
			}
			var got bytes.Buffer
			_, _ = got.ReadFrom(obj.Contents)
			obj.Contents.Close()
			if bytes.Equal(got.Bytes(), onePixelPNG) {
				found = true
			}
		}
		if !found {
			t.Fatalf("the logo isn't in the bucket (%d objects)", len(list.Contents))
		}
		// It reads back through the signed route, through the proxy.
		path := u.Path
		if u.RawQuery != "" {
			path += "?" + u.RawQuery
		}
		got := b.do(t, nil, http.MethodGet, path, nil, map[string]string{"Accept": "*/*"})
		if got.status != http.StatusOK || !bytes.Equal(got.body, onePixelPNG) {
			t.Fatalf("GET the logo through the proxy: %d, %d bytes", got.status, len(got.body))
		}
		// And no response the probes read names the bucket's endpoint.
		host := strings.TrimPrefix(b.s3Endpoint, "http://")
		b.mu.Lock()
		defer b.mu.Unlock()
		for _, body := range b.bodies {
			if strings.Contains(body, host) || strings.Contains(body, b.env["FOS_S3_KEY"]) {
				t.Fatalf("a response body names the bucket (%s): %.200s", host, body)
			}
		}
	})

	step("log_scan", func(t *testing.T) {
		time.Sleep(500 * time.Millisecond) // let both processes write their last lines
		apiLog, _ := os.ReadFile(b.apiLog)
		proxyLog, _ := os.ReadFile(b.proxyLog)
		if len(apiLog) == 0 || len(proxyLog) == 0 {
			t.Fatalf("empty logs (api %d bytes, proxy %d bytes)", len(apiLog), len(proxyLog))
		}
		if !bytes.Contains(proxyLog, []byte(`"uri":"/api/v1/auth/sign-in/email"`)) {
			t.Fatal("the proxy's access log has no request lines; the scan would prove nothing")
		}
		check := func(name string, log []byte, values []string, what string) {
			for _, v := range values {
				if len(v) >= 8 && bytes.Contains(log, []byte(v)) {
					t.Errorf("the %s log contains a %s", name, what)
				}
			}
		}
		for _, l := range []struct {
			name string
			data []byte
		}{{"API", apiLog}, {"proxy", proxyLog}} {
			check(l.name, l.data, secrets, "secret (a cookie, session token, password, invite or key)")
			check(l.name, l.data, markers, "marker typed into a form")
			// Caddy's runtime log (a reverse_proxy error, say) records request
			// headers with Cookie and Authorization replaced by REDACTED; the
			// access log drops them (Caddyfile). Check it rather than trust it.
			for _, m := range regexp.MustCompile(`"(Cookie|Authorization|Set-Cookie|X-Csrf-Token)":\["([^"]*)"`).FindAllSubmatch(l.data, -1) {
				if string(m[2]) != "REDACTED" {
					t.Errorf("the %s log records a %s value", l.name, m[1])
				}
			}
		}
		if mediaToken == "" {
			t.Fatal("no media token to look for (media_via_signed_route didn't run)")
		}
		check("proxy", proxyLog, []string{mediaToken}, "/media/ capability")
		if !bytes.Contains(proxyLog, []byte("/api/v1/fos/media/REDACTED")) {
			t.Error("the proxy log has no redacted media line; the filter didn't run")
		}
		// The API half: W01-SEC-11c redacts /media/<token> in gin's access
		// log and in FounderOS's error log.
		check("API", apiLog, []string{mediaToken}, "/media/ capability")
		if !bytes.Contains(apiLog, []byte("/api/v1/fos/media/REDACTED")) {
			t.Error("the API log has no redacted media line; the filter didn't run")
		}
	})
}

// TestOneBoxBackupRestore is W15-17: backup.sh dumps the smoke database,
// encrypts it with age and uploads it to the bucket; restore.sh fetches the
// newest one and restores it into a fresh database; the migration version
// and every fos_ table's row count match.
func TestOneBoxBackupRestore(t *testing.T) {
	b := stack(t)
	pgEnv := []string{
		"PATH=" + os.Getenv("PATH"),
		"HOME=" + filepath.Join(b.dir, "home"),
		"TMPDIR=" + filepath.Join(b.dir, "run"),
		"PGPASSWORD=" + b.pgPassword,
		"FOS_BACKUP_PG_DUMP=" + filepath.Join(b.pgBin, "pg_dump") + fmt.Sprintf(" -h 127.0.0.1 -p %d -U postgres --no-password", portPG),
		"FOS_BACKUP_PG_RESTORE=" + filepath.Join(b.pgBin, "pg_restore") + fmt.Sprintf(" -h 127.0.0.1 -p %d -U postgres", portPG),
		"FOS_BACKUP_PSQL=" + filepath.Join(b.pgBin, "psql") + fmt.Sprintf(" -h 127.0.0.1 -p %d -U postgres --no-password", portPG),
	}
	backup := exec.Command(filepath.Join(b.root, "deploy/onebox/backup/backup.sh"), b.envFile)
	backup.Env = pgEnv
	out, err := backup.CombinedOutput()
	if err != nil {
		t.Fatalf("backup.sh: %v\n%s", err, out)
	}
	for _, s := range []string{b.pgPassword, b.env["FOS_S3_SECRET"]} {
		if strings.Contains(string(out), s) {
			t.Fatal("backup.sh printed a secret")
		}
	}

	// In the bucket: encrypted, under backups/founderos/.
	list, err := b.s3mem.ListBucket(bucket, nil, gofakes3ListPage())
	if err != nil {
		t.Fatal(err)
	}
	var key string
	for _, c := range list.Contents {
		if strings.HasPrefix(c.Key, "backups/founderos/") && strings.HasSuffix(c.Key, ".dump.age") {
			key = c.Key
		}
	}
	if key == "" {
		t.Fatalf("no backups/founderos/*.dump.age in the bucket:\n%s", out)
	}
	obj, err := b.s3mem.GetObject(bucket, key, nil)
	if err != nil {
		t.Fatal(err)
	}
	var head bytes.Buffer
	_, _ = head.ReadFrom(obj.Contents)
	obj.Contents.Close()
	if !bytes.HasPrefix(head.Bytes(), []byte("age-encryption.org/v1")) || bytes.Contains(head.Bytes(), []byte("PGDMP")) {
		t.Fatal("the object in the bucket isn't age-encrypted")
	}

	into := "founderos_restored_" + randHex(3)
	restore := exec.Command(filepath.Join(b.root, "deploy/onebox/backup/restore.sh"), "--identity", b.ageKey, "--into", into, b.envFile)
	restore.Env = pgEnv
	out, err = restore.CombinedOutput()
	if err != nil {
		t.Fatalf("restore.sh: %v\n%s", err, out)
	}
	t.Cleanup(func() { _, _ = b.psql("postgres", "DROP DATABASE IF EXISTS "+into+" WITH (FORCE)") })

	// W01: the restored database has the live one's owner, the migrator.
	for _, db := range []string{"founderos", into} {
		owner, err := b.psql("postgres", "SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = '"+db+"'")
		if err != nil || strings.TrimSpace(owner) != "fos_migrator" {
			t.Fatalf("%s is owned by %q (%v), want fos_migrator", db, strings.TrimSpace(owner), err)
		}
	}

	version := `SELECT count(*) || '/' || max(version) FROM schema_migrations`
	v1, err1 := b.psql("founderos", version)
	v2, err2 := b.psql(into, version)
	if err1 != nil || err2 != nil || strings.TrimSpace(v1) != strings.TrimSpace(v2) || strings.TrimSpace(v1) == "" {
		t.Fatalf("migration version: live %q (%v), restored %q (%v)", v1, err1, v2, err2)
	}
	tables, err := b.psql("founderos", `SELECT string_agg(c.relname, ',' ORDER BY c.relname) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
		WHERE n.nspname = 'public' AND c.relkind IN ('r','p') AND c.relname LIKE 'fos\_%'`)
	if err != nil {
		t.Fatal(err)
	}
	names := strings.Split(strings.TrimSpace(tables), ",")
	if len(names) < 50 {
		t.Fatalf("only %d fos_ tables: %q", len(names), tables)
	}
	var count strings.Builder
	count.WriteString("SELECT ")
	for i, n := range names {
		if !regexp.MustCompile(`^fos_[a-z0-9_]+$`).MatchString(n) {
			t.Fatalf("odd table name %q", n)
		}
		if i > 0 {
			count.WriteString(" || ',' || ")
		}
		fmt.Fprintf(&count, "(SELECT count(*) FROM %s)", n)
	}
	// Counted as the superuser: RLS doesn't hide rows from the table owner's
	// superuser, so this is every row.
	live, err1 := b.psql("founderos", count.String())
	restored, err2 := b.psql(into, count.String())
	if err1 != nil || err2 != nil {
		t.Fatalf("counts: %v %v", err1, err2)
	}
	lc, rc := strings.Split(strings.TrimSpace(live), ","), strings.Split(strings.TrimSpace(restored), ",")
	nonEmpty := 0
	for i, n := range names {
		if lc[i] != rc[i] {
			t.Errorf("%s: %s rows live, %s restored", n, lc[i], rc[i])
		}
		if c, _ := strconv.Atoi(lc[i]); c > 0 {
			nonEmpty++
		}
	}
	t.Logf("%s; %d fos_ tables, %d with rows, every count equal", strings.TrimSpace(v1), len(names), nonEmpty)
	if nonEmpty == 0 {
		t.Error("every fos_ table is empty; the round trip proved nothing (run with TestOneBoxLoopback first)")
	}
}
