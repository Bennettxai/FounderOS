package usage

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Register mounts the `ledger` routes (§5.3 budgets) under /api/v1/fos/usage.
func Register(r *gin.RouterGroup, d *platform.Deps) {
	s := From(d)
	if s == nil {
		s = Attach(d)
	}
	h := &handlers{s: s}
	g := r.Group("/usage")
	type rt = platform.R
	for _, x := range []struct {
		r rt
		h gin.HandlerFunc
	}{
		{rt{Method: http.MethodGet, Path: "/budgets", Perm: "usage.budgets.list", Min: platform.RoleMember, Class: platform.ClassRead}, h.list},
		{rt{Method: http.MethodPost, Path: "/budgets", Perm: "usage.budgets.create", Min: platform.RoleAdmin, Class: platform.ClassWrite, Idempotent: true}, h.create},
		{rt{Method: http.MethodPatch, Path: "/budgets/:id", Perm: "usage.budgets.update", Min: platform.RoleAdmin, Class: platform.ClassWrite}, h.update},
		{rt{Method: http.MethodDelete, Path: "/budgets/:id", Perm: "usage.budgets.delete", Min: platform.RoleAdmin, Class: platform.ClassWrite}, h.remove},
		// P6 (§5.2 to §5.6).
		{rt{Method: http.MethodGet, Path: "/summary", Perm: "usage.summary.read", Min: platform.RoleMember, Class: platform.ClassRead}, h.summary},
		{rt{Method: http.MethodGet, Path: "/breakdown", Perm: "usage.breakdown.read", Min: platform.RoleMember, Class: platform.ClassRead}, h.breakdown},
		{rt{Method: http.MethodGet, Path: "/series", Perm: "usage.series.read", Min: platform.RoleMember, Class: platform.ClassRead}, h.series},
		{rt{Method: http.MethodGet, Path: "/events", Perm: "usage.events.list", Min: platform.RoleMember, Class: platform.ClassRead}, h.events},
		{rt{Method: http.MethodGet, Path: "/llm", Perm: "usage.llm.read", Min: platform.RoleMember, Class: platform.ClassRead}, h.llm},
		{rt{Method: http.MethodGet, Path: "/export", Perm: "usage.export.read", Min: platform.RoleAdmin, Class: platform.ClassRead, FreshAuth: true}, h.export},
		{rt{Method: http.MethodGet, Path: "/credits", Perm: "usage.credits.read", Min: platform.RoleManager, Class: platform.ClassRead}, h.credits},
		{rt{Method: http.MethodPost, Path: "/credits/refresh", Perm: "usage.credits.refresh", Min: platform.RoleManager, Class: platform.ClassWrite}, h.refresh},
		{rt{Method: http.MethodGet, Path: "/owner", Perm: "usage.owner.read", Min: platform.RoleManager, Class: platform.ClassRead}, h.owner},
		{rt{Method: http.MethodGet, Path: "/billing", Perm: "usage.billing.read", Min: platform.RoleAdmin, Class: platform.ClassRead}, h.billing},
		{rt{Method: http.MethodGet, Path: "/billing/invoices", Perm: "usage.invoices.list", Min: platform.RoleAdmin, Class: platform.ClassRead}, h.invoices},
		{rt{Method: http.MethodPost, Path: "/billing/portal", Perm: "usage.billing.portal", Min: platform.RoleOwner, Class: platform.ClassWrite}, h.portal},
		{rt{Method: http.MethodPost, Path: "/billing/checkout", Perm: "usage.billing.checkout", Min: platform.RoleOwner, Class: platform.ClassWrite, Idempotent: true}, h.checkout},
	} {
		x.r.Module = Module
		d.Routes.Route(g, x.r, x.h)
	}
	if hk := d.Routes.Hooks(); hk != nil {
		d.Routes.Handle(hk, http.MethodPost, "/stripe", platform.RouteOpt{Perm: "usage.hook_stripe.create", Module: Module, Class: platform.ClassWrite}, h.stripeHook)
	}
}

type handlers struct{ s *Service }

func (h *handlers) list(c *gin.Context) {
	items, err := h.s.ListBudgets(c.Request.Context())
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"items": items})
}

func (h *handlers) create(c *gin.Context) {
	var in BudgetInput
	if err := c.ShouldBindJSON(&in); err != nil {
		platform.Fail(c, platform.BadRequest("invalid_body", "The body must be JSON with scope_kind, scope_id and cap_cents."))
		return
	}
	out, err := h.s.CreateBudget(c.Request.Context(), in)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusCreated, out)
}

func budgetID(c *gin.Context) (uuid.UUID, bool) {
	id, err := uuid.Parse(c.Param("id"))
	if err != nil {
		platform.Fail(c, platform.NotFound())
		return uuid.Nil, false
	}
	return id, true
}

func (h *handlers) update(c *gin.Context) {
	id, ok := budgetID(c)
	if !ok {
		return
	}
	var in BudgetPatch
	if err := c.ShouldBindJSON(&in); err != nil {
		platform.Fail(c, platform.BadRequest("invalid_body", "The body must be JSON with cap_cents, alert_pct or hard_stop."))
		return
	}
	out, err := h.s.UpdateBudget(c.Request.Context(), id, in)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) remove(c *gin.Context) {
	id, ok := budgetID(c)
	if !ok {
		return
	}
	if err := h.s.DeleteBudget(c.Request.Context(), id); err != nil {
		platform.Fail(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}
