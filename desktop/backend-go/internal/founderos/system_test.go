package founderos_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/middleware"
)

// TestSystemListsEveryServiceWithFakesOn proves the wiring behind the shell's
// "Fakes on" badge: with every fake on, GET /fos/system names them all and
// no service reads live.
func TestSystemListsEveryServiceWithFakesOn(t *testing.T) {
	gin.SetMode(gin.TestMode)
	pool := fostest.DB(t)
	all := "llm,miosa,cintel,zernio,apify,oe,stripe,worker,drive"
	cfg := platform.ConfigFrom(func(k string) string { return map[string]string{"FOS_FAKES": all}[k] })
	cfg.StorageDir = t.TempDir()
	d := founderos.Build(cfg, fostest.AppFor(t, pool), nil)
	e := gin.New()
	founderos.RegisterRoutes(e.Group("/api/v1"), middleware.AuthMiddleware(fostest.UpstreamFor(t, pool)), d)
	u := fostest.NewUser(t, pool, "system")
	ws := fostest.NewWorkspace(t, pool, u, "system")

	req := httptest.NewRequest(http.MethodGet, "/api/v1/fos/system", nil)
	req.AddCookie(u.Cookie())
	req.Header.Set(platform.WorkspaceHeader, ws.String())
	w := httptest.NewRecorder()
	e.ServeHTTP(w, req)
	d.WaitBackground()
	if w.Code != 200 {
		t.Fatalf("status %d %s", w.Code, w.Body.String())
	}
	var st platform.SystemStatus
	if err := json.Unmarshal(w.Body.Bytes(), &st); err != nil {
		t.Fatal(err)
	}
	if !st.FakesOn || len(st.Fakes) != 9 {
		t.Fatalf("fakes %v", st.Fakes)
	}
	seen := map[string]bool{}
	for _, s := range st.Services {
		seen[s.Service] = true
		if !s.Fake || s.State == platform.StateLive {
			t.Errorf("%s: %+v", s.Service, s)
		}
	}
	for _, want := range []string{"llm", "miosa", "oe", "cintel", "zernio", "apify", "stripe", "worker", "drive"} {
		if !seen[want] {
			t.Errorf("service %s missing from /fos/system", want)
		}
	}
}
