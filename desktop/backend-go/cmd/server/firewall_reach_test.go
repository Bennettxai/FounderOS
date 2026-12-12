package main

// FounderOS 2.1 W01-SEC-15c: which upstream handlers a request can reach
// through the route firewall. security-scan semgrep reports its findings in
// upstream handler code (internal/handlers) only inside a function that
// serves an allowed route, or that serves no route at all (a helper, which
// may be called from anywhere); a function that serves only routes the
// firewall blocks is unreachable, and the scan counts it instead. With
// FOS_FIREWALL_REACH_OUT set, this test writes that split as JSON for the
// scan; without it, it only checks the split is real.

import (
	"encoding/json"
	"os"
	"regexp"
	"sort"
	"strings"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/firewall"
)

// HandlerRef is one Go function a route ends in: its package directory
// relative to the module (internal/handlers), the receiver type without the
// pointer (Handlers), and the function name. A closure is attributed to the
// function it was written in.
type HandlerRef struct {
	Pkg  string `json:"pkg"`
	Recv string `json:"recv,omitempty"`
	Func string `json:"func"`
}

func (h HandlerRef) key() string { return h.Pkg + ":" + h.Recv + "." + h.Func }

var closureSuffix = regexp.MustCompile(`(\.func\d+|\.\d+)+$`)

// parseHandlerName turns gin's handler name, the runtime name of the last
// handler (github.com/rhl/businessos-backend/internal/handlers.(*Handlers).GetX-fm,
// or ...handlers.RegisterX.func1 for a closure), into a HandlerRef.
func parseHandlerName(name string) (HandlerRef, bool) {
	i := strings.Index(name, "/internal/")
	if i < 0 {
		return HandlerRef{}, false
	}
	rest := name[i+1:] // internal/handlers.(*Handlers).GetX-fm
	slash := strings.LastIndex(rest, "/")
	dot := strings.Index(rest[slash+1:], ".")
	if dot < 0 {
		return HandlerRef{}, false
	}
	pkg, sym := rest[:slash+1+dot], rest[slash+1+dot+1:]
	sym = strings.TrimSuffix(sym, "-fm")
	sym = closureSuffix.ReplaceAllString(sym, "")
	ref := HandlerRef{Pkg: pkg}
	if strings.HasPrefix(sym, "(") {
		end := strings.Index(sym, ")")
		if end < 0 || end+2 > len(sym) {
			return HandlerRef{}, false
		}
		ref.Recv = strings.TrimPrefix(sym[1:end], "*")
		sym = sym[end+2:]
	} else if j := strings.Index(sym, "."); j > 0 && sym[0] >= 'A' && sym[0] <= 'Z' && !strings.HasPrefix(sym[j+1:], "func") {
		// A value receiver: Type.Method.
		ref.Recv, sym = sym[:j], sym[j+1:]
	}
	if k := strings.Index(sym, "."); k >= 0 {
		sym = sym[:k]
	}
	ref.Func = sym
	return ref, ref.Func != ""
}

func TestParseHandlerName(t *testing.T) {
	for name, want := range map[string]HandlerRef{
		"github.com/rhl/businessos-backend/internal/handlers.(*Handlers).GetProject-fm":        {Pkg: "internal/handlers", Recv: "Handlers", Func: "GetProject"},
		"github.com/rhl/businessos-backend/internal/handlers.(*CRMHandler).ListDeals-fm":       {Pkg: "internal/handlers", Recv: "CRMHandler", Func: "ListDeals"},
		"github.com/rhl/businessos-backend/internal/handlers.RegisterOSARoutes.func3":          {Pkg: "internal/handlers", Func: "RegisterOSARoutes"},
		"github.com/rhl/businessos-backend/internal/handlers.(*Handlers).Routes.func1.2":       {Pkg: "internal/handlers", Recv: "Handlers", Func: "Routes"},
		"github.com/rhl/businessos-backend/internal/founderos/platform.(*Routes).Handle.func1": {Pkg: "internal/founderos/platform", Recv: "Routes", Func: "Handle"},
		"main.newHealthHandler.func1": {},
	} {
		got, ok := parseHandlerName(name)
		if want.Func == "" {
			if ok {
				t.Errorf("%s: parsed %+v, want no ref", name, got)
			}
			continue
		}
		if !ok || got != want {
			t.Errorf("%s: %+v (ok=%v), want %+v", name, got, ok, want)
		}
	}
}

func TestFirewallReachableHandlers(t *testing.T) {
	r, _, _, _ := realRouter(t, false)
	allow := firewall.Default()
	type route struct {
		Method  string     `json:"method"`
		Path    string     `json:"path"`
		Allowed bool       `json:"allowed"`
		Handler HandlerRef `json:"handler"`
	}
	allowed, blocked := map[string]HandlerRef{}, map[string]HandlerRef{}
	var routes []route
	for _, rt := range r.Routes() {
		ref, ok := parseHandlerName(rt.Handler)
		if !ok {
			continue
		}
		ok = allow.Allows(rt.Method, rt.Path)
		if ok {
			allowed[ref.key()] = ref
		} else {
			blocked[ref.key()] = ref
		}
		routes = append(routes, route{rt.Method, rt.Path, ok, ref})
	}
	upstream := func(m map[string]HandlerRef) int {
		n := 0
		for _, h := range m {
			if h.Pkg == "internal/handlers" {
				n++
			}
		}
		return n
	}
	// The real router has about 1,200 upstream routes and a few dozen
	// allowed ones; both sides must be there or the split proves nothing.
	if upstream(allowed) < 5 || upstream(blocked) < 200 {
		t.Fatalf("upstream handlers: %d allowed, %d blocked; is the real router built?", upstream(allowed), upstream(blocked))
	}
	t.Logf("upstream handler functions: %d serve an allowed route, %d serve only blocked routes", upstream(allowed), upstream(blocked))
	out := os.Getenv("FOS_FIREWALL_REACH_OUT")
	if out == "" {
		return
	}
	list := func(m map[string]HandlerRef) []HandlerRef {
		l := make([]HandlerRef, 0, len(m))
		for _, h := range m {
			l = append(l, h)
		}
		sort.Slice(l, func(i, j int) bool { return l[i].key() < l[j].key() })
		return l
	}
	sort.Slice(routes, func(i, j int) bool { return routes[i].Path+routes[i].Method < routes[j].Path+routes[j].Method })
	body, err := json.MarshalIndent(map[string]any{"allowed": list(allowed), "blocked": list(blocked), "routes": routes}, "", " ")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(out, body, 0o600); err != nil {
		t.Fatal(err)
	}
}
