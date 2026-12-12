package importglados

import (
	"encoding/json"
	"fmt"
	"os"
	"sort"
	"strings"
	"sync"
	"time"
)

// Report is the dry run's (and the apply's) account (W09-46): per entity,
// what's new, updated, the same, in conflict and skipped by reason; every
// limit breach, enum value and dropped link; every missing, remapped and
// linked file; bytes to copy; Drive ids found. It names GladOS ids and
// Library-relative paths only.
type Report struct {
	RunID      string             `json:"run_id"`
	Mode       string             `json:"mode"`
	SourceSHA  string             `json:"source_sha256"`
	Options    ReportOptions      `json:"options"`
	StartedAt  time.Time          `json:"started_at"`
	FinishedAt time.Time          `json:"finished_at"`
	Order      []string           `json:"order"`
	Entities   map[string]*Entity `json:"entities"`
	Media      Media              `json:"media"`
	Edits      *EditsSummary      `json:"edits,omitempty"`
	Missing    []string           `json:"missing_tables"`
	Plugins    map[string]string  `json:"plugins"`
	Blocking   []string           `json:"blocking"`

	mu sync.Mutex
}

// ReportOptions is what the run was asked to do.
type ReportOptions struct {
	Media   string   `json:"media"`
	Only    []string `json:"only"`
	With    []string `json:"with"`
	Prefer  string   `json:"prefer"`
	Library bool     `json:"library"`
}

// Entity is one entity's counts and findings.
type Entity struct {
	New      int            `json:"new"`
	Update   int            `json:"update"`
	Same     int            `json:"same"`
	Conflict int            `json:"conflict"`
	Skipped  map[string]int `json:"skipped"`
	Limits   []Limit        `json:"limits"`
	Enums    []Enum         `json:"enums"`
	Dropped  []Dropped      `json:"dropped"`
	Files    []File         `json:"files"`
	Notes    []string       `json:"notes"`
}

// Limit is a value over a FounderOS limit: reported, never cut.
type Limit struct {
	Row    string `json:"row"`
	Field  string `json:"field"`
	Length int    `json:"length"`
	Limit  int    `json:"limit"`
}

// Enum is a value outside a FounderOS value set.
type Enum struct {
	Row   string `json:"row"`
	Field string `json:"field"`
	Value string `json:"value"`
	Used  string `json:"used,omitempty"`
}

// Dropped is a link or field FounderOS can't keep.
type Dropped struct {
	Row    string `json:"row"`
	What   string `json:"what"`
	Reason string `json:"reason"`
}

// File is a file finding (§7.4's codes, plus linked).
type File struct {
	Row    string   `json:"row"`
	Field  string   `json:"field"`
	Code   string   `json:"code"`
	Path   string   `json:"path"`
	Tried  []string `json:"tried,omitempty"`
	Reason string   `json:"reason,omitempty"`
}

// Media is the files part.
type Media struct {
	FilesToCopy   int   `json:"files_to_copy"`
	BytesToCopy   int64 `json:"bytes_to_copy"`
	FilesSame     int   `json:"files_same"`
	FilesToLink   int   `json:"files_to_link"`
	DriveIDsFound int   `json:"drive_ids_found"`
	DriveIDsNone  int   `json:"drive_ids_missing"`
	Copied        int   `json:"copied"`
	BytesCopied   int64 `json:"bytes_copied"`
}

// EditsSummary is --with edits' forecast: how many land in Needs you and how
// many are set aside.
type EditsSummary struct {
	Imported  int `json:"imported"`
	NeedsYou  int `json:"needs_you"`
	SetAside  int `json:"set_aside"`
	AsideDays int `json:"set_aside_older_than_days"`
}

func newReport(mode string, o Options) *Report {
	return &Report{Mode: mode, Entities: map[string]*Entity{}, Plugins: map[string]string{}, Missing: []string{}, Blocking: []string{},
		Options: ReportOptions{Media: o.Media, Only: append([]string{}, o.Only...), With: append([]string{}, o.With...), Prefer: o.Prefer, Library: o.Library != ""}}
}

func (r *Report) entity(name string) *Entity {
	r.mu.Lock()
	defer r.mu.Unlock()
	e := r.Entities[name]
	if e == nil {
		e = &Entity{Skipped: map[string]int{}, Limits: []Limit{}, Enums: []Enum{}, Dropped: []Dropped{}, Files: []File{}, Notes: []string{}}
		r.Entities[name] = e
		r.Order = append(r.Order, name)
	}
	return e
}

func (r *Report) block(format string, args ...any) {
	r.mu.Lock()
	defer r.mu.Unlock()
	msg := fmt.Sprintf(format, args...)
	for _, b := range r.Blocking {
		if b == msg {
			return
		}
	}
	r.Blocking = append(r.Blocking, msg)
}

// Counts is the run's counts by entity (fos_import_runs.counts).
func (r *Report) Counts() map[string]map[string]int {
	out := map[string]map[string]int{}
	for name, e := range r.Entities {
		skipped := 0
		for _, n := range e.Skipped {
			skipped += n
		}
		out[name] = map[string]int{"new": e.New, "update": e.Update, "same": e.Same, "conflict": e.Conflict, "skipped": skipped}
	}
	return out
}

// Blocked reports whether anything blocks an apply (the exit code is
// non-zero): values over a limit or outside a value set on a row that would
// otherwise import, and conflicts left as FounderOS has them.
func (r *Report) Blocked() bool { return len(r.Blocking) > 0 }

// JSON is the report as indented JSON.
func (r *Report) JSON() []byte {
	r.mu.Lock()
	defer r.mu.Unlock()
	b, _ := json.MarshalIndent(r, "", "  ")
	return append(b, '\n')
}

// Markdown is the report for a person to read.
func (r *Report) Markdown() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	var b strings.Builder
	mode := "Dry run"
	if r.Mode == "apply" {
		mode = "Applied run"
	}
	fmt.Fprintf(&b, "# GladOS import: %s\n\n", strings.ToLower(mode))
	fmt.Fprintf(&b, "- Snapshot sha256: `%s`\n", r.SourceSHA)
	fmt.Fprintf(&b, "- Media: %s. Entities: %s.", r.Options.Media, strings.Join(r.Options.Only, ", "))
	if len(r.Options.With) > 0 {
		fmt.Fprintf(&b, " With: %s.", strings.Join(r.Options.With, ", "))
	}
	fmt.Fprintf(&b, " Conflicts keep %s.\n", map[string]string{"founderos": "FounderOS's row", "source": "GladOS's row"}[r.Options.Prefer])
	if len(r.Blocking) > 0 {
		b.WriteString("\n## Blocking\n\n")
		for _, x := range r.Blocking {
			fmt.Fprintf(&b, "- %s\n", x)
		}
	} else {
		b.WriteString("\nNothing blocks an apply.\n")
	}
	b.WriteString("\n## Counts\n\n| Entity | New | Update | Same | Conflict | Skipped |\n|---|---|---|---|---|---|\n")
	for _, name := range r.Order {
		e := r.Entities[name]
		fmt.Fprintf(&b, "| %s | %d | %d | %d | %d | %s |\n", name, e.New, e.Update, e.Same, e.Conflict, skippedText(e.Skipped))
	}
	m := r.Media
	fmt.Fprintf(&b, "\n## Files\n\n- To copy: %d files, %s.\n- Already there: %d files.\n- To link on Drive: %d files (%d Drive ids found, %d missing).\n",
		m.FilesToCopy, bytesText(m.BytesToCopy), m.FilesSame, m.FilesToLink, m.DriveIDsFound, m.DriveIDsNone)
	if r.Mode == "apply" {
		fmt.Fprintf(&b, "- Copied: %d files, %s.\n", m.Copied, bytesText(m.BytesCopied))
	}
	if r.Edits != nil {
		fmt.Fprintf(&b, "\n## Edits\n\n- %d edits import; %d would land in Needs you; %d are set aside (untouched for more than %d days).\n",
			r.Edits.Imported, r.Edits.NeedsYou, r.Edits.SetAside, r.Edits.AsideDays)
	}
	if len(r.Missing) > 0 {
		fmt.Fprintf(&b, "\n## Tables not in this snapshot\n\n%s\n", "- "+strings.Join(r.Missing, "\n- "))
	}
	if len(r.Plugins) > 0 {
		b.WriteString("\n## Plug-ins\n\n")
		for _, k := range sortedMapKeys(r.Plugins) {
			fmt.Fprintf(&b, "- %s: %s\n", k, r.Plugins[k])
		}
	}
	for _, name := range r.Order {
		e := r.Entities[name]
		if len(e.Limits)+len(e.Enums)+len(e.Dropped)+len(e.Files)+len(e.Notes) == 0 {
			continue
		}
		fmt.Fprintf(&b, "\n## %s\n", name)
		for _, n := range e.Notes {
			fmt.Fprintf(&b, "\n- %s", n)
		}
		if len(e.Notes) > 0 {
			b.WriteString("\n")
		}
		if len(e.Limits) > 0 {
			b.WriteString("\nOver a limit (reported, never cut):\n\n| Row | Field | Length | Limit |\n|---|---|---|---|\n")
			for _, l := range e.Limits {
				fmt.Fprintf(&b, "| %s | %s | %d | %d |\n", l.Row, l.Field, l.Length, l.Limit)
			}
		}
		if len(e.Enums) > 0 {
			b.WriteString("\nValues outside FounderOS's set:\n\n| Row | Field | Value | Used |\n|---|---|---|---|\n")
			for _, x := range e.Enums {
				fmt.Fprintf(&b, "| %s | %s | %s | %s |\n", x.Row, x.Field, x.Value, orDash(x.Used))
			}
		}
		if len(e.Dropped) > 0 {
			b.WriteString("\nDropped:\n\n| Row | What | Why |\n|---|---|---|\n")
			for _, x := range e.Dropped {
				fmt.Fprintf(&b, "| %s | %s | %s |\n", x.Row, x.What, x.Reason)
			}
		}
		if len(e.Files) > 0 {
			b.WriteString("\nFiles:\n\n| Row | Field | Code | Path | Tried |\n|---|---|---|---|---|\n")
			for _, f := range e.Files {
				tried := strings.Join(f.Tried, "; ")
				if f.Reason != "" {
					tried = strings.TrimPrefix(tried+"; "+f.Reason, "; ")
				}
				fmt.Fprintf(&b, "| %s | %s | %s | %s | %s |\n", f.Row, f.Field, f.Code, f.Path, orDash(tried))
			}
		}
	}
	return b.String()
}

func skippedText(m map[string]int) string {
	if len(m) == 0 {
		return "0"
	}
	var parts []string
	for _, k := range sortedMapKeys(m) {
		parts = append(parts, fmt.Sprintf("%d %s", m[k], k))
	}
	return strings.Join(parts, ", ")
}

func sortedMapKeys[V any](m map[string]V) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

func orDash(s string) string {
	if s == "" {
		return "-"
	}
	return s
}

func bytesText(n int64) string {
	switch {
	case n >= 1<<30:
		return fmt.Sprintf("%.2f GB", float64(n)/(1<<30))
	case n >= 1<<20:
		return fmt.Sprintf("%.1f MB", float64(n)/(1<<20))
	case n >= 1<<10:
		return fmt.Sprintf("%.1f KB", float64(n)/(1<<10))
	}
	return fmt.Sprintf("%d bytes", n)
}

// Write saves the report as JSON at p and markdown beside it.
func (r *Report) Write(p string) (string, error) {
	if p == "" {
		return "", nil
	}
	if err := os.WriteFile(p, r.JSON(), 0o600); err != nil {
		return "", err
	}
	md := strings.TrimSuffix(p, ".json") + ".md"
	return md, os.WriteFile(md, []byte(r.Markdown()), 0o600)
}
