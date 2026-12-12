package canvas

import (
	"encoding/json"
	"log/slog"
	"os"
	"strings"
)

// Budgets are the live-window budgets per K2 live_cost (C §3.7), the
// `budgets` object of web/src/canvas/lod/budgets.json.
type Budgets struct {
	Iframe        int `json:"iframe"`
	IframeMounted int `json:"iframe_mounted"`
	WebGL         int `json:"webgl"`
	Video         int `json:"video"`
	Stream        int `json:"stream"`
	Native        int `json:"native"`
}

// MeasuredBudgets are compiled in: the P0 sweep's numbers (C-08, measured
// 2026-12-11, web/src/canvas/lod/budgets.json). TestBudgetsMatchWeb fails
// when the two drift.
var MeasuredBudgets = Budgets{Iframe: 10, IframeMounted: 10, WebGL: 12, Video: 3, Stream: 2, Native: 1}

// Config is what GET /canvas/config serves.
type Config struct {
	Budgets    Budgets `json:"budgets"`
	MaxWindows int     `json:"max_windows"`
	// Overridden is true when FOS_CANVAS_BUDGETS replaced the measured
	// budgets (tests only, SPEC §8).
	Overridden bool `json:"budgets_overridden"`
}

// EnvBudgets is the test-only override: a JSON object with any of the
// Budgets keys, for example {"iframe":2,"webgl":4}. Keys it omits keep the
// measured value.
const EnvBudgets = "FOS_CANVAS_BUDGETS"

// LoadConfig reads FOS_CANVAS_BUDGETS through getenv (nil: os.Getenv). An
// invalid override is ignored and logged once (C §3.7).
func LoadConfig(getenv func(string) string, log *slog.Logger) Config {
	if getenv == nil {
		getenv = os.Getenv
	}
	if log == nil {
		log = slog.Default()
	}
	cfg := Config{Budgets: MeasuredBudgets, MaxWindows: MaxWindows}
	raw := strings.TrimSpace(getenv(EnvBudgets))
	if raw == "" {
		return cfg
	}
	b, ok := parseBudgets(raw, MeasuredBudgets)
	if !ok {
		log.Warn("canvas: "+EnvBudgets+" is not a valid budgets object; using the measured budgets",
			"want", `{"iframe":0..64,"iframe_mounted":0..64,"webgl":0..64,"video":0..64,"stream":0..64,"native":1}`)
		return cfg
	}
	cfg.Budgets, cfg.Overridden = b, true
	return cfg
}

func parseBudgets(raw string, base Budgets) (Budgets, bool) {
	var m map[string]json.RawMessage
	if err := json.Unmarshal([]byte(raw), &m); err != nil || len(m) == 0 {
		return base, false
	}
	out := base
	fields := map[string]*int{
		"iframe": &out.Iframe, "iframe_mounted": &out.IframeMounted, "webgl": &out.WebGL,
		"video": &out.Video, "stream": &out.Stream, "native": &out.Native,
	}
	for k, v := range m {
		p, ok := fields[k]
		if !ok {
			return base, false
		}
		var n float64
		if err := json.Unmarshal(v, &n); err != nil || n != float64(int(n)) || n < 0 || n > 64 {
			return base, false
		}
		*p = int(n)
	}
	// One native view at a time is a rule (C §3.10), not a budget.
	if out.Native != 1 || out.IframeMounted < out.Iframe {
		return base, false
	}
	return out, true
}
