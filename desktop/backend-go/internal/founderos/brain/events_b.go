package brain

// 2.2 B (spec/v3/workstreams/B-brain.md §13, B-57, B-58, B-61): the Brain's
// hooks into K6 (internal/founderos/brainevents). The OE decorator emits
// knowledge.*; this file gives it the refresh diff's nodes, the ingest jobs'
// ingest.* events, the refresh an own ingest asks for, and Replay's nodes.

import (
	"context"
	"net/url"
	"sort"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/brainevents"
	"github.com/rhl/businessos-backend/internal/founderos/graph"
)

func (s *Service) events() *brainevents.Service { return brainevents.From(s.d) }

// useEvents registers the Brain's refresh and Replay's nodes with K6.
func (s *Service) useEvents() {
	ev := s.events()
	if ev == nil {
		return
	}
	// A subscriber's 60 s tick and an own ingest's Touch: a read, which
	// probes OE when the cached one is due (an ingest dropped it) and so
	// runs the diff below.
	ev.UseRefresh(func(ctx context.Context) { _, _ = s.read(ctx) })
	ev.UseNodes(s.replayNodes)
}

func deptString(d *uuid.UUID) *string {
	if d == nil {
		return nil
	}
	v := d.String()
	return &v
}

// nodeDiff runs after every good live read, beside learnedDiff (the 60 s
// refresh): the folders and, when the read holds every context, the pages,
// each with its department, go to the K6 diff (B-58).
func (s *Service) nodeDiff(ctx context.Context, c *corpus) {
	ev := s.events()
	if ev.Off() || c == nil {
		return
	}
	st, err := s.mapStateFor(ctx, &reading{corpus: c})
	if err != nil {
		// No diff this time: the baseline stays as it was, so nothing is lost.
		s.d.Log.Warn("fos brain: events mapping", "err", err)
		return
	}
	nodes := make([]brainevents.Node, 0, len(c.folders)+len(c.pages))
	for _, f := range c.folders {
		nodes = append(nodes, brainevents.Node{ID: folderNodeID(f.Slug), Kind: graph.KindKnowledgeFolder, Department: deptString(st.m.deptOfFolder(f.Slug))})
	}
	if c.complete {
		// A capped read holds only some contexts; diffing it would report
		// the cap's churn as adds and removes.
		for _, p := range c.pages {
			nodes = append(nodes, brainevents.Node{ID: pageNodeID(p.ID), Kind: graph.KindKnowledgePage, Department: deptString(st.pl.dept[p.ID])})
		}
	}
	ev.Refresh(ctx, nodes)
}

// ingestSource is an ingest job's K6 source label.
func ingestSource(kind string, filename, sourceURL *string) string {
	switch kind {
	case IngestURL:
		if sourceURL != nil {
			if u, err := url.Parse(*sourceURL); err == nil && u.Host != "" {
				return "web:" + u.Host
			}
		}
		return "web"
	case IngestFile:
		if filename != nil && *filename != "" {
			return "upload:" + *filename
		}
		return "upload"
	default:
		return "text"
	}
}

// replayNodes is Replay's documents: the cached read's contexts modified in
// [from, to], oldest first (never a new OE call when a read is cached).
func (s *Service) replayNodes(ctx context.Context, from, to time.Time, limit int) ([]brainevents.ReplayNode, bool, error) {
	r, err := s.peek(ctx)
	if err != nil {
		return nil, false, err
	}
	if r == nil || r.corpus == nil {
		return []brainevents.ReplayNode{}, false, nil
	}
	st, err := s.mapStateFor(ctx, r)
	if err != nil {
		return nil, false, err
	}
	var pages []cpage
	for _, p := range r.corpus.pages {
		if !p.mod.IsZero() && !p.mod.Before(from) && !p.mod.After(to) {
			pages = append(pages, p)
		}
	}
	sort.Slice(pages, func(i, j int) bool {
		if !pages[i].mod.Equal(pages[j].mod) {
			return pages[i].mod.Before(pages[j].mod)
		}
		return pages[i].ID < pages[j].ID
	})
	cut := false
	if len(pages) > limit {
		pages, cut = pages[:limit], true
	}
	out := make([]brainevents.ReplayNode, 0, len(pages))
	for _, p := range pages {
		mod := p.mod
		var dept *string
		if pl := st.pl; pl != nil {
			dept = deptString(pl.dept[p.ID])
		}
		out = append(out, brainevents.ReplayNode{ID: pageNodeID(p.ID), Kind: graph.KindKnowledgePage, DepartmentID: dept, ModifiedAt: &mod})
	}
	return out, cut || !r.corpus.complete, nil
}
