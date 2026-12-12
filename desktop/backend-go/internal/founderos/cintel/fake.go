package cintel

import (
	"bytes"
	"context"
	"embed"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/fakes"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// The fixture worlds are written by services/content-lab/scripts/gen-fixtures.ts
// from the fork's own view builders, so the fake serves what the fork would.
//
//go:embed testdata/worlds/*.json
var worldFS embed.FS

// Worlds are the fixture scenarios (M03 §6.12).
var Worlds = []string{"full", "thin", "fresh", "quiet", "blocked", "running", "degraded"}

// World is one fixture world: every page, sheet, Ask and Setup view.
type World struct {
	Scenario string                                `json:"scenario"`
	AsOf     string                                `json:"as_of"`
	Pages    map[string]json.RawMessage            `json:"pages"`
	Sheets   map[string]map[string]json.RawMessage `json:"sheets"`
	Ask      json.RawMessage                       `json:"ask"`
	Setup    json.RawMessage                       `json:"setup"`
	// Variants are filtered page builds keyed `page?k=v&...` (keys sorted), as gen-fixtures writes them.
	Variants map[string]json.RawMessage `json:"variants"`
	// Audience is GET /internal/v1/audience (W10-29).
	Audience json.RawMessage `json:"audience"`
}

// variantKey is gen-fixtures' key for a filtered page: the query's own keys, sorted, without the fork's internal flags.
func variantKey(page string, q url.Values) string {
	keys := []string{}
	for k, v := range q {
		if len(v) == 0 || v[0] == "" || k == "sample" || k == "limit" || k == "apify_key" || k == "studio_off" {
			continue
		}
		keys = append(keys, k)
	}
	if len(keys) == 0 {
		return page
	}
	sort.Strings(keys)
	parts := make([]string, len(keys))
	for i, k := range keys {
		parts[i] = k + "=" + q.Get(k)
	}
	return page + "?" + strings.Join(parts, "&")
}

var (
	worldsOnce sync.Once
	worlds     map[string]World
	worldsErr  error
)

// LoadWorld returns a fixture world by name.
func LoadWorld(name string) (World, error) {
	worldsOnce.Do(func() {
		worlds = map[string]World{}
		for _, n := range Worlds {
			b, err := worldFS.ReadFile("testdata/worlds/" + n + ".json")
			if err != nil {
				worldsErr = err
				return
			}
			var w World
			var buf bytes.Buffer
			if err := json.Compact(&buf, b); err == nil {
				b = buf.Bytes()
			}
			if err := json.Unmarshal(b, &w); err != nil {
				worldsErr = fmt.Errorf("world %s: %w", n, err)
				return
			}
			worlds[n] = w
		}
	})
	if worldsErr != nil {
		return World{}, worldsErr
	}
	w, ok := worlds[name]
	if !ok {
		return World{}, fmt.Errorf("no fixture world %q", name)
	}
	return w, nil
}

type fakeRun struct {
	ID, FOSRunID, Line, Kind, State string
	Reservation                     string
	MaxUSD                          float64
	Polls                           int
	Credential                      bool
	Created                         time.Time
}

type fakeSource struct {
	ID, Platform, Handle, Kind string
	Paused                     bool
	Label                      *string
}

// Fake is the in-memory Content Lab: fixture views for reads, state for
// writes, zero-cost usage rows so the metering path runs without spend.
type Fake struct {
	*fakes.Service
	realKey bool

	mu       sync.Mutex
	ws       map[uuid.UUID]Workspace
	world    string
	sources  map[string][]fakeSource
	runs     map[string][]*fakeRun
	usage    map[string][]map[string]any
	acked    map[string]int
	ideas    map[string][]string
	batches  map[string]string
	scripts  map[string]int
	seq      int
	LastCall Call
}

// NewFake builds the fake; realKey says whether CINTEL_URL and its key are set.
func NewFake(realKey bool) *Fake {
	w := strings.TrimSpace(os.Getenv("FOS_FAKE_CINTEL_WORLD"))
	if w == "" {
		w = "full"
	}
	return &Fake{Service: fakes.NewService("cintel", "Content Lab", nil), realKey: realKey, ws: map[uuid.UUID]Workspace{}, world: w,
		sources: map[string][]fakeSource{}, runs: map[string][]*fakeRun{}, usage: map[string][]map[string]any{}, acked: map[string]int{},
		ideas: map[string][]string{}, batches: map[string]string{}, scripts: map[string]int{}}
}

// Fake is true.
func (f *Fake) Fake() bool { return true }

// SetWorld picks the fixture world reads answer from (tests).
func (f *Fake) SetWorld(name string) { f.mu.Lock(); f.world = name; f.mu.Unlock() }

// WorldName is the current fixture world.
func (f *Fake) WorldName() string { f.mu.Lock(); defer f.mu.Unlock(); return f.world }

// Health is the fake's honest line (never Live).
func (f *Fake) Health(context.Context) platform.ServiceHealth { return f.Switch.Health(f.realKey) }

// Details are the fake's capabilities: nothing is live behind a fake.
func (f *Fake) Details(ctx context.Context) (Details, error) {
	if err := f.Switch.Apply(ctx, "The Content Lab service"); err != nil {
		return Details{}, err
	}
	now := time.Now().UTC().Format(time.RFC3339)
	ns := Capability{State: "not_set_up", CheckedAt: now}
	return Details{OK: true, Version: "fake", SourceSHA: "fixture", Capabilities: map[string]Capability{"apify": ns, "gemini": ns, "stt": ns}}, nil
}

// workspaceID is a stable uuid per FounderOS workspace (the fork needs a uuid).
func workspaceID(fos uuid.UUID) string {
	return uuid.NewSHA1(uuid.NameSpaceOID, []byte("cintel:"+fos.String())).String()
}

// EnsureWorkspace returns the same workspace for the same FounderOS id.
func (f *Fake) EnsureWorkspace(ctx context.Context, fosWorkspace uuid.UUID) (Workspace, error) {
	if err := f.Service.Do(ctx, "EnsureWorkspace", fosWorkspace); err != nil {
		return Workspace{}, err
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if w, ok := f.ws[fosWorkspace]; ok {
		return w, nil
	}
	w := Workspace{ID: workspaceID(fosWorkspace), Slug: Slug(fosWorkspace)}
	f.ws[fosWorkspace] = w
	return w, nil
}

// Forget drops a workspace (tests: a deleted link to repair).
func (f *Fake) Forget(fosWorkspace uuid.UUID) {
	f.mu.Lock()
	delete(f.ws, fosWorkspace)
	f.mu.Unlock()
}

// Usage adds an outbox row for a workspace (tests: the metering path).
func (f *Fake) Usage(acting string, row map[string]any) {
	f.mu.Lock()
	defer f.mu.Unlock()
	row["id"] = len(f.usage[acting]) + 1
	f.usage[acting] = append(f.usage[acting], row)
}

func okJSON(v any) (Response, error) {
	b, err := json.Marshal(v)
	return Response{Status: 200, Body: b}, err
}

func status(code int, v any) (Response, error) {
	b, _ := json.Marshal(v)
	return Response{Status: code, Body: b}, nil
}

func refuse(code int, c, msg string) (Response, error) {
	return status(code, map[string]any{"error": map[string]any{"code": c, "message": msg, "ref": "fake"}})
}

func bodyMap(b any) map[string]any {
	raw, _ := json.Marshal(b)
	m := map[string]any{}
	_ = json.Unmarshal(raw, &m)
	return m
}

// Do routes an allow-listed call to the fixture world or the fake's state.
func (f *Fake) Do(ctx context.Context, c Call) (Response, error) {
	route := Match(c.Method, c.Path)
	if route == "" {
		return Response{}, ErrNotAllowed
	}
	if err := f.Service.Do(ctx, route, c.Path); err != nil {
		return Response{}, err
	}
	f.mu.Lock()
	f.LastCall = c
	world := f.world
	f.mu.Unlock()
	w, err := LoadWorld(world)
	if err != nil {
		return Response{}, platform.Internal(err)
	}
	seg := strings.Split(strings.Trim(c.Path, "/"), "/")
	id := func(i int) string {
		if i < len(seg) {
			return seg[i]
		}
		return ""
	}
	in := bodyMap(c.Body)
	f.mu.Lock()
	defer f.mu.Unlock()
	switch route {
	case "POST /internal/v1/workspaces":
		return status(201, map[string]any{"cintel_workspace_id": workspaceID(uuid.MustParse(fmt.Sprint(in["fos_workspace_id"]))), "created": false})
	case "DELETE /internal/v1/workspaces/{id}":
		return Response{Status: 204}, nil
	case "GET /internal/v1/pages/{page}":
		v, ok := w.Pages[id(3)]
		if !ok {
			return refuse(404, "not_found", "Not found.")
		}
		if fv, ok := w.Variants[variantKey(id(3), c.Query)]; ok {
			v = fv
		}
		return Response{Status: 200, Body: v}, nil
	case "GET /internal/v1/audience":
		if len(w.Audience) == 0 {
			return okJSON(map[string]any{"as_of": w.AsOf, "rows": []any{}})
		}
		return Response{Status: 200, Body: w.Audience}, nil
	case "GET /internal/v1/sheets/{kind}/{id}":
		v, ok := w.Sheets[id(3)][id(4)]
		if !ok {
			return refuse(404, "not_found", "Not found.")
		}
		return Response{Status: 200, Body: v}, nil
	case "GET /internal/v1/ask":
		return Response{Status: 200, Body: w.Ask}, nil
	case "GET /internal/v1/setup":
		return Response{Status: 200, Body: w.Setup}, nil
	case "GET /internal/v1/sources":
		items := []map[string]any{}
		for _, s := range f.sources[c.Acting] {
			items = append(items, map[string]any{"id": s.ID, "platform": s.Platform, "handle": s.Handle, "kind": s.Kind, "paused": s.Paused, "label": s.Label, "follower_count": nil, "posts": 0, "created_at": "2026-11-20T00:00:00Z"})
		}
		return okJSON(map[string]any{"items": items, "next_cursor": nil})
	case "POST /internal/v1/sources":
		h := strings.TrimPrefix(strings.ToLower(fmt.Sprint(in["handle"])), "@")
		for _, s := range f.sources[c.Acting] {
			if s.Handle == h && s.Platform == fmt.Sprint(in["platform"]) {
				return refuse(409, "exists", fmt.Sprintf("%s on %s is already a source.", h, s.Platform))
			}
		}
		f.seq++
		s := fakeSource{ID: uuid.NewSHA1(uuid.NameSpaceOID, []byte(fmt.Sprint("src", f.seq, c.Acting))).String(), Platform: fmt.Sprint(in["platform"]), Handle: h, Kind: fmt.Sprint(in["kind"])}
		f.sources[c.Acting] = append(f.sources[c.Acting], s)
		return status(201, map[string]any{"id": s.ID, "platform": s.Platform, "handle": s.Handle, "kind": s.Kind, "paused": false, "label": nil, "follower_count": nil, "posts": 0, "created_at": "2026-11-20T00:00:00Z"})
	case "POST /internal/v1/sources/bulk":
		return okJSON(map[string]any{"added": []any{}, "skipped": []any{}})
	case "PATCH /internal/v1/sources/{id}", "DELETE /internal/v1/sources/{id}":
		for i, s := range f.sources[c.Acting] {
			if s.ID == id(3) {
				if c.Method == http.MethodDelete {
					f.sources[c.Acting] = append(f.sources[c.Acting][:i], f.sources[c.Acting][i+1:]...)
					return okJSON(map[string]any{"handle": s.Handle, "posts": 0})
				}
				if p, ok := in["paused"].(bool); ok {
					f.sources[c.Acting][i].Paused = p
				}
				if k, ok := in["kind"].(string); ok {
					f.sources[c.Acting][i].Kind = k
				}
				return okJSON(map[string]any{"id": s.ID, "platform": s.Platform, "handle": s.Handle, "kind": f.sources[c.Acting][i].Kind, "paused": f.sources[c.Acting][i].Paused, "label": nil, "follower_count": nil, "posts": 0, "created_at": "2026-11-20T00:00:00Z"})
			}
		}
		return refuse(404, "not_found", "Not found.")
	case "POST /internal/v1/runs/plan":
		if p, ok := f.radarPlan(c.Acting, fmt.Sprint(in["kind"]), fmt.Sprint(in["line"])); ok {
			return okJSON(p)
		}
		return okJSON(map[string]any{"line": in["line"], "kind": in["kind"], "items": 40, "est_usd": map[string]any{"low": 0.11, "point": 0.13, "high": 0.18}, "thinned": false, "skipped": []any{}, "price_source": "fixture prices", "calibration": 1})
	case "POST /internal/v1/runs":
		if in["reservation_id"] == nil || in["reservation_id"] == "" {
			return refuse(409, "no_reservation", "A costed run needs a FounderOS spend reservation.")
		}
		for _, r := range f.runs[c.Acting] {
			if r.FOSRunID == fmt.Sprint(in["fos_run_id"]) {
				return status(202, map[string]any{"run_id": r.ID, "batch_id": nil, "state": r.State})
			}
		}
		f.seq++
		_, hasKey := bodyMap(in["credentials"])["apify_token"]
		r := &fakeRun{ID: uuid.NewSHA1(uuid.NameSpaceOID, []byte(fmt.Sprint("run", f.seq, c.Acting))).String(), FOSRunID: fmt.Sprint(in["fos_run_id"]), Line: fmt.Sprint(in["line"]), Kind: fmt.Sprint(in["kind"]), State: "queued", Reservation: fmt.Sprint(in["reservation_id"]), Credential: hasKey, Created: time.Now()}
		if v, ok := in["max_usd"].(float64); ok {
			r.MaxUSD = v
		}
		f.runs[c.Acting] = append(f.runs[c.Acting], r)
		return status(202, map[string]any{"run_id": r.ID, "batch_id": nil, "state": "queued"})
	case "GET /internal/v1/runs":
		items := []any{}
		for _, r := range f.runs[c.Acting] {
			items = append(items, f.progress(c.Acting, r, false))
		}
		return okJSON(map[string]any{"items": items, "next_cursor": nil})
	case "GET /internal/v1/runs/{id}":
		for _, r := range f.runs[c.Acting] {
			if r.ID == id(3) || r.FOSRunID == id(3) {
				return okJSON(f.progress(c.Acting, r, true))
			}
		}
		return refuse(404, "not_found", "Not found.")
	case "POST /internal/v1/runs/{id}/stop":
		for _, r := range f.runs[c.Acting] {
			if r.ID == id(3) {
				if r.State != "queued" && r.State != "running" {
					return refuse(409, "not_running", "This run is not running.")
				}
				r.State = "stopped"
				return okJSON(map[string]any{"state": "stopped"})
			}
		}
		return refuse(404, "not_found", "Not found.")
	case "GET /internal/v1/schedule":
		return okJSON(map[string]any{"items": []any{
			map[string]any{"job": "sync", "label": "Daily sync", "cron": "0 5 * * *", "money": true, "enabled": true, "line": "apify.sync", "scheduled_by": "founderos"},
			map[string]any{"job": "lab-measure", "label": "Measures recompute", "cron": "*/30 * * * *", "money": false, "enabled": true, "line": nil, "scheduled_by": "fork"},
		}})
	case "PUT /internal/v1/schedule/{job}":
		if id(3) == "sync" || id(3) == "snapshots" || id(3) == "x" || id(3) == "transcribe" || strings.HasPrefix(id(3), "radar.") {
			return refuse(409, "scheduled_by_founderos", "Money jobs are scheduled by FounderOS, not the Lab service.")
		}
		return okJSON(map[string]any{"job": id(3), "enabled": in["enabled"], "cron": "*/30 * * * *", "money": false})
	case "GET /internal/v1/schedule/due":
		items := []any{}
		if len(f.sources[c.Acting]) > 0 {
			items = append(items, map[string]any{"job": "sync", "line": "apify.sync", "kind": "sync", "plan": map[string]any{"line": "apify.sync", "kind": "sync", "items": 30, "est_usd": map[string]any{"low": 0.07, "point": 0.08, "high": 0.1}, "thinned": false, "skipped": []any{}, "price_source": "fixture prices", "calibration": 1}})
			// The Radar's money jobs (M03 §6.5), as the fork plans them: the X watch list
			// hourly once an X account is watched, TikTok Creative Center and Product Hunt at 09:00.
			now, _ := time.Parse(time.RFC3339, c.Query.Get("now"))
			for _, j := range []struct{ job, kind, line string }{{"radar.x", "radar_x", "apify.radar_x"}, {"radar.tiktok_cc", "radar_tiktok", "apify.radar_tiktok"}, {"radar.producthunt", "radar_producthunt", "apify.radar_producthunt"}} {
				if j.kind != "radar_x" && (now.IsZero() || now.UTC().Hour() != 9 || now.UTC().Minute() >= 15) {
					continue
				}
				if p, _ := f.radarPlan(c.Acting, j.kind, j.line); p["items"].(int) > 0 {
					items = append(items, map[string]any{"job": j.job, "line": j.line, "kind": j.kind, "plan": p})
				}
			}
		}
		return okJSON(map[string]any{"items": items})
	case "POST /internal/v1/posts/{id}/exogenous", "DELETE /internal/v1/posts/{id}/exogenous":
		return okJSON(map[string]any{"post_id": id(3), "exo_reason": in["reason"]})
	case "POST /internal/v1/ideas/prepare":
		if in["action"] == "from_event" {
			if g, ok := f.grounding(w, fmt.Sprint(in["event_id"]), fmt.Sprint(in["angle"])); ok && g < 2 {
				return refuse(422, "not_grounded", groundingSentence(g))
			}
		}
		f.seq++
		bid := uuid.NewSHA1(uuid.NameSpaceOID, []byte(fmt.Sprint("batch", f.seq))).String()
		f.batches[bid] = fmt.Sprint(in["action"])
		rounds := 3
		if in["action"] == "from_event" {
			rounds = 1
		}
		calls := []any{}
		for i := 1; i <= rounds; i++ {
			calls = append(calls, map[string]any{"round": i, "system": "fixture system", "user": fmt.Sprintf("fixture round %d", i), "json_schema": map[string]any{"type": "object"}})
		}
		return okJSON(map[string]any{"batch_id": bid, "calls": calls, "grounding_n": 4, "existing": nil})
	case "POST /internal/v1/ideas/commit":
		if _, ok := f.batches[fmt.Sprint(in["batch_id"])]; !ok {
			return refuse(404, "not_found", "Not found.")
		}
		delete(f.batches, fmt.Sprint(in["batch_id"]))
		kept := []string{}
		n := 10
		if rs, ok := in["results"].([]any); ok && len(rs) == 1 {
			n = 1
		}
		for i := 0; i < n; i++ {
			f.seq++
			kept = append(kept, uuid.NewSHA1(uuid.NameSpaceOID, []byte(fmt.Sprint("idea", f.seq))).String())
		}
		f.ideas[c.Acting] = append(f.ideas[c.Acting], kept...)
		return okJSON(map[string]any{"kept": kept, "dropped": []any{}, "spread_pct": 31, "unmet": []any{}, "candidates": 24})
	case "POST /internal/v1/ideas":
		if ev, _ := in["event_id"].(string); ev != "" {
			if g, ok := f.grounding(w, ev, fmt.Sprint(in["angle"])); ok && g < 2 {
				return refuse(422, "not_grounded", groundingSentence(g))
			}
		}
		if t := strings.TrimSpace(fmt.Sprint(in["title"])); len(t) < 8 {
			return refuse(400, "invalid_title", "Write at least 8 characters.")
		}
		f.seq++
		nid := uuid.NewSHA1(uuid.NameSpaceOID, []byte(fmt.Sprint("idea", f.seq))).String()
		f.ideas[c.Acting] = append(f.ideas[c.Acting], nid)
		return status(201, map[string]any{"idea_id": nid, "existing": false})
	case "POST /internal/v1/ideas/{id}/state":
		return okJSON(map[string]any{"idea_id": id(3), "state": in["state"]})
	case "GET /internal/v1/ideas/{id}/handoff":
		sheet, ok := w.Sheets["idea"][id(3)]
		if !ok {
			return refuse(404, "not_found", "Not found.")
		}
		var v struct {
			Idea struct {
				Title, Angle string
				Tension      *struct{ Belief, Reframe string } `json:"tension"`
				HookRecs     []string                          `json:"hook_recs"`
				Grounding    []struct {
					PostURL   *string `json:"post_url"`
					Creator   string  `json:"creator"`
					RatioText string  `json:"ratio_text"`
				} `json:"grounding"`
			} `json:"idea"`
		}
		_ = json.Unmarshal(sheet, &v)
		g := []any{}
		for _, x := range v.Idea.Grounding {
			g = append(g, map[string]any{"post_url": x.PostURL, "creator": x.Creator, "ratio_text": x.RatioText})
		}
		var tension any
		if v.Idea.Tension != nil {
			tension = map[string]any{"belief": v.Idea.Tension.Belief, "reframe": v.Idea.Tension.Reframe}
		}
		return okJSON(map[string]any{"cintel_idea_id": id(3), "title": v.Idea.Title, "angle": v.Idea.Angle, "tension": tension, "hook_recs": v.Idea.HookRecs, "format": "Screen recording", "platform": "instagram", "duration_s": 45,
			"grounding": g, "script": nil, "lab_url": c.Query.Get("lab_url") + "/lab/ideas?idea=" + id(3)})
	case "POST /internal/v1/scripts/prepare":
		f.seq++
		return okJSON(map[string]any{"draft_id": uuid.NewSHA1(uuid.NameSpaceOID, []byte(fmt.Sprint("draft", f.seq))).String(), "calls": []any{map[string]any{"round": 1, "system": "fixture", "user": "fixture script", "json_schema": map[string]any{"type": "object"}}}})
	case "POST /internal/v1/scripts/commit":
		f.seq++
		sid := uuid.NewSHA1(uuid.NameSpaceOID, []byte(fmt.Sprint("script", f.seq))).String()
		f.scripts[sid] = 1
		return okJSON(map[string]any{"script_id": sid, "version": 1, "rules": []any{}, "regenerate": false, "regenerate_note": nil})
	case "PATCH /internal/v1/scripts/{id}":
		cur := f.scripts[id(3)]
		if cur == 0 {
			cur = 2 // the fixture script is at version 2
		}
		if base, _ := in["base_version"].(float64); int(base) != cur {
			return refuse(409, "stale", fmt.Sprintf("This script changed since you opened it (now version %d). Reload to see it.", cur))
		}
		f.scripts[id(3)] = cur + 1
		return okJSON(map[string]any{"version": cur + 1})
	case "POST /internal/v1/scripts/{id}/restore":
		f.scripts[id(3)]++
		return okJSON(map[string]any{"version": f.scripts[id(3)] + 2})
	case "POST /internal/v1/scripts/{id}/judge/prepare":
		vars, _ := in["variants"].([]any)
		calls := []any{}
		for i := 0; i < len(vars); i++ {
			for j := i + 1; j < len(vars); j++ {
				calls = append(calls, map[string]any{"round": len(calls) + 1, "pair": []int{i, j}, "system": "fixture", "user": "A vs B", "json_schema": map[string]any{"type": "object"}},
					map[string]any{"round": len(calls) + 2, "pair": []int{j, i}, "system": "fixture", "user": "B vs A", "json_schema": map[string]any{"type": "object"}})
			}
		}
		f.seq++
		return okJSON(map[string]any{"batch_id": uuid.NewSHA1(uuid.NameSpaceOID, []byte(fmt.Sprint("judge", f.seq))).String(), "calls": calls})
	case "POST /internal/v1/scripts/{id}/judge/commit":
		return okJSON(map[string]any{"lean": []any{}})
	case "POST /internal/v1/predictions":
		f.seq++
		return status(201, map[string]any{"prediction_id": uuid.NewSHA1(uuid.NameSpaceOID, []byte(fmt.Sprint("pred", f.seq))).String(), "predictor": "brody"})
	case "POST /internal/v1/predictions/{id}/void":
		if strings.TrimSpace(fmt.Sprint(in["reason"])) == "" || in["reason"] == nil {
			return refuse(400, "invalid", "reason: A reason is required.")
		}
		return okJSON(map[string]any{"prediction_id": id(3), "voided": true})
	case "POST /internal/v1/tests":
		f.seq++
		return status(201, map[string]any{"test_id": uuid.NewSHA1(uuid.NameSpaceOID, []byte(fmt.Sprint("test", f.seq))).String()})
	case "PATCH /internal/v1/tests/{id}":
		return okJSON(map[string]any{"test_id": id(3), "state": in["state"]})
	case "POST /internal/v1/radar/events/{id}":
		return okJSON(map[string]any{"event_id": id(4), "action": in["action"]})
	case "GET /internal/v1/usage":
		after, _ := strconv.Atoi(c.Query.Get("after"))
		items := []any{}
		last := after
		for _, row := range f.usage[c.Acting] {
			if n, _ := row["id"].(int); n > after {
				items = append(items, row)
				last = n
			}
		}
		return okJSON(map[string]any{"items": items, "last_id": last})
	case "POST /internal/v1/usage/ack":
		if n, ok := in["through_id"].(float64); ok {
			f.acked[c.Acting] = int(n)
		}
		return Response{Status: 204}, nil
	}
	return refuse(404, "not_found", "Not found.")
}

// grounding reads the event sheet's angle breakouts in the fixture world.
func (f *Fake) grounding(w World, eventID, angle string) (int, bool) {
	sheet, ok := w.Sheets["event"][eventID]
	if !ok {
		return 0, false
	}
	var v struct {
		Angles []struct {
			Angle     string `json:"angle"`
			Breakouts int    `json:"breakouts"`
		} `json:"angles"`
	}
	if json.Unmarshal(sheet, &v) != nil {
		return 0, false
	}
	for _, a := range v.Angles {
		if a.Angle == angle {
			return a.Breakouts, true
		}
	}
	return 0, true
}

func groundingSentence(g int) string {
	word := "breakouts"
	if g == 1 {
		word = "breakout"
	}
	return fmt.Sprintf("Found %d %s on this angle. An idea needs 2 to be grounded.", g, word)
}

// progress walks a fake run queued, running, done on successive polls and
// adds one zero-cost usage row when it finishes.
func (f *Fake) progress(acting string, r *fakeRun, advance bool) map[string]any {
	if advance && (r.State == "queued" || r.State == "running") {
		r.Polls++
		switch {
		case r.Polls == 1:
			r.State = "running"
		case r.Polls >= 2:
			r.State = "done"
			f.usage[acting] = append(f.usage[acting], map[string]any{"id": len(f.usage[acting]) + 1, "run_id": r.ID, "kind": "apify", "provider": "apify", "model": nil, "quantity": 40, "unit": "item",
				"cost_usd": 0.0, "tokens_in": nil, "tokens_out": nil, "provider_ref": "apify:fake-" + r.ID[:8], "created_at": time.Now().UTC().Format(time.RFC3339)})
		}
	}
	done := 0
	if r.State == "running" {
		done = 20
	} else if r.State == "done" {
		done = 40
	}
	var actual any
	if r.State == "done" {
		actual = 0.0
	}
	return map[string]any{"run_id": r.ID, "fos_run_id": r.FOSRunID, "line": r.Line, "kind": r.Kind, "state": r.State,
		"rows":    []any{map[string]any{"kind": r.Kind, "platform": map[string]string{"radar_x": "twitter", "radar_tiktok": "tiktok", "radar_producthunt": "producthunt"}[r.Kind] + map[bool]string{true: "instagram"}[!strings.HasPrefix(r.Kind, "radar_")], "state": r.State, "done": done, "total": 40, "cost_usd": actual}},
		"est_usd": 0.13, "actual_usd": actual, "actual_source": map[bool]any{true: "apify_run", false: nil}[r.State == "done"], "error": nil, "started_at": nil, "finished_at": nil}
}

// radarPlan mirrors the fork's radarPlan (services/content-lab radar/sources.ts):
// X at $0.40 per 1,000 tweets (100 a query per 20 watched handles, 50 minimum),
// TikTok Creative Center 50 hashtags at $1.00 per 1,000 plus $0.025 a start,
// Product Hunt 30 rows at $0.00075 plus $0.002 a start.
func (f *Fake) radarPlan(acting, kind, line string) (map[string]any, bool) {
	var items, queries int
	var perItem, perRun, minPer float64
	skipped := []any{}
	switch kind {
	case "radar_x":
		n := 0
		for _, s := range f.sources[acting] {
			if s.Kind == "watch" && s.Platform == "twitter" && !s.Paused {
				n++
			}
		}
		queries = (n + 19) / 20
		items, perItem, minPer = queries*100, 0.4/1000, 50
		if queries == 0 {
			skipped = append(skipped, map[string]any{"reason": "no_watch_list", "platform": "twitter"})
		}
	case "radar_tiktok":
		queries, items, perItem, perRun = 1, 50, 1.0/1000, 0.025
	case "radar_producthunt":
		queries, items, perItem, perRun = 1, 30, 0.00075, 0.002
	default:
		return nil, false
	}
	billed := float64(items)
	if m := minPer * float64(queries); m > billed {
		billed = m
	}
	point := billed*perItem + float64(queries)*perRun
	r4 := func(v float64) float64 { return float64(int(v*10000+0.5)) / 10000 }
	return map[string]any{"line": line, "kind": kind, "items": items, "est_usd": map[string]any{"low": r4(point * 0.85), "point": r4(point), "high": r4(point * 1.25)}, "thinned": false, "skipped": skipped,
		"price_source": "Apify actor listings for apidojo/tweet-scraper, rastriq/tiktok-trends-scraper and s-r/producthunt-launches, read 2026-10-11 (GladOS 05 §19)", "calibration": 1}, true
}

// RunCredentialSeen reports whether a run got a per-run key (tests).
func (f *Fake) RunCredentialSeen(acting string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, r := range f.runs[acting] {
		if r.Credential {
			return true
		}
	}
	return false
}

// Runs lists the fake runs of a workspace, oldest first (tests).
// RunKinds lists the kinds of the runs a workspace started, sorted (tests).
func (f *Fake) RunKinds(acting string) []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := []string{}
	for _, r := range f.runs[acting] {
		out = append(out, r.Kind)
	}
	sort.Strings(out)
	return out
}

func (f *Fake) Runs(acting string) []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := []string{}
	for _, r := range f.runs[acting] {
		out = append(out, r.ID)
	}
	sort.Strings(out)
	return out
}
