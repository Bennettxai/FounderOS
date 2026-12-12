package brain

import (
	"context"
	"fmt"
	"sort"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Learned sources (W06 §10).
const (
	SourceFounderOS = "founderos"
	SourceEngine    = "engine"
)

// learnedIngestCap bounds the FounderOS ingests one page of Recently
// learned merges (the newest).
const learnedIngestCap = 5000

// LearnedItem is one Recently learned row.
type LearnedItem struct {
	ID           string     `json:"id"`
	Title        string     `json:"title"`
	URI          *string    `json:"uri"`
	DepartmentID *uuid.UUID `json:"department_id"`
	Source       string     `json:"source"`
	IngestID     *uuid.UUID `json:"ingest_id"`
	Status       string     `json:"status"`
	Error        *string    `json:"error"`
	LearnedAt    time.Time  `json:"learned_at"`
}

// LearnedEventItem is one item of a brain.learned event.
type LearnedEventItem struct {
	ID           string     `json:"id"`
	DepartmentID *uuid.UUID `json:"department_id"`
	Title        string     `json:"title"`
}

// peek is the workspace's cached reading, of any age, without asking OE;
// with none cached it reads (W06-19: focus never adds an OE call to a read
// the page already made).
func (s *Service) peek(ctx context.Context) (*reading, error) {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return nil, platform.ErrNoScope
	}
	if s.oeConfigured(ctx) {
		s.res.mu.Lock()
		r := s.res.readings[sc.WorkspaceID]
		s.res.mu.Unlock()
		if r != nil {
			return s.aged(r, s.d.Now()), nil
		}
	}
	return s.read(ctx)
}

// cachedOnly is the cached reading or nil: it never reads.
func (s *Service) cachedOnly(ctx context.Context) *reading {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return nil
	}
	s.res.mu.Lock()
	defer s.res.mu.Unlock()
	return s.res.readings[sc.WorkspaceID]
}

type ingestLite struct {
	ID       uuid.UUID
	Title    string
	Node     *string
	Signal   *string
	Status   string
	ErrorMsg *string
	At       time.Time
}

func loadIngestsLite(ctx context.Context, tx pgx.Tx, limit int) ([]ingestLite, error) {
	rows, err := tx.Query(ctx, `
		SELECT id, title, oe_node, oe_signal_id, status, error_message, coalesce(finished_at, created_at) AS at
		FROM fos_brain_ingests ORDER BY at DESC, id DESC LIMIT $1`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []ingestLite
	for rows.Next() {
		var in ingestLite
		if err := rows.Scan(&in.ID, &in.Title, &in.Node, &in.Signal, &in.Status, &in.ErrorMsg, &in.At); err != nil {
			return nil, err
		}
		out = append(out, in)
	}
	return out, rows.Err()
}

// Learned is GET /brain/learned (W06-20): FounderOS ingests merged with the
// engine's contexts, newest first. An indexed ingest and the context it
// made are one item, kp:<context id>, with source founderos.
func (s *Service) Learned(ctx context.Context, dept *uuid.UUID, cursor string, limit int) ([]LearnedItem, *string, error) {
	var cur struct {
		At time.Time `json:"t"`
		ID string    `json:"i"`
	}
	if cursor != "" {
		if err := platform.DecodeCursor(cursor, &cur); err != nil {
			return nil, nil, err
		}
	}
	r, err := s.read(ctx)
	if err != nil {
		return nil, nil, err
	}
	var ingests []ingestLite
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		ingests, err = loadIngestsLite(ctx, tx, learnedIngestCap)
		return err
	}); err != nil {
		return nil, nil, err
	}
	st, err := s.mapStateFor(ctx, r)
	if err != nil {
		return nil, nil, err
	}
	pagesByID := map[string]cpage{}
	if r.corpus != nil {
		for _, p := range r.corpus.pages {
			pagesByID[p.ID] = p
		}
	}
	var items []LearnedItem
	fromIngest := map[string]bool{}
	for _, in := range ingests {
		id := in.ID
		it := LearnedItem{ID: "ingest:" + in.ID.String(), Title: in.Title, Source: SourceFounderOS, IngestID: &id, Status: in.Status, LearnedAt: in.At.UTC()}
		node := deref(in.Node)
		if in.Status == IngestIndexed && in.Signal != nil && *in.Signal != "" {
			it.ID = pageNodeID(*in.Signal)
			fromIngest[*in.Signal] = true
			if pg, ok := pagesByID[*in.Signal]; ok {
				u := pg.URI
				it.URI = &u
				node = pg.Node
			}
		}
		if node == "" {
			node = "inbox" // where OE files a note sent with no node
		}
		it.DepartmentID = st.m.deptOfFolder(node)
		if in.Status == IngestFailed {
			it.Error = in.ErrorMsg
		}
		items = append(items, it)
	}
	if r.corpus != nil {
		for _, pg := range r.corpus.pages {
			if fromIngest[pg.ID] || pg.mod.IsZero() {
				continue
			}
			u := pg.URI
			items = append(items, LearnedItem{ID: pageNodeID(pg.ID), Title: titleOr(pg.Title, pg.URI), URI: &u, DepartmentID: st.pl.dept[pg.ID],
				Source: SourceEngine, Status: IngestIndexed, LearnedAt: pg.mod})
		}
	}
	sort.Slice(items, func(i, j int) bool {
		if !items[i].LearnedAt.Equal(items[j].LearnedAt) {
			return items[i].LearnedAt.After(items[j].LearnedAt)
		}
		return items[i].ID > items[j].ID
	})
	out := make([]LearnedItem, 0, limit)
	var next *string
	for _, it := range items {
		if dept != nil && (it.DepartmentID == nil || *it.DepartmentID != *dept) {
			continue
		}
		if cursor != "" && !(it.LearnedAt.Before(cur.At) || (it.LearnedAt.Equal(cur.At) && it.ID < cur.ID)) {
			continue
		}
		if len(out) == limit {
			last := out[len(out)-1]
			c := platform.EncodeCursor(map[string]any{"t": last.LearnedAt, "i": last.ID})
			next = &c
			break
		}
		out = append(out, it)
	}
	return out, next, nil
}

// ---- the brain.learned event ----

// emitLearned writes one brain.learned activity (its §6.5 event goes out
// after the commit). items are newest first; at most 20 go out, total_new
// counts them all.
func (s *Service) emitLearned(ctx context.Context, subjectKind, subjectID string, items []LearnedEventItem, system bool) {
	total := len(items)
	if len(items) > LearnedEventCap {
		items = items[:LearnedEventCap]
	}
	summary := fmt.Sprintf("The brain learned %d new items.", total)
	if total == 1 {
		summary = "The brain learned " + clip(items[0].Title, 200) + "."
	}
	e := platform.Entry{Topic: platform.TopicBrain, Type: "brain.learned", SubjectKind: subjectKind, SubjectID: subjectID, Summary: summary,
		Data: map[string]any{"items": items, "total_new": total}}
	if system {
		e.ActorKind, e.ActorID = platform.ActorSystem, "brain.refresh"
	}
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		_, err := s.d.Activity.Write(ctx, tx, e)
		return err
	}); err != nil {
		s.d.Log.Warn("fos brain: learned event", "err", err)
	}
}

// markSeen adds context ids to the workspace's refresh baseline, so a
// context FounderOS already announced isn't announced again by the refresh.
func (s *Service) markSeen(ws uuid.UUID, ids ...string) {
	s.res.mu.Lock()
	defer s.res.mu.Unlock()
	if set := s.res.seen[ws]; set != nil {
		for _, id := range ids {
			set[id] = true
		}
	}
}

// learnedDiff runs after every good live read (the 60 s refresh): the
// contexts the workspace hasn't seen go out as brain.learned. The set is
// in process memory beside the graph cache; after a restart the first read
// sets the baseline and emits nothing.
func (s *Service) learnedDiff(ctx context.Context, c *corpus) {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok || c == nil {
		return
	}
	s.res.mu.Lock()
	set := s.res.seen[sc.WorkspaceID]
	baseline := set == nil
	if baseline {
		set = map[string]bool{}
		s.res.seen[sc.WorkspaceID] = set
	}
	var fresh []cpage
	for _, p := range c.pages {
		if !set[p.ID] {
			set[p.ID] = true
			if !baseline {
				fresh = append(fresh, p)
			}
		}
	}
	s.res.mu.Unlock()
	if len(fresh) == 0 {
		return
	}
	sort.SliceStable(fresh, func(i, j int) bool {
		if !fresh[i].mod.Equal(fresh[j].mod) {
			return fresh[i].mod.After(fresh[j].mod)
		}
		return fresh[i].ID < fresh[j].ID
	})
	var m *deptMap
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		depts, err := loadDepts(ctx, tx)
		if err != nil {
			return err
		}
		rows, err := loadDeptMap(ctx, tx)
		if err != nil {
			return err
		}
		m = resolveMap(depts, rows, c.folders)
		return nil
	}); err != nil {
		s.d.Log.Warn("fos brain: learned mapping", "err", err)
		m = resolveMap(nil, nil, c.folders)
	}
	items := make([]LearnedEventItem, 0, len(fresh))
	for _, p := range fresh {
		items = append(items, LearnedEventItem{ID: pageNodeID(p.ID), DepartmentID: m.deptOfFolder(p.Node), Title: titleOr(p.Title, p.URI)})
	}
	s.emitLearned(ctx, "brain", "refresh", items, true)
}

// learnedIndexed announces a FounderOS ingest that reached indexed. The
// department comes from the read the page already holds (never a new OE
// call) and the mapping.
func (s *Service) learnedIndexed(ctx context.Context, in Ingest) {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return
	}
	id := "ingest:" + in.ID.String()
	if in.OESignalID != nil && *in.OESignalID != "" {
		id = pageNodeID(*in.OESignalID)
		s.markSeen(sc.WorkspaceID, *in.OESignalID)
	}
	node := deref(in.OENode)
	if node == "" {
		node = "inbox"
	}
	var dept *uuid.UUID
	st, err := s.mapStateFor(ctx, s.cachedOnly(ctx))
	if err != nil {
		s.d.Log.Warn("fos brain: learned mapping", "err", err)
	} else {
		dept = st.m.deptOfFolder(node)
	}
	s.emitLearned(ctx, "brain_ingest", in.ID.String(), []LearnedEventItem{{ID: id, DepartmentID: dept, Title: in.Title}}, false)
}
