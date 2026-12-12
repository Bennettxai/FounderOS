package founderos_test

// X30 (SPEC §6.8): install keys (MIOSA, CINTEL, OE bootstrap, LLM) and
// workspace keys (the minted OE key and model keys in fos_workspace_secrets)
// never reach an API response, a log, or any database row in plain text.
// Every key holds a unique marker; every provider is one server that echoes
// the credentials it receives back in its error, the worst case. The test
// drives the connection checks, every session GET route of every module, and
// the OE, MIOSA and model clients, then scans the responses, the slog
// output, and every table in the database. The module tests that came first
// (connections TestSecretsNeverEchoed, settings TestNoSecretInLogsOrIdempotency)
// cover their own write paths in depth; this one is the cross-module sweep.

import (
	"bytes"
	"context"
	"encoding/hex"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"regexp"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/connections"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/llm"
	"github.com/rhl/businessos-backend/internal/founderos/miosa"
	"github.com/rhl/businessos-backend/internal/founderos/oe"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/middleware"
)

var paramRe = regexp.MustCompile(`[:*]([A-Za-z_]+)`)

type lockedBuf struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (l *lockedBuf) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.Write(p)
}
func (l *lockedBuf) String() string { l.mu.Lock(); defer l.mu.Unlock(); return l.b.String() }

// echoProvider answers every call 401 with every credential header it got,
// the way a careless provider error would.
func echoProvider(t *testing.T) *httptest.Server {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		var got []string
		for _, h := range []string{"Authorization", "X-Api-Key", "X-Internal-Key", "Api-Key", "X-Miosa-Key"} {
			if v := r.Header.Get(h); v != "" {
				got = append(got, h+"="+v)
			}
		}
		got = append(got, "query="+r.URL.RawQuery)
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("X-Echo", strings.Join(got, " "))
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = fmt.Fprintf(w, `{"error":{"type":"authentication_error","message":"invalid credentials: %s"},"message":"invalid credentials: %s"}`,
			strings.Join(got, " "), strings.Join(got, " "))
	}))
	t.Cleanup(srv.Close)
	return srv
}

func TestSecretsNeverLeakAcrossModules(t *testing.T) {
	logs := &lockedBuf{}
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(logs, &slog.HandlerOptions{Level: slog.LevelDebug})))
	t.Cleanup(func() { slog.SetDefault(prev) })

	srv := echoProvider(t)
	tag := strings.ReplaceAll(uuid.NewString(), "-", "")[:12]
	markers := map[string]string{
		"FOS_MIOSA_API_KEY":     "msk_x30miosa" + tag,
		"CINTEL_INTERNAL_KEY":   "x30cintel" + tag,
		"OPTIMAL_BOOTSTRAP_KEY": "oe_x30boot_" + tag + "bootstrapsecret",
		"LLM_GATEWAY_KEY":       "x30gateway" + tag,
		"ws_oe_key":             "oe_x30ws_" + tag + "workspacesecret",
		"ws_gateway_key":        "x30wsgateway" + tag,
		"anthropic_key":         "sk-ant-x30" + tag,
	}
	env := map[string]string{
		"FOS_MIOSA_API_KEY": markers["FOS_MIOSA_API_KEY"], "MIOSA_BASE_URL": srv.URL,
		"CINTEL_URL": srv.URL, "CINTEL_INTERNAL_KEY": markers["CINTEL_INTERNAL_KEY"],
		"OPTIMAL_ENGINE_URL": srv.URL, "OPTIMAL_BOOTSTRAP_KEY": markers["OPTIMAL_BOOTSTRAP_KEY"], "OPTIMAL_AUTH_REQUIRED": "true",
		"LLM_PROVIDER": "openai_compat", "LLM_GATEWAY_URL": srv.URL, "LLM_GATEWAY_KEY": markers["LLM_GATEWAY_KEY"],
		"TOKEN_ENCRYPTION_KEY": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
		"SECRET_KEY":           "x30-media-secret", "FOS_LIVE_SPEND_OK": "1", "FOS_LIVE_SPEND_CAP_USD": "1",
		"FOS_FAKES": "", "ANTHROPIC_API_KEY": "",
	}
	for k, v := range env {
		t.Setenv(k, v)
	}
	gin.SetMode(gin.TestMode)
	pool := fostest.DB(t)
	cfg := platform.ConfigFrom(func(k string) string { return env[k] })
	cfg.StorageDir = t.TempDir()
	d := founderos.Build(cfg, fostest.AppFor(t, pool), nil)
	conns := connections.From(d)
	conns.SetEnv(func(k string) string { return env[k] })
	for _, slug := range []string{"optimalengine", "miosa", "contentlab", "llm"} {
		conns.SetBase(slug, srv.URL)
	}
	e := gin.New()
	founderos.RegisterRoutes(e.Group("/api/v1"), middleware.AuthMiddleware(fostest.UpstreamFor(t, pool)), d)

	owner := fostest.NewUser(t, pool, "x30-secrets-owner")
	ws := fostest.NewWorkspace(t, pool, owner, "x30 secrets")
	octx := platform.WithScope(context.Background(), platform.Scope{WorkspaceID: ws, Actor: platform.ActorUser, UserID: owner.ID, Role: platform.RoleOwner})
	if _, err := d.Secrets.Put(octx, "oe", "workspace_key", markers["ws_oe_key"]); err != nil {
		t.Fatalf("put the workspace OE key: %v", err)
	}

	var bodies []string
	call := func(method, path string, body string) int {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		req := httptest.NewRequest(method, path, strings.NewReader(body)).WithContext(ctx)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set(platform.WorkspaceHeader, ws.String())
		req.AddCookie(owner.Cookie())
		w := httptest.NewRecorder()
		e.ServeHTTP(w, req)
		var hdr []string
		for k, v := range w.Header() {
			hdr = append(hdr, k+": "+strings.Join(v, ","))
		}
		bodies = append(bodies, method+" "+path+"\n"+strings.Join(hdr, "\n")+"\n"+w.Body.String())
		return w.Code
	}
	// Workspace model keys through the API, then every core check.
	if code := call(http.MethodPut, "/api/v1/fos/connections/llm/secrets", `{"values":{"LLM_GATEWAY_KEY":"`+markers["ws_gateway_key"]+`"}}`); code != 200 {
		t.Fatalf("PUT llm secrets: %d %s", code, bodies[len(bodies)-1])
	}
	for _, slug := range []string{"optimalengine", "miosa", "contentlab", "llm"} {
		call(http.MethodPost, "/api/v1/fos/connections/"+slug+"/test", "")
	}
	conns.Wait()
	// Every session GET route of every module, as the owner.
	gets := 0
	for _, ri := range d.Routes.All() {
		if ri.Kind != platform.KindSession || ri.Method != http.MethodGet || strings.HasSuffix(ri.Path, "/events") {
			continue // the event stream never ends; its frames are activity rows, scanned below
		}
		path := paramRe.ReplaceAllStringFunc(ri.Path, func(m string) string {
			switch m[1:] {
			case "slug":
				return "llm"
			case "module":
				return "studio"
			}
			return uuid.NewString()
		})
		call(http.MethodGet, path, "")
		gets++
	}
	for _, slug := range []string{"optimalengine", "miosa", "contentlab", "llm"} {
		call(http.MethodGet, "/api/v1/fos/connections/"+slug, "")
	}

	// The clients themselves: their errors travel into responses and logs.
	var errs []string
	keep := func(what string, err error) {
		if err != nil {
			errs = append(errs, what+": "+err.Error())
		}
	}
	jctx := platform.JobScope(context.Background(), ws, "x30.secrets")
	_, err := oe.New(srv.URL, markers["ws_oe_key"], nil).Health(jctx)
	keep("oe health", err)
	_, err = miosa.NewREST(miosa.Options{BaseURL: srv.URL, APIKey: markers["FOS_MIOSA_API_KEY"], Retries: -1}).CreditsBalance(jctx)
	keep("miosa credits", err)
	_, err = miosa.From(d).ListComputers(jctx)
	keep("miosa list", err)
	_, err = compute.From(d).Picker(octx, "agent", "", "")
	keep("compute picker", err)
	l := llm.From(d)
	_, err = l.Run(octx, llm.Request{Messages: []llm.Message{llm.UserText("x30")}, MaxSteps: 1, MaxTokens: 16, Source: llm.Source{Module: "settings"}, Confirmed: true})
	keep("llm gateway run", err)
	l.UseProvider(llm.NewAnthropic(markers["anthropic_key"], srv.URL, nil))
	_, err = l.Run(octx, llm.Request{Messages: []llm.Message{llm.UserText("x30")}, MaxSteps: 1, MaxTokens: 16, Source: llm.Source{Module: "settings"}, Confirmed: true})
	keep("llm anthropic run", err)
	if len(errs) == 0 {
		t.Fatal("no client call failed; the echo server isn't being reached")
	}

	// Scan.
	var leaks []string
	needles := map[string]string{}
	for name, m := range markers {
		needles[name] = m
		needles[name+" (hex)"] = hex.EncodeToString([]byte(m))
	}
	scan := func(where, text string) {
		for name, n := range needles {
			if strings.Contains(text, n) {
				leaks = append(leaks, fmt.Sprintf("%s holds %s: %.240s", where, name, around(text, n)))
			}
		}
	}
	for _, b := range bodies {
		scan("response "+strings.SplitN(b, "\n", 2)[0], b)
	}
	scan("slog output", logs.String())
	for _, s := range errs {
		scan("client error ("+strings.SplitN(s, ":", 2)[0]+")", s)
	}
	ctx := context.Background()
	rows, err := pool.Query(ctx, `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`)
	if err != nil {
		t.Fatal(err)
	}
	var tables []string
	for rows.Next() {
		var n string
		_ = rows.Scan(&n)
		tables = append(tables, n)
	}
	rows.Close()
	var pats []string
	for _, n := range needles {
		pats = append(pats, "%"+n+"%")
	}
	for _, tbl := range tables {
		var n int
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM "`+tbl+`" x WHERE x::text LIKE ANY($1)`, pats).Scan(&n); err != nil {
			t.Fatalf("scan %s: %v", tbl, err)
		}
		if n > 0 {
			leaks = append(leaks, fmt.Sprintf("table %s: %d rows hold a key in plain text", tbl, n))
		}
	}
	sort.Strings(leaks)
	for _, lk := range leaks {
		t.Error(lk)
	}
	// The keys did travel: the echo server saw them, so a clean scan means
	// they were kept out, not that they were never used.
	if !strings.Contains(logs.String()+strings.Join(bodies, ""), "fos") {
		t.Fatal("captured nothing")
	}
	t.Logf("%d GET routes, %d client errors, %d tables scanned, %d markers", gets, len(errs), len(tables), len(markers))
}

func around(text, needle string) string {
	i := strings.Index(text, needle)
	lo, hi := i-80, i+len(needle)+40
	if lo < 0 {
		lo = 0
	}
	if hi > len(text) {
		hi = len(text)
	}
	return strings.ReplaceAll(text[lo:hi], "\n", " | ")
}
