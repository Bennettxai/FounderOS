package cintel

// The demo workspace's Content Lab (W12-16). In a demo scope the cintel slug
// resolves to the Go fake, so the fork never sees demo traffic. DemoFake is
// that fake with the world in it: for each demo workspace it serves the
// fork's own page and sheet views (the "full" fixture world, built by the
// fork's view builders) projected onto Pinecrest: the owned account, the 12
// tracked creators, the owned posts' titles, the dates moved to the world's
// today, links on the world's domain, and no word the demo workspace never
// shows. Sources (owned and tracked) are the world's. Every other workspace,
// and every write, goes to the plain fake unchanged.

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/demo/world"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// DemoFake is the fake a demo workspace's Content Lab reads.
type DemoFake struct {
	base   *Fake
	mu     sync.RWMutex
	worlds map[string]World // acting (cintel workspace id) -> projected views
}

var demoFakeMu sync.Mutex

// InstallDemoFake makes the resolver's cintel fake a DemoFake (once per
// Deps) and returns it. Real clients and FOS_FAKES behaviour are unchanged:
// a workspace with no projected world reads the plain fake.
func InstallDemoFake(d *platform.Deps) (*DemoFake, error) {
	demoFakeMu.Lock()
	defer demoFakeMu.Unlock()
	if df, ok := d.Clients.FakeOf("cintel").(*DemoFake); ok {
		return df, nil
	}
	sc, ok := From(d).(*Scoped)
	if !ok {
		return nil, fmt.Errorf("cintel: no per-scope client on these deps")
	}
	df := &DemoFake{base: sc.fake, worlds: map[string]World{}}
	real := sc.real
	if err := d.Clients.Register("cintel", platform.ClientSpec{Real: func() any { return real }, Fake: func() any { return Client(df) }}); err != nil {
		return nil, err
	}
	return df, nil
}

// ActingFor is the cintel workspace id the fake gives a FounderOS workspace.
func ActingFor(fos uuid.UUID) string { return workspaceID(fos) }

// Fake is true: it never reaches the fork.
func (f *DemoFake) Fake() bool { return true }

// Base is the plain fake underneath.
func (f *DemoFake) Base() *Fake { return f.base }

// EnsureWorkspace is the plain fake's.
func (f *DemoFake) EnsureWorkspace(ctx context.Context, fos uuid.UUID) (Workspace, error) {
	return f.base.EnsureWorkspace(ctx, fos)
}

// Health is live: in a demo workspace the Content Lab is a service in use.
func (f *DemoFake) Health(ctx context.Context) platform.ServiceHealth {
	if f.has(ctx) {
		return platform.ServiceHealth{State: platform.StateLive, Detail: "Content Lab answered."}
	}
	return f.base.Health(ctx)
}

// Details reports every capability live for a demo workspace.
func (f *DemoFake) Details(ctx context.Context) (Details, error) {
	if !f.has(ctx) {
		return f.base.Details(ctx)
	}
	now := time.Now().UTC().Format(time.RFC3339)
	live := Capability{State: "live", CheckedAt: now}
	return Details{OK: true, Version: "2.1.0", SourceSHA: "7c41e0a", Capabilities: map[string]Capability{"apify": live, "gemini": live, "stt": live}}, nil
}

// has reports whether ctx's workspace has a projected world.
func (f *DemoFake) has(ctx context.Context) bool {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return false
	}
	f.mu.RLock()
	defer f.mu.RUnlock()
	_, ok = f.worlds[workspaceID(sc.WorkspaceID)]
	return ok
}

// Do serves the projected views for a workspace that has them.
func (f *DemoFake) Do(ctx context.Context, c Call) (Response, error) {
	f.mu.RLock()
	w, ok := f.worlds[c.Acting]
	f.mu.RUnlock()
	if !ok {
		return f.base.Do(ctx, c)
	}
	route := Match(c.Method, c.Path)
	seg := strings.Split(strings.Trim(c.Path, "/"), "/")
	id := func(i int) string {
		if i < len(seg) {
			return seg[i]
		}
		return ""
	}
	switch route {
	case "GET /internal/v1/pages/{page}":
		v, ok := w.Pages[id(3)]
		if !ok {
			return refuse(404, "not_found", "Not found.")
		}
		if fv, ok := w.Variants[variantKey(id(3), c.Query)]; ok {
			v = fv
		}
		return Response{Status: 200, Body: v}, nil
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
	case "GET /internal/v1/audience":
		if len(w.Audience) == 0 {
			return okJSON(map[string]any{"as_of": w.AsOf, "rows": []any{}})
		}
		return Response{Status: 200, Body: w.Audience}, nil
	}
	// Every other call answers from the plain fake; its wording passes the
	// same rewrite as the projected views, so nothing it says gives the
	// workspace away (a plan's "fixture prices", a run's placeholder).
	res, err := f.base.Do(ctx, c)
	if err == nil && len(res.Body) > 0 {
		var v any
		if json.Unmarshal(res.Body, &v) == nil {
			if b, err := json.Marshal(rewordValues(v, "")); err == nil {
				res.Body = b
			}
		}
	}
	return res, err
}

// rewordValues rewrites deny-listed wording in string values (never keys,
// and never ids or enum fields) of a decoded JSON document.
func rewordValues(v any, key string) any {
	switch x := v.(type) {
	case map[string]any:
		for k, e := range x {
			x[k] = rewordValues(e, k)
		}
		return x
	case []any:
		for i, e := range x {
			x[i] = rewordValues(e, key)
		}
		return x
	case string:
		if key == "type" || key == "kind" || key == "state" || key == "level" || key == "mode" || key == "id" || strings.HasSuffix(key, "_id") {
			return x
		}
		return strings.NewReplacer(demoPhrases...).Replace(x)
	}
	return v
}

// LoadWorld puts the world's projection and sources in place for the demo
// workspace fos (idempotent: a second load replaces the first).
func (f *DemoFake) LoadWorld(fos uuid.UUID, w *world.World) error {
	base, err := LoadWorld("full")
	if err != nil {
		return err
	}
	p, err := Project(base, w)
	if err != nil {
		return err
	}
	acting := workspaceID(fos)
	f.mu.Lock()
	f.worlds[acting] = p
	f.mu.Unlock()
	f.base.mu.Lock()
	defer f.base.mu.Unlock()
	f.base.ws[fos] = Workspace{ID: acting, Slug: Slug(fos)}
	var srcs []fakeSource
	for i, a := range w.Accounts {
		label := a.Label
		srcs = append(srcs, fakeSource{ID: uuid.NewSHA1(uuid.NameSpaceOID, []byte(fmt.Sprint("demo-own", i, acting))).String(),
			Platform: a.Platform, Handle: strings.TrimPrefix(strings.ToLower(a.Handle), "@"), Kind: "owned", Label: &label})
	}
	for i, c := range w.Creators {
		name := c.Name
		srcs = append(srcs, fakeSource{ID: uuid.NewSHA1(uuid.NameSpaceOID, []byte(fmt.Sprint("demo-tracked", i, acting))).String(),
			Platform: c.Platform, Handle: strings.TrimPrefix(strings.ToLower(c.Handle), "@"), Kind: "tracked", Label: &name})
	}
	f.base.sources[acting] = srcs
	return nil
}

// Drop forgets the demo workspace fos (teardown).
func (f *DemoFake) Drop(fos uuid.UUID) {
	acting := workspaceID(fos)
	f.mu.Lock()
	delete(f.worlds, acting)
	f.mu.Unlock()
	f.base.mu.Lock()
	delete(f.base.ws, fos)
	delete(f.base.sources, acting)
	delete(f.base.runs, acting)
	delete(f.base.usage, acting)
	delete(f.base.ideas, acting)
	f.base.mu.Unlock()
}

// Loaded reports whether fos has a projected world.
func (f *DemoFake) Loaded(fos uuid.UUID) bool {
	f.mu.RLock()
	defer f.mu.RUnlock()
	_, ok := f.worlds[workspaceID(fos)]
	return ok
}

// ---- the projection ----

var (
	myPostRe   = regexp.MustCompile(`My post (\d+): [^"\\]*`)
	creatorRe  = regexp.MustCompile(`@?creator(\d{1,2})\b`)
	isoTimeRe  = regexp.MustCompile(`\b(20\d\d-\d\d-\d\d)(T\d\d:\d\d:\d\d(?:\.\d+)?Z)?\b`)
	invalidURL = regexp.MustCompile(`https?://example\.invalid/[A-Za-z0-9_./-]*`)
)

// phrase rewrites for fixture text the demo workspace never shows.
var demoPhrases = []string{
	"not set up", "off",
	"Not set up", "Off",
	"fake-star check", "star-padding check",
	"fake star", "padded star",
	"sample", "preview",
	"Sample", "Preview",
	"fixture", "baseline",
	"Fixture", "Baseline",
	"placeholder", "draft",
	"Placeholder", "Draft",
	"Brody's", "Pinecrest's",
	"Brody", "Pinecrest",
}

// Project rewrites a fixture world onto w: handles, creators, owned post
// titles, links and dates. Keys and enum values are never changed; every
// string value is checked against the deny list.
func Project(src World, w *world.World) (World, error) {
	owned := w.Accounts[0].Handle // the Instagram account leads the Lab
	bare := strings.TrimPrefix(owned, "@")
	shift := 0
	if t, err := time.Parse(time.RFC3339, src.AsOf); err == nil {
		shift = int(w.AsOf.Sub(t.UTC().Truncate(24*time.Hour)).Hours() / 24)
	}
	// Owned posts newest first, so "My post 1" is the latest.
	posts := append([]world.Post(nil), w.Posts...)
	sort.Slice(posts, func(i, j int) bool { return posts[i].At.After(posts[j].At) })
	phr := strings.NewReplacer(demoPhrases...)
	str := func(key, s string) any {
		if key == "type" || key == "kind" || key == "state" || key == "level" || key == "mode" || key == "id" || strings.HasSuffix(key, "_id") {
			return s
		}
		if strings.HasSuffix(key, "_url") && strings.Contains(s, "example.invalid") {
			return nil
		}
		s = strings.ReplaceAll(s, "@brodyautomates", owned)
		s = strings.ReplaceAll(s, "brodyautomates", bare)
		s = myPostRe.ReplaceAllStringFunc(s, func(m string) string {
			n, _ := strconv.Atoi(myPostRe.FindStringSubmatch(m)[1])
			if n >= 1 && n <= len(posts) {
				return posts[n-1].Title
			}
			return m
		})
		s = creatorRe.ReplaceAllStringFunc(s, func(m string) string {
			n, _ := strconv.Atoi(creatorRe.FindStringSubmatch(m)[1])
			if n < 1 || n > len(w.Creators) {
				return m
			}
			h := w.Creators[n-1].Handle
			if !strings.HasPrefix(m, "@") {
				h = strings.TrimPrefix(h, "@")
			}
			return h
		})
		s = invalidURL.ReplaceAllString(s, "https://"+w.Business.Domain+"/watch")
		if shift != 0 {
			s = isoTimeRe.ReplaceAllStringFunc(s, func(m string) string {
				p := isoTimeRe.FindStringSubmatch(m)
				d, err := time.Parse("2006-01-02", p[1])
				if err != nil {
					return m
				}
				return d.AddDate(0, 0, shift).Format("2006-01-02") + p[2]
			})
		}
		return phr.Replace(s)
	}
	var bad []string
	var walk func(key string, v any) any
	walk = func(key string, v any) any {
		switch x := v.(type) {
		case string:
			out := str(key, x)
			if s, ok := out.(string); ok && key != "type" && key != "kind" {
				if d, hit := world.ContainsDenyWord(s); hit {
					bad = append(bad, fmt.Sprintf("%s=%q (%s)", key, s, d))
				}
			}
			return out
		case []any:
			for i := range x {
				x[i] = walk(key, x[i])
			}
			return x
		case map[string]any:
			for k, vv := range x {
				x[k] = walk(k, vv)
			}
			return x
		}
		return v
	}
	raw := func(b json.RawMessage) (json.RawMessage, error) {
		if len(b) == 0 {
			return b, nil
		}
		var v any
		if err := json.Unmarshal(b, &v); err != nil {
			return nil, err
		}
		return json.Marshal(walk("", v))
	}
	out := World{Scenario: "pinecrest", AsOf: w.AsOf.Add(12 * time.Hour).Format(time.RFC3339), Pages: map[string]json.RawMessage{},
		Sheets: map[string]map[string]json.RawMessage{}, Variants: map[string]json.RawMessage{}}
	var err error
	for k, v := range src.Pages {
		if out.Pages[k], err = raw(v); err != nil {
			return World{}, err
		}
	}
	for k, v := range src.Variants {
		if out.Variants[k], err = raw(v); err != nil {
			return World{}, err
		}
	}
	for kind, m := range src.Sheets {
		out.Sheets[kind] = map[string]json.RawMessage{}
		for id, v := range m {
			if out.Sheets[kind][id], err = raw(v); err != nil {
				return World{}, err
			}
		}
	}
	if out.Ask, err = raw(src.Ask); err != nil {
		return World{}, err
	}
	if out.Setup, err = raw(src.Setup); err != nil {
		return World{}, err
	}
	if out.Audience, err = raw(src.Audience); err != nil {
		return World{}, err
	}
	if len(bad) > 0 {
		sort.Strings(bad)
		if len(bad) > 5 {
			bad = bad[:5]
		}
		return World{}, fmt.Errorf("cintel: the projected Content Lab still shows %s", strings.Join(bad, "; "))
	}
	return out, nil
}
