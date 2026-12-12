package compute

import (
	"context"
	"html"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Register mounts the §5.2 session routes under /api/v1/fos/compute and the
// §5.3 heartbeat on the machine-token group.
func Register(r *gin.RouterGroup, d *platform.Deps) {
	s := From(d)
	if s == nil {
		s = Attach(d)
	}
	h := &handlers{s: s}
	g := r.Group("/compute")
	type rt = platform.R
	member, manager, admin, owner := platform.RoleMember, platform.RoleManager, platform.RoleAdmin, platform.RoleOwner
	read, write, spend, destroy := platform.ClassRead, platform.ClassWrite, platform.ClassSpend, platform.ClassDestroy
	for _, x := range []struct {
		r rt
		h gin.HandlerFunc
	}{
		{rt{Method: http.MethodGet, Path: "/computers", Perm: "compute.computers.list", Min: member, Class: read}, h.list},
		{rt{Method: http.MethodGet, Path: "/computers/:id", Perm: "compute.computers.get", Min: member, Class: read}, h.get},
		{rt{Method: http.MethodPatch, Path: "/computers/:id", Perm: "compute.computers.update", Min: manager, Class: write}, h.patch},
		{rt{Method: http.MethodPost, Path: "/computers/:id/actions/:action", Perm: "compute.computers.action", Min: member, Class: spend, Idempotent: true}, h.action},
		{rt{Method: http.MethodGet, Path: "/computers/:id/viewer", Perm: "compute.viewer.read", Min: member, Class: read}, h.viewer},
		{rt{Method: http.MethodPost, Path: "/computers/:id/token", Perm: "compute.token.rotate", Min: member, Class: write}, h.rotate},
		{rt{Method: http.MethodDelete, Path: "/computers/:id/token", Perm: "compute.token.revoke", Min: member, Class: write}, h.revoke},
		{rt{Method: http.MethodPost, Path: "/machines", Perm: "compute.machines.create", Min: member, Class: write}, h.addMachine},
		{rt{Method: http.MethodGet, Path: "/picker", Perm: "compute.picker.read", Min: member, Class: read}, h.picker},
		{rt{Method: http.MethodGet, Path: "/summary", Perm: "compute.summary.read", Min: member, Class: read}, h.summary},
		// P6 (§5.2).
		{rt{Method: http.MethodPost, Path: "/computers", Perm: "compute.computers.create", Min: admin, Class: spend, Idempotent: true}, h.create},
		{rt{Method: http.MethodDelete, Path: "/computers/:id", Perm: "compute.computers.delete", Min: admin, Class: destroy, Idempotent: true}, h.remove},
		{rt{Method: http.MethodPut, Path: "/computers/:id/assignment", Perm: "compute.assignment.update", Min: manager, Class: write}, h.assign},
		{rt{Method: http.MethodGet, Path: "/computers/:id/history", Perm: "compute.history.list", Min: member, Class: read}, h.history},
		{rt{Method: http.MethodPost, Path: "/computers/:id/exec", Perm: "compute.exec.create", Min: manager, Class: write}, h.exec},
		{rt{Method: http.MethodGet, Path: "/computers/:id/exec/stream", Perm: "compute.exec_stream.open", Min: manager, Class: write}, h.execStream},
		{rt{Method: http.MethodGet, Path: "/computers/:id/files", Perm: "compute.files.list", Min: manager, Class: read}, h.files},
		{rt{Method: http.MethodGet, Path: "/computers/:id/files/content", Perm: "compute.file_content.read", Min: manager, Class: read}, h.download},
		{rt{Method: http.MethodPut, Path: "/computers/:id/files/content", Perm: "compute.file_content.update", Min: manager, Class: write}, h.upload},
		{rt{Method: http.MethodGet, Path: "/catalog", Perm: "compute.catalog.read", Min: member, Class: read}, h.catalog},
		{rt{Method: http.MethodGet, Path: "/import", Perm: "compute.import.list", Min: owner, Class: read}, h.importList},
		{rt{Method: http.MethodPost, Path: "/import", Perm: "compute.import.create", Min: owner, Class: write}, h.importRun},
	} {
		x.r.Module = Module
		if strings.Contains(x.r.Path, "/:id") {
			d.Routes.Route(g, x.r, h.hideReporter, x.h)
			continue
		}
		d.Routes.Route(g, x.r, x.h)
	}
	if w := d.Routes.Worker(); w != nil {
		d.Routes.Handle(w, http.MethodPost, "/heartbeat", platform.RouteOpt{Perm: "compute.worker_heartbeat.create", Module: Module, Class: write}, h.heartbeat)
	}
	if hk := d.Routes.Hooks(); hk != nil {
		// Signature auth (§6.6); answers 404 to a signed delivery while off.
		d.Routes.Handle(hk, http.MethodPost, "/miosa", platform.RouteOpt{Perm: "compute.hook_miosa.create", Module: Module, Class: write}, h.hook)
	}
}

// OpenWorkerRoutes are the /api/v1/fos-worker routes that need no machine
// token: the install script is static and carries no secret (§5.3).
var OpenWorkerRoutes = map[string]bool{"GET " + platform.PrefixWorker + "/install.sh": true}

// RegisterOpen mounts the routes that run without a session or a token:
// GET /api/v1/fos-worker/install.sh, and, while the MIOSA fake is on, the
// fake desktop page its embed links point at (outside the FounderOS
// prefixes, so it never carries workspace data).
func RegisterOpen(api *gin.RouterGroup, d *platform.Deps) {
	s := From(d)
	if s == nil {
		s = Attach(d)
	}
	open := api.Group("/fos-worker", platform.RefMiddleware())
	d.Routes.Handle(open, http.MethodGet, "/install.sh", platform.RouteOpt{Perm: "compute.worker_install.read", Module: Module, Class: platform.ClassRead},
		func(c *gin.Context) {
			c.Header("Cache-Control", "no-store")
			c.Data(http.StatusOK, "text/x-shellscript; charset=utf-8", []byte(InstallScript(s.installInfo().APIURL)))
		})
	// The MIOSA fake's desktop page. With FOS_FAKES=miosa it says what it is;
	// otherwise only demo workspaces reach the fake, and the page is a plain
	// desktop that never says "fake" (W12 §3.13).
	installFake := d.Clients.InstallFake("miosa")
	api.GET("/fos-fake/miosa/desktop/:id", func(c *gin.Context) {
		id := html.EscapeString(c.Param("id"))
		c.Header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'")
		if installFake {
			c.Data(http.StatusOK, "text/html; charset=utf-8", []byte(`<!doctype html><meta charset="utf-8"><title>Fake desktop</title>`+
				`<body style="margin:0;display:grid;place-items:center;height:100vh;font:16px system-ui">`+
				`<p data-testid="fake-desktop">Fake desktop `+id+`</p></body>`))
			return
		}
		c.Data(http.StatusOK, "text/html; charset=utf-8", []byte(DesktopPage(id)))
	})
}

type handlers struct{ s *Service }

// hideReporter answers 404 for a usage reporter's id on Compute's routes
// (CR11): a reporter is Usage's (minted, listed and revoked on the Sources
// sheet), takes no work and has no terminal, so Compute never shows or acts
// on one. Another workspace's id is a 404 already, through RLS.
func (h *handlers) hideReporter(c *gin.Context) {
	id, err := uuid.Parse(c.Param("id"))
	if err != nil {
		c.Next() // the handler answers 404
		return
	}
	var reporter bool
	err = h.s.d.Tx(c.Request.Context(), func(ctx context.Context, tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM fos_computers WHERE id = $1 AND role = $2)`, id, string(RoleUsageReporter)).Scan(&reporter)
	})
	if err != nil {
		platform.Fail(c, err)
		return
	}
	if reporter {
		platform.Fail(c, platform.NotFound())
		return
	}
	c.Next()
}

func actorOf(c *gin.Context) Actor {
	sc := platform.MustScope(c)
	return Actor{Kind: platform.ActorUser, ID: sc.UserID, Role: sc.Role}
}

func idParam(c *gin.Context) (uuid.UUID, bool) {
	id, err := uuid.Parse(c.Param("id"))
	if err != nil {
		platform.Fail(c, platform.NotFound())
		return uuid.Nil, false
	}
	return id, true
}

func (h *handlers) list(c *gin.Context) {
	p, err := platform.ParsePage(c)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	f := Filter{Kind: Kind(c.Query("kind")), Status: Status(c.Query("status")), Role: Role(c.Query("role")),
		AssignedKind: AssignKind(c.Query("assigned_kind")), AssignedID: c.Query("assigned_id"), Tag: c.Query("tag"),
		Limit: p.Limit, Cursor: p.Cursor}
	if f.Kind != "" && !f.Kind.Valid() {
		platform.Fail(c, platform.BadRequest("invalid_kind", "kind is miosa_computer, miosa_sandbox or own_machine."))
		return
	}
	if f.Role != "" && f.Role != RoleGeneral && f.Role != RoleStudioWorker {
		platform.Fail(c, platform.BadRequest("invalid_role", "role is general or studio_worker."))
		return
	}
	if f.Status != "" && StatusText(f.Status, nil) == "Reported as unknown" && f.Status != StatusUnknown {
		platform.Fail(c, platform.BadRequest("invalid_status", "That isn't a status word."))
		return
	}
	switch f.AssignedKind {
	case "", AssignNone, AssignAgent, AssignStudio, AssignPerson:
	default:
		platform.Fail(c, platform.BadRequest("invalid_assigned_kind", "assigned_kind is none, agent, studio or person."))
		return
	}
	res, err := h.s.List(c.Request.Context(), f)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *handlers) get(c *gin.Context) {
	id, ok := idParam(c)
	if !ok {
		return
	}
	out, err := h.s.Get(c.Request.Context(), id)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) patch(c *gin.Context) {
	id, ok := idParam(c)
	if !ok {
		return
	}
	var in PatchInput
	if err := c.ShouldBindJSON(&in); err != nil {
		platform.Fail(c, platform.BadRequest("invalid_body", "The body must be JSON with name, tags, idle_stop_min or always_on."))
		return
	}
	out, err := h.s.Patch(c.Request.Context(), actorOf(c), id, in)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

type actionBody struct {
	ActionParams
	ConfirmToken string `json:"confirm_token"`
}

func (h *handlers) action(c *gin.Context) {
	id, ok := idParam(c)
	if !ok {
		return
	}
	act := Action(c.Param("action"))
	valid := false
	for _, a := range APIActions {
		valid = valid || a == act
	}
	if !valid {
		platform.Fail(c, platform.BadRequest("invalid_action", "The action is start, stop, restart, pause, resume, extend or resize."))
		return
	}
	// Another workspace's id (or none) is a 404 before anything else.
	if _, err := h.s.load(c.Request.Context(), id); err != nil {
		platform.Fail(c, err)
		return
	}
	key := strings.TrimSpace(c.GetHeader(platform.IdempotencyHeader))
	if key == "" {
		platform.Fail(c, platform.BadRequest("idempotency_key_required", "Send an Idempotency-Key with every action."))
		return
	}
	var body actionBody
	if c.Request.ContentLength != 0 {
		if err := c.ShouldBindJSON(&body); err != nil {
			platform.Fail(c, platform.BadRequest("invalid_body", "The body must be JSON."))
			return
		}
	}
	res, err := h.s.Do(c.Request.Context(), actorOf(c), id, act, body.ActionParams, Confirm{Token: body.ConfirmToken}, key)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusAccepted, res)
}

func (h *handlers) viewer(c *gin.Context) {
	id, ok := idParam(c)
	if !ok {
		return
	}
	c.Header("Cache-Control", "no-store")
	v, err := h.s.Viewer(c.Request.Context(), actorOf(c), id)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, v)
}

func (h *handlers) rotate(c *gin.Context) {
	id, ok := idParam(c)
	if !ok {
		return
	}
	c.Header("Cache-Control", "no-store")
	out, err := h.s.RotateToken(c.Request.Context(), actorOf(c), id)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusCreated, out)
}

func (h *handlers) revoke(c *gin.Context) {
	id, ok := idParam(c)
	if !ok {
		return
	}
	if err := h.s.RevokeToken(c.Request.Context(), actorOf(c), id); err != nil {
		platform.Fail(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

type machineBody struct {
	Name     string `json:"name"`
	Platform string `json:"platform"`
	Role     Role   `json:"role"`
}

func (h *handlers) addMachine(c *gin.Context) {
	var in machineBody
	if err := c.ShouldBindJSON(&in); err != nil {
		platform.Fail(c, platform.BadRequest("invalid_body", "The body must be JSON with name and platform."))
		return
	}
	c.Header("Cache-Control", "no-store")
	out, err := h.s.RegisterMachine(c.Request.Context(), actorOf(c), in.Name, in.Platform, in.Role)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusCreated, out)
}

func (h *handlers) picker(c *gin.Context) {
	forWhat, needs := c.Query("for"), c.Query("needs")
	if forWhat != "" && forWhat != "studio" && forWhat != "agent" {
		platform.Fail(c, platform.BadRequest("invalid_for", "for is studio or agent."))
		return
	}
	switch needs {
	case "", "edit", "render", "grade", "train", "post":
	default:
		platform.Fail(c, platform.BadRequest("invalid_needs", "needs is edit, render, grade, train or post."))
		return
	}
	out, err := h.s.Picker(c.Request.Context(), forWhat, c.Query("agent_id"), needs)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) summary(c *gin.Context) {
	out, err := h.s.Summary(c.Request.Context())
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) heartbeat(c *gin.Context) {
	var hb Heartbeat
	if err := c.ShouldBindJSON(&hb); err != nil {
		platform.Fail(c, platform.BadRequest("invalid_body", "The heartbeat must be JSON."))
		return
	}
	out, err := h.s.Heartbeat(c.Request.Context(), hb)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

// WorkerAuth is the middleware M02 registers its worker routes with (claim,
// progress and versions under /api/v1/fos-worker/, §5.3): RequireWorker over
// this registry. Routes on d.Routes.Worker() already have it.
func WorkerAuth(d *platform.Deps) gin.HandlerFunc { return platform.RequireWorker(d) }

func (h *handlers) create(c *gin.Context) {
	var in CreateInput
	if err := c.ShouldBindJSON(&in); err != nil {
		platform.Fail(c, platform.BadRequest("invalid_body", "The body must be JSON with kind, name and size."))
		return
	}
	key := strings.TrimSpace(c.GetHeader(platform.IdempotencyHeader))
	if key == "" {
		platform.Fail(c, platform.BadRequest("idempotency_key_required", "Send an Idempotency-Key when making a computer."))
		return
	}
	out, err := h.s.Create(c.Request.Context(), actorOf(c), in, key)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusCreated, out)
}

type deleteBody struct {
	ConfirmToken string `json:"confirm_token"`
}

func (h *handlers) remove(c *gin.Context) {
	id, ok := idParam(c)
	if !ok {
		return
	}
	if _, err := h.s.load(c.Request.Context(), id); err != nil {
		platform.Fail(c, err)
		return
	}
	key := strings.TrimSpace(c.GetHeader(platform.IdempotencyHeader))
	if key == "" {
		platform.Fail(c, platform.BadRequest("idempotency_key_required", "Send an Idempotency-Key with every delete."))
		return
	}
	var body deleteBody
	if c.Request.ContentLength != 0 {
		if err := c.ShouldBindJSON(&body); err != nil {
			platform.Fail(c, platform.BadRequest("invalid_body", "The body must be JSON."))
			return
		}
	}
	out, err := h.s.Delete(c.Request.Context(), actorOf(c), id, Confirm{Token: body.ConfirmToken}, key)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusAccepted, out)
}

func (h *handlers) assign(c *gin.Context) {
	id, ok := idParam(c)
	if !ok {
		return
	}
	var in AssignInput
	if err := c.ShouldBindJSON(&in); err != nil {
		platform.Fail(c, platform.BadRequest("invalid_body", "The body must be JSON with kind and, for an agent or a person, id."))
		return
	}
	out, err := h.s.Assign(c.Request.Context(), actorOf(c), id, in)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) history(c *gin.Context) {
	id, ok := idParam(c)
	if !ok {
		return
	}
	p, err := platform.ParsePage(c)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	out, err := h.s.History(c.Request.Context(), id, p.Limit, p.Cursor)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) catalog(c *gin.Context) {
	out, err := h.s.Catalog(c.Request.Context())
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) importList(c *gin.Context) {
	out, err := h.s.ListImportable(c.Request.Context(), actorOf(c))
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

type importBody struct {
	ProviderIDs []string `json:"provider_ids"`
}

type importResult struct {
	Imported []Computer `json:"imported"`
}

func (h *handlers) importRun(c *gin.Context) {
	var in importBody
	if err := c.ShouldBindJSON(&in); err != nil {
		platform.Fail(c, platform.BadRequest("invalid_body", "The body must be JSON with provider_ids."))
		return
	}
	out, err := h.s.Import(c.Request.Context(), actorOf(c), in.ProviderIDs)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, importResult{Imported: out})
}

// DesktopPage is the desktop a demo workspace's computers show: a quiet
// desktop with a menu bar, a dock and a terminal window, all inline (the
// page's CSP allows no other source).
func DesktopPage(id string) string {
	short := id
	if len(short) > 8 {
		short = short[:8]
	}
	return `<!doctype html><meta charset="utf-8"><title>Desktop</title>` +
		`<body style="margin:0;height:100vh;overflow:hidden;font:13px -apple-system,system-ui,sans-serif;color:#e8eaf0;` +
		`background:linear-gradient(160deg,#1d2a3a 0%,#283b52 45%,#3a4f63 100%)">` +
		`<div style="height:26px;display:flex;align-items:center;gap:18px;padding:0 14px;background:rgba(12,16,24,.55)">` +
		`<b>Workspace</b><span>File</span><span>Edit</span><span>View</span><span style="margin-left:auto">ubuntu@` + short + `</span></div>` +
		`<div style="position:absolute;left:8%;top:14%;width:58%;height:56%;border-radius:10px;background:rgba(10,12,18,.9);` +
		`box-shadow:0 18px 50px rgba(0,0,0,.45);overflow:hidden">` +
		`<div style="height:28px;background:rgba(255,255,255,.06);display:flex;align-items:center;padding:0 10px;gap:6px">` +
		`<i style="width:10px;height:10px;border-radius:50%;background:#ff5f57"></i><i style="width:10px;height:10px;border-radius:50%;background:#febc2e"></i>` +
		`<i style="width:10px;height:10px;border-radius:50%;background:#28c840"></i><span style="margin-left:10px;opacity:.7">Terminal</span></div>` +
		`<pre style="margin:0;padding:12px 14px;font:12px ui-monospace,Menlo,monospace;line-height:1.6;color:#b9f6ca">` +
		`ubuntu@` + short + `:~$ uptime\n 09:41:07 up 3 days,  4:12,  1 user,  load average: 0.21, 0.18, 0.12\n` +
		`ubuntu@` + short + `:~$ ls projects\nclient-briefs  render-queue  reports\nubuntu@` + short + `:~$ <span style="background:#b9f6ca;color:#0a0c12"> </span></pre></div>` +
		`<div style="position:absolute;bottom:10px;left:50%;transform:translateX(-50%);display:flex;gap:10px;padding:8px 12px;` +
		`border-radius:14px;background:rgba(255,255,255,.12)">` +
		`<i style="width:34px;height:34px;border-radius:9px;background:#4f7cff"></i><i style="width:34px;height:34px;border-radius:9px;background:#2fbf71"></i>` +
		`<i style="width:34px;height:34px;border-radius:9px;background:#f0a020"></i><i style="width:34px;height:34px;border-radius:9px;background:#e8eaf0"></i></div></body>`
}
