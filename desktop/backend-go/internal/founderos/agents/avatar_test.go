package agents_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// W05-09, W05-11, W05-18: migration 235, the avatar routes, avatar on every
// AgentSummary and Agent, the activity row and agents-topic event, and the
// Go entry point for jobs.

func avatarPath(id uuid.UUID) string { return api + "/agents/" + id.String() + "/avatar" }

func (e *env) avatarRow(id uuid.UUID) (character, palette string, accessory *string, by string, ok bool) {
	e.t.Helper()
	err := e.pool.QueryRow(context.Background(),
		`SELECT "character", palette, accessory, chosen_by FROM fos_agent_avatars WHERE agent_id = $1`, id).
		Scan(&character, &palette, &accessory, &by)
	if err != nil {
		return "", "", nil, "", false
	}
	return character, palette, accessory, by, true
}

func avatarOf(t *testing.T, r resp) agents.AgentAvatar {
	t.Helper()
	var a agents.AgentAvatar
	r.json(t, &a)
	return a
}

func str(s string) *string { return &s }

// TestAvatarMigration: migration 235's table, checks, index, cascade and
// tenancy contract (RLS enabled and forced, fos_app grants).
func TestAvatarMigration(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	cols := map[string]string{}
	rows, err := e.pool.Query(ctx, `SELECT column_name, data_type || ':' || is_nullable FROM information_schema.columns WHERE table_name = 'fos_agent_avatars'`)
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
		"workspace_id": "uuid:NO", "agent_id": "uuid:NO", "character": "text:NO", "palette": "text:NO", "accessory": "text:YES",
		"catalog_version": "integer:NO", "chosen_by": "text:NO", "chosen_at": "timestamp with time zone:NO",
	} {
		if cols[col] != want {
			t.Errorf("column %s: %q, want %q", col, cols[col], want)
		}
	}
	if len(cols) != 8 {
		t.Errorf("columns %v", cols)
	}
	var rls, forced bool
	if err := e.pool.QueryRow(ctx, `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'fos_agent_avatars'`).Scan(&rls, &forced); err != nil {
		t.Fatal(err)
	}
	if !rls || !forced {
		t.Errorf("RLS enabled %v, forced %v", rls, forced)
	}
	if n := e.count(`SELECT count(*) FROM pg_policy WHERE polrelid = 'fos_agent_avatars'::regclass AND polname = 'fos_workspace_isolation'`); n != 1 {
		t.Errorf("workspace policy count %d", n)
	}
	if n := e.count(`SELECT count(*) FROM pg_indexes WHERE tablename = 'fos_agent_avatars' AND indexdef LIKE '%(workspace_id)%'`); n != 1 {
		t.Errorf("workspace index count %d", n)
	}
	var pk string
	if err := e.pool.QueryRow(ctx, `SELECT a.attname FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
		WHERE i.indrelid = 'fos_agent_avatars'::regclass AND i.indisprimary`).Scan(&pk); err != nil || pk != "agent_id" {
		t.Errorf("primary key %q (%v), want agent_id", pk, err)
	}
	for _, priv := range []string{"SELECT", "INSERT", "UPDATE", "DELETE"} {
		var ok bool
		if err := e.pool.QueryRow(ctx, `SELECT has_table_privilege('fos_app', 'fos_agent_avatars', $1)`, priv).Scan(&ok); err != nil || !ok {
			t.Errorf("fos_app lacks %s (%v)", priv, err)
		}
	}

	// The checks keep values well formed; the catalog is the service's job.
	tn := e.tenant("avmig")
	a := e.agent(tn, "Migrated", "Has a row", "")
	ins := `INSERT INTO fos_agent_avatars (workspace_id, agent_id, "character", palette, accessory, catalog_version, chosen_by) VALUES ($1, $2, $3, $4, $5, $6, $7)`
	for name, args := range map[string][]any{
		"bad character":     {"Orbit!", "cat-8", nil, 1, "seed"},
		"one-letter":        {"o", "cat-8", nil, 1, "seed"},
		"bad palette":       {"orbit", "red", nil, 1, "seed"},
		"long palette":      {"orbit", "cat-123", nil, 1, "seed"},
		"bad accessory":     {"orbit", "cat-8", "Big Hat", 1, "seed"},
		"version 0":         {"orbit", "cat-8", nil, 0, "seed"},
		"empty chosen_by":   {"orbit", "cat-8", nil, 1, ""},
		"null chosen_by":    {"orbit", "cat-8", nil, 1, nil},
		"unknown agent ref": nil,
	} {
		var err error
		if args == nil {
			_, err = e.pool.Exec(ctx, ins, tn.ws, uuid.New(), "orbit", "cat-8", nil, 1, "seed")
		} else {
			_, err = e.pool.Exec(ctx, ins, append([]any{tn.ws, a.ID}, args...)...)
		}
		if err == nil {
			t.Errorf("%s: inserted", name)
		}
	}
	e.exec(ins, tn.ws, a.ID, "orbit", "cat-8", "glasses", 1, "seed")
	if _, err := e.pool.Exec(ctx, ins, tn.ws, a.ID, "pip", "cat-7", nil, 1, "seed"); err == nil {
		t.Error("a second row for the same agent")
	}
	// Deleting the agent removes its row.
	e.exec(`DELETE FROM fos_agents WHERE id = $1`, a.ID)
	if n := e.count(`SELECT count(*) FROM fos_agent_avatars WHERE agent_id = $1`, a.ID); n != 0 {
		t.Errorf("%d rows after the agent went", n)
	}
}

// TestAvatarRLS: as fos_app, a workspace sees, changes and removes only its
// own rows, and writes no row into another; the routes answer 404 for
// another workspace's agent and leave its row alone.
func TestAvatarRLS(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	ta, tb := e.tenant("avrls-a"), e.tenant("avrls-b")
	a := e.agent(ta, "Alpha", "A's", "")
	b := e.agent(tb, "Bravo", "B's", "")
	want(t, e.do(http.MethodPut, avatarPath(a.ID), &ta.manager, ta.ws, map[string]any{"character": "pip", "palette": "cat-7"}), http.StatusOK)
	want(t, e.do(http.MethodPut, avatarPath(b.ID), &tb.manager, tb.ws, map[string]any{"character": "kit", "palette": "cat-9"}), http.StatusOK)

	app := fostest.AppFor(t, e.pool)
	run := func(ws uuid.UUID, q string, args ...any) (int64, error) {
		tx, err := app.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback(ctx)
		if ws != uuid.Nil {
			if _, err := tx.Exec(ctx, `SELECT set_config('app.workspace_id', $1, true)`, ws.String()); err != nil {
				t.Fatal(err)
			}
		}
		tag, err := tx.Exec(ctx, q, args...)
		if err != nil {
			return 0, err
		}
		return tag.RowsAffected(), tx.Commit(ctx)
	}
	countAs := func(ws uuid.UUID, where string, args ...any) int {
		tx, err := app.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback(ctx)
		if ws != uuid.Nil {
			if _, err := tx.Exec(ctx, `SELECT set_config('app.workspace_id', $1, true)`, ws.String()); err != nil {
				t.Fatal(err)
			}
		}
		var n int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM fos_agent_avatars `+where, args...).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	if n := countAs(uuid.Nil, ""); n != 0 {
		t.Errorf("no workspace setting: %d rows", n)
	}
	if n := countAs(ta.ws, ""); n != 1 {
		t.Errorf("A sees %d rows, want its 1", n)
	}
	if n := countAs(ta.ws, "WHERE agent_id = $1", b.ID); n != 0 {
		t.Errorf("A sees B's row")
	}
	if n, err := run(ta.ws, `UPDATE fos_agent_avatars SET "character" = 'tock' WHERE agent_id = $1`, b.ID); err != nil || n != 0 {
		t.Errorf("A updated B's row: %d (%v)", n, err)
	}
	if n, err := run(ta.ws, `DELETE FROM fos_agent_avatars WHERE agent_id = $1`, b.ID); err != nil || n != 0 {
		t.Errorf("A deleted B's row: %d (%v)", n, err)
	}
	// A row claiming B's workspace, written under A's setting, is refused.
	b2 := e.agent(tb, "Bravo two", "B's", "")
	if _, err := run(ta.ws, `INSERT INTO fos_agent_avatars (workspace_id, agent_id, "character", palette, catalog_version, chosen_by) VALUES ($1, $2, 'pip', 'cat-7', 1, 'x')`, tb.ws, b2.ID); err == nil {
		t.Error("A wrote a row into B's workspace")
	}
	if ch, _, _, _, ok := e.avatarRow(b.ID); !ok || ch != "kit" {
		t.Errorf("B's row is %q (%v), want kit", ch, ok)
	}

	// Through the routes: B's agent from A is a 404, before the body is read.
	for _, r := range []resp{
		e.do(http.MethodPut, avatarPath(b.ID), &ta.owner, ta.ws, map[string]any{"character": "pip", "palette": "cat-7"}),
		e.do(http.MethodPut, avatarPath(b.ID), &ta.owner, ta.ws, map[string]any{"reason": "probe"}),
		e.do(http.MethodDelete, avatarPath(b.ID), &ta.owner, ta.ws, nil),
		e.do(http.MethodGet, api+"/agents/"+b.ID.String(), &ta.owner, ta.ws, nil),
	} {
		wantErr(t, r, http.StatusNotFound, "not_found")
	}
	if ch, _, _, _, ok := e.avatarRow(b.ID); !ok || ch != "kit" {
		t.Errorf("after A's calls B's row is %q (%v), want kit", ch, ok)
	}
	if n := e.count(`SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND type = $2`, tb.ws, agents.AvatarChangedType); n != 1 {
		t.Errorf("B has %d avatar activity rows, want its own 1", n)
	}
}

// TestAvatarRoutes: the catalog, a choice with an accessory, a change, a
// reset, and the 404s; each response matches the contract.
func TestAvatarRoutes(t *testing.T) {
	sp := loadSpec(t)
	e := newEnv(t)
	tn := e.tenant("avroutes")
	a := e.agent(tn, "Router", "Draws", "")

	check := func(r resp, path, method, code string) {
		t.Helper()
		var v any
		_ = json.Unmarshal(r.body, &v)
		for _, msg := range sp.check(sp.response(path, method, code), v, method+" "+path) {
			t.Error(msg)
		}
	}

	r := e.do(http.MethodGet, api+"/agents/avatars/catalog", &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	check(r, "/api/v1/fos/agents/avatars/catalog", "GET", "200")
	var cat agents.AvatarCatalog
	r.json(t, &cat)
	if cat.Version != 1 || len(cat.Characters) != 12 || len(cat.Palettes) != 5 {
		t.Fatalf("catalog %+v", cat)
	}
	var nova agents.AvatarCatalogCharacter
	for _, c := range cat.Characters {
		if c.Key == "nova" {
			nova = c
		}
		if c.Name == "" || c.Accessories == nil {
			t.Errorf("character %+v", c)
		}
	}
	if strings.Join(nova.Accessories, ",") != "headset,badge" {
		t.Errorf("nova fits %v", nova.Accessories)
	}
	if strings.Join(cat.Palettes, ",") != "cat-7,cat-8,cat-9,cat-10,cat-11" {
		t.Errorf("palettes %v", cat.Palettes)
	}

	// Choose, with an accessory.
	r = e.do(http.MethodPut, avatarPath(a.ID), &tn.manager, tn.ws, map[string]any{"character": "nova", "palette": "cat-10", "accessory": "headset"})
	want(t, r, http.StatusOK)
	check(r, "/api/v1/fos/agents/{id}/avatar", "PUT", "200")
	got := avatarOf(t, r)
	if got.Character != "nova" || got.Palette != "cat-10" || got.Accessory == nil || *got.Accessory != "headset" || !got.Chosen || got.CatalogVersion != 1 {
		t.Fatalf("put: %+v", got)
	}
	if ch, pal, acc, by, ok := e.avatarRow(a.ID); !ok || ch != "nova" || pal != "cat-10" || acc == nil || *acc != "headset" || by != tn.manager.ID {
		t.Errorf("row %s %s %v by %s (%v)", ch, pal, acc, by, ok)
	}
	// Change it: still one row; a null or empty accessory clears it.
	r = e.do(http.MethodPut, avatarPath(a.ID), &tn.admin, tn.ws, map[string]any{"character": "ember", "palette": "cat-7", "accessory": nil})
	want(t, r, http.StatusOK)
	if got := avatarOf(t, r); got.Character != "ember" || got.Accessory != nil || !got.Chosen {
		t.Fatalf("change: %+v", got)
	}
	r = e.do(http.MethodPut, avatarPath(a.ID), &tn.owner, tn.ws, map[string]any{"character": "ember", "palette": "cat-7", "accessory": ""})
	want(t, r, http.StatusOK)
	if got := avatarOf(t, r); got.Accessory != nil {
		t.Fatalf("empty accessory: %+v", got)
	}
	if _, _, _, by, _ := e.avatarRow(a.ID); by != tn.owner.ID {
		t.Errorf("chosen_by %s, want the owner", by)
	}
	if n := e.count(`SELECT count(*) FROM fos_agent_avatars WHERE agent_id = $1`, a.ID); n != 1 {
		t.Errorf("%d rows", n)
	}

	// Reset: the row goes and the default comes back.
	r = e.do(http.MethodDelete, avatarPath(a.ID), &tn.manager, tn.ws, nil)
	want(t, r, http.StatusOK)
	check(r, "/api/v1/fos/agents/{id}/avatar", "DELETE", "200")
	def := agents.DefaultAvatar(a.ID.String(), "")
	if got := avatarOf(t, r); got != def || got.Chosen {
		t.Fatalf("reset: %+v, want %+v", got, def)
	}
	if _, _, _, _, ok := e.avatarRow(a.ID); ok {
		t.Error("the row survived the reset")
	}
	// Resetting again is fine.
	want(t, e.do(http.MethodDelete, avatarPath(a.ID), &tn.manager, tn.ws, nil), http.StatusOK)

	// Unknown and malformed ids.
	for _, p := range []string{avatarPath(uuid.New()), api + "/agents/not-a-uuid/avatar"} {
		wantErr(t, e.do(http.MethodPut, p, &tn.owner, tn.ws, map[string]any{"character": "pip", "palette": "cat-7"}), http.StatusNotFound, "not_found")
		wantErr(t, e.do(http.MethodDelete, p, &tn.owner, tn.ws, nil), http.StatusNotFound, "not_found")
	}
	// A body that isn't JSON.
	wantErr(t, e.doRaw(http.MethodPut, avatarPath(a.ID), &tn.owner, tn.ws, "{nope"), http.StatusBadRequest, "invalid_body")
}

// doRaw sends body as is.
func (e *env) doRaw(method, path string, u *fostest.User, ws uuid.UUID, body string) resp {
	e.t.Helper()
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.AddCookie(u.Cookie())
	req.Header.Set(platform.WorkspaceHeader, ws.String())
	w := httptest.NewRecorder()
	e.engine.ServeHTTP(w, req)
	return resp{code: w.Code, body: w.Body.Bytes(), hdr: w.Header()}
}

// TestAvatarRoleMatrix: members read the catalog but can't choose or reset;
// managers, admins and owners can. The declared gates match.
func TestAvatarRoleMatrix(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("avroles")
	a := e.agent(tn, "Roles", "Checks", "")
	for key, min := range map[string]platform.Role{
		"GET /api/v1/fos/agents/avatars/catalog": platform.RoleMember,
		"PUT /api/v1/fos/agents/:id/avatar":      platform.RoleManager,
		"DELETE /api/v1/fos/agents/:id/avatar":   platform.RoleManager,
	} {
		m, p, _ := strings.Cut(key, " ")
		ri, ok := e.d.Routes.Lookup(m, p)
		if !ok {
			t.Errorf("%s is not registered", key)
			continue
		}
		if ri.MinRole != min || ri.Module != agents.Module {
			t.Errorf("%s: min %s module %s, want %s %s", key, ri.MinRole, ri.Module, min, agents.Module)
		}
		wantClass := platform.ClassWrite
		if m == http.MethodGet {
			wantClass = platform.ClassRead
		}
		if ri.Class != wantClass {
			t.Errorf("%s: class %s, want %s", key, ri.Class, wantClass)
		}
	}
	body := map[string]any{"character": "pip", "palette": "cat-7", "accessory": "cap"}
	for _, x := range []struct {
		u       fostest.User
		allowed bool
	}{{tn.member, false}, {tn.manager, true}, {tn.admin, true}, {tn.owner, true}} {
		want(t, e.do(http.MethodGet, api+"/agents/avatars/catalog", &x.u, tn.ws, nil), http.StatusOK)
		put := e.do(http.MethodPut, avatarPath(a.ID), &x.u, tn.ws, body)
		del := e.do(http.MethodDelete, avatarPath(a.ID), &x.u, tn.ws, nil)
		if x.allowed {
			want(t, put, http.StatusOK)
			want(t, del, http.StatusOK)
		} else {
			want(t, put, http.StatusForbidden)
			want(t, del, http.StatusForbidden)
		}
	}
	// The member's refused PUT wrote nothing: only the three allowed ones did.
	if n := e.count(`SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND type = $2`, tn.ws, agents.AvatarChangedType); n != 6 {
		t.Errorf("%d avatar activity rows, want 6 (3 choices, 3 resets)", n)
	}
	// A viewer can't read the catalog (the gate's floor is member).
	viewer := fostest.NewUser(t, e.pool, "avroles-viewer")
	fostest.AddMember(t, e.pool, tn.ws, viewer, "viewer")
	want(t, e.do(http.MethodGet, api+"/agents/avatars/catalog", &viewer, tn.ws, nil), http.StatusForbidden)
	// No session at all.
	want(t, e.do(http.MethodGet, api+"/agents/avatars/catalog", nil, tn.ws, nil), http.StatusUnauthorized)
}

// TestAvatarUnknownCharacter400: a character or palette the catalog doesn't
// have is a 400 with its code, and nothing is stored.
func TestAvatarUnknownCharacter400(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("avunknown")
	a := e.agent(tn, "Unknown", "Checks", "")
	for _, body := range []map[string]any{
		{"character": "gandalf", "palette": "cat-7"},
		{"character": "Pip", "palette": "cat-7"},
		{"character": "", "palette": "cat-7"},
		{"palette": "cat-7"},
		{},
	} {
		wantErr(t, e.do(http.MethodPut, avatarPath(a.ID), &tn.manager, tn.ws, body), http.StatusBadRequest, "unknown_character")
	}
	for _, pal := range []string{"cat-1", "cat-99", "red", ""} {
		wantErr(t, e.do(http.MethodPut, avatarPath(a.ID), &tn.manager, tn.ws, map[string]any{"character": "pip", "palette": pal}), http.StatusBadRequest, "unknown_palette")
	}
	if _, _, _, _, ok := e.avatarRow(a.ID); ok {
		t.Error("a refused choice was stored")
	}
	if n := e.count(`SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND type = $2`, tn.ws, agents.AvatarChangedType); n != 0 {
		t.Errorf("%d activity rows for refused choices", n)
	}
	// The same from Go.
	_, err := e.s.PutAvatar(scope(tn.ws, tn.manager, platform.RoleManager), a.ID, agents.AvatarInput{Character: "gandalf", Palette: "cat-7"})
	var pe *platform.Error
	if !errors.As(err, &pe) || pe.Status != http.StatusBadRequest || pe.Code != "unknown_character" {
		t.Errorf("Go call: %v", err)
	}
}

// TestAccessoryNotForCharacter400: an accessory the character doesn't list
// (or one the catalog doesn't have) is a 400; one it lists is fine.
func TestAccessoryNotForCharacter400(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("avaccessory")
	a := e.agent(tn, "Accessory", "Checks", "")
	for _, acc := range []string{"cap", "scarf", "glasses", "monocle", "Headset"} {
		wantErr(t, e.do(http.MethodPut, avatarPath(a.ID), &tn.manager, tn.ws, map[string]any{"character": "nova", "palette": "cat-8", "accessory": acc}),
			http.StatusBadRequest, "accessory_not_for_character")
	}
	if _, _, _, _, ok := e.avatarRow(a.ID); ok {
		t.Error("a refused choice was stored")
	}
	for _, acc := range []string{"headset", "badge"} {
		r := e.do(http.MethodPut, avatarPath(a.ID), &tn.manager, tn.ws, map[string]any{"character": "nova", "palette": "cat-8", "accessory": acc})
		want(t, r, http.StatusOK)
		if got := avatarOf(t, r); got.Accessory == nil || *got.Accessory != acc {
			t.Errorf("%s: %+v", acc, got)
		}
	}
}

// TestAgentSummaryHasAvatar: the roster, Works with, GET, PATCH and create all
// carry avatar: the default (chosen false) with no row, the choice after a PUT.
func TestAgentSummaryHasAvatar(t *testing.T) {
	sp := loadSpec(t)
	e := newEnv(t)
	tn := e.tenant("avsummary")

	// Create carries the default.
	r := e.do(http.MethodPost, api+"/agents", &tn.manager, tn.ws, map[string]any{"name": "Summary", "role": "Has a face"})
	want(t, r, http.StatusCreated)
	var a agents.Agent
	r.json(t, &a)
	def := agents.DefaultAvatar(a.ID.String(), "")
	if a.Avatar != def || a.Avatar.Chosen {
		t.Fatalf("create: %+v, want %+v", a.Avatar, def)
	}
	b := e.agent(tn, "Colleague", "Reports", "")
	want(t, e.do(http.MethodPatch, api+"/agents/"+b.ID.String(), &tn.manager, tn.ws, map[string]any{"reports_to": a.ID}), http.StatusOK)

	list := func() map[uuid.UUID]agents.AgentSummary {
		t.Helper()
		r := e.do(http.MethodGet, api+"/agents", &tn.member, tn.ws, nil)
		want(t, r, http.StatusOK)
		var raw struct {
			Items []map[string]json.RawMessage `json:"items"`
		}
		r.json(t, &raw)
		var v any
		_ = json.Unmarshal(r.body, &v)
		for _, msg := range sp.check(sp.response("/api/v1/fos/agents", "GET", "200"), v, "GET /agents") {
			t.Error(msg)
		}
		var typed struct {
			Items []agents.AgentSummary `json:"items"`
		}
		r.json(t, &typed)
		out := map[uuid.UUID]agents.AgentSummary{}
		for i, it := range typed.Items {
			if _, ok := raw.Items[i]["avatar"]; !ok {
				t.Errorf("%s: no avatar key", it.Slug)
			}
			out[it.ID] = it
		}
		return out
	}
	get := func(id uuid.UUID) agents.Agent {
		t.Helper()
		r := e.do(http.MethodGet, api+"/agents/"+id.String(), &tn.member, tn.ws, nil)
		want(t, r, http.StatusOK)
		var v any
		_ = json.Unmarshal(r.body, &v)
		for _, msg := range sp.check(sp.response("/api/v1/fos/agents/{id}", "GET", "200"), v, "GET /agents/{id}") {
			t.Error(msg)
		}
		var ag agents.Agent
		r.json(t, &ag)
		return ag
	}
	worksWith := func(id uuid.UUID) map[uuid.UUID]agents.AgentAvatar {
		t.Helper()
		r := e.do(http.MethodGet, api+"/agents/"+id.String()+"/works-with", &tn.member, tn.ws, nil)
		want(t, r, http.StatusOK)
		var body struct {
			Items []agents.WorksWithItem `json:"items"`
		}
		r.json(t, &body)
		out := map[uuid.UUID]agents.AgentAvatar{}
		for _, it := range body.Items {
			out[it.Agent.ID] = it.Agent.Avatar
		}
		return out
	}

	// No row: the default everywhere, built-ins included.
	l := list()
	if got := l[a.ID].Avatar; got != def {
		t.Errorf("list: %+v, want %+v", got, def)
	}
	var conductor *agents.AgentSummary
	for _, s := range l {
		if s.Slug == "conductor" {
			s := s
			conductor = &s
		}
		if s.Avatar.Character == "" || s.Avatar.Palette == "" || s.Avatar.CatalogVersion == 0 {
			t.Errorf("%s: empty avatar %+v", s.Slug, s.Avatar)
		}
	}
	if conductor == nil {
		t.Fatal("no Conductor in the list")
	}
	if conductor.Avatar.Character != "orbit" || conductor.Avatar.Chosen {
		t.Errorf("Conductor: %+v, want orbit by default", conductor.Avatar)
	}
	if got := get(conductor.ID).Avatar; got.Character != "orbit" {
		t.Errorf("GET Conductor: %+v", got)
	}
	if got := get(a.ID).Avatar; got != def {
		t.Errorf("get: %+v, want %+v", got, def)
	}
	if got := worksWith(b.ID)[a.ID]; got != def {
		t.Errorf("works-with: %+v, want %+v", got, def)
	}

	// After a PUT: the choice everywhere.
	want(t, e.do(http.MethodPut, avatarPath(a.ID), &tn.manager, tn.ws, map[string]any{"character": "juno", "palette": "cat-11", "accessory": "scarf"}), http.StatusOK)
	chosen := agents.AgentAvatar{Character: "juno", Palette: "cat-11", Accessory: str("scarf"), Chosen: true, CatalogVersion: 1}
	same := func(at string, got agents.AgentAvatar) {
		t.Helper()
		if got.Character != chosen.Character || got.Palette != chosen.Palette || got.Accessory == nil || *got.Accessory != "scarf" || !got.Chosen || got.CatalogVersion != 1 {
			t.Errorf("%s: %+v, want %+v", at, got, chosen)
		}
	}
	same("list", list()[a.ID].Avatar)
	same("get", get(a.ID).Avatar)
	same("works-with", worksWith(b.ID)[a.ID])
	r = e.do(http.MethodPatch, api+"/agents/"+a.ID.String(), &tn.manager, tn.ws, map[string]any{"role": "Still has a face"})
	want(t, r, http.StatusOK)
	var patched agents.Agent
	r.json(t, &patched)
	same("patch", patched.Avatar)
	// The other agent keeps its default.
	if got := list()[b.ID].Avatar; got != agents.DefaultAvatar(b.ID.String(), "") {
		t.Errorf("other agent: %+v", got)
	}

	// After a reset: the default again.
	want(t, e.do(http.MethodDelete, avatarPath(a.ID), &tn.manager, tn.ws, nil), http.StatusOK)
	if got := list()[a.ID].Avatar; got != def {
		t.Errorf("list after reset: %+v", got)
	}
	if got := get(a.ID).Avatar; got != def {
		t.Errorf("get after reset: %+v", got)
	}
}

// TestAvatarChangePublishes: a choice and a reset each write an
// agents.avatar_changed activity row on the agents topic and publish it to
// the workspace's subscribers, with the new avatar in the data.
func TestAvatarChangePublishes(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("avpublish")
	other := e.tenant("avpublish-other")
	a := e.agent(tn, "Publisher", "Announces", "")
	sub := e.d.Events.Subscribe(tn.ws)
	defer sub.Close()
	subOther := e.d.Events.Subscribe(other.ws)
	defer subOther.Close()

	want(t, e.do(http.MethodPut, avatarPath(a.ID), &tn.manager, tn.ws, map[string]any{"character": "tock", "palette": "cat-9", "accessory": "cap"}), http.StatusOK)
	want(t, e.do(http.MethodDelete, avatarPath(a.ID), &tn.manager, tn.ws, nil), http.StatusOK)

	if n := e.count(`SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND topic = 'agents' AND type = $2 AND subject_id = $3 AND actor_id = $4`,
		tn.ws, agents.AvatarChangedType, a.ID.String(), tn.manager.ID); n != 2 {
		t.Errorf("%d activity rows, want 2", n)
	}
	type data struct {
		AgentID uuid.UUID          `json:"agent_id"`
		Avatar  agents.AgentAvatar `json:"avatar"`
	}
	var got []data
	timeout := time.After(5 * time.Second)
	for len(got) < 2 {
		select {
		case ev := <-sub.C:
			if ev.Topic != platform.TopicAgents || ev.Type != agents.AvatarChangedType {
				continue
			}
			if ev.SubjectID == nil || *ev.SubjectID != a.ID.String() {
				t.Errorf("subject %v", ev.SubjectID)
			}
			var d data
			if err := json.Unmarshal(ev.Data, &d); err != nil {
				t.Fatal(err)
			}
			got = append(got, d)
		case <-timeout:
			t.Fatalf("saw %d avatar events, want 2", len(got))
		}
	}
	if got[0].AgentID != a.ID || got[0].Avatar.Character != "tock" || !got[0].Avatar.Chosen || got[0].Avatar.Accessory == nil {
		t.Errorf("first event %+v", got[0])
	}
	if got[1].Avatar != agents.DefaultAvatar(a.ID.String(), "") {
		t.Errorf("reset event %+v", got[1])
	}
	// Nothing reached the other workspace.
	select {
	case ev := <-subOther.C:
		if ev.Type == agents.AvatarChangedType {
			t.Errorf("the other workspace saw %+v", ev)
		}
	case <-time.After(200 * time.Millisecond):
	}
}

// TestAvatarSetInJobScope (W05-18): the demo generator sets avatars from Go
// inside a job scope: RLS applies, chosen_by and the activity actor are the
// job, and a scope for another workspace (or none) is refused.
func TestAvatarSetInJobScope(t *testing.T) {
	e := newEnv(t)
	tn, other := e.tenant("avjob"), e.tenant("avjob-other")
	a := e.agent(tn, "Demo", "Made by the generator", "")
	b := e.agent(other, "Elsewhere", "Not yours", "")
	ctx := platform.JobScope(context.Background(), tn.ws, "demo.generate")

	got, err := e.s.SetAvatar(ctx, tn.ws, a.ID, agents.AvatarInput{Character: "drift", Palette: "cat-8", Accessory: str("scarf")})
	if err != nil {
		t.Fatal(err)
	}
	if got.Character != "drift" || got.Palette != "cat-8" || !got.Chosen || got.Accessory == nil || *got.Accessory != "scarf" {
		t.Fatalf("%+v", got)
	}
	if ch, _, _, by, ok := e.avatarRow(a.ID); !ok || ch != "drift" || by != "demo.generate" {
		t.Errorf("row %s by %q (%v)", ch, by, ok)
	}
	if n := e.count(`SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND type = $2 AND actor_kind = 'system' AND actor_id = 'demo.generate'`,
		tn.ws, agents.AvatarChangedType); n != 1 {
		t.Errorf("%d job activity rows, want 1", n)
	}
	// The roster shows the job's choice.
	r := e.do(http.MethodGet, api+"/agents/"+a.ID.String(), &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	var ag agents.Agent
	r.json(t, &ag)
	if ag.Avatar.Character != "drift" || !ag.Avatar.Chosen {
		t.Errorf("GET after the job: %+v", ag.Avatar)
	}
	// Validation holds for jobs too.
	_, err = e.s.SetAvatar(ctx, tn.ws, a.ID, agents.AvatarInput{Character: "drift", Palette: "cat-8", Accessory: str("badge")})
	var pe *platform.Error
	if !errors.As(err, &pe) || pe.Code != "accessory_not_for_character" {
		t.Errorf("bad accessory from a job: %v", err)
	}
	// Another workspace's agent under this job's scope: RLS hides it.
	_, err = e.s.SetAvatar(ctx, tn.ws, b.ID, agents.AvatarInput{Character: "pip", Palette: "cat-7"})
	if !errors.As(err, &pe) || pe.Status != http.StatusNotFound {
		t.Errorf("B's agent from A's job: %v", err)
	}
	// A scope that doesn't match the workspace asked for, or none, is refused.
	_, err = e.s.SetAvatar(ctx, other.ws, b.ID, agents.AvatarInput{Character: "pip", Palette: "cat-7"})
	if !errors.As(err, &pe) || pe.Status != http.StatusNotFound {
		t.Errorf("mismatched scope: %v", err)
	}
	if _, err := e.s.SetAvatar(context.Background(), tn.ws, a.ID, agents.AvatarInput{Character: "pip", Palette: "cat-7"}); !errors.Is(err, platform.ErrNoScope) {
		t.Errorf("no scope: %v", err)
	}
	if _, _, _, _, ok := e.avatarRow(b.ID); ok {
		t.Error("B's agent got a row")
	}
	// The matching job in the other workspace works.
	if _, err := e.s.SetAvatar(platform.JobScope(context.Background(), other.ws, "demo.generate"), other.ws, b.ID, agents.AvatarInput{Character: "pip", Palette: "cat-7"}); err != nil {
		t.Errorf("B's own job: %v", err)
	}
	// An agent acting for a user writes the user as chooser (AgentScope keeps the user).
	actx := platform.AgentScope(scope(tn.ws, tn.manager, platform.RoleManager), a.ID.String())
	if _, err := e.s.SetAvatar(actx, tn.ws, a.ID, agents.AvatarInput{Character: "moss", Palette: "cat-7"}); err != nil {
		t.Fatal(err)
	}
	if _, _, _, by, _ := e.avatarRow(a.ID); by != tn.manager.ID {
		t.Errorf("agent scope chooser %q, want the user", by)
	}
}
