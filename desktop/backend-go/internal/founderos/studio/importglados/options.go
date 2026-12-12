package importglados

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
)

// NSGlados is NS_GLADOS (W09 §7.1): every imported row's id is
// uuidv5(NSGlados, workspace_id + "/" + entity + "/" + glados_id).
var NSGlados = uuid.NewSHA1(uuid.NameSpaceURL, []byte("founderos:import:glados"))

// ID is an imported row's fixed id.
func ID(ws uuid.UUID, entity, gladosID string) uuid.UUID {
	return uuid.NewSHA1(NSGlados, []byte(ws.String()+"/"+entity+"/"+gladosID))
}

// DefaultEntities is --only's default set (W09 §7.1); usage joins it once
// W04 registers its plug-in (W09-63).
var DefaultEntities = []string{"skills", "styles", "assets", "rules", "ideas"}

// Options are fos-import-glados's flags (W09 §7.1).
type Options struct {
	SQLite            string
	Library           string
	Workspace         uuid.UUID
	As                string
	Media             string // copy | link | none
	Only              []string
	With              []string // edits
	SetAsideOlderThan time.Duration
	Apply             bool
	Prefer            string // founderos | source
	Report            string // out.json (out.md beside it)
}

// WithEdits reports --with edits.
func (o Options) WithEdits() bool { return has(o.With, "edits") }

// Wants reports whether an entity is in --only.
func (o Options) Wants(entity string) bool { return has(o.Only, entity) }

func has(xs []string, x string) bool {
	for _, v := range xs {
		if v == x {
			return true
		}
	}
	return false
}

// ErrUsage is a flag error (exit 2).
var ErrUsage = errors.New("usage")

// ParseFlags reads the command line (W09-40).
func ParseFlags(args []string, out io.Writer) (Options, error) {
	fs := flag.NewFlagSet("fos-import-glados", flag.ContinueOnError)
	fs.SetOutput(out)
	var o Options
	var ws, only, with, aside string
	fs.StringVar(&o.SQLite, "sqlite", "", "the .backup snapshot of glados.db (never the live file)")
	fs.StringVar(&o.Library, "library", "", "the Content Library folder on Drive (optional; without it --media none)")
	fs.StringVar(&ws, "workspace", "", "the FounderOS workspace id (required)")
	fs.StringVar(&o.As, "as", "", "the FounderOS user id the import runs as: an owner or admin of the workspace (required)")
	fs.StringVar(&o.Media, "media", "copy", "copy | link | none: copy the Library and link 04 Finals; link everything; or rows only")
	fs.StringVar(&only, "only", strings.Join(DefaultOnly(), ","), "the entities to import")
	fs.StringVar(&with, "with", "", "opt-in entities: edits")
	fs.StringVar(&aside, "set-aside-older-than", "14d", "with --with edits: set aside imported edits in review or in edit untouched for longer")
	fs.BoolVar(&o.Apply, "apply", false, "write; without it the run is a dry run")
	fs.StringVar(&o.Prefer, "prefer", "founderos", "founderos | source: who wins when both changed since the last import")
	fs.StringVar(&o.Report, "report", "", "write the report as JSON here (and markdown beside it)")
	if err := fs.Parse(args); err != nil {
		return o, fmt.Errorf("%w: %v", ErrUsage, err)
	}
	if fs.NArg() > 0 {
		return o, fmt.Errorf("%w: unexpected argument %q", ErrUsage, fs.Arg(0))
	}
	var problems []string
	if o.SQLite == "" {
		problems = append(problems, "--sqlite is required")
	}
	id, err := uuid.Parse(ws)
	if err != nil {
		problems = append(problems, "--workspace must be a workspace id")
	}
	o.Workspace = id
	if strings.TrimSpace(o.As) == "" {
		problems = append(problems, "--as is required")
	}
	switch o.Media {
	case "copy", "link", "none":
	default:
		problems = append(problems, "--media is copy, link or none")
	}
	if o.Library == "" {
		o.Media = "none"
	}
	switch o.Prefer {
	case "founderos", "source":
	default:
		problems = append(problems, "--prefer is founderos or source")
	}
	known := map[string]bool{"skills": true, "styles": true, "assets": true, "rules": true, "ideas": true}
	for _, p := range plugins.names() {
		known[p] = true
	}
	for _, e := range splitList(only) {
		if !known[e] {
			problems = append(problems, fmt.Sprintf("--only %q isn't an entity (%s)", e, strings.Join(sortedKeys(known), ", ")))
			continue
		}
		o.Only = append(o.Only, e)
	}
	for _, e := range splitList(with) {
		if e != "edits" {
			problems = append(problems, fmt.Sprintf("--with %q: only edits is opt-in", e))
			continue
		}
		o.With = append(o.With, e)
	}
	if o.SetAsideOlderThan, err = parseAge(aside); err != nil {
		problems = append(problems, "--set-aside-older-than is a number of days like 14d (or a Go duration)")
	}
	if len(problems) > 0 {
		return o, fmt.Errorf("%w: %s", ErrUsage, strings.Join(problems, "; "))
	}
	return o, nil
}

func splitList(s string) []string {
	var out []string
	for _, x := range strings.Split(s, ",") {
		if x = strings.TrimSpace(x); x != "" && !has(out, x) {
			out = append(out, x)
		}
	}
	return out
}

func sortedKeys(m map[string]bool) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

func parseAge(s string) (time.Duration, error) {
	s = strings.TrimSpace(s)
	if strings.HasSuffix(s, "d") {
		n, err := strconv.Atoi(strings.TrimSuffix(s, "d"))
		if err != nil || n < 0 {
			return 0, errors.New("bad days")
		}
		return time.Duration(n) * 24 * time.Hour, nil
	}
	d, err := time.ParseDuration(s)
	if err != nil || d < 0 {
		return 0, errors.New("bad duration")
	}
	return d, nil
}
