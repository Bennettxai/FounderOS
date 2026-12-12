package funnel_test

import (
	"bytes"

	"encoding/json"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"net/http"
	"os"
	"path/filepath"
	"testing"
)

// TestWriteWebFixtures writes the sample world's API answers for the web e2e
// mock (web/tests/fixtures/funnel), so the mock serves exactly what the Go
// service answers. It only runs with FOS_FUNNEL_WEB_FIXTURES=<dir>:
//
//	FOS_FUNNEL_WEB_FIXTURES=$PWD/../../web/tests/fixtures/funnel go test ./internal/founderos/funnel -run TestWriteWebFixtures
func TestWriteWebFixtures(t *testing.T) {
	dir := os.Getenv("FOS_FUNNEL_WEB_FIXTURES")
	if dir == "" {
		t.Skip("set FOS_FUNNEL_WEB_FIXTURES to write the web fixtures")
	}
	e := newEnv(t)
	tn := e.tenant("webfixtures")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	write := func(name, path string) []byte {
		r := e.do(http.MethodGet, F+path, &tn.member, tn.ws, nil)
		want(t, r, http.StatusOK)
		var buf bytes.Buffer
		if err := json.Indent(&buf, r.body, "", " "); err != nil {
			t.Fatal(err)
		}
		buf.WriteByte('\n')
		if err := os.WriteFile(filepath.Join(dir, name+".json"), buf.Bytes(), 0o644); err != nil {
			t.Fatal(err)
		}
		return r.body
	}
	write("overview-90d", "/overview?sample=1&period=90d")
	write("overview-all", "/overview?sample=1&period=all")
	write("journeys", "/journeys?sample=1&limit=200")
	write("archive", "/archive?sample=1")
	for _, p := range []string{"7d", "30d", "90d"} {
		for _, touch := range []string{"first", "last"} {
			write("attribution-"+p+"-"+touch, "/attribution?sample=1&period="+p+"&touch="+touch)
		}
	}
	leads := write("leads", "/attribution/leads?sample=1")
	var ll struct {
		Items []struct {
			ID string `json:"id"`
		} `json:"items"`
	}
	_ = json.Unmarshal(leads, &ll)
	events := map[string]json.RawMessage{}
	for _, l := range ll.Items {
		r := e.do(http.MethodGet, F+"/attribution/leads/"+l.ID+"/events?sample=1", &tn.member, tn.ws, nil)
		want(t, r, http.StatusOK)
		var v struct {
			Events json.RawMessage `json:"events"`
		}
		_ = json.Unmarshal(r.body, &v)
		events[l.ID] = v.Events
	}
	b, _ := json.MarshalIndent(events, "", " ")
	if err := os.WriteFile(filepath.Join(dir, "events.json"), append(b, '\n'), 0o644); err != nil {
		t.Fatal(err)
	}
	write("lead-magnets", "/lead-magnets?sample=1")
	write("lead-magnet-charts", "/lead-magnets/charts?sample=1")
	// W11: the tabs' counts, the full attention queues, and each view with no
	// source keyed (200 shapes, W11-16).
	write("status-sample", "/status?sample=1")
	write("attention-push", "/attention?sample=1&kind=push&limit=200")
	write("attention-save", "/attention?sample=1&kind=save&limit=200")
	write("overview-not-configured", "/overview?period=90d")
	write("journeys-not-configured", "/journeys?limit=200")
	write("archive-not-configured", "/archive")
	write("attribution-not-configured", "/attribution?period=30d&touch=first")
	write("attention-not-configured", "/attention?kind=push")
	// A CRM live with Trakyo not set up (W11-12), and every source live with
	// nothing in it (W11-11, W11-22's empty fixture).
	p := newProvider(t)
	e.keyed(p, "attio", "gohighlevel")
	write("overview-crm-only", "/overview?period=all")
	p.empty.Store(true)
	e.keyed(p, "attio", "gohighlevel", "trakyo")
	e.s.Refresh(scope(tn.ws, tn.manager, platform.RoleManager))
	write("overview-empty", "/overview?period=90d")
	write("journeys-empty", "/journeys?limit=200")
	write("archive-empty", "/archive")
	write("attribution-empty", "/attribution?period=30d&touch=first")
	write("status-empty", "/status")
}
