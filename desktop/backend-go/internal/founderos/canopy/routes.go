//go:build !fos_hosted

package canopy

import (
	"context"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/desktophost"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Register mounts GET /fos/canopy/status and POST, DELETE
// /fos/canopy/instance on the session group (W13 §6).
func Register(r *gin.RouterGroup, d *platform.Deps) {
	s := From(d)
	if s == nil {
		s = Attach(d)
	}
	g := r.Group("/canopy")
	d.Routes.Route(g, platform.R{Method: http.MethodGet, Path: "/status", Perm: "canopy.status.read", Module: Module,
		Min: platform.RoleMember, Class: platform.ClassRead}, s.status)
	d.Routes.Route(g, platform.R{Method: http.MethodPost, Path: "/instance", Perm: "canopy.instance.create", Module: Module,
		Min: platform.RoleOwner, Class: platform.ClassWrite, Idempotent: true}, s.attach)
	d.Routes.Route(g, platform.R{Method: http.MethodDelete, Path: "/instance", Perm: "canopy.instance.delete", Module: Module,
		Min: platform.RoleOwner, Class: platform.ClassDestroy}, s.detach)
}

// operatorWhy is "" in local operator mode, else the launcher's sentence.
func operatorWhy(c *gin.Context) string {
	if desktophost.OperatorFor(c).Operator {
		return ""
	}
	return notHere
}

// isDemo reads W01's immutable demo flag (fos_workspace_flags, CR6), false
// until that table exists.
func (s *Service) isDemo(ctx context.Context, ws uuid.UUID) bool {
	demo := false
	_ = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var exists bool
		if err := tx.QueryRow(ctx, `SELECT to_regclass('public.fos_workspace_flags') IS NOT NULL`).Scan(&exists); err != nil || !exists {
			return err
		}
		return tx.QueryRow(ctx, `SELECT coalesce(bool_or(is_demo), false) FROM fos_workspace_flags WHERE workspace_id = $1`, ws).Scan(&demo)
	})
	return demo
}

func (s *Service) status(c *gin.Context) {
	sc := platform.MustScope(c)
	c.Header("Cache-Control", "no-store")
	st, err := s.StatusFor(c.Request.Context(), operatorWhy(c), sc.Demo || s.isDemo(c.Request.Context(), sc.WorkspaceID))
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, st)
}

func (s *Service) attach(c *gin.Context) {
	if s.cfg.Hosted() {
		platform.Fail(c, platform.NotFound())
		return
	}
	if operatorWhy(c) != "" {
		platform.Fail(c, errNotOperator)
		return
	}
	sc := platform.MustScope(c)
	if sc.Demo || s.isDemo(c.Request.Context(), sc.WorkspaceID) {
		platform.Fail(c, platform.Forbidden("demo_workspace", "Canopy isn't part of the demo workspace."))
		return
	}
	in, err := s.Attach(c.Request.Context(), sc.UserID)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusCreated, in)
}

func (s *Service) detach(c *gin.Context) {
	if s.cfg.Hosted() {
		platform.Fail(c, platform.NotFound())
		return
	}
	if operatorWhy(c) != "" {
		platform.Fail(c, errNotOperator)
		return
	}
	if err := s.Detach(c.Request.Context()); err != nil {
		platform.Fail(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}
