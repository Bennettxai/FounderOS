package links_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/cintel"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/links"
	"github.com/rhl/businessos-backend/internal/founderos/oe"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/middleware"
	"github.com/rhl/businessos-backend/internal/security"
)

type lenv struct {
	pool   *pgxpool.Pool
	d      *platform.Deps
	engine *gin.Engine
	links  *links.Service
}

func newLenv(t *testing.T, env map[string]string) *lenv {
	t.Helper()
	gin.SetMode(gin.TestMode)
	pool := fostest.DB(t)
	key, _ := security.GenerateKey()
	base := map[string]string{"TOKEN_ENCRYPTION_KEY": key}
	for k, v := range env {
		base[k] = v
	}
	cfg := platform.ConfigFrom(func(k string) string { return base[k] })
	cfg.StorageDir = t.TempDir()
	d := founderos.Build(cfg, fostest.AppFor(t, pool), nil)
	e := gin.New()
	founderos.RegisterRoutes(e.Group("/api/v1"), middleware.AuthMiddleware(fostest.UpstreamFor(t, pool)), d)
	return &lenv{pool: pool, d: d, engine: e, links: links.From(d)}
}

// firstRequest makes a member's first FounderOS request for ws, which runs
// the first-seen hook in the background, and waits for it.
func (e *lenv) firstRequest(t *testing.T, u fostest.User, ws uuid.UUID) {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, "/api/v1/fos/system", nil)
	req.AddCookie(u.Cookie())
	req.Header.Set(platform.WorkspaceHeader, ws.String())
	w := httptest.NewRecorder()
	e.engine.ServeHTTP(w, req)
	if w.Code != 200 {
		t.Fatalf("first request: %d %s", w.Code, w.Body.String())
	}
	e.d.WaitBackground()
}

func (e *lenv) row(t *testing.T, ws uuid.UUID) (links.Link, bool) {
	t.Helper()
	l, ok, err := e.links.Get(platform.JobScope(context.Background(), ws, "test"))
	if err != nil {
		t.Fatal(err)
	}
	return l, ok
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

func fakeOE(t *testing.T, e *lenv) *oe.Fake {
	t.Helper()
	f := oe.From(e.d).FakeOE
	if f == nil {
		t.Fatal("oe fake not on")
	}
	return f
}

func TestNewWorkspaceGetsLinks(t *testing.T) {
	e := newLenv(t, map[string]string{"FOS_FAKES": "oe,cintel"})
	u := fostest.NewUser(t, e.pool, "links")
	ws := fostest.NewWorkspace(t, e.pool, u, "Links Co")
	if _, ok := e.row(t, ws); ok {
		t.Fatal("links before first use")
	}
	e.firstRequest(t, u, ws)

	l, ok := e.row(t, ws)
	if !ok || l.State != links.StateOK || deref(l.OEWorkspaceID) != "default:fos-"+ws.String() ||
		!strings.HasPrefix(deref(l.OEKeyRef), "secret:") || deref(l.MiosaTag) != "fos_workspace_id="+ws.String() ||
		deref(l.CintelWorkspaceID) == "" || l.LastError != nil {
		t.Fatalf("link %+v (err %s)", l, deref(l.LastError))
	}
	// One OE workspace, carrying the FounderOS id as external_id.
	var mine []oe.Workspace
	for _, w := range fakeOE(t, e).Workspaces() {
		if w.ExternalID == ws.String() {
			mine = append(mine, w)
		}
	}
	if len(mine) != 1 || mine[0].Slug != "fos-"+ws.String() || mine[0].Name != "Links Co" {
		t.Fatalf("oe workspaces %+v", mine)
	}
	// The key is sealed, and opens this workspace only.
	ctx := platform.JobScope(context.Background(), ws, "test")
	api, oeWS, err := e.links.OE(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := api.Ingest(ctx, oeWS, oe.IngestInput{Text: "hello"}); err != nil {
		t.Fatalf("scoped ingest: %v", err)
	}
	if _, err := api.Search(ctx, "default", oe.SearchQuery{Q: "x"}); oe.StatusOf(err) != 403 {
		t.Fatalf("scoped key reached another workspace: %v", err)
	}
	var plain int
	_ = e.pool.QueryRow(context.Background(), `SELECT count(*) FROM fos_workspace_secrets WHERE workspace_id = $1 AND position('oe_' in convert_from(ciphertext, 'SQL_ASCII')) > 0`, ws).Scan(&plain)
	if plain != 0 {
		t.Fatal("the OE key is stored in the clear")
	}
	// The hook wrote an activity row.
	var acts int
	_ = e.pool.QueryRow(context.Background(), `SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND type = 'links.ready'`, ws).Scan(&acts)
	if acts != 1 {
		t.Fatalf("activity rows %d", acts)
	}
}

func TestRepairFixesDeletedLink(t *testing.T) {
	e := newLenv(t, map[string]string{"FOS_FAKES": "oe,cintel"})
	u := fostest.NewUser(t, e.pool, "repair")
	ws := fostest.NewWorkspace(t, e.pool, u, "Repair Co")
	e.firstRequest(t, u, ws)
	before, _ := e.row(t, ws)
	f := fakeOE(t, e)
	repair := links.From(e.d).Handler()
	ctx := context.Background()

	// 1. The link row is deleted: repair brings it back on the same OE
	//    workspace (found by external_id, not duplicated).
	if _, err := e.pool.Exec(ctx, `DELETE FROM fos_service_links WHERE workspace_id = $1`, ws); err != nil {
		t.Fatal(err)
	}
	out, err := repair(ctx, map[string]interface{}{})
	if err != nil {
		t.Fatal(err)
	}
	if sum, ok := out.(links.RepairSummary); !ok || sum.Workspaces == 0 || sum.OK == 0 {
		t.Fatalf("summary %+v", out)
	}
	after, ok := e.row(t, ws)
	if !ok || after.State != links.StateOK || deref(after.OEWorkspaceID) != deref(before.OEWorkspaceID) || after.RepairedAt == nil {
		t.Fatalf("after repair %+v", after)
	}
	count := 0
	for _, w := range f.Workspaces() {
		if w.ExternalID == ws.String() {
			count++
		}
	}
	if count != 1 {
		t.Fatalf("repair made %d OE workspaces", count)
	}

	// 2. The stored key is revoked in OE: repair mints a new one.
	jctx := platform.JobScope(ctx, ws, "test")
	oldKey, _, _ := e.d.Secrets.Get(jctx, links.SecretSlug, links.SecretName)
	f.RevokeKey(oldKey)
	if _, err := repair(ctx, map[string]interface{}{"workspace_id": ws.String()}); err != nil {
		t.Fatal(err)
	}
	newKey, meta, _ := e.d.Secrets.Get(jctx, links.SecretSlug, links.SecretName)
	if newKey == oldKey || meta.VerifiedAt == nil {
		t.Fatal("revoked key not replaced")
	}

	// 3. The OE workspace itself is gone: repair recreates it.
	f.DeleteWorkspace(deref(after.OEWorkspaceID))
	if _, err := repair(ctx, map[string]interface{}{"workspace_id": ws.String()}); err != nil {
		t.Fatal(err)
	}
	l, _ := e.row(t, ws)
	api, oeWS, err := e.links.OE(jctx)
	if err != nil || l.State != links.StateOK {
		t.Fatalf("after recreate %+v %v", l, err)
	}
	if _, err := api.Ingest(jctx, oeWS, oe.IngestInput{Text: "back"}); err != nil {
		t.Fatalf("recreated workspace: %v", err)
	}

	// 4. The secret is deleted: the next use mints again without repair.
	_ = e.d.Secrets.Delete(jctx, links.SecretSlug, links.SecretName)
	if _, err := e.links.Ensure(jctx, false); err != nil {
		t.Fatal(err)
	}
	if _, _, err := e.d.Secrets.Get(jctx, links.SecretSlug, links.SecretName); err != nil {
		t.Fatalf("secret not re-minted: %v", err)
	}
}

func TestLinksDegradedWithoutServices(t *testing.T) {
	e := newLenv(t, nil)
	u := fostest.NewUser(t, e.pool, "noservices")
	ws := fostest.NewWorkspace(t, e.pool, u, "Bare")
	e.firstRequest(t, u, ws)
	l, ok := e.row(t, ws)
	if !ok || l.State != links.StateDegraded || !strings.Contains(deref(l.LastError), "OptimalEngine is not set up") || l.OEWorkspaceID != nil {
		t.Fatalf("link %+v", l)
	}
	sc, _ := cintel.From(e.d).(*cintel.Scoped)
	if sc == nil || sc.Configured(platform.JobScope(context.Background(), ws, "test")) || l.CintelWorkspaceID != nil {
		t.Fatal("CINTEL linked before P7")
	}
	_, _, err := e.links.OE(platform.JobScope(context.Background(), ws, "test"))
	if pe, ok := err.(*platform.Error); !ok || pe.Status != 503 {
		t.Fatalf("OE accessor without OE: %v", err)
	}
}

func TestRepairJobRegistersAndSchedules(t *testing.T) {
	e := newLenv(t, map[string]string{"FOS_FAKES": "oe"})
	founderos.Install(e.d)
	got := map[string]bool{}
	type jobHandler func(context.Context, map[string]interface{}) (interface{}, error)
	founderos.RegisterJobs(func(name string, h jobHandler) { got[name] = h != nil })
	if !got[links.JobType] {
		t.Fatalf("registered %v", got)
	}
	ctx := context.Background()
	for i := 0; i < 2; i++ {
		if err := links.EnsureSchedule(ctx, e.pool); err != nil {
			t.Fatal(err)
		}
	}
	var n int
	var cron string
	if err := e.pool.QueryRow(ctx, `SELECT count(*), max(cron_expression) FROM scheduled_jobs WHERE job_type = $1`, links.JobType).Scan(&n, &cron); err != nil || n != 1 || cron != links.RepairCron {
		t.Fatalf("scheduled %d %q %v", n, cron, err)
	}
}

func TestLinksAgainstLiveOE(t *testing.T) {
	url, key := fostest.LiveOE(t)
	e := newLenv(t, map[string]string{"OPTIMAL_ENGINE_URL": url, "OPTIMAL_BOOTSTRAP_KEY": key, "FOS_FAKES": "cintel"})
	u := fostest.NewUser(t, e.pool, "live")
	ws := fostest.NewWorkspace(t, e.pool, u, "Live Co")
	e.firstRequest(t, u, ws)
	l, ok := e.row(t, ws)
	if !ok || l.State != links.StateOK || l.OEWorkspaceID == nil {
		t.Fatalf("live link %+v (%s)", l, deref(l.LastError))
	}
	t.Cleanup(func() { fostest.ArchiveOEWorkspace(url, key, *l.OEWorkspaceID) })
	ctx := platform.JobScope(context.Background(), ws, "test")
	api, oeWS, err := e.links.OE(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := api.Ingest(ctx, oeWS, oe.IngestInput{Text: "Live link note for " + ws.String(), Title: "Live"}); err != nil {
		t.Fatalf("ingest through the scoped key: %v", err)
	}
	if _, err := api.Search(ctx, "default", oe.SearchQuery{Q: "x"}); oe.StatusOf(err) != 403 {
		t.Fatalf("live scoped key reached the default workspace: %v", err)
	}
	// Delete the link row; repair restores it on the same OE workspace.
	if _, err := e.pool.Exec(context.Background(), `DELETE FROM fos_service_links WHERE workspace_id = $1`, ws); err != nil {
		t.Fatal(err)
	}
	if _, err := links.From(e.d).Handler()(context.Background(), map[string]interface{}{"workspace_id": ws.String()}); err != nil {
		t.Fatal(err)
	}
	again, ok := e.row(t, ws)
	if !ok || again.State != links.StateOK || deref(again.OEWorkspaceID) != *l.OEWorkspaceID || again.RepairedAt == nil {
		t.Fatalf("live repair %+v (%s)", again, deref(again.LastError))
	}
}
