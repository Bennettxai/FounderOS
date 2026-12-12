package founderos_test

// FounderOS 2.1 W01-SEC-03e: the tenancy fuzzer (research 06 §4.2). With a
// pool of one or two connections on the fos_app login, 32 goroutines
// alternate between workspaces A and B over random session routes at once.
// Every connection is reused across workspaces constantly, so a setting that
// leaked from one transaction to the next, or a query that ran outside the
// workspace transaction, shows up as the other workspace's data. Every
// response and every written (RETURNING) row must belong to the caller.

import (
	"context"
	"encoding/json"
	"fmt"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/middleware"
)

// fuzzSkip are GET session routes the fuzzer doesn't call, with the reason.
var fuzzSkip = map[string]string{
	"/api/v1/fos/events":         "an SSE stream: it never ends (the tenancy suite covers it)",
	"/api/v1/fos/studio/events":  "an SSE stream",
	"/api/v1/fos/brain/events":   "an SSE stream",
	"/api/v1/fos/compute/events": "an SSE stream",
}

func TestTenancyFuzzerSmallPool(t *testing.T) {
	for _, size := range []int32{1, 2} {
		t.Run(fmt.Sprintf("pool=%d", size), func(t *testing.T) { fuzzTenancy(t, size) })
	}
}

type fuzzWS struct {
	id     uuid.UUID
	owner  fostest.User
	marker string
}

func fuzzTenancy(t *testing.T, size int32) {
	gin.SetMode(gin.TestMode)
	owner := fostest.DB(t)
	ctx := context.Background()
	cfgPool, err := pgxpool.ParseConfig(fostest.RoleURL(owner.Config().ConnConfig.Database, fostest.RoleApp))
	if err != nil {
		t.Fatal(err)
	}
	cfgPool.MaxConns = size
	small, err := pgxpool.NewWithConfig(ctx, cfgPool)
	if err != nil {
		t.Fatal(err)
	}
	defer small.Close()

	cfg := platform.ConfigFrom(func(k string) string {
		if k == "FOS_FAKES" {
			return strings.Join(platform.KnownFakes, ",")
		}
		return ""
	})
	cfg.StorageDir = t.TempDir()
	cfg.SecretKey = "w01-fuzz-secret"
	d := founderos.Build(cfg, small, nil)
	e := gin.New()
	founderos.RegisterRoutes(e.Group("/api/v1"), middleware.AuthMiddleware(fostest.UpstreamFor(t, owner)), d)

	var ws [2]fuzzWS
	for i, name := range []string{"A", "B"} {
		u := fostest.NewUser(t, owner, "fuzz-"+name)
		id := fostest.NewWorkspace(t, owner, u, "fuzz "+name)
		marker := fmt.Sprintf("FZ%s%d", name, rand.Int63())
		// Data in every workspace, so a leak has something to show.
		for j := 0; j < 3; j++ {
			if _, err := owner.Exec(ctx, `INSERT INTO fos_departments (workspace_id, name, slug) VALUES ($1, $2, $3)`,
				id, fmt.Sprintf("%s dept %d", marker, j), fmt.Sprintf("fz-%d", j)); err != nil {
				t.Fatal(err)
			}
		}
		if _, err := owner.Exec(ctx, `INSERT INTO fos_threads (workspace_id, kind, title) VALUES ($1, 'team', $2)`, id, marker+" thread"); err != nil {
			t.Fatal(err)
		}
		ws[i] = fuzzWS{id: id, owner: u, marker: marker}
	}

	var routes []string
	for _, ri := range d.Routes.All() {
		if ri.Kind != platform.KindSession || ri.Method != http.MethodGet || strings.Contains(ri.Path, ":") || strings.Contains(ri.Path, "*") {
			continue
		}
		if fuzzSkip[ri.Path] != "" || strings.HasSuffix(ri.Path, "/stream") || strings.HasSuffix(ri.Path, "/events") {
			continue
		}
		routes = append(routes, ri.Path)
	}
	if len(routes) < 40 {
		t.Fatalf("only %d session GET routes to fuzz", len(routes))
	}

	const workers, rounds = 32, 10
	var ok200, total, writes atomic.Int64
	var mu sync.Mutex
	var leaks []string
	created := map[string]int{} // department id -> workspace index
	var leakOnce sync.Once
	var firstWriteErr string
	leak := func(f string, a ...any) {
		mu.Lock()
		defer mu.Unlock()
		if len(leaks) < 20 {
			leaks = append(leaks, fmt.Sprintf(f, a...))
		}
	}

	var wg sync.WaitGroup
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func(w int) {
			defer wg.Done()
			rng := rand.New(rand.NewSource(int64(w) * 7919))
			for r := 0; r < rounds; r++ {
				me, other := ws[(w+r)%2], ws[(w+r+1)%2]
				var method, path, body string
				if r%4 == 3 {
					method, path = http.MethodPost, "/api/v1/fos/settings/departments"
					body = fmt.Sprintf(`{"name":"%s w%d r%d","colour_token":"chart-1"}`, me.marker, w, r)
				} else {
					method, path = http.MethodGet, routes[rng.Intn(len(routes))]
				}
				rctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
				req := httptest.NewRequest(method, path, strings.NewReader(body)).WithContext(rctx)
				req.Header.Set("Content-Type", "application/json")
				req.Header.Set(platform.WorkspaceHeader, me.id.String())
				req.Header.Set("Idempotency-Key", uuid.NewString())
				req.AddCookie(me.owner.Cookie())
				rec := httptest.NewRecorder()
				e.ServeHTTP(rec, req)
				cancel()
				total.Add(1)
				out := rec.Body.String()
				if strings.Contains(out, other.id.String()) || strings.Contains(out, other.marker) {
					leak("%s %s as workspace %s answered %d with the other workspace's data", method, path, me.marker[:3], rec.Code)
				}
				if rec.Code == http.StatusOK || rec.Code == http.StatusCreated {
					ok200.Add(1)
				}
				if method == http.MethodPost && rec.Code >= 300 {
					leakOnce.Do(func() { firstWriteErr = fmt.Sprintf("%d %s", rec.Code, out) })
				}
				if method == http.MethodPost && rec.Code < 300 {
					var dep struct {
						ID string `json:"id"`
					}
					if err := json.Unmarshal(rec.Body.Bytes(), &dep); err == nil && dep.ID != "" {
						writes.Add(1)
						mu.Lock()
						created[dep.ID] = (w + r) % 2
						mu.Unlock()
					}
				}
			}
		}(w)
	}
	wg.Wait()
	for _, l := range leaks {
		t.Error(l)
	}

	// Every row written during the run (the RETURNING rows above) sits in
	// the workspace that wrote it, read back as the owner.
	for id, i := range created {
		var got uuid.UUID
		var name string
		if err := owner.QueryRow(ctx, `SELECT workspace_id, name FROM fos_departments WHERE id = $1`, id).Scan(&got, &name); err != nil {
			t.Errorf("department %s written in the run is missing: %v", id, err)
			continue
		}
		if got != ws[i].id || !strings.HasPrefix(name, ws[i].marker) {
			t.Errorf("department %s (%q) was written by workspace %s but sits in %s", id, name, ws[i].marker[:3], got)
		}
	}
	// No department carries the other workspace's marker.
	for i := range ws {
		var n int
		if err := owner.QueryRow(ctx, `SELECT count(*) FROM fos_departments WHERE workspace_id = $1 AND name LIKE $2`,
			ws[i].id, ws[1-i].marker+"%").Scan(&n); err != nil || n != 0 {
			t.Errorf("workspace %s holds %d of the other's departments (%v)", ws[i].marker[:3], n, err)
		}
	}
	t.Logf("pool=%d: %d requests over %d routes, %d answered 2xx, %d writes checked", size, total.Load(), len(routes), ok200.Load(), writes.Load())
	if ok200.Load() < total.Load()/2 || writes.Load() < workers/2 {
		t.Fatalf("too few successful calls to prove anything: %d of %d 2xx, %d writes (first failed write: %s)", ok200.Load(), total.Load(), writes.Load(), firstWriteErr)
	}
}
