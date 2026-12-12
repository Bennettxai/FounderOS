package founderos_test

// W12-04, W12-05, W12-07 and W01-SEC-10b/c/e: source scans over every
// non-test file under internal/founderos.
//
//   - TestNoBootTimeFakeSwitch: nothing outside platform/clients.go asks
//     Config.Fake (or any .Fake("<slug>")) or reads Config.Fakes: every
//     service resolves per scope through platform.Clients.
//   - TestNoUnguardedClient / TestEveryOutboundClientUsesGuardedTransport:
//     no http.Client literal, http.DefaultClient, http.DefaultTransport,
//     net.Dial, net.Dialer literal, RedactingClient call or websocket dialer
//     without the guarded dial outside platform, except the listed files.
//   - TestEveryJobDeclaresDemoPolicy / TestJobsSkipDemoWorkspaces: every job
//     name a JobScope or eachWorkspace call uses has a demo policy.

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// unguardedOK are files allowed a raw client construct, with the reason.
var unguardedOK = map[string]string{
	"brain/fetch/fetch.go": "the Brain's SSRF-safe URL reader: its own dialer (public addresses only, checked at dial time) under platform.OutboundWrap, so a demo scope is refused before any dial",
	// 2.2 C-50: the same pattern and the same policy (fetch.Public), for one header-only GET.
	"canvas/embed.go": "C's embed check: one GET reading frame headers through the Brain's URL guard (fetch.Public checked at dial time on every hop, no proxy, at most 3 redirects) under platform.OutboundWrap(\"fetch\"), so a demo scope is refused before any dial",
	"fostest/oe.go":        "test helper package (fostest): talks to a local OptimalEngine in tests only; never built into the server",
	// W13 (in progress, not W12's files): Canopy's proxy and client. W12-29
	// moves them onto platform.OutboundClient when the canopy slug lands
	// with its fake (P7); until then Canopy is hidden in demo workspaces.
	"canopy/proxy.go":   "W13 in progress: moves to OutboundClient with the canopy slug (W12-29, P7)",
	"canopy/service.go": "W13 in progress: moves to OutboundClient with the canopy slug (W12-29, P7)",
}

type srcFile struct {
	rel  string
	file *ast.File
	fset *token.FileSet
}

func founderosFiles(t *testing.T) []srcFile {
	t.Helper()
	root, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	var out []srcFile
	err = filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			if d.Name() == "testdata" {
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(p, ".go") || strings.HasSuffix(p, "_test.go") {
			return nil
		}
		fset := token.NewFileSet()
		f, err := parser.ParseFile(fset, p, nil, parser.SkipObjectResolution)
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(root, p)
		out = append(out, srcFile{rel: filepath.ToSlash(rel), file: f, fset: fset})
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(out) < 100 {
		t.Fatalf("only %d files scanned", len(out))
	}
	return out
}

func importName(f *ast.File, path string) string {
	for _, im := range f.Imports {
		p, _ := strconv.Unquote(im.Path.Value)
		if p != path {
			continue
		}
		if im.Name != nil {
			return im.Name.Name
		}
		return filepath.Base(p)
	}
	return ""
}

func isSel(e ast.Expr, pkg, name string) bool {
	s, ok := e.(*ast.SelectorExpr)
	if !ok || s.Sel.Name != name {
		return false
	}
	id, ok := s.X.(*ast.Ident)
	return ok && pkg != "" && id.Name == pkg
}

// TestNoBootTimeFakeSwitch (W12-04): no .Fake("<slug>") and no .Fakes
// outside platform/clients.go and platform/config.go (which parses
// FOS_FAKES).
func TestNoBootTimeFakeSwitch(t *testing.T) {
	var bad []string
	for _, sf := range founderosFiles(t) {
		if sf.rel == "platform/clients.go" || sf.rel == "platform/config.go" {
			continue
		}
		ast.Inspect(sf.file, func(n ast.Node) bool {
			switch x := n.(type) {
			case *ast.CallExpr:
				if s, ok := x.Fun.(*ast.SelectorExpr); ok && s.Sel.Name == "Fake" && len(x.Args) == 1 {
					if _, lit := x.Args[0].(*ast.BasicLit); lit {
						bad = append(bad, sf.fset.Position(x.Pos()).String()+": "+s.Sel.Name+"(\"…\") is a boot-time fake switch; use d.Clients.UseFake(ctx, slug)")
					}
				}
			case *ast.SelectorExpr:
				if x.Sel.Name == "Fakes" {
					if inner, ok := x.X.(*ast.SelectorExpr); ok && inner.Sel.Name == "Config" {
						bad = append(bad, sf.fset.Position(x.Pos()).String()+": Config.Fakes read outside platform")
					}
				}
			}
			return true
		})
	}
	sort.Strings(bad)
	for _, b := range bad {
		t.Error(b)
	}
}

// TestNoUnguardedClient (W12-05): every outbound connection is built by
// platform.OutboundClient, OutboundWrap, InProcessClient or platform.Dial.
func TestNoUnguardedClient(t *testing.T) {
	var bad []string
	for _, sf := range founderosFiles(t) {
		if strings.HasPrefix(sf.rel, "platform/") || unguardedOK[sf.rel] != "" {
			continue
		}
		httpPkg := importName(sf.file, "net/http")
		netPkg := importName(sf.file, "net")
		wsPkg := importName(sf.file, "github.com/gorilla/websocket")
		pos := func(n ast.Node) string { return sf.fset.Position(n.Pos()).String() }
		ast.Inspect(sf.file, func(n ast.Node) bool {
			switch x := n.(type) {
			case *ast.CompositeLit:
				switch {
				case isSel(x.Type, httpPkg, "Client"):
					bad = append(bad, pos(x)+": http.Client literal; use platform.OutboundClient(slug, timeout)")
				case isSel(x.Type, httpPkg, "Transport"):
					bad = append(bad, pos(x)+": http.Transport literal; use platform.OutboundTransport")
				case isSel(x.Type, netPkg, "Dialer"):
					bad = append(bad, pos(x)+": net.Dialer literal; use platform.DialContext")
				case isSel(x.Type, wsPkg, "Dialer"):
					guarded := false
					for _, el := range x.Elts {
						if kv, ok := el.(*ast.KeyValueExpr); ok {
							if k, ok := kv.Key.(*ast.Ident); ok && k.Name == "NetDialContext" && isSel(kv.Value, "platform", "DialContext") {
								guarded = true
							}
						}
					}
					if !guarded {
						bad = append(bad, pos(x)+": websocket.Dialer without NetDialContext: platform.DialContext")
					}
				}
			case *ast.SelectorExpr:
				if isSel(x, httpPkg, "DefaultClient") || isSel(x, httpPkg, "DefaultTransport") {
					bad = append(bad, pos(x)+": "+httpPkg+"."+x.Sel.Name+" bypasses the egress guard")
				}
				if isSel(x, netPkg, "Dial") || isSel(x, netPkg, "DialTimeout") || isSel(x, httpPkg, "Get") || isSel(x, httpPkg, "Post") {
					bad = append(bad, pos(x)+": "+x.Sel.Name+" bypasses the egress guard")
				}
			case *ast.CallExpr:
				if isSel(x.Fun, "platform", "RedactingClient") {
					bad = append(bad, pos(x)+": RedactingClient outside platform; OutboundClient already redacts")
				}
			}
			return true
		})
	}
	sort.Strings(bad)
	for _, b := range bad {
		t.Error(b)
	}
	for f, why := range unguardedOK {
		t.Logf("allowed: %s: %s", f, why)
	}
}

// TestEveryOutboundClientUsesGuardedTransport is W01-SEC-10c's name.
func TestEveryOutboundClientUsesGuardedTransport(t *testing.T) { TestNoUnguardedClient(t) }

// jobNames collects every job name passed to JobScope (third argument) or
// an eachWorkspace helper (second argument), resolving string constants.
func jobNames(t *testing.T) map[string][]string {
	files := founderosFiles(t)
	consts := map[string]string{} // "<dir>.<Name>" and "<pkg>.<Name>" -> value
	for _, sf := range files {
		dir := filepath.Base(filepath.Dir(sf.rel))
		if !strings.Contains(sf.rel, "/") {
			dir = "founderos"
		}
		for _, d := range sf.file.Decls {
			g, ok := d.(*ast.GenDecl)
			if !ok || g.Tok != token.CONST {
				continue
			}
			for _, sp := range g.Specs {
				vs := sp.(*ast.ValueSpec)
				for i, n := range vs.Names {
					if i < len(vs.Values) {
						if bl, ok := vs.Values[i].(*ast.BasicLit); ok && bl.Kind == token.STRING {
							v, _ := strconv.Unquote(bl.Value)
							consts[dir+"."+n.Name] = v
							consts[sf.file.Name.Name+"."+n.Name] = v
						}
					}
				}
			}
		}
	}
	out := map[string][]string{}
	for _, sf := range files {
		dir := filepath.Base(filepath.Dir(sf.rel))
		if !strings.Contains(sf.rel, "/") {
			dir = "founderos"
		}
		resolve := func(e ast.Expr) (string, bool) {
			switch v := e.(type) {
			case *ast.BasicLit:
				s, err := strconv.Unquote(v.Value)
				return s, err == nil
			case *ast.Ident:
				s, ok := consts[dir+"."+v.Name]
				return s, ok
			case *ast.SelectorExpr:
				if id, ok := v.X.(*ast.Ident); ok {
					s, ok := consts[id.Name+"."+v.Sel.Name]
					return s, ok
				}
			}
			return "", false
		}
		ast.Inspect(sf.file, func(n ast.Node) bool {
			c, ok := n.(*ast.CallExpr)
			if !ok {
				return true
			}
			var name ast.Expr
			switch f := c.Fun.(type) {
			case *ast.SelectorExpr:
				if f.Sel.Name == "JobScope" && len(c.Args) == 3 {
					name = c.Args[2]
				}
				if f.Sel.Name == "eachWorkspace" && len(c.Args) >= 2 {
					name = c.Args[1]
				}
				if f.Sel.Name == "OnWorkspaceSeen" && len(c.Args) == 2 {
					name = c.Args[0]
				}
			case *ast.Ident:
				if f.Name == "JobScope" && len(c.Args) == 3 {
					name = c.Args[2]
				}
			}
			if name == nil {
				return true
			}
			at := sf.fset.Position(c.Pos()).String()
			if id, ok := name.(*ast.Ident); ok && (id.Name == "job" || id.Name == "name") {
				return true // a helper's own parameter; its callers are scanned
			}
			if se, ok := name.(*ast.SelectorExpr); ok && se.Sel.Name == "name" && sf.rel == "platform/services.go" {
				return true // the workspace-seen hook's own name; OnWorkspaceSeen calls are scanned
			}
			if v, ok := resolve(name); ok {
				out[v] = append(out[v], at)
			} else {
				out["<unresolved>"] = append(out["<unresolved>"], at)
			}
			return true
		})
	}
	return out
}

// TestEveryJobDeclaresDemoPolicy (W12-07).
func TestEveryJobDeclaresDemoPolicy(t *testing.T) {
	names := jobNames(t)
	if len(names) < 20 {
		t.Fatalf("only %d job names found", len(names))
	}
	keys := make([]string, 0, len(names))
	for k := range names {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		if k == "<unresolved>" {
			t.Errorf("job names the scan can't resolve to a constant: %v", names[k])
			continue
		}
		if _, ok := platform.DeclaredJobPolicy(k); !ok {
			t.Errorf("job %q (used at %v) declares no demo policy in platform/jobs.go", k, names[k])
		}
	}
	// The queued job types bootstrap registers are declared too.
	for _, k := range []string{"fos-links-repair", "fos-connections-check", "fos.agent_schedule", "fos-thread-commit"} {
		if _, ok := platform.DeclaredJobPolicy(k); !ok {
			t.Errorf("queued job type %q has no demo policy", k)
		}
	}
}

// TestJobsSkipDemoWorkspaces (W01-SEC-10e): the real-provider jobs are skip.
func TestJobsSkipDemoWorkspaces(t *testing.T) {
	for _, k := range []string{"fos-usage-miosa-pull", "fos-usage-credits", "fos-usage-billing-sync", "fos-hooks-stripe",
		"fos-oe-commit-retry", "fos-links-repair", "fos-connections-check", "fos-studio-drive-scan", "burn.local", "import:glados"} {
		if p, ok := platform.DeclaredJobPolicy(k); !ok || p != platform.DemoSkip {
			t.Errorf("%s: policy %q, want skip", k, p)
		}
	}
}
