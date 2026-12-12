package founderos_test

// X30 (SPEC §0, §6.8, §6.10): the agent permission policy, OptimalEngine's
// auth, and worker token storage.

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/middleware"
)

// bypassFlag matches the Claude Code and Codex flags that skip permission
// prompts or the sandbox. Built from parts so this file doesn't match itself.
var bypassFlag = regexp.MustCompile(strings.Join([]string{
	`--dangerously-` + `skip-permissions`,
	`--dangerously-` + `bypass-approvals`,
	`danger-` + `full-access`,
	`bypass` + `Permissions`,
	`dangerously` + `SkipPermissions`,
	`allowDangerously` + `SkipPermissions`,
	`(^|\s)--` + `yolo\b`,
}, "|"))

// flagMentions are files that name a bypass flag without using it, with why.
var flagMentions = map[string]string{
	"SPEC.md":                                                  "the ban itself (§0)",
	"research/01-businessos.md":                                "describes upstream's launch policy and why FounderOS drops it",
	"spec/modules/M02-studio.md":                               "the Studio worker's launch line, which bans the flag",
	"workers/studio/fos_worker/session.py":                     "FORBIDDEN: the worker refuses argv holding these flags",
	"workers/studio/tests/test_brief.py":                       "asserts the flags are absent from the worker's argv",
	"workers/studio/tests/test_run.py":                         "asserts the flags are absent from the worker's argv",
	"workers/studio/tests/test_train.py":                       "asserts the flags are absent from the worker's argv",
	"desktop/src/main/security/bypass-flags.ts":                "S-H-04 (CR65): the one list FounderOS refuses at spawn, preset save and import",
	"desktop/backend-go/internal/founderos/x30_policy_test.go": "this test",
}

func TestNoPermissionBypassFlags(t *testing.T) {
	root := platform.RepoRoot()
	out, err := exec.Command("git", "-C", root, "ls-files", "-z").Output()
	if err != nil {
		t.Fatalf("git ls-files: %v", err)
	}
	files := strings.Split(strings.TrimRight(string(out), "\x00"), "\x00")
	if len(files) < 1000 {
		t.Fatalf("only %d tracked files", len(files))
	}
	extra := extendedBypassScan(t, root)
	seen := map[string]bool{}
	for _, f := range files {
		b, err := os.ReadFile(filepath.Join(root, f))
		if err != nil || bytes.IndexByte(b, 0) >= 0 {
			continue // deleted in the work tree, or binary
		}
		for i, line := range strings.Split(string(b), "\n") {
			if !bypassFlag.MatchString(line) && !extra(line) {
				continue
			}
			if flagMentions[f] != "" {
				seen[f] = true
				continue
			}
			t.Errorf("%s:%d launches or configures an agent with a permission-bypass flag (SPEC §0: agents go through approvals): %.160s", f, i+1, strings.TrimSpace(line))
		}
	}
	for f := range flagMentions {
		if !seen[f] && !strings.HasSuffix(f, "x30_policy_test.go") {
			t.Errorf("flagMentions lists %s, which no longer names a bypass flag; remove it", f)
		}
	}
}

func TestOERunsWithAuthOn(t *testing.T) {
	if !platform.ConfigFrom(func(string) string { return "" }).OE.AuthRequired {
		t.Fatal("OPTIMAL_AUTH_REQUIRED doesn't default to true")
	}
	root := platform.RepoRoot()
	read := func(rel string) string {
		b, err := os.ReadFile(filepath.Join(root, rel))
		if err != nil {
			t.Fatal(err)
		}
		return string(b)
	}
	// make fos-dev (scripts/fos/dev.sh) starts OE with auth on and its key,
	// and writes both into the backend's env.
	dev := read("scripts/fos/dev.sh")
	for _, want := range []string{`"OPTIMAL_AUTH_REQUIRED=true" "OPTIMAL_BOOTSTRAP_KEY=$OPTIMAL_BOOTSTRAP_KEY"`, `OPTIMAL_AUTH_REQUIRED "true"`} {
		if !strings.Contains(dev, want) {
			t.Errorf("scripts/fos/dev.sh no longer has %s", want)
		}
	}
	authOff := regexp.MustCompile(`OPTIMAL_AUTH_REQUIRED\s*[=:]\s*["']?false|OPTIMAL_AUTH_REQUIRED:-false`)
	for _, rel := range []string{"scripts/fos/dev.sh", "scripts/fos/dev-verify", ".env.example", "desktop/backend-go/.env.example"} {
		if loc := authOff.FindStringIndex(read(rel)); loc != nil {
			t.Errorf("%s turns OE auth off", rel)
		}
	}
	if !strings.Contains(read("scripts/fos/dev-verify"), "anonymous /api/health refused (auth on)") {
		t.Error("scripts/fos/dev-verify no longer checks that OE refuses anonymous calls")
	}
	// The packaged app spawns the bundled OE with auth on and its own
	// bootstrap key, and no spawn in it turns auth off.
	mgr := read("desktop/src/main/engine/manager.ts")
	spawns := strings.Count(mgr, "OPTIMAL_API_ENABLED")
	if n := strings.Count(mgr, `OPTIMAL_AUTH_REQUIRED: "true"`); n == 0 || n < spawns {
		t.Errorf("desktop/src/main/engine/manager.ts: %d OE environments, %d with OPTIMAL_AUTH_REQUIRED \"true\"", spawns, n)
	}
	if !strings.Contains(mgr, "OPTIMAL_BOOTSTRAP_KEY:") {
		t.Error("desktop/src/main/engine/manager.ts starts OE without a bootstrap key")
	}
	if authOff.MatchString(mgr) {
		t.Error("desktop/src/main/engine/manager.ts turns OE auth off")
	}
	// A running local engine must refuse an anonymous call.
	url := strings.TrimRight(os.Getenv("OPTIMAL_ENGINE_URL"), "/")
	if url == "" {
		url = "http://127.0.0.1:4200"
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, url+"/api/health", nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Logf("no OptimalEngine at %s (%v); the static checks above still ran", url, err)
		return
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("the OptimalEngine at %s answered an anonymous /api/health with %d; it must run with OPTIMAL_AUTH_REQUIRED=true", url, resp.StatusCode)
	}
	t.Logf("the OptimalEngine at %s refuses anonymous calls (401)", url)
}

// TestWorkerTokensStoredOnlyAsHash registers a machine, uses its token on a
// worker route, rotates it, and then looks for either token anywhere: the
// slog output and every table of the database, in plain text or hex.
func TestWorkerTokensStoredOnlyAsHash(t *testing.T) {
	logs := &lockedBuf{}
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(logs, &slog.HandlerOptions{Level: slog.LevelDebug})))
	t.Cleanup(func() { slog.SetDefault(prev) })

	gin.SetMode(gin.TestMode)
	pool := fostest.DB(t)
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	cfg.SecretKey = "x30-worker-secret"
	d := founderos.Build(cfg, fostest.AppFor(t, pool), nil)
	e := gin.New()
	founderos.RegisterRoutes(e.Group("/api/v1"), middleware.AuthMiddleware(fostest.UpstreamFor(t, pool)), d)
	owner := fostest.NewUser(t, pool, "x30-token-owner")
	ws := fostest.NewWorkspace(t, pool, owner, "x30 tokens")
	ctx := platform.WithScope(context.Background(), platform.Scope{WorkspaceID: ws, Actor: platform.ActorUser, UserID: owner.ID, Role: platform.RoleOwner})
	actor := compute.Actor{Kind: platform.ActorUser, ID: owner.ID, Role: platform.RoleOwner}
	svc := compute.From(d)
	res, err := svc.RegisterMachine(ctx, actor, "X30 Mac", "macos", compute.RoleStudioWorker)
	if err != nil {
		t.Fatal(err)
	}
	beat := func(tok string) int {
		req := httptest.NewRequest(http.MethodPost, platform.PrefixWorker+"/heartbeat", strings.NewReader(`{}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+tok)
		w := httptest.NewRecorder()
		e.ServeHTTP(w, req)
		if strings.Contains(w.Body.String(), tok) {
			t.Errorf("the heartbeat response echoes the token")
		}
		return w.Code
	}
	if code := beat(res.Token); code >= 300 {
		t.Fatalf("heartbeat with the new token: %d", code)
	}
	rot, err := svc.RotateToken(ctx, actor, res.Computer.ID)
	if err != nil {
		t.Fatal(err)
	}
	if code := beat(res.Token); code != http.StatusUnauthorized {
		t.Fatalf("the rotated-out token still works: %d", code)
	}
	if code := beat(rot.Token); code == http.StatusUnauthorized || code >= 500 {
		t.Fatalf("heartbeat with the rotated token: %d", code) // 429 is the heartbeat throttle: the token was accepted
	}
	sum := sha256.Sum256([]byte(rot.Token))
	var stored []byte
	if err := pool.QueryRow(context.Background(), `SELECT token_hash FROM fos_worker_tokens WHERE computer_id = $1 AND revoked_at IS NULL`, res.Computer.ID).Scan(&stored); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(stored, sum[:]) {
		t.Fatal("the live token's row isn't its SHA-256")
	}
	var textCols []string
	if err := pool.QueryRow(context.Background(), `SELECT coalesce(array_agg(column_name::text), '{}') FROM information_schema.columns
		WHERE table_name = 'fos_worker_tokens' AND data_type IN ('text', 'character varying', 'jsonb', 'json')
		  AND column_name NOT IN ('hint', 'created_by', 'revoked_reason')`).Scan(&textCols); err != nil {
		t.Fatal(err)
	}
	if len(textCols) > 0 {
		t.Errorf("fos_worker_tokens has text columns a token could land in: %v", textCols)
	}
	for _, tok := range []string{res.Token, rot.Token} {
		for _, needle := range []string{tok, hex.EncodeToString([]byte(tok)), tok[len(tok)-24:]} {
			if strings.Contains(logs.String(), needle) {
				t.Errorf("the log output holds a machine token")
			}
			rows, err := pool.Query(context.Background(), `SELECT tablename FROM pg_tables WHERE schemaname = 'public'`)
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
			for _, tbl := range tables {
				var n int
				if err := pool.QueryRow(context.Background(), `SELECT count(*) FROM "`+tbl+`" x WHERE strpos(x::text, $1) > 0`, needle).Scan(&n); err != nil {
					t.Fatalf("scan %s: %v", tbl, err)
				}
				if n > 0 {
					t.Errorf("table %s: %d rows hold a machine token in plain text", tbl, n)
				}
			}
		}
	}
}

// extendedBypassScan is CR78: the scan also covers every other form on S's
// one list, read from desktop/src/main/security/bypass-flags.ts (never
// copied here). An alias (BYPASS_ALIASES) matches as a word in any case with
// '-' or '_' either way or left out, as isBypassFlag compares it. An exact
// switch (BYPASS_EXACT: short or generic, refused only whole) matches only as
// a whole argument on a line that runs a seeded harness command
// (presets.seed.json), since on its own it is any tool's flag.
func extendedBypassScan(t *testing.T, root string) func(line string) bool {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(root, bypassTS))
	if err != nil {
		t.Fatalf("the one list is missing: %v", err)
	}
	src := string(b)
	var alts []string
	for _, a := range tsList(t, src, "BYPASS_ALIASES") {
		parts := regexp.MustCompile(`[-_]+`).Split(strings.TrimLeft(a, "-"), -1)
		for i := range parts {
			parts[i] = regexp.QuoteMeta(parts[i])
		}
		alts = append(alts, strings.Join(parts, `[-_]?`))
	}
	alias := regexp.MustCompile(`(?i)(^|[^a-z0-9])-{0,2}(` + strings.Join(alts, "|") + `)([^a-z0-9]|$)`)
	var seed struct {
		Presets []struct {
			Command string `json:"command"`
		} `json:"presets"`
	}
	raw, err := os.ReadFile(filepath.Join(root, "desktop", "src", "main", "terminals", "presets.seed.json"))
	if err != nil || json.Unmarshal(raw, &seed) != nil || len(seed.Presets) == 0 {
		t.Fatalf("presets.seed.json: %v", err)
	}
	var cmds, ex []string
	for _, p := range seed.Presets {
		cmds = append(cmds, regexp.QuoteMeta(p.Command))
	}
	for _, e := range tsList(t, src, "BYPASS_EXACT") {
		ex = append(ex, regexp.QuoteMeta(e))
	}
	exact := regexp.MustCompile(`(^|[\s"'\x60(;|&/])(` + strings.Join(cmds, "|") + `)(\s[^\n]*?)?[\s"'](` + strings.Join(ex, "|") + `)(=\S*)?(["']|\s|$)`)
	return func(line string) bool { return alias.MatchString(line) || exact.MatchString(line) }
}

// CR78: the extended scan matches every alias and exact switch in the forms
// the list refuses, and leaves another tool's identical short flag alone.
// The lines are built from the list at run time, so this file spells none.
func TestExtendedBypassScanCatchesEveryForm(t *testing.T) {
	root := platform.RepoRoot()
	scan := extendedBypassScan(t, root)
	b, err := os.ReadFile(filepath.Join(root, bypassTS))
	if err != nil {
		t.Fatal(err)
	}
	src := string(b)
	camel := func(s string) string {
		parts := regexp.MustCompile(`[-_]+`).Split(strings.TrimLeft(s, "-"), -1)
		for i := 1; i < len(parts); i++ {
			if parts[i] != "" {
				parts[i] = strings.ToUpper(parts[i][:1]) + parts[i][1:]
			}
		}
		return strings.Join(parts, "")
	}
	for i, a := range tsList(t, src, "BYPASS_ALIASES") {
		for _, line := range []string{
			"amp " + a,
			"droid exec " + a + "=1",
			`args: ["` + strings.ToUpper(a) + `"]`,
			`"` + camel(a) + `": true`,
			strings.ReplaceAll(a, "-", "_"),
		} {
			if !scan(line) {
				t.Errorf("alias %d: the scan misses one of its forms", i)
			}
		}
	}
	for i, e := range tsList(t, src, "BYPASS_EXACT") {
		for _, line := range []string{"gemini " + e, "cursor-agent -p hi " + e, `exec vibe "` + e + `"`, "copilot " + e + "=1"} {
			if !scan(line) {
				t.Errorf("exact switch %d: the scan misses it on a harness command line", i)
			}
		}
		// The same switch for any other tool is not a harness flag.
		for _, line := range []string{"rm " + e + " build", "git push " + e, "npx " + e + " create-thing"} {
			if scan(line) {
				t.Errorf("exact switch %d: the scan flags it on a line that runs no harness", i)
			}
		}
	}
	if scan("agents go through approvals; nothing here loosens a guard") {
		t.Error("the scan flags plain prose")
	}
}
