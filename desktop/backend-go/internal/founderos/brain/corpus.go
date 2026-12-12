package brain

import (
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
)

// W06 caps (W06 §6.1, §10).
const (
	CapAgentsPerDept   = 6    // view=brain: then "+N"
	CapSkillsPerAgent  = 4    // view=brain: a shared skill counts at its primary owner
	CapFilesPerDept    = 24   // view=brain: the canopy band (D18)
	CapCoreDots        = 96   // view=brain: folders plus core files at rest
	CapCorePages       = 1000 // view=brain_core
	CapFocusAgents     = 12   // GET /brain/focus
	CapFocusFiles      = 60   // GET /brain/focus
	LearnedEventCap    = 20   // brain.learned items per event
	CoverageReadsTop   = 5    // GET /brain/coverage reads per department
	coverageReadWindow = 30 * 24 * time.Hour
	recentFilesWindow  = 7 * 24 * time.Hour
	maxFolderDepth     = 64 // guards a parent cycle in the OE forest
)

// Mapping sources (W06-17).
const (
	MapOwner = "owner"
	MapName  = "name"
	MapSlug  = "slug"
	MapNone  = "none"
)

// Placements (D18).
const (
	PlaceCanopy = "canopy"
	PlaceCore   = "core"
)

// cpage is one context of the corpus with its parsed modified time.
type cpage struct {
	KPage
	mod time.Time // zero when OE gave none or it doesn't parse
}

// corpus is everything the last good OE read held: every context (at most
// CapContexts) with its link count, every link between two of them, every
// folder, and the contexts per folder. It is the source of view=brain,
// view=brain_core, focus, learned and coverage, so all of them share the
// knowledge view's one read per workspace per 60 s (W06-16). It isn't
// persisted: a snapshot reading builds one from the snapshot's 120 pages and
// its folder counts, with complete false.
type corpus struct {
	folders      []KFolder
	pages        []cpage
	edges        []KEdge
	folderCounts map[string]int // nil when a snapshot predates them
	total        int
	complete     bool
}

func parseMod(s string) time.Time {
	if s == "" {
		return time.Time{}
	}
	for _, layout := range []string{time.RFC3339Nano, "2006-01-02T15:04:05.999999999", "2006-01-02 15:04:05.999999999Z07:00", "2006-01-02 15:04:05.999999999"} {
		if t, err := time.Parse(layout, s); err == nil {
			return t.UTC()
		}
	}
	return time.Time{}
}

func newCPages(ps []KPage) []cpage {
	out := make([]cpage, len(ps))
	for i, p := range ps {
		out[i] = cpage{KPage: p, mod: parseMod(p.ModifiedAt)}
	}
	return out
}

// corpusFromSnapshot is what a snapshot can still tell.
func corpusFromSnapshot(k *Knowledge) *corpus {
	if k == nil {
		return nil
	}
	return &corpus{folders: k.Folders, pages: newCPages(k.Pages), edges: k.Edges, folderCounts: k.FolderCounts, total: k.TotalPages}
}

// mostLinked orders files for the canopy and focus (D18): degree
// descending, then modified_at descending, then id.
func mostLinked(ps []cpage) {
	sort.SliceStable(ps, func(i, j int) bool {
		a, b := ps[i], ps[j]
		if a.Links != b.Links {
			return a.Links > b.Links
		}
		if !a.mod.Equal(b.mod) {
			return a.mod.After(b.mod)
		}
		return a.ID < b.ID
	})
}

// ---- the department to OE node mapping (D17, W06-17) ----

// mapRow is one fos_brain_dept_map row.
type mapRow struct {
	Mode      string  // node | none
	Node      *string // set with mode node
	SetBy     string
	UpdatedAt time.Time
}

// resolution is what a department maps to now.
type resolution struct {
	Node   string // "" when unmapped
	Source string // owner | name | slug | none
}

// deptMap is the resolved mapping plus the folder tree it was resolved on.
type deptMap struct {
	res      map[uuid.UUID]resolution
	byNode   map[string]uuid.UUID // mapped node slug -> department
	parent   map[string]string    // folder slug -> parent folder slug
	haveRead bool
}

// topLevel reports the folders automatic matching may use: roots and a
// root's children (an OE workspace usually has one root unit, the company,
// with the departments' units under it).
func topLevel(folders []KFolder) map[string]bool {
	parent := map[string]*string{}
	for _, f := range folders {
		parent[f.Slug] = f.ParentSlug
	}
	out := map[string]bool{}
	for _, f := range folders {
		if f.ParentSlug == nil {
			out[f.Slug] = true
			continue
		}
		if pp, ok := parent[*f.ParentSlug]; ok && pp == nil {
			out[f.Slug] = true
		}
	}
	return out
}

// resolveMap resolves every department (W06-17). In order: the owner's
// choice; a case-insensitive exact name match against a top-level node; the
// department slug equal to a top-level node's slug; else unmapped. A node
// maps to at most one department: owner choices claim theirs first, then
// name matches and slug matches in department order. With no OE read
// (folders nil) only owner choices resolve, to the node the owner named.
func resolveMap(depts []orgDept, rows map[uuid.UUID]mapRow, folders []KFolder) *deptMap {
	m := &deptMap{res: map[uuid.UUID]resolution{}, byNode: map[string]uuid.UUID{}, parent: map[string]string{}, haveRead: folders != nil}
	known := map[string]KFolder{}
	for _, f := range folders {
		known[f.Slug] = f
		if f.ParentSlug != nil {
			m.parent[f.Slug] = *f.ParentSlug
		}
	}
	claim := func(d uuid.UUID, node, source string) {
		m.res[d] = resolution{Node: node, Source: source}
		m.byNode[node] = d
	}
	pending := []orgDept{}
	for _, d := range depts {
		row, ok := rows[d.ID]
		switch {
		case !ok:
			pending = append(pending, d)
		case row.Mode == "node" && row.Node != nil:
			if _, exists := known[*row.Node]; (exists || !m.haveRead) && !hasKey(m.byNode, *row.Node) {
				claim(d.ID, *row.Node, MapOwner)
			} else {
				m.res[d.ID] = resolution{Source: MapNone} // the node is gone from the engine
			}
		default:
			m.res[d.ID] = resolution{Source: MapNone}
		}
	}
	top := topLevel(folders)
	var tops []KFolder
	for _, f := range folders {
		if top[f.Slug] {
			tops = append(tops, f)
		}
	}
	sort.SliceStable(tops, func(i, j int) bool { return tops[i].Slug < tops[j].Slug })
	rest := pending[:0:0]
	for _, d := range pending {
		name := strings.TrimSpace(d.Name)
		matched := false
		for _, f := range tops {
			if !hasKey(m.byNode, f.Slug) && name != "" && strings.EqualFold(name, strings.TrimSpace(f.Name)) {
				claim(d.ID, f.Slug, MapName)
				matched = true
				break
			}
		}
		if !matched {
			rest = append(rest, d)
		}
	}
	for _, d := range rest {
		matched := false
		for _, f := range tops {
			if !hasKey(m.byNode, f.Slug) && f.Slug == d.Slug {
				claim(d.ID, f.Slug, MapSlug)
				matched = true
				break
			}
		}
		if !matched {
			m.res[d.ID] = resolution{Source: MapNone}
		}
	}
	return m
}

func hasKey[K comparable, V any](m map[K]V, k K) bool {
	_, ok := m[k]
	return ok
}

// deptOfFolder is the department whose mapped node is the folder or its
// nearest ancestor (a department's files are its node's whole subtree).
func (m *deptMap) deptOfFolder(slug string) *uuid.UUID {
	for i := 0; i < maxFolderDepth && slug != ""; i++ {
		if d, ok := m.byNode[slug]; ok {
			return &d
		}
		slug = m.parent[slug]
	}
	return nil
}

// placement is the corpus split by department (D18).
type placement struct {
	dept   map[string]*uuid.UUID // page id -> department (nil: unmapped)
	place  map[string]string     // page id -> canopy | core
	files  map[uuid.UUID][]cpage // department -> its subtree's pages, most-linked first
	counts map[uuid.UUID]int     // department -> files in its subtree (from folder counts)
	folder map[string]*uuid.UUID // folder slug -> department
	recent map[uuid.UUID]int     // department -> files modified in the window (complete reads only)
	canopy map[uuid.UUID]int     // department -> canopy files
}

// place splits c by m: each mapped department's 24 most-linked files sit in
// the canopy, the rest and every unmapped file in the core. now is for the
// recent count.
func place(m *deptMap, c *corpus, now time.Time) *placement {
	pl := &placement{dept: map[string]*uuid.UUID{}, place: map[string]string{}, files: map[uuid.UUID][]cpage{},
		counts: map[uuid.UUID]int{}, folder: map[string]*uuid.UUID{}, recent: map[uuid.UUID]int{}, canopy: map[uuid.UUID]int{}}
	if c == nil {
		return pl
	}
	for _, f := range c.folders {
		pl.folder[f.Slug] = m.deptOfFolder(f.Slug)
	}
	for _, p := range c.pages {
		d := m.deptOfFolder(p.Node)
		pl.dept[p.ID] = d
		pl.place[p.ID] = PlaceCore
		if d != nil {
			pl.files[*d] = append(pl.files[*d], p)
			if c.complete && !p.mod.IsZero() && now.Sub(p.mod) <= recentFilesWindow {
				pl.recent[*d]++
			}
		}
	}
	for d, ps := range pl.files {
		mostLinked(ps)
		for i := range ps {
			if i < CapFilesPerDept {
				pl.place[ps[i].ID] = PlaceCanopy
				pl.canopy[d]++
			}
		}
	}
	if c.folderCounts != nil {
		for slug, n := range c.folderCounts {
			if d := pl.folder[slug]; d != nil {
				pl.counts[*d] += n
			}
		}
	}
	return pl
}

// filesTotal is a department's true file count: null when it is unmapped,
// there is no read, or a snapshot doesn't hold its folder counts.
func filesTotal(m *deptMap, c *corpus, pl *placement, d uuid.UUID) *int {
	if c == nil || c.folderCounts == nil || m.res[d].Node == "" {
		return nil
	}
	n := pl.counts[d]
	return &n
}
