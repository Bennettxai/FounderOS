package contentlab

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"strconv"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// W10-21: the not-configured page shell. When the Content Lab service or the
// Apify key is missing, GET /lab/pages/:page answers 200 with the page's full
// shape instead of 503, so the screen keeps its layout (SPEC §3.3, D6): every
// region named in `sections` with state not_configured and its Set up href,
// every Num null with the text "Not configured", every list empty. Built here
// from each page's section list, with no table and no call to the fork.

// NotConfiguredText is every Num's text in the shell.
const NotConfiguredText = "Not configured"

// Set up hrefs for the shell's sections.
const (
	SetupService = "/connections#contentlab"
	SetupApify   = "/connections#apify"
)

// PageSections are each page's regions, as the web tags them (W10 §5).
var PageSections = map[string][]string{
	"today":     {"hero_a", "hero_b", "network", "chart", "brief", "your_posts", "launches", "next_to_make", "pipeline", "ledger"},
	"radar":     {"open_windows", "timeline", "pings", "watching", "tide", "rising", "lead_time", "sources"},
	"breakouts": {"field", "cards"},
	"playbook":  {"families", "beats", "lifts", "dna", "rules"},
	"ideas":     {"list", "detail"},
	"ledger":    {"calibration", "reliability", "predictors", "predictions", "tests", "forecasts"},
}

type obj = map[string]any

func ncNum() obj { return obj{"value": nil, "n": nil, "text": NotConfiguredText} }

// shellFrame is the frame for a page Go answers itself (the service isn't set up).
func shellFrame(setup string) obj {
	banner, body := "Content Lab is not set up", "The Content Lab service is not running or its key is not set."
	provider := "contentlab"
	if setup == SetupApify {
		banner, body, provider = "Content Lab needs an Apify key", "It reads public posts from your accounts and the creators you track through Apify.", "apify"
	}
	return obj{
		"synced_at": nil, "synced_text": "Not synced yet",
		"mode":         obj{"state": "not_configured", "banner": banner, "body": body, "provider": provider, "setup": setup},
		"open_windows": 0, "open_ideas": nil, "graded_month": nil, "checklist_done": false, "dry": false, "active_run": nil,
	}
}

func dayFilter(q url.Values, key string, def int) int {
	if n, err := strconv.Atoi(q.Get(key)); err == nil && (n == 7 || n == 30 || n == 90) {
		return n
	}
	return def
}

// PageShell is the page's view model with nothing configured behind it.
// frame is the fork's own frame when it answered (Apify missing), else nil.
func PageShell(page, setup string, frame map[string]any, q url.Values, now time.Time) (map[string]any, error) {
	ids, ok := PageSections[page]
	if !ok {
		return nil, errors.New("unknown page " + page)
	}
	if frame == nil {
		frame = shellFrame(setup)
	} else if m, ok := frame["mode"].(map[string]any); ok {
		m["state"], m["setup"] = "not_configured", setup
	}
	sections := obj{}
	for _, id := range ids {
		sections[id] = obj{"state": "not_configured", "setup": setup}
	}
	route := "/lab"
	if page != "today" {
		route += "/" + page
	}
	v := obj{
		"page": page, "frame": frame, "sample": false, "as_of": now.UTC().Format(time.RFC3339), "sections": sections,
		"context": obj{"route": route, "ids": []any{}, "summary": "Content Lab is not configured, so this page has no data."},
	}
	empty := []any{}
	switch page {
	case "today":
		steps := []any{}
		for _, s := range [][2]string{{"sources", "Sources"}, {"read", "Posts read"}, {"analysed", "Analysed"}, {"measured", "Measured"}, {"judged", "Judged"}} {
			steps = append(steps, obj{"key": s[0], "label": s[1], "count": ncNum(), "conversion": nil})
		}
		v["period"] = dayFilter(q, "period", 30)
		v["platform"], v["platforms"], v["platform_label"] = nil, empty, "All platforms"
		v["hero_a"] = obj{"label": "Your posts vs your normal", "value": ncNum(), "delta": nil, "tone": nil, "age_matched": true, "dots": empty, "dots_prev": empty, "clouds": empty}
		v["hero_b"] = obj{"label": "Breakouts in your niche", "value": ncNum(), "delta": nil, "tone": nil, "sub": NotConfiguredText, "dots": empty, "dots_prev": empty, "clouds": empty}
		v["hero_graphs"] = obj{
			"network": obj{"state": "not_configured", "label": "Creator network", "nodes": empty, "edges": empty, "max_breakouts": 0, "drawn": 0, "total": 0, "summary": NotConfiguredText, "brief_finding": nil, "action": nil},
			"chart": obj{
				"state": "not_configured", "label": "Breakouts", "window_days": 14, "points": empty,
				"x_domain": []any{14, 0}, "x_ticks": empty, "y_domain": []any{0.1, 10}, "guides": empty,
				"band": obj{"from": 7, "to": 0, "label": "Last 7 days"}, "threshold": 3, "this_week": 0, "last_week": 0,
				"not_drawn": 0, "not_drawn_text": nil, "summary": NotConfiguredText, "window": nil, "action": nil,
			},
		}
		v["brief"], v["window"] = nil, nil
		v["your_posts"], v["your_posts_total"], v["launches"], v["next_to_make"] = empty, 0, empty, empty
		v["pipeline"] = steps
		v["ledger_line"] = NotConfiguredText
		v["ledger"] = obj{"predictions": ncNum(), "pairwise": ncNum(), "note": nil}
		v["checklist"], v["setup_bar"] = nil, nil
	case "radar":
		v["filters"] = obj{"class": empty, "state": empty}
		v["open"] = obj{"count": ncNum(), "soonest": empty}
		v["lanes"], v["selected_event"], v["pings"], v["watching"] = empty, nil, nil, empty
		v["watching_count"] = ncNum()
		v["tide"] = obj{"weeks": empty, "series": empty}
		v["rising"], v["lead_time"], v["sources"] = empty, empty, empty
	case "breakouts":
		v["filters"] = obj{"platform": nil, "format": nil, "quadrant": nil, "days": dayFilter(q, "days", 30), "dual_high": q.Get("dual_high") == "1", "mine": q.Get("mine") == "1", "creator": nil}
		v["creator"], v["platforms"], v["formats"], v["dual_high_gate"] = nil, empty, empty, nil
		v["field"] = obj{
			"points": empty, "x_label": "Depth (likes, comments and saves per view, log)", "y_label": "Breakout ratio (log)", "x_split": nil, "y_split": nil,
			"bins": obj{"x_edges": empty, "y_edges": empty, "counts": empty}, "n": 0, "not_drawn_text": nil,
		}
		v["cards"], v["next_cursor"] = empty, nil
	case "playbook":
		v["families"], v["family"], v["gate"], v["beats"], v["lifts"], v["hidden_line"], v["dna"], v["rules"] = empty, nil, nil, nil, empty, nil, nil, empty
	case "ideas":
		groups := []any{}
		for _, g := range [][2]string{{"window_open", "Window open"}, {"early", "Early"}, {"no_window", "No window"}, {"scripts", "Scripts"}, {"used", "Used"}, {"dismissed", "Dismissed"}} {
			groups = append(groups, obj{"id": g[0], "label": g[1], "items": empty})
		}
		v["spread"] = obj{"text": NotConfiguredText, "pct": ncNum()}
		v["groups"], v["selected"] = groups, nil
		v["generate"] = obj{"enabled": false, "text": NotConfiguredText}
	case "ledger":
		v["calibration"], v["calibration_figure"], v["calibration_note"] = NotConfiguredText, nil, nil
		v["reliability"], v["predictors"], v["predictions"], v["tests"], v["forecasts"] = empty, empty, empty, empty, empty
	}
	return v, nil
}

// pageOrShell answers a page: the fork's view, or the shell when the service
// or the Apify key is missing (W10-21). Any other failure is the caller's error.
func (s *Service) pageOrShell(ctx context.Context, ctxPage func() (json.RawMessage, error), page string, q url.Values) (json.RawMessage, error) {
	if err := s.configured(ctx); err != nil {
		v, err := PageShell(page, SetupService, nil, q, s.now())
		if err != nil {
			return nil, platform.Internal(err)
		}
		return json.Marshal(v)
	}
	b, err := ctxPage()
	if err != nil {
		return nil, err
	}
	var head struct {
		Frame map[string]any `json:"frame"`
	}
	if json.Unmarshal(b, &head) == nil && head.Frame != nil {
		if m, ok := head.Frame["mode"].(map[string]any); ok && m["state"] == "not_configured" {
			v, err := PageShell(page, SetupApify, head.Frame, q, s.now())
			if err != nil {
				return nil, platform.Internal(err)
			}
			return json.Marshal(v)
		}
	}
	return b, nil
}
