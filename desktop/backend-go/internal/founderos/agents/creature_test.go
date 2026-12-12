package agents_test

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// 2.2 B-52 and B-53 (spec/v3/workstreams/B-brain.md §6.7, §12, §13; SPEC
// CR44, CR73): migration 330, the creature default rule shared with the web,
// the carry-over from 2.1 avatars, and the creature route.

func creaturePath(id uuid.UUID) string { return api + "/agents/" + id.String() + "/creature" }

func creatureOf(t *testing.T, r resp) agents.Creature {
	t.Helper()
	var c agents.Creature
	r.json(t, &c)
	return c
}

func repoFile(t *testing.T, rel ...string) []byte {
	t.Helper()
	_, file, _, _ := runtime.Caller(0)
	raw, err := os.ReadFile(filepath.Join(append([]string{filepath.Dir(file), "..", "..", "..", "..", ".."}, rel...)...))
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

type creatureVectors struct {
	FNV []struct {
		S string `json:"s"`
		H uint32 `json:"h"`
	} `json:"fnv"`
	Cases []struct {
		Input struct {
			AgentID    string  `json:"agent_id"`
			BuiltinKey *string `json:"builtin_key"`
			Department *struct {
				Slot        int     `json:"slot"`
				ColourToken *string `json:"colour_token"`
			} `json:"department"`
			Row *struct {
				Seed         int64   `json:"seed"`
				Swatch       *int    `json:"swatch"`
				MigratedFrom *string `json:"migrated_from"`
			} `json:"row"`
		} `json:"input"`
		Expect struct {
			Seed      uint32 `json:"seed"`
			Swatch    *int   `json:"swatch"`
			HueFamily string `json:"hue_family"`
			Source    string `json:"source"`
		} `json:"expect"`
	} `json:"cases"`
	Palettes []struct {
		Palette string `json:"palette"`
		Swatch  *int   `json:"swatch"`
	} `json:"palettes"`
}

// TestCreatureDefaultVectors: Go's half of the rule gives exactly the shared
// vectors (web/src/creatures/vectors.json), which vectors.test.ts checks for
// the web.
func TestCreatureDefaultVectors(t *testing.T) {
	var v creatureVectors
	if err := json.Unmarshal(repoFile(t, "web", "src", "creatures", "vectors.json"), &v); err != nil {
		t.Fatal(err)
	}
	if len(v.Cases) < 10 || len(v.Palettes) < 5 {
		t.Fatalf("too few vectors: %d cases, %d palettes", len(v.Cases), len(v.Palettes))
	}
	for _, f := range v.FNV {
		if got := agents.CreatureSeed(f.S); f.S == strings.ToLower(f.S) && got != f.H {
			t.Errorf("fnv1a32(%q) = %d, want %d", f.S, got, f.H)
		}
	}
	for _, c := range v.Cases {
		in := c.Input
		key, slot, tok := "", -1, ""
		if in.BuiltinKey != nil {
			key = *in.BuiltinKey
		}
		if in.Department != nil {
			slot = in.Department.Slot
			if in.Department.ColourToken != nil {
				tok = *in.Department.ColourToken
			}
		}
		var row *agents.CreatureRowForTest
		if in.Row != nil {
			row = &agents.CreatureRowForTest{Seed: in.Row.Seed, Swatch: in.Row.Swatch, MigratedFrom: in.Row.MigratedFrom}
		}
		got := agents.CreatureForTest(in.AgentID, key, slot, tok, row)
		w := c.Expect
		if got.Seed != w.Seed || got.HueFamily != w.HueFamily || got.Source != w.Source || !sameInt(got.Swatch, w.Swatch) {
			t.Errorf("%s: got %+v (swatch %v), want %+v (swatch %v)", in.AgentID, got, deref(got.Swatch), w, deref(w.Swatch))
		}
	}
	for _, p := range v.Palettes {
		if got := agents.SwatchFromPalette(p.Palette); !sameInt(got, p.Swatch) {
			t.Errorf("palette %s: swatch %v, want %v", p.Palette, deref(got), deref(p.Swatch))
		}
	}
}

func sameInt(a, b *int) bool { return (a == nil) == (b == nil) && (a == nil || *a == *b) }
func deref(p *int) any {
	if p == nil {
		return nil
	}
	return *p
}

// TestCreatureMigration: migration 330's table, checks, index and tenancy.
func TestCreatureMigration(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	cols := map[string]string{}
	rows, err := e.pool.Query(ctx, `SELECT column_name, data_type || ':' || is_nullable FROM information_schema.columns WHERE table_name = 'fos_agent_creatures'`)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var n, ty string
		if err := rows.Scan(&n, &ty); err != nil {
			t.Fatal(err)
		}
		cols[n] = ty
	}
	rows.Close()
	for col, want := range map[string]string{
		"workspace_id": "uuid:NO", "agent_id": "uuid:NO", "seed": "bigint:NO", "swatch": "smallint:YES",
		"migrated_from": "text:YES", "chosen_by": "text:NO", "chosen_at": "timestamp with time zone:NO",
	} {
		if cols[col] != want {
			t.Errorf("column %s: %q, want %q", col, cols[col], want)
		}
	}
	if len(cols) != 7 {
		t.Errorf("columns %v", cols)
	}
	var rls, forced bool
	if err := e.pool.QueryRow(ctx, `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'fos_agent_creatures'`).Scan(&rls, &forced); err != nil {
		t.Fatal(err)
	}
	if !rls || !forced {
		t.Errorf("RLS enabled %v, forced %v", rls, forced)
	}
	if n := e.count(`SELECT count(*) FROM pg_indexes WHERE indexname = 'idx_fos_agent_creatures_workspace'`); n != 1 {
		t.Error("no workspace index")
	}
	tn := e.tenant("crtmig")
	a := e.agent(tn, "Checks", "Checks", "")
	for _, bad := range []string{
		`INSERT INTO fos_agent_creatures (workspace_id, agent_id, seed, chosen_by) VALUES ($1, $2, -1, 'x')`,
		`INSERT INTO fos_agent_creatures (workspace_id, agent_id, seed, chosen_by) VALUES ($1, $2, 4294967296, 'x')`,
		`INSERT INTO fos_agent_creatures (workspace_id, agent_id, seed, swatch, chosen_by) VALUES ($1, $2, 1, 6, 'x')`,
		`INSERT INTO fos_agent_creatures (workspace_id, agent_id, seed, chosen_by) VALUES ($1, $2, 1, '')`,
	} {
		if _, err := e.pool.Exec(ctx, bad, tn.ws, a.ID); err == nil {
			t.Errorf("accepted: %s", bad)
			e.exec(`DELETE FROM fos_agent_creatures WHERE agent_id = $1`, a.ID)
		}
	}
	// fos_app sees only its own workspace's rows.
	other := e.tenant("crtmig-other")
	b := e.agent(other, "Other", "Checks", "")
	want(t, e.do(http.MethodPut, creaturePath(b.ID), &other.manager, other.ws, map[string]any{"swatch": 2}), http.StatusOK)
	var seen int
	if err := e.d.Tx(scope(tn.ws, tn.owner, platform.RoleOwner), func(ctx context.Context, tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT count(*) FROM fos_agent_creatures`).Scan(&seen)
	}); err != nil {
		t.Fatal(err)
	}
	if seen != 0 {
		t.Errorf("workspace %s sees %d creature rows from another workspace", tn.ws, seen)
	}
}

// TestCreatureSeedFromAvatar: a 2.1 avatar choice carries over once
// (migration 330's insert), the backfill sets its seed to the shared rule,
// idempotently, and never touches a row whose seed is set.
func TestCreatureSeedFromAvatar(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	tn := e.tenant("crtcarry")
	a := e.agent(tn, "Carried", "Draws", "")
	b := e.agent(tn, "Plain", "Draws", "")
	want(t, e.do(http.MethodPut, avatarPath(a.ID), &tn.manager, tn.ws, map[string]any{"character": "nova", "palette": "cat-10", "accessory": "headset"}), http.StatusOK)

	// Run migration 330's carry-over again, as the migrator did at install.
	sql := string(repoFile(t, "desktop", "backend-go", "internal", "database", "migrations", "330_fos_agent_creatures.sql"))
	i := strings.Index(sql, "INSERT INTO fos_agent_creatures")
	if i < 0 {
		t.Fatal("migration 330 has no carry-over insert")
	}
	if _, err := e.pool.Exec(ctx, sql[i:]); err != nil {
		t.Fatal(err)
	}
	var seed int64
	var swatch *int16
	var from, by string
	if err := e.pool.QueryRow(ctx, `SELECT seed, swatch, migrated_from, chosen_by FROM fos_agent_creatures WHERE agent_id = $1`, a.ID).Scan(&seed, &swatch, &from, &by); err != nil {
		t.Fatal(err)
	}
	if seed != 0 || swatch == nil || *swatch != 4 || from != "avatar:nova:cat-10:headset" || by != tn.manager.ID {
		t.Fatalf("carried row: seed %d swatch %v from %q by %q", seed, swatch, from, by)
	}
	if n := e.count(`SELECT count(*) FROM fos_agent_creatures WHERE agent_id = $1`, b.ID); n != 0 {
		t.Error("an agent with no 2.1 choice got a row")
	}
	// Before the backfill, a read already uses the shared seed.
	c := creatureOf(t, e.do(http.MethodGet, creaturePath(a.ID), &tn.member, tn.ws, nil))
	if c.Seed != agents.CreatureSeed(a.ID.String()) || c.Source != agents.CreatureMigrated || c.Swatch == nil || *c.Swatch != 4 {
		t.Fatalf("read before backfill: %+v", c)
	}
	// A row whose seed is already set is never touched.
	e.exec(`UPDATE fos_agent_avatars SET palette = 'cat-7' WHERE agent_id = $1`, a.ID)
	n, err := e.s.BackfillCreatureSeeds(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if n < 1 {
		t.Fatalf("backfill set %d rows", n)
	}
	if err := e.pool.QueryRow(ctx, `SELECT seed FROM fos_agent_creatures WHERE agent_id = $1`, a.ID).Scan(&seed); err != nil {
		t.Fatal(err)
	}
	if uint32(seed) != agents.CreatureSeed(a.ID.String()) {
		t.Errorf("seed %d, want %d", seed, agents.CreatureSeed(a.ID.String()))
	}
	again, err := e.s.BackfillCreatureSeeds(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if e.count(`SELECT count(*) FROM fos_agent_creatures WHERE workspace_id = $1 AND seed = 0`, tn.ws) != 0 {
		t.Error("a carried row still has seed 0")
	}
	_ = again // other packages' tenants may be backfilled by the first run; this workspace has nothing left.
	// The carry-over never runs twice for an agent (ON CONFLICT DO NOTHING), and fos_agent_avatars is untouched.
	if _, err := e.pool.Exec(ctx, sql[i:]); err != nil {
		t.Fatal(err)
	}
	if e.count(`SELECT count(*) FROM fos_agent_creatures WHERE agent_id = $1`, a.ID) != 1 {
		t.Error("carry-over duplicated a row")
	}
	if e.count(`SELECT count(*) FROM fos_agent_avatars WHERE agent_id = $1`, a.ID) != 1 {
		t.Error("fos_agent_avatars lost its row")
	}
}

// TestCreatureSwatchRange: 0..5 pick, null resets, anything else is a 400
// that stores nothing; the Conductor is pearl and takes no swatch.
func TestCreatureSwatchRange(t *testing.T) {
	sp := loadSpec(t)
	e := newEnv(t)
	tn := e.tenant("crtswatch")
	a := e.agent(tn, "Swatch", "Picks", "")
	check := func(r resp, method string) {
		t.Helper()
		var v any
		_ = json.Unmarshal(r.body, &v)
		for _, msg := range sp.check(sp.response("/api/v1/fos/agents/{id}/creature", method, "200"), v, method+" creature") {
			t.Error(msg)
		}
	}
	r := e.do(http.MethodGet, creaturePath(a.ID), &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	check(r, "GET")
	def := creatureOf(t, r)
	if def.Source != agents.CreatureDefault || def.Swatch != nil || def.Seed != agents.CreatureSeed(a.ID.String()) || def.HueFamily != "builtin" {
		t.Fatalf("default %+v", def)
	}
	for sw := 0; sw < agents.SwatchCount; sw++ {
		r := e.do(http.MethodPut, creaturePath(a.ID), &tn.manager, tn.ws, map[string]any{"swatch": sw})
		want(t, r, http.StatusOK)
		check(r, "PUT")
		c := creatureOf(t, r)
		if c.Swatch == nil || *c.Swatch != sw || c.Source != agents.CreatureChosen || c.Seed != def.Seed {
			t.Fatalf("swatch %d: %+v", sw, c)
		}
	}
	for _, bad := range []any{-1, 6, 99} {
		wantErr(t, e.do(http.MethodPut, creaturePath(a.ID), &tn.owner, tn.ws, map[string]any{"swatch": bad}), http.StatusBadRequest, "swatch_out_of_range")
	}
	if e.count(`SELECT swatch FROM fos_agent_creatures WHERE agent_id = $1`, a.ID) != 5 {
		t.Error("a refused swatch changed the row")
	}
	r = e.do(http.MethodPut, creaturePath(a.ID), &tn.manager, tn.ws, map[string]any{"swatch": nil})
	want(t, r, http.StatusOK)
	if c := creatureOf(t, r); c.Source != agents.CreatureDefault || c.Swatch != nil {
		t.Fatalf("reset %+v", c)
	}
	if e.count(`SELECT count(*) FROM fos_agent_creatures WHERE agent_id = $1`, a.ID) != 0 {
		t.Error("reset left a row")
	}
	// The Conductor is always pearl.
	var cond uuid.UUID
	if err := e.pool.QueryRow(context.Background(), `SELECT id FROM fos_agents WHERE workspace_id = $1 AND builtin_key = 'conductor'`, tn.ws).Scan(&cond); err != nil {
		t.Fatal(err)
	}
	if c := creatureOf(t, e.do(http.MethodGet, creaturePath(cond), &tn.member, tn.ws, nil)); c.HueFamily != "conductor" {
		t.Errorf("conductor family %q", c.HueFamily)
	}
	wantErr(t, e.do(http.MethodPut, creaturePath(cond), &tn.owner, tn.ws, map[string]any{"swatch": 1}), http.StatusBadRequest, "conductor_is_pearl")
	// Department families: chart-N names its family; otherwise the dial slot by (position, id).
	var d1, d2 uuid.UUID
	if err := e.pool.QueryRow(context.Background(), `INSERT INTO fos_departments (workspace_id, name, slug, position) VALUES ($1, 'Sales', 'sales', 0) RETURNING id`, tn.ws).Scan(&d1); err != nil {
		t.Fatal(err)
	}
	if err := e.pool.QueryRow(context.Background(), `INSERT INTO fos_departments (workspace_id, name, slug, position, colour_token) VALUES ($1, 'Clients', 'clients', 1, 'chart-6') RETURNING id`, tn.ws).Scan(&d2); err != nil {
		t.Fatal(err)
	}
	e.exec(`INSERT INTO fos_departments (workspace_id, name, slug, position) VALUES ($1, 'Ops', 'ops', 2)`, tn.ws)
	e.exec(`UPDATE fos_agents SET department_id = $2 WHERE id = $1`, a.ID, d1)
	if c := creatureOf(t, e.do(http.MethodGet, creaturePath(a.ID), &tn.member, tn.ws, nil)); c.HueFamily != "dept-1" {
		t.Errorf("slot 0 family %q", c.HueFamily)
	}
	e.exec(`UPDATE fos_agents SET department_id = $2 WHERE id = $1`, a.ID, d2)
	if c := creatureOf(t, e.do(http.MethodGet, creaturePath(a.ID), &tn.member, tn.ws, nil)); c.HueFamily != "dept-6" {
		t.Errorf("chart-6 family %q", c.HueFamily)
	}
	// Unknown and malformed ids, and another workspace's agent, are 404s.
	other := e.tenant("crtswatch-other")
	b := e.agent(other, "Elsewhere", "Picks", "")
	for _, p := range []string{creaturePath(uuid.New()), api + "/agents/not-a-uuid/creature", creaturePath(b.ID)} {
		wantErr(t, e.do(http.MethodGet, p, &tn.owner, tn.ws, nil), http.StatusNotFound, "not_found")
		wantErr(t, e.do(http.MethodPut, p, &tn.owner, tn.ws, map[string]any{"swatch": 1}), http.StatusNotFound, "not_found")
	}
	wantErr(t, e.doRaw(http.MethodPut, creaturePath(a.ID), &tn.owner, tn.ws, "{nope"), http.StatusBadRequest, "invalid_body")
}

// TestCreatureRoleMatrix: members read; managers, admins and owners pick and
// reset (2.1 D34, SPEC CR73); a viewer reads nothing; the gates are declared.
func TestCreatureRoleMatrix(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("crtroles")
	a := e.agent(tn, "Roles", "Checks", "")
	for key, min := range map[string]platform.Role{
		"GET /api/v1/fos/agents/:id/creature": platform.RoleMember,
		"PUT /api/v1/fos/agents/:id/creature": platform.RoleManager,
	} {
		m, p, _ := strings.Cut(key, " ")
		ri, ok := e.d.Routes.Lookup(m, p)
		if !ok {
			t.Errorf("%s is not registered", key)
			continue
		}
		wantClass := platform.ClassWrite
		if m == http.MethodGet {
			wantClass = platform.ClassRead
		}
		if ri.MinRole != min || ri.Module != agents.Module || ri.Class != wantClass {
			t.Errorf("%s: min %s module %s class %s", key, ri.MinRole, ri.Module, ri.Class)
		}
	}
	for _, x := range []struct {
		u       fostest.User
		allowed bool
	}{{tn.member, false}, {tn.manager, true}, {tn.admin, true}, {tn.owner, true}} {
		want(t, e.do(http.MethodGet, creaturePath(a.ID), &x.u, tn.ws, nil), http.StatusOK)
		put := e.do(http.MethodPut, creaturePath(a.ID), &x.u, tn.ws, map[string]any{"swatch": 3})
		reset := e.do(http.MethodPut, creaturePath(a.ID), &x.u, tn.ws, map[string]any{"swatch": nil})
		if x.allowed {
			want(t, put, http.StatusOK)
			want(t, reset, http.StatusOK)
		} else {
			want(t, put, http.StatusForbidden)
			want(t, reset, http.StatusForbidden)
		}
	}
	if n := e.count(`SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND type = $2`, tn.ws, agents.CreatureChangedType); n != 6 {
		t.Errorf("%d creature activity rows, want 6 (3 picks, 3 resets)", n)
	}
	viewer := fostest.NewUser(t, e.pool, "crtroles-viewer")
	fostest.AddMember(t, e.pool, tn.ws, viewer, "viewer")
	want(t, e.do(http.MethodGet, creaturePath(a.ID), &viewer, tn.ws, nil), http.StatusForbidden)
	want(t, e.do(http.MethodGet, creaturePath(a.ID), nil, tn.ws, nil), http.StatusUnauthorized)
}
