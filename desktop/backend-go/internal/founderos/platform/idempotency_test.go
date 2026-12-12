package platform

import (
	"net/http"
	"sync/atomic"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestIdempotencyReplaysAndRefusesReuse(t *testing.T) {
	e := newEnv(t)
	a, b := e.tenant("idem-a"), e.tenant("idem-b")
	var calls atomic.Int32
	e.d.Routes.Handle(e.d.Routes.Session(), http.MethodPost, "/test/things", RouteOpt{Role: RoleMember, Idempotent: true}, func(c *gin.Context) {
		n := calls.Add(1)
		c.JSON(http.StatusCreated, gin.H{"n": n})
	})
	path := "/api/v1/fos/test/things"
	key := map[string]string{IdempotencyHeader: "create-1"}

	r1 := e.do(http.MethodPost, path, &a.owner, a.ws, map[string]string{"name": "x"}, key)
	r2 := e.do(http.MethodPost, path, &a.owner, a.ws, map[string]string{"name": "x"}, key)
	if r1.code != 201 || r2.code != 201 || string(r1.body) != string(r2.body) || r2.hdr.Get("Idempotent-Replayed") != "true" {
		t.Fatalf("replay: %d %s / %d %s", r1.code, r1.body, r2.code, r2.body)
	}
	if calls.Load() != 1 {
		t.Fatalf("handler ran %d times", calls.Load())
	}
	r3 := e.do(http.MethodPost, path, &a.owner, a.ws, map[string]string{"name": "y"}, key)
	if r3.code != 409 || r3.errCode(t) != "idempotency_key_reused" {
		t.Fatalf("reuse: %d %s", r3.code, r3.body)
	}
	// Keys are per workspace: B's request with the same key runs.
	r4 := e.do(http.MethodPost, path, &b.owner, b.ws, map[string]string{"name": "x"}, key)
	if r4.code != 201 || calls.Load() != 2 {
		t.Fatalf("other workspace: %d calls=%d", r4.code, calls.Load())
	}
	// No key: runs every time.
	e.do(http.MethodPost, path, &a.owner, a.ws, nil, nil)
	if calls.Load() != 3 {
		t.Fatal("request without a key was deduplicated")
	}
}
