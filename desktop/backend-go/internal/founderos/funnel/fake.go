package funnel

import (
	"encoding/json"
	"net/http"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/fakes"
)

// Fake is one source fake (FOS_FAKES=attio,gohighlevel,trakyo, §6.5): the
// sample world behind M04's own source client, with the shared scenario
// switch (ok, slow, error, not_configured) plus rate_limited. M10's
// catalogue has no connection fake for these three, so these change nothing
// in M10's checks; a fake never shows as live.
type Fake struct {
	*fakes.Switch
	Slug     string
	handler  http.Handler
	Requests []string
}

// NewFake builds the fake for slug with the scenario from env
// (FOS_FAKE_SCENARIO_<SLUG>, then FOS_FAKE_SCENARIO).
func NewFake(slug string, clock func() time.Time) *Fake {
	f := &Fake{Switch: fakes.NewSwitch(fakes.ScenarioFor(nil, slug)), Slug: slug, handler: sampleHandler(slug, clock)}
	return f
}

// ServeHTTP runs the scenario, then answers from the sample world.
func (f *Fake) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	switch f.Get() {
	case fakes.ScenarioSlow:
		d := f.SlowDelay
		if d <= 0 {
			d = 2 * time.Second
		}
		t := time.NewTimer(d)
		defer t.Stop()
		select {
		case <-r.Context().Done():
			return
		case <-t.C:
		}
	case fakes.ScenarioError:
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusInternalServerError)
		_ = json.NewEncoder(w).Encode(map[string]string{"message": "fake service error (scenario error)"})
		return
	case fakes.ScenarioRateLimited:
		w.Header().Set("Retry-After", "30")
		w.WriteHeader(http.StatusTooManyRequests)
		return
	}
	f.handler.ServeHTTP(w, r)
}

// configured is false in the not_configured scenario.
func (f *Fake) configured() bool { return f.Get() != fakes.ScenarioNotConfigured }
