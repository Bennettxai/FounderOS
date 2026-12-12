package canvas

import (
	"context"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Attach wires the canvas service on d (founderos.Build).
func Attach(d *platform.Deps) *Service {
	s := From(d)
	_ = d.Jobs.Declare(PurgeJob, platform.DemoFake)
	return s
}

// Register mounts C's REST routes (C §7, docs/founderos/openapi/canvas.yaml)
// under /api/v1/fos/canvas. Every route is a member route: the firewall
// allows /api/v1/fos/ by prefix and the tenancy suite covers each one. M adds
// the socket and comments routes to the same group in P4.
func Register(r *gin.RouterGroup, d *platform.Deps) {
	s := From(d)
	h := &handlers{s: s}
	g := r.Group("/canvas")
	m := platform.RoleMember
	read, write := platform.ClassRead, platform.ClassWrite
	route := func(method, path, perm string, class platform.ActionClass, fn gin.HandlerFunc) {
		d.Routes.Route(g, platform.R{Method: method, Path: path, Perm: perm, Module: Module, Min: m, Class: class}, fn)
	}
	route(http.MethodGet, "/config", "canvas.config.read", read, h.config)
	route(http.MethodGet, "/kinds", "canvas.kinds.read", read, h.kinds)
	route(http.MethodGet, "/widgets", "canvas.widgets.list", read, h.widgets)
	route(http.MethodGet, "/tables/sources", "canvas.table_sources.list", read, h.tableSources)
	route(http.MethodGet, "/embed-check", "canvas.embed_check.read", read, h.embedCheck)

	route(http.MethodGet, "/spaces", "canvas.spaces.list", read, h.listSpaces)
	route(http.MethodPost, "/spaces", "canvas.spaces.create", write, h.createSpace)
	route(http.MethodGet, "/spaces/default", "canvas.default_space.read", read, h.defaultSpace)

	route(http.MethodPost, "/notes", "canvas.notes.create", write, h.createNote)
	route(http.MethodGet, "/notes/:id", "canvas.notes.read", read, h.getNote)
	route(http.MethodPut, "/notes/:id/blocks/:block_id", "canvas.note_blocks.update", write, h.putBlock)
	route(http.MethodDelete, "/notes/:id/blocks/:block_id", "canvas.note_blocks.delete", write, h.deleteBlock)

	route(http.MethodPost, "/boards", "canvas.boards.create", write, h.createBoard)
	route(http.MethodGet, "/boards/:id/items", "canvas.board_items.list", read, h.getBoard)
	route(http.MethodPost, "/boards/:id/items", "canvas.board_items.create", write, func(c *gin.Context) { h.writeItem(c, false) })
	route(http.MethodPut, "/boards/:id/items/:item_id", "canvas.board_items.update", write, func(c *gin.Context) { h.writeItem(c, true) })
	route(http.MethodDelete, "/boards/:id/items/:item_id", "canvas.board_items.delete", write, h.deleteItem)

	route(http.MethodPatch, "/:space_id", "canvas.space.update", write, h.patchSpace)
	route(http.MethodDelete, "/:space_id", "canvas.space.delete", write, h.deleteSpace)
	route(http.MethodGet, "/:space_id/state", "canvas.state.read", read, h.state)
	route(http.MethodPost, "/:space_id/ops", "canvas.ops.create", write, h.postOps)
	route(http.MethodGet, "/:space_id/ops", "canvas.ops.list", read, h.getOps)
	route(http.MethodGet, "/:space_id/trash", "canvas.trash.list", read, h.trash)
	route(http.MethodGet, "/:space_id/layouts", "canvas.layouts.list", read, h.listLayouts)
	route(http.MethodPost, "/:space_id/layouts", "canvas.layouts.create", write, h.createLayout)
	route(http.MethodPatch, "/:space_id/layouts/:id", "canvas.layouts.update", write, h.patchLayout)
	route(http.MethodDelete, "/:space_id/layouts/:id", "canvas.layouts.delete", write, h.deleteLayout)
	route(http.MethodPost, "/:space_id/layouts/:id/apply", "canvas.layouts.apply", write, h.applyLayout)
	route(http.MethodGet, "/:space_id/viewport", "canvas.viewport.read", read, h.getViewport)
	route(http.MethodPut, "/:space_id/viewport", "canvas.viewport.update", write, h.putViewport)
}

// PurgeJob is the nightly Trash purge (C-23): windows deleted more than 30
// days ago are removed for good.
const PurgeJob = "canvas.trash_purge"

// Start runs the purge once a day at 03:20 UTC.
func (s *Service) Start(ctx context.Context) {
	if s.d.DB == nil {
		return
	}
	go func() {
		t := time.NewTimer(untilPurge(s.Now()))
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				s.PurgeAll(ctx)
				t.Reset(untilPurge(s.Now()))
			}
		}
	}()
}

func untilPurge(now time.Time) time.Duration {
	now = now.UTC()
	next := time.Date(now.Year(), now.Month(), now.Day(), 3, 20, 0, 0, time.UTC)
	if !next.After(now) {
		next = next.AddDate(0, 0, 1)
	}
	return next.Sub(now)
}

// PurgeAll purges every workspace's Trash.
func (s *Service) PurgeAll(ctx context.Context) {
	ids, err := platform.WorkspaceIDs(ctx, s.d.DB)
	if err != nil {
		s.d.Log.Warn("canvas purge: list workspaces", "err", err)
		return
	}
	for _, ws := range ids {
		if _, err := s.PurgeOnce(platform.JobScope(ctx, ws, PurgeJob)); err != nil {
			s.d.Log.Warn("canvas purge", "workspace", ws, "err", err)
		}
	}
}

// PurgeOnce purges the scope's workspace and returns how many windows went.
func (s *Service) PurgeOnce(ctx context.Context) (int64, error) {
	var n int64
	err := platform.WithWorkspaceTx(ctx, s.d.DB, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		n, err = purgeTrash(ctx, tx, s.Now())
		return err
	})
	return n, err
}
