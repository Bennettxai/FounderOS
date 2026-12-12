package founderos_test

// X30 (SPEC §9 P10, §6.2 "no bypass path"): every FounderOS query on
// workspace data runs inside platform.WithWorkspaceTx, as fos_app, with a
// workspace from a session, a machine token or an explicit JobScope. Since
// W01 (migration 220) FounderOS logs in as fos_app itself; a query sent
// straight to the pool still skips the workspace scope. This test parses every non-test file under
// internal/founderos and fails on:
//   - a direct use of the pool (a method call on it, or handing it to
//     anything but WithWorkspaceTx, Activity.Record or a FounderOS function
//     that takes the pool and is checked the same way) that isn't on
//     directPool with a reason;
//   - SQL in a direct-pool function that names a fos_* relation;
//   - any code outside platform/tx.go that changes the role, sets the
//     workspace setting, or turns row security off.
// The catalog side (fos_app's attributes, policies, grants) is in
// platform/x30_rls_test.go.

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// directPool lists every function that uses the pool outside a workspace
// transaction, keyed <dir>/<file>:<func>, with why it's safe. Each must touch
// only upstream tables (no RLS: scoping there is the query's WHERE) or no
// table at all.
var directPool = map[string]string{
	"platform/store.go:lookupMembership":      "RequireWorkspace's membership check before any scope exists, through the SECURITY DEFINER fos_member_role (W01-SEC-03d: fos_app sees no member rows outside a workspace)",
	"platform/deps.go:UpstreamDB":             "hands upstream's own login (bos_app) to the scheduled_jobs registrations below; that login can't read any fos_ table (TestResetRoleCannotEscape)",
	"security/roles.go:CheckAppLogin":         "the boot check of a login's attributes: pg_roles, pg_auth_members and pg_class, no table data (W01-SEC-03a)",
	"security/signup.go:Allowed":              "the sign-up gate before the account exists: the SECURITY DEFINER fos_signup_allowed, which returns only a verdict (W01-SEC-02b)",
	"security/operator.go:Allows":             "local operator mode: the SECURITY DEFINER fos_is_operator, true only for the install operator's own id (W01-SEC-07a)",
	"security/desktop.go:issueDesktopCode":    "the SECURITY DEFINER fos_auth_desktop_issue: a one-time code for the user Google just signed in, before any session (W01-SEC-05g)",
	"security/desktop.go:ExchangeDesktopCode": "the SECURITY DEFINER fos_auth_desktop_exchange: burns one code, before any session (W01-SEC-05g)",
	"platform/store.go:workspaceIDs":          "lists upstream workspace ids so system jobs can loop and open one JobScope per workspace",
	"platform/egress.go:PrimeDemoCache":       "the SECURITY DEFINER fos_demo_workspace_ids(): demo workspace ids only, for the process cache of the immutable flag (W12 §3.1)",
	"platform/egress.go:ScopeInDemo":          "hands the pool to IsDemo, which reads the flag inside WithWorkspaceTx on the scope's own workspace (W12 §3.1)",
	"demo/service.go:ResumeTeardowns":         "the SECURITY DEFINER fos_demo_links_tearing_down(): ids and owners of teardowns cut short; each teardown then runs in the real workspace's scope as its owner (W12 §3.15)",
	"demo/service.go:Boot":                    "hands the pool to DemoWorkspaceIDs (the SECURITY DEFINER fos_demo_workspace_ids(), ids only) to seed each demo workspace's fakes at boot in its own JobScope (W12 §3.6)",
	"demo/service.go:AdvanceAll":              "hands the pool to DemoWorkspaceIDs (ids only); each advance runs in the demo workspace's JobScope (W12 §3.12)",
	"platform/jobs.go:dropDemo":               "hands the pool to DemoWorkspaceIDs: the SECURITY DEFINER fos_demo_workspace_ids(), ids only, so skip jobs leave demo workspaces out (W12 §3.5)",
	"platform/tx.go:WithWorkspaceTx":          "the transaction itself: Begin, then SET LOCAL ROLE fos_app and the scope",
	"agents/jobs.go:EnsureJobs":               "registers the job on upstream scheduled_jobs",
	"links/links.go:EnsureSchedule":           "registers the job on upstream scheduled_jobs",
	"connections/job.go:EnsureSchedule":       "registers the job on upstream scheduled_jobs",
	"connections/run.go:advisoryLock":         "a session advisory lock (pg_try_advisory_lock); no table",
	"studio/service.go:workspaces":            "lists upstream workspace ids for the Studio sweep (one JobScope each)",
	"usage/alerts.go:workspaces":              "lists upstream workspace ids for the budget alert job",
	"compute/jobs.go:workspaces":              "lists upstream workspace ids for the compute jobs",
	"burn/service.go:LocalWorkspace":          "lists the install operator's upstream workspace ids through the SECURITY DEFINER fos_is_operator, for the local burn reader (W04-08); every read after it runs in a JobScope",
	"skills/store.go:workspaceIDs":            "lists upstream workspace ids for the skills sweep",
	"canopy/service.go:operatorWorkspaces":    "lists the install operator's upstream workspace ids through the SECURITY DEFINER fos_is_operator, to find the one with this Mac's Canopy (W13-31); every read after it runs in a JobScope",
	"blueprint/store.go:JobRuns":              "fos_job_health(), a SECURITY DEFINER read of upstream's job queue health; no workspace rows",
	"components.go:registerComponents":        "Postgres health: pool.Config() for host and database name, and Ping; no query",
	"usage/service.go:Notify":                 "upstream notifications rows (sqlc CreateNotification) for the bell",
	"connections/actions.go:Repair":           "upstream background_jobs (EnqueueJob) for the links repair; the activity row goes through Activity.Record",
	"settings/adapters.go:Scan":               "upstream Gmail provider and EmailAnalyzerService (the onboarding inbox scan writes upstream tables)",

	// W01-SEC-06b, 06e, 16a (migrations 221, 226): account security before
	// or outside any workspace. Each call is one SECURITY DEFINER function on
	// the one user id FounderOS took from the session or a challenge it
	// issued; the tables hold no privilege for any app role.
	"security/events.go:RecordInstall":  "fos_record_install_event: writes one install row of the security event log and returns nothing (W01-SEC-16a)",
	"security/mfa.go:Status":            "fos_mfa_status: the caller's own MFA state, never the secret (W01-SEC-06b)",
	"security/mfa.go:Begin":             "fos_mfa_begin: stores the caller's new sealed TOTP secret (W01-SEC-06b)",
	"security/mfa.go:Confirm":           "fos_mfa_use_step: spends the caller's first TOTP step and marks the factor verified (W01-SEC-06b)",
	"security/mfa.go:replaceCodes":      "fos_mfa_codes_replace: the caller's ten recovery code hashes (W01-SEC-06b)",
	"security/mfa.go:Remove":            "fos_mfa_remove: the caller's own factor and codes (W01-SEC-06b)",
	"security/mfa.go:secret":            "fos_mfa_secret: the sealed secret of the user being checked, opened only in this process (W01-SEC-06b)",
	"security/mfa.go:Verify":            "fos_mfa_use_step and fos_mfa_code_use: spend one TOTP step or one recovery code (W01-SEC-06b)",
	"security/mfa.go:IssueChallenge":    "fos_auth_mfa_issue: a sign-in challenge for the user whose password or Google sign-in just passed (W01-SEC-06b)",
	"security/mfa.go:ChallengeUser":     "fos_auth_mfa_peek: the user a live challenge is for (W01-SEC-06b)",
	"security/mfa.go:CompleteChallenge": "fos_auth_mfa_finish: burns the challenge or counts a wrong code (W01-SEC-06b)",
	"security/reauth.go:Fresh":          "fos_auth_fresh: whether the request's own session is a fresh sign-in (W01-SEC-06e)",
	"security/reauth.go:RecordReauth":   "fos_auth_reauth_record: marks the request's own session freshly re-authed (W01-SEC-06e)",
	"security/reauth.go:Required":       "fos_mfa_required: whether the caller is an owner or admin anywhere (W01-SEC-06b)",
}

// allowedFosNames may appear in direct-pool SQL.
var allowedFosNames = map[string]bool{"fos_job_health": true,
	// W01 (migration 220): SECURITY DEFINER functions with no workspace yet.
	"fos_member_role": true, "fos_signup_allowed": true, "fos_is_operator": true,
	"fos_auth_desktop_issue": true, "fos_auth_desktop_exchange": true,
	// W01-SEC-06b, 06e, 16a (migrations 221, 226): account security.
	"fos_record_install_event": true, "fos_mfa_status": true, "fos_mfa_required": true, "fos_mfa_begin": true,
	"fos_mfa_secret": true, "fos_mfa_use_step": true, "fos_mfa_remove": true, "fos_mfa_codes_replace": true,
	"fos_mfa_code_use": true, "fos_auth_mfa_issue": true, "fos_auth_mfa_peek": true, "fos_auth_mfa_finish": true,
	"fos_auth_reauth_record": true, "fos_auth_fresh": true,
	// W12 (migrations 223, 266): SECURITY DEFINER id lists, no workspace data.
	"fos_demo_workspace_ids": true, "fos_demo_links_tearing_down": true, "fos_demo_owners": true}

// safeSinks take the pool and open a workspace transaction on it.
var safeSinks = map[string]bool{"WithWorkspaceTx": true, "Record": true}

// bypassSQL is SQL no FounderOS code may send outside platform/tx.go.
var bypassSQL = regexp.MustCompile(`(?i)\b(re)?set\s+(local\s+|session\s+)?role\b|set_config\(\s*'role'|session\s+authorization|row_security|bypassrls|(disable|no\s+force)\s+row\s+level\s+security|set_config\(\s*'app\.(workspace_id|user_id|machine_id)'|set\s+(local\s+)?app\.(workspace_id|user_id|machine_id)`)

var fosName = regexp.MustCompile(`\bfos_[a-z0-9_]+`)

// poolFields are struct field names typed *pgxpool.Pool or Beginner.
var poolFields = map[string]bool{}

type poolUse struct {
	site, detail string
	line         int
}

func TestNoRLSBypassInStoreCode(t *testing.T) {
	root := filepath.Join(platform.RepoRoot(), "desktop", "backend-go", "internal", "founderos")
	fset := token.NewFileSet()
	type parsed struct {
		rel string
		f   *ast.File
	}
	var files []parsed
	err := filepath.WalkDir(root, func(p string, de fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if de.IsDir() {
			if de.Name() == "fostest" || de.Name() == "testdata" {
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(p, ".go") || strings.HasSuffix(p, "_test.go") {
			return nil
		}
		f, err := parser.ParseFile(fset, p, nil, parser.ParseComments)
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(root, p)
		files = append(files, parsed{filepath.ToSlash(rel), f})
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(files) < 100 {
		t.Fatalf("only %d files parsed under %s", len(files), root)
	}

	// Functions that take the pool (or a Beginner) are pass-through sinks:
	// their own bodies are checked. Struct fields that hold it are pools
	// wherever they are read.
	poolTaking := map[string]bool{}
	for _, pf := range files {
		for _, decl := range pf.f.Decls {
			fd, ok := decl.(*ast.FuncDecl)
			if ok && hasPoolParam(fd.Type) {
				poolTaking[fd.Name.Name] = true
			}
		}
		ast.Inspect(pf.f, func(n ast.Node) bool {
			if st, ok := n.(*ast.StructType); ok {
				for _, fl := range st.Fields.List {
					if isPoolType(fl.Type) {
						for _, nm := range fl.Names {
							poolFields[nm.Name] = true
						}
					}
				}
			}
			return true
		})
	}
	if !poolFields["DB"] {
		t.Fatal("platform.Deps.DB not found as a pool field")
	}

	uses := map[string][]poolUse{}
	for _, pf := range files {
		ast.Inspect(pf.f, func(n ast.Node) bool {
			// security/roles.go reads rolbypassrls and friends from pg_roles
			// to refuse an unsafe login at boot; it changes nothing.
			if lit, ok := n.(*ast.BasicLit); ok && lit.Kind == token.STRING && pf.rel != "platform/tx.go" && pf.rel != "security/roles.go" {
				if s, err := strconv.Unquote(lit.Value); err == nil && bypassSQL.MatchString(s) {
					t.Errorf("%s:%d: SQL that changes the role, sets the scope or turns RLS off: %.120s", pf.rel, fset.Position(lit.Pos()).Line, s)
				}
			}
			return true
		})
		for _, decl := range pf.f.Decls {
			fd, ok := decl.(*ast.FuncDecl)
			if !ok || fd.Body == nil {
				continue
			}
			site := pf.rel + ":" + fd.Name.Name
			for _, u := range directUses(fset, fd, poolTaking, importsOf(pf.f)) {
				u.site = site
				uses[site] = append(uses[site], u)
			}
		}
	}

	var sites []string
	for site := range uses {
		sites = append(sites, site)
	}
	sort.Strings(sites)
	for _, site := range sites {
		if directPool[site] == "" {
			for _, u := range uses[site] {
				t.Errorf("%s (line %d): the pool is used outside WithWorkspaceTx (%s). Run it in a workspace transaction, or add it to directPool with a reason if it touches only upstream tables", site, u.line, u.detail)
			}
		}
	}
	for site := range directPool {
		if len(uses[site]) == 0 {
			t.Errorf("directPool lists %s, which no longer uses the pool directly; remove it", site)
		}
	}
	// SQL in the direct-pool functions names no fos_* relation.
	for _, pf := range files {
		for _, decl := range pf.f.Decls {
			fd, ok := decl.(*ast.FuncDecl)
			if !ok || fd.Body == nil || pf.rel == "platform/tx.go" {
				continue
			}
			site := pf.rel + ":" + fd.Name.Name
			if directPool[site] == "" {
				continue
			}
			ast.Inspect(fd.Body, func(n ast.Node) bool {
				lit, ok := n.(*ast.BasicLit)
				if !ok || lit.Kind != token.STRING {
					return true
				}
				s, err := strconv.Unquote(lit.Value)
				if err != nil {
					return true
				}
				for _, m := range fosName.FindAllString(s, -1) {
					if !allowedFosNames[m] {
						t.Errorf("%s: direct-pool SQL names %s, a FounderOS relation (RLS would be skipped)", site, m)
					}
				}
				return true
			})
		}
	}
	t.Logf("%d files; %d direct-pool functions, all on the list", len(files), len(sites))

	// No FounderOS migration turns RLS off or grants fos_app a bypass.
	migs, err := filepath.Glob(filepath.Join(platform.RepoRoot(), "desktop", "backend-go", "internal", "database", "migrations", "*_fos_*.sql"))
	if err != nil || len(migs) < 40 {
		t.Fatalf("FounderOS migrations not found (%d): %v", len(migs), err)
	}
	off := regexp.MustCompile(`(?i)(disable|no\s+force)\s+row\s+level\s+security|\bbypassrls\b|alter\s+role\s+fos_app\s+[^;]*\b(superuser|login|createrole)\b|grant\s+[^;]*\bto\s+fos_app\s+with\s+grant\s+option|alter\s+table\s+[^;]*\sowner\s+to\s+fos_app`)
	for _, m := range migs {
		b, err := os.ReadFile(m)
		if err != nil {
			t.Fatal(err)
		}
		src := stripSQLComments(string(b))
		if strings.HasSuffix(m, "166_fos_platform_core.sql") {
			// 166 creates the role and refuses one that already has BYPASSRLS.
			src = regexp.MustCompile(`(?i)\bNOBYPASSRLS\b|\brolbypassrls\b|'role fos_app exists with[^']*'`).ReplaceAllString(src, "")
		}
		if strings.HasSuffix(m, "220_fos_sec_roles.sql") {
			// 220 makes fos_app FounderOS's own login (W01-SEC-03a): LOGIN with
			// NOSUPERUSER NOBYPASSRLS NOCREATEROLE, so RESET ROLE has nowhere
			// to go. Only that exact statement is allowed; TestRoleCatalog
			// proves the result.
			src = regexp.MustCompile(`(?i)ALTER ROLE fos_app LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;|\brolbypassrls\b|ALTER ROLE bos_app LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;|CREATE ROLE bos_app LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;`).ReplaceAllString(src, "")
		}
		if loc := off.FindStringIndex(src); loc != nil {
			t.Errorf("%s: %q weakens RLS", filepath.Base(m), src[loc[0]:loc[1]])
		}
	}
}

func stripSQLComments(s string) string {
	var b strings.Builder
	for _, line := range strings.Split(s, "\n") {
		if i := strings.Index(line, "--"); i >= 0 {
			line = line[:i]
		}
		b.WriteString(line)
		b.WriteByte('\n')
	}
	return b.String()
}

func isPoolType(e ast.Expr) bool {
	switch v := e.(type) {
	case *ast.StarExpr:
		if sel, ok := v.X.(*ast.SelectorExpr); ok {
			if x, ok := sel.X.(*ast.Ident); ok && x.Name == "pgxpool" && sel.Sel.Name == "Pool" {
				return true
			}
		}
	case *ast.SelectorExpr:
		if x, ok := v.X.(*ast.Ident); ok && x.Name == "platform" && v.Sel.Name == "Beginner" {
			return true
		}
	case *ast.Ident:
		return v.Name == "Beginner"
	}
	return false
}

func hasPoolParam(ft *ast.FuncType) bool {
	if ft.Params == nil {
		return false
	}
	for _, p := range ft.Params.List {
		if isPoolType(p.Type) {
			return true
		}
	}
	return false
}

// directUses finds the pool's direct uses in fd: deps' .DB field, a pool or
// Beginner parameter, or a local copied from either.
func directUses(fset *token.FileSet, fd *ast.FuncDecl, poolTaking map[string]bool, imports map[string]string) []poolUse {
	pools := map[string]bool{}
	if fd.Type.Params != nil {
		for _, p := range fd.Type.Params.List {
			if isPoolType(p.Type) {
				for _, n := range p.Names {
					pools[n.Name] = true
				}
			}
		}
	}
	isPool := func(e ast.Expr) bool {
		switch v := e.(type) {
		case *ast.SelectorExpr:
			return poolFields[v.Sel.Name]
		case *ast.Ident:
			return pools[v.Name]
		}
		return false
	}
	// Locals copied from a pool (pool := d.DB) are pools too.
	ast.Inspect(fd.Body, func(n ast.Node) bool {
		if as, ok := n.(*ast.AssignStmt); ok && len(as.Lhs) == len(as.Rhs) {
			for i, r := range as.Rhs {
				if id, ok := as.Lhs[i].(*ast.Ident); ok && isPool(r) {
					pools[id.Name] = true
				}
			}
		}
		return true
	})
	var out []poolUse
	add := func(n ast.Node, detail string) {
		out = append(out, poolUse{line: fset.Position(n.Pos()).Line, detail: detail})
	}
	parents := map[ast.Node]ast.Node{}
	var stack []ast.Node
	ast.Inspect(fd.Body, func(n ast.Node) bool {
		if n == nil {
			stack = stack[:len(stack)-1]
			return false
		}
		if len(stack) > 0 {
			parents[n] = stack[len(stack)-1]
		}
		stack = append(stack, n)
		return true
	})
	for n, parent := range parents {
		e, ok := n.(ast.Expr)
		if !ok || !isPool(e) {
			continue
		}
		// d.DB inside s.d.DB: only the outermost selector counts.
		if sel, ok := parent.(*ast.SelectorExpr); ok && sel.X == e {
			if call, ok := parents[sel].(*ast.CallExpr); ok && call.Fun == sel {
				add(e, "calls "+sel.Sel.Name+" on the pool")
			} else if isPool(sel) {
				continue
			} else {
				add(e, "reads "+sel.Sel.Name+" from the pool")
			}
			continue
		}
		switch p := parent.(type) {
		case *ast.BinaryExpr:
			if isNil(p.X) || isNil(p.Y) {
				continue
			}
			add(e, "compares the pool")
		case *ast.AssignStmt, *ast.ValueSpec:
			continue // a copy or a declaration; its uses are checked
		case *ast.KeyValueExpr:
			if p.Key == e || p.Value == e {
				continue // a field name, or stored in a pool field (its reads are checked)
			}
			add(e, "uses the pool")
		case *ast.CallExpr:
			name := calleeName(p.Fun)
			// A package-qualified call outside FounderOS (sqlc.New,
			// services.NewX) is a direct use whatever its name.
			if sel, ok := p.Fun.(*ast.SelectorExpr); ok {
				if x, ok := sel.X.(*ast.Ident); ok {
					if path, isPkg := imports[x.Name]; isPkg && !strings.Contains(path, "/internal/founderos") {
						add(e, "hands the pool to "+x.Name+"."+name)
						continue
					}
				}
			}
			if safeSinks[name] || poolTaking[name] {
				continue
			}
			add(e, "hands the pool to "+name)
		default:
			add(e, "uses the pool")
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].line < out[j].line })
	return out
}

// importsOf maps each import's local name to its path.
func importsOf(f *ast.File) map[string]string {
	out := map[string]string{}
	for _, im := range f.Imports {
		path, _ := strconv.Unquote(im.Path.Value)
		name := path[strings.LastIndex(path, "/")+1:]
		if im.Name != nil {
			name = im.Name.Name
		}
		out[name] = path
	}
	return out
}

func isNil(e ast.Expr) bool {
	id, ok := e.(*ast.Ident)
	return ok && id.Name == "nil"
}

func calleeName(fun ast.Expr) string {
	switch v := fun.(type) {
	case *ast.Ident:
		return v.Name
	case *ast.SelectorExpr:
		return v.Sel.Name
	}
	return "?"
}
