package connections_test

import (
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/connections"
)

// M10-B01.

func TestCatalogueCounts(t *testing.T) {
	kinds := map[connections.Kind]int{}
	cats := map[string]bool{}
	for _, c := range connections.Categories {
		cats[c] = true
	}
	if len(connections.Categories) != 12 || connections.Categories[0] != "Core" {
		t.Fatalf("categories %v: want GladOS's 11 plus Core first", connections.Categories)
	}
	all := connections.Catalogue()
	for _, e := range all {
		kinds[e.Kind]++
		if !cats[e.Category] {
			t.Errorf("%s: unknown category %q", e.Slug, e.Category)
		}
		if e.Name == "" || e.Tagline == "" {
			t.Errorf("%s: no name or tagline", e.Slug)
		}
	}
	if len(all) != 69 || kinds[connections.KindOAuth] != 10 || kinds[connections.KindService] != 11 || kinds[connections.KindCatalogue] != 48 {
		t.Fatalf("catalogue %d entries, kinds %v; want 69 = 10 oauth + 11 service + 48 catalogue", len(all), kinds)
	}
	if got := len(connections.Connectable()); got != 21 {
		t.Fatalf("connectable %d, want 21", got)
	}
	// X02: no MIOSA or BusinessOS text reaches the UI.
	bad := regexp.MustCompile(`(?i)miosa|businessos`)
	for _, e := range all {
		for _, s := range []string{e.Name, e.Tagline, e.Loss, e.Check} {
			if bad.MatchString(s) {
				t.Errorf("%s: banned brand text in %q", e.Slug, s)
			}
		}
	}
}

func TestEveryUpstreamProviderListed(t *testing.T) {
	_, file, _, _ := runtime.Caller(0)
	src, err := os.ReadFile(filepath.Join(filepath.Dir(file), "..", "..", "integrations", "providers", "register.go"))
	if err != nil {
		t.Fatal(err)
	}
	// InitializeProvider's switch is the registry's full list.
	var registered []string
	for _, m := range regexp.MustCompile(`case "([a-z_]+)":`).FindAllStringSubmatch(string(src), -1) {
		registered = append(registered, m[1])
	}
	sort.Strings(registered)
	if len(registered) != 9 {
		t.Fatalf("upstream registers %v; the spec read 9 (Q1)", registered)
	}
	byProvider := map[string][]string{}
	for _, e := range connections.Catalogue() {
		if e.Kind == connections.KindOAuth {
			if e.Provider == "" || e.Scope != connections.ScopeUser {
				t.Errorf("%s: OAuth entry without provider or user scope", e.Slug)
			}
			byProvider[e.Provider] = append(byProvider[e.Provider], e.Slug)
		} else if e.Provider != "" {
			t.Errorf("%s: provider on a non-OAuth entry", e.Slug)
		}
	}
	for _, p := range registered {
		if len(byProvider[p]) == 0 {
			t.Errorf("registered provider %s has no catalogue entry", p)
		}
	}
	for p := range byProvider {
		if sort.SearchStrings(registered, p) == len(registered) || registered[sort.SearchStrings(registered, p)] != p {
			t.Errorf("catalogue lists provider %s, which upstream doesn't register", p)
		}
	}
	if len(byProvider["google"]) != 2 {
		t.Errorf("google backs %v, want gmail and googlecalendar", byProvider["google"])
	}
	if _, ok := connections.Resolve("instagram"); ok {
		t.Error("instagram is listed but not registered upstream (Q1)")
	}
}

func TestSlugsAndAliasesUnique(t *testing.T) {
	seen := map[string]bool{}
	for _, e := range connections.Catalogue() {
		if seen[e.Slug] {
			t.Errorf("duplicate slug %s", e.Slug)
		}
		seen[e.Slug] = true
	}
	want := map[string]string{
		"anthropic": "llm", "openai_compat": "llm", "email": "gmail", "calendar": "googlecalendar", "payments": "stripe",
		"ghl": "gohighlevel", "cintel": "contentlab", "oe": "optimalengine", "outlook": "microsoft",
	}
	got := connections.Aliases()
	if len(got) != len(want) {
		t.Fatalf("aliases %v, want %v", got, want)
	}
	for a, s := range want {
		if got[a] != s {
			t.Errorf("alias %s -> %q, want %s", a, got[a], s)
		}
		if seen[a] {
			t.Errorf("alias %s is also a slug", a)
		}
		if e, ok := connections.Resolve(a); !ok || e.Slug != s {
			t.Errorf("Resolve(%s) failed", a)
		}
	}
	for _, dropped := range []string{"robinhood", "phantom", "footage", "superset", "anthropic"} {
		if e, ok := connections.Resolve(dropped); ok && e.Slug == dropped {
			t.Errorf("%s should not be a catalogue slug", dropped)
		}
	}
}

func TestCatalogueOnlyHasNoFields(t *testing.T) {
	for _, e := range connections.Catalogue() {
		if e.Kind != connections.KindCatalogue {
			continue
		}
		if len(e.Fields) > 0 || len(e.Capabilities) > 0 || e.Scope != connections.ScopeNone || e.Fake != "" || e.Check != "" || e.Bringup != "" {
			t.Errorf("%s: catalogue-only entries hold no fields, capabilities, fake, check or bring-up", e.Slug)
		}
	}
	for _, e := range connections.Catalogue() {
		if e.Kind == connections.KindService && len(e.Fields) == 0 {
			t.Errorf("%s: a service entry needs fields", e.Slug)
		}
	}
}

func TestCatalogGenUpToDate(t *testing.T) {
	_, file, _, _ := runtime.Caller(0)
	path := filepath.Join(filepath.Dir(file), "..", "..", "..", "..", "..", connections.GenPath)
	cur, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read %s: %v (run npm run api:gen)", path, err)
	}
	if string(cur) != connections.GenTS() {
		t.Fatalf("%s is stale; run npm run api:gen", connections.GenPath)
	}
}
