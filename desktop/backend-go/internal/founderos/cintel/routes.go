package cintel

import (
	"regexp"
	"strings"
)

// Routes is the fork's internal/v1 surface (services/content-lab/openapi.internal.yaml,
// M03 §5.2), as method plus path pattern. The client refuses anything else
// (TestRoutesMatchContract keeps it equal to the yaml).
var Routes = []string{
	"POST /internal/v1/workspaces",
	"DELETE /internal/v1/workspaces/{id}",
	"GET /internal/v1/sources",
	"POST /internal/v1/sources",
	"POST /internal/v1/sources/bulk",
	"PATCH /internal/v1/sources/{id}",
	"DELETE /internal/v1/sources/{id}",
	"POST /internal/v1/runs/plan",
	"POST /internal/v1/runs",
	"GET /internal/v1/runs",
	"GET /internal/v1/runs/{id}",
	"POST /internal/v1/runs/{id}/stop",
	"GET /internal/v1/schedule",
	"PUT /internal/v1/schedule/{job}",
	"GET /internal/v1/schedule/due",
	"GET /internal/v1/pages/{page}",
	"GET /internal/v1/sheets/{kind}/{id}",
	"GET /internal/v1/ask",
	"GET /internal/v1/setup",
	"GET /internal/v1/audience",
	"POST /internal/v1/posts/{id}/exogenous",
	"DELETE /internal/v1/posts/{id}/exogenous",
	"POST /internal/v1/ideas/prepare",
	"POST /internal/v1/ideas/commit",
	"POST /internal/v1/ideas",
	"POST /internal/v1/ideas/{id}/state",
	"GET /internal/v1/ideas/{id}/handoff",
	"POST /internal/v1/scripts/prepare",
	"POST /internal/v1/scripts/commit",
	"PATCH /internal/v1/scripts/{id}",
	"POST /internal/v1/scripts/{id}/restore",
	"POST /internal/v1/scripts/{id}/judge/prepare",
	"POST /internal/v1/scripts/{id}/judge/commit",
	"POST /internal/v1/predictions",
	"POST /internal/v1/predictions/{id}/void",
	"POST /internal/v1/tests",
	"PATCH /internal/v1/tests/{id}",
	"POST /internal/v1/radar/events/{id}",
	"GET /internal/v1/usage",
	"POST /internal/v1/usage/ack",
}

var segment = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,80}$`)

// Match returns the route pattern a call hits, or "" (not allow-listed).
// A path parameter is one safe segment: no slashes, dots-only or encodings.
func Match(method, path string) string {
	if strings.Contains(path, "..") || strings.Contains(path, "%") || strings.Contains(path, "?") {
		return ""
	}
	got := strings.Split(strings.Trim(path, "/"), "/")
	for _, r := range Routes {
		m, p, _ := strings.Cut(r, " ")
		if m != method {
			continue
		}
		want := strings.Split(strings.Trim(p, "/"), "/")
		if len(want) != len(got) {
			continue
		}
		ok := true
		for i := range want {
			if strings.HasPrefix(want[i], "{") {
				if !segment.MatchString(got[i]) || got[i] == "." {
					ok = false
					break
				}
			} else if want[i] != got[i] {
				ok = false
				break
			}
		}
		if ok {
			return r
		}
	}
	return ""
}
