package modules

import (
	"log/slog"
	"strings"
	"sync"
)

// Landings are the values FOS_LANDING takes (SPEC §8, CR42, P §7).
const (
	LandingWork = "work"
	LandingHome = "home"
)

// Landing resolves FOS_LANDING: work (the default) or home. Any other value
// is work, and warn is called once per distinct value so the server logs it
// once, not on every request.
func Landing(getenv func(string) string, warn func(value string)) string {
	v := strings.ToLower(strings.TrimSpace(getenv("FOS_LANDING")))
	switch v {
	case "", LandingWork:
		return LandingWork
	case LandingHome:
		return LandingHome
	}
	if warn != nil {
		warn(v)
	}
	return LandingWork
}

// onceWarner logs one warning per unknown FOS_LANDING value.
type onceWarner struct {
	mu   sync.Mutex
	seen map[string]bool
	log  *slog.Logger
}

func newOnceWarner(log *slog.Logger) *onceWarner {
	if log == nil {
		log = slog.Default()
	}
	return &onceWarner{seen: map[string]bool{}, log: log}
}

func (w *onceWarner) warn(v string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.seen[v] {
		return
	}
	w.seen[v] = true
	w.log.Warn("FOS_LANDING is not work or home; landing on work", "FOS_LANDING", v)
}
