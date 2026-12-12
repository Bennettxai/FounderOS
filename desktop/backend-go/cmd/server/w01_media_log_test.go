package main

// FounderOS 2.1 W01-SEC-11c (research 06 F-27): a media link's token never
// reaches the API's own logs, and every media answer says
// Referrer-Policy: no-referrer. W15-06's log scan found the API log still
// holding the capability (BLOCKERS); this is the fix's test, on the router
// bootstrap builds (newRouter) with the real route table.

import (
	"bytes"
	"context"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/config"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/firewall"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/storage"
	"github.com/rhl/businessos-backend/internal/handlers"
	"github.com/rhl/businessos-backend/internal/services"
)

func TestMediaTokenNotLogged(t *testing.T) {
	gin.SetMode(gin.TestMode)
	var access, app bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&app, &slog.HandlerOptions{Level: slog.LevelDebug})))
	t.Cleanup(func() { slog.SetDefault(prev) })

	owner := fostest.DB(t)
	up, fos := fostest.UpstreamFor(t, owner), fostest.AppFor(t, owner)
	fcfg := platform.ConfigFrom(func(k string) string {
		if k == "FOS_FAKES" {
			return strings.Join(platform.KnownFakes, ",")
		}
		return ""
	})
	fcfg.StorageDir = t.TempDir()
	fcfg.SecretKey = "w01-media-log-secret"
	fcfg.MediaKey = "w01-media-log-media-key"
	d := founderos.Build(fcfg, fos, nil)
	founderos.Install(d)
	t.Cleanup(func() { founderos.Install(nil) })
	t.Setenv("ENVIRONMENT", "development")
	cfg, err := config.Load()
	if err != nil {
		t.Fatal(err)
	}
	r := newRouterTo(&access) // what bootstrap builds
	r.Use(firewall.Middleware(firewall.Default()))
	appSvc := &AppServices{cfg: cfg, router: r, pool: up, fosPool: fos, dbConnected: true, instanceID: "w01media", startTime: time.Now()}
	appSvc.handlers = handlers.NewHandlers(up, cfg, nil, nil, nil, nil, nil, nil, services.NewNotificationService(up, services.NewSSEBroadcaster()), nil, nil)
	appSvc.jobsHandler = handlers.NewBackgroundJobsHandler(up)
	registerRoutes(appSvc, nil, nil)

	st := storage.From(d)
	if st == nil {
		t.Fatal("no media store")
	}
	ws := uuid.New()
	key, err := storage.Key(ws, "studio", "clip1", "clip.mp4")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.Put(context.Background(), key, strings.NewReader("media-bytes"), storage.PutOptions{ContentType: "video/mp4"}); err != nil {
		t.Fatal(err)
	}
	link, _, err := st.SignedURL(key, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	token := strings.TrimPrefix(link, platform.PrefixSession+"/media/")
	if token == link || len(token) < 40 {
		t.Fatalf("link %q", link)
	}

	get := func(method, path string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, nil)
		req.Header.Set("Referer", "https://app.example.test/studio")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}
	ok := get(http.MethodGet, link)
	if ok.Code != http.StatusOK || ok.Body.String() != "media-bytes" {
		t.Fatalf("the link: %d %q", ok.Code, ok.Body.String())
	}
	head := get(http.MethodHead, link+"?download=1")
	ranged := httptest.NewRequest(http.MethodGet, link, nil)
	ranged.Header.Set("Range", "bytes=0-3")
	rw := httptest.NewRecorder()
	r.ServeHTTP(rw, ranged)
	// A tampered token (403) and the legacy /api prefix (404) carry a
	// token-shaped secret too.
	bad := get(http.MethodGet, link[:len(link)-3]+"xyz")
	legacy := get(http.MethodGet, "/api/fos/media/"+token)

	for name, w := range map[string]*httptest.ResponseRecorder{"200": ok, "HEAD": head, "206": rw, "403": bad} {
		if got := w.Header().Get("Referrer-Policy"); got != "no-referrer" {
			t.Errorf("%s answer: Referrer-Policy %q, want no-referrer", name, got)
		}
	}
	if bad.Code != http.StatusForbidden || legacy.Code != http.StatusNotFound || rw.Code != http.StatusPartialContent {
		t.Fatalf("codes: bad %d, legacy %d, range %d", bad.Code, legacy.Code, rw.Code)
	}

	logs := access.String() + app.String()
	if !strings.Contains(access.String(), "/api/v1/fos/media/REDACTED") {
		t.Fatalf("the access log has no redacted media line; the scan proves nothing:\n%s", access.String())
	}
	for _, secret := range []string{token, token[:24], token[len(token)-24:], link[len(link)-20:]} {
		if strings.Contains(logs, secret) {
			i := strings.Index(logs, secret)
			t.Errorf("a log holds the media capability (%q...): %q", secret[:8], logs[max(0, i-200):min(len(logs), i+80)])
		}
	}
	if n := strings.Count(access.String(), "/fos/media/REDACTED"); n < 5 {
		t.Errorf("%d redacted media lines, want one per request (5)", n)
	}
	// Other paths are logged as they are.
	get(http.MethodGet, "/health")
	if !strings.Contains(access.String(), `"/health"`) {
		t.Error("the access log dropped an ordinary path")
	}
	for in, want := range map[string]string{
		"/api/v1/fos/media/abc.def":                         "/api/v1/fos/media/REDACTED",
		"/api/v1/fos/media/abc?x=1":                         "/api/v1/fos/media/REDACTED?x=1",
		"/api/fos/media/abc":                                "/api/fos/media/REDACTED",
		"/api/v1/fos/studio/clips":                          "/api/v1/fos/studio/clips",
		"/api/v1/fos/media/":                                "/api/v1/fos/media/",
		"GET /api/v1/fos/media/t1 and /api/v1/fos/media/t2": "GET /api/v1/fos/media/REDACTED and /api/v1/fos/media/REDACTED",
	} {
		if got := storage.RedactLogPath(in); got != want {
			t.Errorf("RedactLogPath(%q) = %q, want %q", in, got, want)
		}
	}
}
