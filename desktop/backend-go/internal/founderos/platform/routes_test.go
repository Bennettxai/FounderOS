package platform

import (
	"net/http"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

func mustPanic(t *testing.T, want string, f func()) {
	t.Helper()
	defer func() {
		r := recover()
		if r == nil {
			t.Fatalf("no panic, want one mentioning %q", want)
		}
		if msg, _ := r.(string); !strings.Contains(msg, want) {
			t.Fatalf("panic %q, want one mentioning %q", r, want)
		}
	}()
	f()
}

func registry() (*Deps, *gin.RouterGroup) {
	d := NewDeps(ConfigFrom(func(string) string { return "" }), nil, nil, nil)
	e := gin.New()
	api := e.Group("/api/v1")
	session := api.Group("/fos")
	public := api.Group("/fos")
	d.Routes.Mount(session, api.Group("/fos-worker"), api.Group("/fos-hooks"), public)
	d.Routes.MountPublic(public, api.Group("/fos"))
	return d, session
}

// TestRouteNeedsMinRole: a session route without a minimum role panics at
// boot (default-deny, M12 §5.1); with one, it lands in the matrix with its
// perm, module, role and class.
func TestRouteNeedsMinRole(t *testing.T) {
	d, g := registry()
	noop := func(c *gin.Context) {}
	mustPanic(t, "declares no minimum role", func() {
		d.Routes.Handle(g, http.MethodGet, "/settings/things", RouteOpt{}, noop)
	})
	mustPanic(t, "declares no minimum role", func() {
		d.Routes.Route(g, R{Method: http.MethodPost, Path: "/settings/things"}, noop)
	})
	mustPanic(t, "bad perm", func() {
		d.Routes.Route(g, R{Method: http.MethodGet, Path: "/settings/x", Perm: "Bad Perm", Min: RoleMember}, noop)
	})
	d.Routes.Route(g, R{Method: http.MethodDelete, Path: "/settings/things/:id", Perm: "settings.things.delete", Min: RoleAdmin, Class: ClassDestroy}, noop)
	d.Routes.Handle(g, http.MethodGet, "/studio/ideas", RouteOpt{Role: RoleMember}, noop)
	mustPanic(t, "is used by", func() {
		d.Routes.Route(g, R{Method: http.MethodGet, Path: "/settings/other", Perm: "settings.things.delete", Min: RoleMember}, noop)
	})
	mustPanic(t, "not on platform.PublicRoutes", func() {
		d.Routes.HandlePublic(http.MethodPost, "/settings/open", false, RouteOpt{}, noop)
	})
	d.Routes.HandlePublic(http.MethodPost, "/invites/peek", false, RouteOpt{Perm: "settings.invites.peek", Class: ClassRead}, noop)
	d.Tools.Declare(ToolInfo{Name: "settings_get_profile", Module: "settings", Class: ClassRead})
	mustPanic(t, "must match", func() { d.Tools.Declare(ToolInfo{Name: "settings.get", Module: "settings", Class: ClassRead}) })

	m := d.Matrix()
	got := map[string]MatrixRoute{}
	for _, r := range m.Routes {
		got[r.Method+" "+r.Path] = r
	}
	del := got["DELETE /api/v1/fos/settings/things/:id"]
	if del.Perm != "settings.things.delete" || del.Module != "settings" || del.Min == nil || *del.Min != "admin" || del.Class != ClassDestroy {
		t.Fatalf("declared route in matrix: %+v", del)
	}
	studio := got["GET /api/v1/fos/studio/ideas"]
	if studio.Perm != "studio.ideas.read" || studio.Module != "studio" || *studio.Min != "member" || studio.Class != ClassRead {
		t.Fatalf("derived route in matrix: %+v", studio)
	}
	peek := got["POST /api/v1/fos/invites/peek"]
	if peek.Kind != KindPublic || peek.Min != nil || peek.Module != "settings" {
		t.Fatalf("public route in matrix: %+v", peek)
	}
	if len(m.Tools) != 1 || m.Tools[0].Name != "settings_get_profile" {
		t.Fatalf("tools: %+v", m.Tools)
	}
}

func TestRoleOrder(t *testing.T) {
	if len(Roles) != 4 || Roles[0] != RoleOwner || Roles[3] != RoleMember {
		t.Fatalf("Roles = %v", Roles)
	}
	for i := 0; i < len(Roles)-1; i++ {
		if !Roles[i].AtLeast(Roles[i+1]) || Roles[i+1].AtLeast(Roles[i]) {
			t.Fatalf("order broken at %v", Roles[i])
		}
	}
	if _, ok := ParseMemberRole("viewer"); ok {
		t.Fatal("viewer parsed as a member role")
	}
}

func TestDerivedPerms(t *testing.T) {
	for _, c := range []struct{ method, path, want string }{
		{"GET", "/api/v1/fos/approvals", "platform.approvals.read"},
		{"GET", "/api/v1/fos/approvals/:id", "platform.approvals.get"},
		{"POST", "/api/v1/fos/lab/ideas", "contentlab.ideas.create"},
		{"GET", "/api/v1/fos/connections", "connections.connections.read"},
		{"PUT", "/api/v1/fos/connections/:slug/secrets/:name", "connections.secrets.update"},
		{"GET", "/api/v1/fos-worker/studio/jobs", "studio.worker_jobs.read"},
	} {
		if got := derivePerm(c.method, c.path, moduleForPath(c.path)); got != c.want {
			t.Errorf("%s %s: %s, want %s", c.method, c.path, got, c.want)
		}
	}
}
