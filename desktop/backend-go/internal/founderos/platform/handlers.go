package platform

import (
	"errors"
	"io"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

// Register mounts the platform's own routes on the session group.
func Register(r *gin.RouterGroup, d *Deps) {
	h := &handlers{d: d}
	d.Routes.Handle(r, http.MethodGet, "/events", RouteOpt{Perm: "platform.events.stream", Role: RoleMember}, streamEvents(d))
	d.Routes.Handle(r, http.MethodGet, "/system", RouteOpt{Perm: "platform.system.read", Module: "platform", Role: RoleMember}, h.system)
	d.Routes.Handle(r, http.MethodGet, "/approvals", RouteOpt{Perm: "platform.approvals.list", Role: RoleMember}, h.listApprovals)
	d.Routes.Handle(r, http.MethodGet, "/approvals/:id", RouteOpt{Perm: "platform.approvals.get", Role: RoleMember}, h.getApproval)
	d.Routes.Handle(r, http.MethodPost, "/approvals/:id/approve", RouteOpt{Perm: "platform.approvals.approve", Role: RoleMember, Class: ClassWrite, Idempotent: true}, h.decide(decideApprove))
	d.Routes.Handle(r, http.MethodPost, "/approvals/:id/reject", RouteOpt{Perm: "platform.approvals.reject", Role: RoleMember, Class: ClassWrite, Idempotent: true}, h.decide(decideReject))
	d.Routes.Handle(r, http.MethodPost, "/approvals/:id/cancel", RouteOpt{Perm: "platform.approvals.cancel", Role: RoleMember, Class: ClassWrite, Idempotent: true}, h.decide(decideCancel))
}

// RegisterWorker mounts the platform's machine routes: GET /session tells a
// machine which workspace and role its token belongs to.
func RegisterWorker(r *gin.RouterGroup, d *Deps) {
	d.Routes.Handle(r, http.MethodGet, "/session", RouteOpt{Perm: "platform.worker_session.read"}, func(c *gin.Context) {
		s := MustScope(c)
		c.JSON(http.StatusOK, gin.H{"workspace_id": s.WorkspaceID, "machine_id": s.MachineID, "role": s.MachineRole})
	})
}

type handlers struct{ d *Deps }

func (h *handlers) listApprovals(c *gin.Context) {
	p, err := ParsePage(c)
	if err != nil {
		Fail(c, err)
		return
	}
	f := ApprovalFilter{
		Status: c.DefaultQuery("status", string(ApprovalPending)), Kind: c.Query("kind"),
		SubjectKind: c.Query("subject_kind"), SubjectID: c.Query("subject_id"),
	}
	switch f.Status {
	case "pending", "approved", "rejected", "expired", "cancelled", "all":
	default:
		Fail(c, BadRequest("invalid_status", "status must be pending, approved, rejected, expired, cancelled or all."))
		return
	}
	if v := c.Query("thread_id"); v != "" {
		id, err := uuid.Parse(v)
		if err != nil {
			Fail(c, BadRequest("invalid_thread_id", "thread_id must be a uuid."))
			return
		}
		f.ThreadID = &id
	}
	items, next, err := h.d.Approvals.List(c.Request.Context(), f, p)
	if err != nil {
		Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, NewList(items, next))
}

func (h *handlers) getApproval(c *gin.Context) {
	id, err := uuid.Parse(c.Param("id"))
	if err != nil {
		Fail(c, NotFound())
		return
	}
	a, err := h.d.Approvals.Get(c.Request.Context(), id)
	if err != nil {
		Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, a)
}

type decideBody struct {
	Reason string `json:"reason"`
}

func (h *handlers) decide(d decision) gin.HandlerFunc {
	return func(c *gin.Context) {
		id, err := uuid.Parse(c.Param("id"))
		if err != nil {
			Fail(c, NotFound())
			return
		}
		var body decideBody
		if err := c.ShouldBindJSON(&body); err != nil && !errors.Is(err, io.EOF) {
			Fail(c, BadRequest("invalid_body", "The body must be JSON like {\"reason\": \"...\"}."))
			return
		}
		ctx := c.Request.Context()
		var a Approval
		switch d {
		case decideApprove:
			a, err = h.d.Approvals.Approve(ctx, id, body.Reason)
		case decideReject:
			a, err = h.d.Approvals.Reject(ctx, id, body.Reason)
		default:
			a, err = h.d.Approvals.Cancel(ctx, id, body.Reason)
		}
		if err != nil {
			e := AsError(err)
			if e.Status == http.StatusConflict && a.ID != uuid.Nil {
				e = e.WithDetail(gin.H{"approval": a})
			}
			Fail(c, e)
			return
		}
		c.JSON(http.StatusOK, a)
	}
}
