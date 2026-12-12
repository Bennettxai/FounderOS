package studio_test

import (
	"fmt"
	"os"
	"regexp"
	"sort"
	"strings"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/studio"
)

// TestZZPrintFixtures prints the tenancy suite's param fixtures for every
// Studio route (FOS_PRINT_FIXTURES=1), so none is missed by hand.
func TestZZPrintFixtures(t *testing.T) {
	if os.Getenv("FOS_PRINT_FIXTURES") != "1" {
		t.Skip("FOS_PRINT_FIXTURES=1 prints the tenancy fixtures")
	}
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	d := founderos.Build(cfg, nil, nil)
	s := studio.From(d)
	re := regexp.MustCompile(`:([A-Za-z_]+)`)
	var lines []string
	emit := func(prefix, p string, hasm map[string]string) {
		ps := re.FindAllStringSubmatch(p, -1)
		if len(ps) == 0 {
			return
		}
		var kv []string
		for _, m := range ps {
			name := m[1]
			val := `w.ids["MISSING"]`
			switch {
			case name == "n":
				val = `"1"`
			case hasm[name] != "":
				val = `w.ids["` + studio.FixtureName(hasm[name]) + `"]`
			case strings.Contains(p, "worker-presets"):
				val = `w.ids["m02_preset"]`
			}
			kv = append(kv, fmt.Sprintf(`"%s": %s`, name, val))
		}
		lines = append(lines, fmt.Sprintf("\t\"%s%s\": func(w world) map[string]string { return map[string]string{%s} },", prefix, p, strings.Join(kv, ", ")))
	}
	seen := map[string]bool{}
	for _, r := range s.Routes() {
		if p := studio.RoutePath(r); !seen["s"+p] {
			seen["s"+p] = true
			emit("/api/v1/fos/studio", p, studio.RouteHas(r))
		}
	}
	for _, r := range s.WorkerRoutes() {
		if p := studio.RoutePath(r); !seen["w"+p] {
			seen["w"+p] = true
			emit("/api/v1/fos-worker/studio", p, studio.RouteHas(r))
		}
	}
	sort.Strings(lines)
	fmt.Println(strings.Join(lines, "\n"))
}
