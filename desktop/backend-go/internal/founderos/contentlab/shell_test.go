package contentlab_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/cintel"
	"github.com/rhl/businessos-backend/internal/founderos/contentlab"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"gopkg.in/yaml.v3"
)

// contractSchemas reads docs/founderos/openapi/contentlab.yaml's components.
func contractSchemas(t *testing.T) map[string]any {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(root(), "docs", "founderos", "openapi", "contentlab.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	var doc struct {
		Components struct {
			Schemas map[string]any `yaml:"schemas"`
		} `yaml:"components"`
	}
	if err := yaml.Unmarshal(b, &doc); err != nil {
		t.Fatal(err)
	}
	return doc.Components.Schemas
}

// conform checks v against an OpenAPI schema (type, nullable, required,
// properties, additionalProperties false, items, enum, anyOf/oneOf, $ref) and
// returns every mismatch with its path.
func conform(all map[string]any, s any, v any, path string) []string {
	sm, _ := s.(map[string]any)
	if sm == nil {
		return nil
	}
	if ref, ok := sm["$ref"].(string); ok {
		return conform(all, all[strings.TrimPrefix(ref, "#/components/schemas/")], v, path)
	}
	for _, k := range []string{"anyOf", "oneOf"} {
		if alts, ok := sm[k].([]any); ok {
			var best []string
			for _, a := range alts {
				errs := conform(all, a, v, path)
				if len(errs) == 0 {
					return nil
				}
				if best == nil || len(errs) < len(best) {
					best = errs
				}
			}
			return best
		}
	}
	if v == nil {
		if sm["nullable"] == true {
			return nil
		}
		if ts, ok := sm["type"].([]any); ok {
			for _, x := range ts {
				if x == "null" {
					return nil
				}
			}
		}
		if _, typed := sm["type"]; typed {
			return []string{path + ": null where the contract has no null"}
		}
		return nil
	}
	if e, ok := sm["enum"].([]any); ok {
		for _, x := range e {
			if fmt.Sprint(x) == fmt.Sprint(v) {
				goto typed
			}
		}
		return []string{fmt.Sprintf("%s: %v not in %v", path, v, e)}
	}
typed:
	want, _ := sm["type"].(string)
	switch x := v.(type) {
	case map[string]any:
		if want != "" && want != "object" {
			return []string{path + ": object where the contract has " + want}
		}
		var errs []string
		props, _ := sm["properties"].(map[string]any)
		req, _ := sm["required"].([]any)
		for _, r := range req {
			if _, ok := x[r.(string)]; !ok {
				errs = append(errs, path+"."+r.(string)+": required, missing")
			}
		}
		keys := make([]string, 0, len(x))
		for k := range x {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			if ps, ok := props[k]; ok {
				errs = append(errs, conform(all, ps, x[k], path+"."+k)...)
			} else if ap, ok := sm["additionalProperties"]; ok && ap == false {
				errs = append(errs, path+"."+k+": not in the contract")
			} else if apm, ok := sm["additionalProperties"].(map[string]any); ok {
				errs = append(errs, conform(all, apm, x[k], path+"."+k)...)
			}
		}
		return errs
	case []any:
		if want != "" && want != "array" {
			return []string{path + ": array where the contract has " + want}
		}
		var errs []string
		for i, it := range x {
			errs = append(errs, conform(all, sm["items"], it, fmt.Sprintf("%s[%d]", path, i))...)
		}
		return errs
	case string:
		if want != "" && want != "string" {
			return []string{path + ": string where the contract has " + want}
		}
	case bool:
		if want != "" && want != "boolean" {
			return []string{path + ": boolean where the contract has " + want}
		}
	case float64:
		if want == "integer" && x != float64(int64(x)) {
			return []string{fmt.Sprintf("%s: %v is not an integer", path, x)}
		}
		if want != "" && want != "number" && want != "integer" {
			return []string{path + ": number where the contract has " + want}
		}
	}
	return nil
}

var pageSchema = map[string]string{"today": "LabTodayPageView", "radar": "LabRadarPageView", "breakouts": "LabBreakoutsPageView", "playbook": "LabPlaybookPageView", "ideas": "LabIdeasPageView", "ledger": "LabLedgerPageView"}

// nums walks v and returns every Num ({value, n, text}).
func nums(v any, path string, out map[string]map[string]any) {
	switch x := v.(type) {
	case map[string]any:
		_, hv := x["value"]
		_, hn := x["n"]
		if _, ht := x["text"]; ht && hv && hn {
			out[path] = x
		}
		for k, c := range x {
			nums(c, path+"."+k, out)
		}
	case []any:
		for i, c := range x {
			nums(c, fmt.Sprintf("%s[%d]", path, i), out)
		}
	}
}

func checkShell(t *testing.T, all map[string]any, page string, body []byte, setup string) {
	t.Helper()
	var v map[string]any
	if err := json.Unmarshal(body, &v); err != nil {
		t.Fatalf("%s: %v %s", page, err, body)
	}
	if errs := conform(all, all[pageSchema[page]], v, page); len(errs) > 0 {
		t.Fatalf("%s shell breaks the contract:\n%s", page, strings.Join(errs, "\n"))
	}
	mode := v["frame"].(map[string]any)["mode"].(map[string]any)
	if mode["state"] != "not_configured" || mode["setup"] != setup {
		t.Fatalf("%s mode %v", page, mode)
	}
	secs, _ := v["sections"].(map[string]any)
	if len(secs) != len(contentlab.PageSections[page]) {
		t.Fatalf("%s sections %v", page, secs)
	}
	for _, id := range contentlab.PageSections[page] {
		s, _ := secs[id].(map[string]any)
		if s["state"] != "not_configured" || s["setup"] != setup {
			t.Fatalf("%s section %s: %v", page, id, s)
		}
	}
	found := map[string]map[string]any{}
	nums(v, page, found)
	for p, n := range found {
		if n["value"] != nil || n["n"] != nil || n["text"] != contentlab.NotConfiguredText {
			t.Fatalf("%s: Num %v", p, n)
		}
	}
	if page == "today" && len(found) < 9 {
		t.Fatalf("today shell has %d Nums", len(found))
	}
	// No list carries a row: nothing to count, nothing invented.
	for _, k := range []string{"your_posts", "launches", "next_to_make", "lanes", "cards", "lifts", "predictions", "predictors"} {
		if l, ok := v[k].([]any); ok && len(l) > 0 {
			t.Fatalf("%s.%s has rows", page, k)
		}
	}
}

// W10-21: without the service or the Apify key, every page answers 200 with
// its shell: every section not_configured with its Set up href, every Num
// null with the text "Not configured". Errors from the fork stay errors.
func TestPageShellWhenNotConfigured(t *testing.T) {
	all := contractSchemas(t)
	// No service: Go answers the shell itself, with the contentlab Set up href.
	e := newEnv(t, noCintel)
	a := e.tenant("a")
	for page := range contentlab.PageSections {
		r := e.do("GET", api+"/pages/"+page, &a.member, a.ws, nil)
		if r.code != 200 {
			t.Fatalf("%s: %d %s", page, r.code, r.body)
		}
		checkShell(t, all, page, r.body, contentlab.SetupService)
	}
	// The filters the page was asked for stay set.
	r := e.do("GET", api+"/pages/breakouts?days=7&mine=1", &a.member, a.ws, nil)
	var bo struct {
		Filters struct {
			Days int  `json:"days"`
			Mine bool `json:"mine"`
		} `json:"filters"`
	}
	r.json(t, &bo)
	if bo.Filters.Days != 7 || !bo.Filters.Mine {
		t.Fatalf("filters %+v", bo.Filters)
	}
	// The rest of the Lab still says 503 not_configured where it needs the service.
	if r := e.do("GET", api+"/sheets/post/00000000-0000-4000-8002-000000000001", &a.member, a.ws, nil); r.code != 503 {
		t.Fatalf("sheet %d", r.code)
	}
	if r := e.do("GET", api+"/pages/nope", &a.member, a.ws, nil); r.code != 404 {
		t.Fatalf("unknown page %d", r.code)
	}

	// The service runs but has no Apify key (the blocked world): the shell, with the apify Set up href and the fork's frame.
	f := newEnv(t)
	b := f.tenant("b")
	f.fake.SetWorld("blocked")
	for page := range contentlab.PageSections {
		r := f.do("GET", api+"/pages/"+page, &b.member, b.ws, nil)
		if r.code != 200 {
			t.Fatalf("blocked %s: %d %s", page, r.code, r.body)
		}
		checkShell(t, all, page, r.body, contentlab.SetupApify)
	}
	// A ready world is the fork's own view, untouched.
	f.fake.SetWorld("full")
	r = f.do("GET", api+"/pages/today", &b.member, b.ws, nil)
	if r.code != 200 || strings.Contains(string(r.body), `"sections"`) || !strings.Contains(string(r.body), `"text":"1.4x"`) {
		t.Fatalf("ready today %d %.200s", r.code, r.body)
	}
	// Every page shell, built directly, conforms for any filter.
	for page := range contentlab.PageSections {
		v, err := contentlab.PageShell(page, contentlab.SetupService, nil, url.Values{"period": {"90"}}, time.Now())
		if err != nil {
			t.Fatal(err)
		}
		raw, _ := json.Marshal(v)
		checkShell(t, all, page, raw, contentlab.SetupService)
	}
	if _, err := contentlab.PageShell("nope", contentlab.SetupService, nil, nil, time.Now()); err == nil {
		t.Fatal("unknown page")
	}
}

// W10-29: the audience read for W04's Home, through the fake and without the service.
func TestAudienceClient(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("a")
	got, err := e.s.Audience(context.Background(), a.ws)
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Rows) != 2 || got.Rows[0].Handle != "@brodyautomates" || got.Rows[0].Platform != "instagram" || len(got.Rows[0].Series) != 30 {
		t.Fatalf("rows %+v", got.Rows)
	}
	// The fixture has one reading 120 days back: followers known, the 30-day series not read, no change.
	if got.Rows[0].Followers == nil || *got.Rows[0].Followers != 120000 || got.Rows[0].DeltaPct != nil {
		t.Fatalf("instagram %+v", got.Rows[0])
	}
	for _, x := range got.Rows[0].Series {
		if x != nil {
			t.Fatalf("series read a value the fixture doesn't have: %+v", got.Rows[0].Series)
		}
	}
	if e.fake.LastCall.Path != "/internal/v1/audience" || e.fake.LastCall.FOS != a.ws || e.fake.LastCall.Acting != e.acting(a) {
		t.Fatalf("call %+v", e.fake.LastCall)
	}
	// Under the caller's own scope, the same.
	if _, err := e.s.Audience(scope(a.ws, a.member, platform.RoleMember), a.ws); err != nil {
		t.Fatal(err)
	}
	// No owned accounts: no rows, never a zero.
	e.fake.SetWorld("fresh")
	if got, err := e.s.Audience(context.Background(), a.ws); err != nil || len(got.Rows) != 0 || got.Rows == nil {
		t.Fatalf("fresh %+v %v", got, err)
	}
	// No service: the not_configured error.
	n := newEnv(t, noCintel)
	b := n.tenant("b")
	if _, err := n.s.Audience(context.Background(), b.ws); !contentlab.IsNotConfigured(err) {
		t.Fatalf("not configured %v", err)
	}
}

// W10-24: the fake's fixture worlds (the fork's own view builders) and the
// Go-built shells conform to contentlab.yaml, hero graphs and audience included;
// the client's Audience type reads the contract's AudienceView.
func TestLabContract(t *testing.T) {
	all := contractSchemas(t)
	for _, name := range []string{"LabCreatorNetworkView", "LabBreakoutChartView", "LabAudienceView"} {
		if all[name] == nil {
			t.Fatalf("%s missing from contentlab.yaml", name)
		}
	}
	today := all["LabTodayPageView"].(map[string]any)["properties"].(map[string]any)
	for _, k := range []string{"hero_graphs", "your_posts_total", "ledger", "setup_bar", "platform_label"} {
		if today[k] == nil {
			t.Fatalf("today.%s missing", k)
		}
	}
	for _, world := range cintel.Worlds {
		w, err := cintel.LoadWorld(world)
		if err != nil {
			t.Fatal(err)
		}
		for page, raw := range w.Pages {
			var v any
			_ = json.Unmarshal(raw, &v)
			if errs := conform(all, all[pageSchema[page]], v, world+"."+page); len(errs) > 0 {
				t.Fatalf("%s/%s:\n%s", world, page, strings.Join(errs, "\n"))
			}
		}
		for key, raw := range w.Variants {
			page := strings.SplitN(key, "?", 2)[0]
			var v any
			_ = json.Unmarshal(raw, &v)
			if errs := conform(all, all[pageSchema[page]], v, world+"."+key); len(errs) > 0 {
				t.Fatalf("%s/%s:\n%s", world, key, strings.Join(errs, "\n"))
			}
		}
		var aud any
		_ = json.Unmarshal(w.Audience, &aud)
		if errs := conform(all, all["LabAudienceView"], aud, world+".audience"); len(errs) > 0 || aud == nil {
			t.Fatalf("%s audience:\n%s", world, strings.Join(errs, "\n"))
		}
		var typed contentlab.Audience
		if err := json.Unmarshal(w.Audience, &typed); err != nil {
			t.Fatalf("%s audience into the Go type: %v", world, err)
		}
	}
	// The full world's Today carries both widgets ready.
	w, _ := cintel.LoadWorld("full")
	var t1 struct {
		HeroGraphs struct {
			Network struct {
				State string `json:"state"`
				Nodes []any  `json:"nodes"`
			} `json:"network"`
			Chart struct {
				State  string `json:"state"`
				Points []any  `json:"points"`
			} `json:"chart"`
		} `json:"hero_graphs"`
	}
	_ = json.Unmarshal(w.Pages["today"], &t1)
	if t1.HeroGraphs.Network.State != "ready" || len(t1.HeroGraphs.Network.Nodes) != 12 || t1.HeroGraphs.Chart.State != "ready" || len(t1.HeroGraphs.Chart.Points) == 0 {
		t.Fatalf("full today hero graphs %+v", t1.HeroGraphs)
	}
	// The route table answers what the fork's openapi.internal.yaml declares for pages (creator included).
	fork, err := os.ReadFile(filepath.Join(root(), "services", "content-lab", "openapi.internal.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(fork), "/internal/v1/audience:") || !strings.Contains(string(fork), "name: creator") {
		t.Fatal("the fork's contract lacks the audience route or the creator filter")
	}
	frag, _ := os.ReadFile(filepath.Join(root(), "docs", "founderos", "openapi", "contentlab.yaml"))
	if !strings.Contains(string(frag), "name: creator") {
		t.Fatal("contentlab.yaml lacks the creator query")
	}
}

// The e2e mock (web/tests/e2e/mocks/lab.ts) serves these shells as Go writes
// them, so the screens are tested on the shape Go answers. FOS_WRITE_SHELLS=1 rewrites them.
func TestPageShellFixtures(t *testing.T) {
	at := time.Date(2026, 11, 20, 12, 0, 0, 0, time.UTC)
	for page := range contentlab.PageSections {
		v, err := contentlab.PageShell(page, contentlab.SetupService, nil, url.Values{}, at)
		if err != nil {
			t.Fatal(err)
		}
		b, _ := json.MarshalIndent(v, "", " ")
		b = append(b, '\n')
		path := filepath.Join("testdata", "shells", page+".json")
		if os.Getenv("FOS_WRITE_SHELLS") == "1" {
			_ = os.MkdirAll(filepath.Dir(path), 0o755)
			if err := os.WriteFile(path, b, 0o644); err != nil {
				t.Fatal(err)
			}
		}
		cur, _ := os.ReadFile(path)
		if string(cur) != string(b) {
			t.Fatalf("%s is stale: FOS_WRITE_SHELLS=1 go test ./internal/founderos/contentlab -run TestPageShellFixtures", path)
		}
	}
}
