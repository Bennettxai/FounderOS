// Package parse turns one transcript line into token counts (W04 §3.1).
//
// It is the privacy boundary for burn: bytes go in, numbers come out. A line
// is decoded only when it passes a substring prefilter, and only into structs
// that name the token fields, the model, the timestamp and what decides the
// lane. Message text, tool inputs and tool results are skipped by the JSON
// decoder and never kept. The working directory is classified into a lane
// here and dropped; the dedupe key is hashed here and only the hash leaves.
//
// The package imports only bytes, encoding/json, strings and time
// (TestParsePackageImports).
package parse

import (
	"bytes"
	"encoding/json"
	"strings"
	"time"
)

// Plans.
const (
	PlanClaude = "claude"
	PlanCodex  = "codex"
)

// Lanes (GladOS classifyClaude and classifyCodex; labels kept for parity).
const (
	LaneBoard      = "board"
	LaneSessions   = "sessions"
	LaneTerminal   = "terminal"
	LaneAutomation = "automation"
	LaneUnknown    = "unknown"
)

// Lanes lists every lane in display order.
var Lanes = []string{LaneBoard, LaneSessions, LaneTerminal, LaneAutomation, LaneUnknown}

// LaneLabel is each lane's label.
var LaneLabel = map[string]string{
	LaneBoard:      "Agent board",
	LaneSessions:   "My sessions",
	LaneTerminal:   "Terminal",
	LaneAutomation: "Crons and headless",
	LaneUnknown:    "Not split",
}

// Status says what a line was.
type Status int

const (
	// Skipped: the prefilter or the line's type says it holds no tokens.
	Skipped Status = iota
	// Unknown: it looked like a token line but its shape wasn't understood
	// (malformed JSON, a missing timestamp). Counted, never guessed.
	Unknown
	// OK: a reading.
	OK
)

// Tokens are one reading's counts. Burn is input + output + cache writes;
// cache reads are kept but never burned.
type Tokens struct {
	Input      int64
	Output     int64
	CacheWrite int64
	CacheRead  int64
}

// Burn is input + output + cache writes.
func (t Tokens) Burn() int64 { return t.Input + t.Output + t.CacheWrite }

// Add returns t + o.
func (t Tokens) Add(o Tokens) Tokens {
	return Tokens{Input: t.Input + o.Input, Output: t.Output + o.Output, CacheWrite: t.CacheWrite + o.CacheWrite, CacheRead: t.CacheRead + o.CacheRead}
}

// Window is an official plan window a provider reported (Codex rate_limits).
type Window struct {
	Window        string // session | weekly
	UsedPct       float64
	WindowMinutes int
	ResetsAt      *time.Time
}

// Reading is everything that leaves the parser: numbers, a model name, a
// time and a lane.
type Reading struct {
	Plan  string
	At    time.Time
	Model string
	Lane  string
	Tokens
	// Key is a hash of message.id|requestId (Claude), 0 when the line has
	// none. One API call can be written on several lines.
	Key uint64
	// Windows are the official gauges on this line (Codex).
	Windows []Window
}

// MaxModelLen is the stored model name's limit.
const MaxModelLen = 120

// Model cleans a model name to the stored shape (^[A-Za-z0-9._:/-]*$, at
// most 120 characters). An empty name is "unknown".
func Model(s string) string {
	s = strings.TrimSpace(s)
	if s == "" {
		return "unknown"
	}
	var b strings.Builder
	for _, r := range s {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9', r == '.', r == '_', r == ':', r == '/', r == '-':
			b.WriteRune(r)
		default:
			b.WriteByte('-')
		}
		if b.Len() >= MaxModelLen {
			break
		}
	}
	out := b.String()
	if len(out) > MaxModelLen {
		out = out[:MaxModelLen]
	}
	return out
}

// count reads a JSON number as a non-negative whole count (GladOS pos()).
func count(n *float64) int64 {
	if n == nil || *n <= 0 || *n != *n || *n > 1e15 {
		return 0
	}
	return int64(*n + 0.5)
}

func when(s string) (time.Time, bool) {
	if s == "" {
		return time.Time{}, false
	}
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339, "2006-01-02T15:04:05.999999999"} {
		if t, err := time.Parse(layout, s); err == nil {
			return t.UTC(), true
		}
	}
	return time.Time{}, false
}

// hashKey is FNV-1a 64 over s (the dedupe key is hashed, never kept).
func hashKey(s string) uint64 {
	if s == "" {
		return 0
	}
	h := uint64(14695981039346656037)
	for i := 0; i < len(s); i++ {
		h ^= uint64(s[i])
		h *= 1099511628211
	}
	if h == 0 {
		h = 1
	}
	return h
}

// laneFromCwd: board seats and Superset or Paradev sessions, from the
// working directory (Superset is now Paradev).
func laneFromCwd(cwd string) string {
	switch {
	case cwd == "":
		return ""
	case strings.Contains(cwd, "/.paperclip/"):
		return LaneBoard
	case strings.Contains(cwd, "/.superset/worktrees/"), strings.Contains(cwd, "/.superset/projects/"),
		strings.Contains(cwd, "/.paradev/worktrees/"), strings.Contains(cwd, "/.paradev/projects/"):
		return LaneSessions
	}
	return ""
}

// ClaudeLane is a Claude line's lane: board or sessions from cwd, then
// headless (an entrypoint starting "sdk"), else terminal.
func ClaudeLane(cwd, entrypoint string) string {
	if l := laneFromCwd(cwd); l != "" {
		return l
	}
	if strings.HasPrefix(entrypoint, "sdk") {
		return LaneAutomation
	}
	return LaneTerminal
}

// CodexLane is a Codex session's lane: board or sessions from cwd, then
// headless (originator codex_exec or source exec), else terminal.
func CodexLane(cwd, originator, source string) string {
	if l := laneFromCwd(cwd); l != "" {
		return l
	}
	if originator == "codex_exec" || source == "exec" {
		return LaneAutomation
	}
	return LaneTerminal
}

// ---- Claude Code ----

var usageMark = []byte(`"usage"`)

type claudeUsage struct {
	Input      *float64 `json:"input_tokens"`
	Output     *float64 `json:"output_tokens"`
	CacheWrite *float64 `json:"cache_creation_input_tokens"`
	CacheRead  *float64 `json:"cache_read_input_tokens"`
}

// claudeLine names only the fields burn reads. Everything else on the line,
// the message's content included, is skipped by the decoder.
type claudeLine struct {
	Type       string `json:"type"`
	Timestamp  string `json:"timestamp"`
	RequestID  string `json:"requestId"`
	Cwd        string `json:"cwd"`
	Entrypoint string `json:"entrypoint"`
	Message    *struct {
		ID    string       `json:"id"`
		Model string       `json:"model"`
		Usage *claudeUsage `json:"usage"`
	} `json:"message"`
}

// Claude reads one line of a Claude Code transcript.
func Claude(line []byte) (Reading, Status) {
	if !bytes.Contains(line, usageMark) {
		return Reading{}, Skipped
	}
	var d claudeLine
	if err := json.Unmarshal(line, &d); err != nil {
		return Reading{}, Unknown
	}
	if d.Message == nil || d.Message.Usage == nil {
		return Reading{}, Skipped
	}
	if d.Type != "" && d.Type != "assistant" {
		return Reading{}, Skipped
	}
	at, ok := when(d.Timestamp)
	if !ok {
		return Reading{}, Unknown
	}
	u := d.Message.Usage
	r := Reading{
		Plan:  PlanClaude,
		At:    at,
		Model: Model(d.Message.Model),
		Lane:  ClaudeLane(d.Cwd, d.Entrypoint),
		Tokens: Tokens{
			Input:      count(u.Input),
			Output:     count(u.Output),
			CacheWrite: count(u.CacheWrite),
			CacheRead:  count(u.CacheRead),
		},
	}
	if d.Message.ID != "" {
		r.Key = hashKey(d.Message.ID + "|" + d.RequestID)
	}
	return r, OK
}

// ---- Codex ----

var (
	tokenCountMark  = []byte(`token_count`)
	sessionMetaMark = []byte(`session_meta`)
)

type codexMeta struct {
	Type    string `json:"type"`
	Payload *struct {
		Cwd        string `json:"cwd"`
		Originator string `json:"originator"`
		Source     any    `json:"source"`
	} `json:"payload"`
}

type codexTotals struct {
	Input       *float64 `json:"input_tokens"`
	CachedInput *float64 `json:"cached_input_tokens"`
	Output      *float64 `json:"output_tokens"`
}

type codexWindow struct {
	UsedPct       *float64 `json:"used_percent"`
	WindowMinutes *float64 `json:"window_minutes"`
	ResetsAt      *float64 `json:"resets_at"`
	ResetsIn      *float64 `json:"resets_in_seconds"`
}

type codexEvent struct {
	Type      string `json:"type"`
	Timestamp string `json:"timestamp"`
	Payload   *struct {
		Type string `json:"type"`
		Info *struct {
			Total *codexTotals `json:"total_token_usage"`
		} `json:"info"`
		RateLimits *struct {
			Primary   *codexWindow `json:"primary"`
			Secondary *codexWindow `json:"secondary"`
		} `json:"rate_limits"`
	} `json:"payload"`
}

// CodexSession folds one Codex session file. Its token_count events are
// cumulative for the session, so each reading's burn is the delta from the
// one before it. input_tokens includes cached_input_tokens, which is a cache
// read and is subtracted.
type CodexSession struct {
	// Lane is the session's lane from its session_meta line ("" until seen).
	Lane string
	last *Tokens
}

// Line reads one line of the session. A session_meta line sets the lane and
// returns Skipped; a token_count line returns the delta since the last one.
func (s *CodexSession) Line(line []byte) (Reading, Status) {
	if s.Lane == "" && bytes.Contains(line, sessionMetaMark) {
		var m codexMeta
		if err := json.Unmarshal(line, &m); err != nil {
			return Reading{}, Unknown
		}
		if m.Type == "session_meta" && m.Payload != nil {
			src, _ := m.Payload.Source.(string)
			s.Lane = CodexLane(m.Payload.Cwd, m.Payload.Originator, src)
		}
		return Reading{}, Skipped
	}
	if !bytes.Contains(line, tokenCountMark) {
		return Reading{}, Skipped
	}
	var d codexEvent
	if err := json.Unmarshal(line, &d); err != nil {
		return Reading{}, Unknown
	}
	if d.Type != "event_msg" || d.Payload == nil || d.Payload.Type != "token_count" {
		return Reading{}, Skipped
	}
	at, ok := when(d.Timestamp)
	if !ok {
		return Reading{}, Unknown
	}
	r := Reading{Plan: PlanCodex, At: at, Model: PlanCodex, Lane: s.Lane}
	if r.Lane == "" {
		r.Lane = LaneTerminal
	}
	if rl := d.Payload.RateLimits; rl != nil {
		for _, w := range []*codexWindow{rl.Primary, rl.Secondary} {
			if win, ok := window(w, at); ok {
				r.Windows = append(r.Windows, win)
			}
		}
	}
	if d.Payload.Info == nil || d.Payload.Info.Total == nil {
		// A gauge-only event: no tokens, maybe a window.
		if len(r.Windows) == 0 {
			return Reading{}, Skipped
		}
		return r, OK
	}
	t := d.Payload.Info.Total
	cached := count(t.CachedInput)
	in := count(t.Input) - cached
	if in < 0 {
		in = 0
	}
	cum := Tokens{Input: in, Output: count(t.Output), CacheRead: cached}
	delta := cum
	if s.last != nil {
		delta = Tokens{Input: cum.Input - s.last.Input, Output: cum.Output - s.last.Output, CacheRead: cum.CacheRead - s.last.CacheRead}
		// A total that went down started over (a resumed or compacted
		// session): count the new total from zero.
		if delta.Input < 0 || delta.Output < 0 || delta.CacheRead < 0 {
			delta = cum
		}
	}
	s.last = &cum
	r.Tokens = delta
	return r, OK
}

// window reads one official gauge, assigned by its length, not its slot:
// Codex sometimes reports the weekly window as primary.
func window(w *codexWindow, at time.Time) (Window, bool) {
	if w == nil || w.UsedPct == nil || w.WindowMinutes == nil || *w.WindowMinutes <= 0 {
		return Window{}, false
	}
	pct := *w.UsedPct
	if pct < 0 {
		pct = 0
	}
	if pct > 100 {
		pct = 100
	}
	out := Window{UsedPct: pct, WindowMinutes: int(*w.WindowMinutes)}
	if float64(out.WindowMinutes) >= 7*24*60*0.9 {
		out.Window = "weekly"
	} else {
		out.Window = "session"
	}
	switch {
	case w.ResetsAt != nil && *w.ResetsAt > 0:
		t := time.Unix(int64(*w.ResetsAt), 0).UTC()
		out.ResetsAt = &t
	case w.ResetsIn != nil && *w.ResetsIn >= 0:
		t := at.Add(time.Duration(*w.ResetsIn) * time.Second)
		out.ResetsAt = &t
	}
	return out, true
}
