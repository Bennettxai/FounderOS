package settings

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/middleware"
)

// Handlers parse, call the service and write (SPEC §6.1).
type handlers struct{ s *Service }

const maxBody = 1 << 20

// readJSON decodes an optional JSON body into v. An empty body is fine.
func readJSON(c *gin.Context, v any) ([]byte, error) {
	raw, err := io.ReadAll(io.LimitReader(c.Request.Body, maxBody))
	if err != nil {
		return nil, platform.BadRequest("unreadable_body", "The request body couldn't be read.")
	}
	if len(raw) == 0 {
		return raw, nil
	}
	if err := json.Unmarshal(raw, v); err != nil {
		return nil, platform.BadRequest("invalid_body", "The body must be JSON.")
	}
	return raw, nil
}

type confirmBody struct {
	Confirm bool `json:"confirm"`
}

func ok(c *gin.Context, v any) { c.JSON(http.StatusOK, v) }

func fail(c *gin.Context, err error) { platform.Fail(c, err) }

func list[T any](items []T) platform.List[T] { return platform.NewList(items, nil) }

// ---- profile ----

func (h *handlers) getProfile(c *gin.Context) {
	p, err := h.s.GetProfile(c.Request.Context())
	if err != nil {
		fail(c, err)
		return
	}
	ok(c, p)
}

func (h *handlers) putProfile(c *gin.Context) {
	raw, err := io.ReadAll(io.LimitReader(c.Request.Body, maxBody))
	if err != nil {
		fail(c, platform.BadRequest("unreadable_body", "The request body couldn't be read."))
		return
	}
	in, err := ParseProfileInput(raw)
	if err != nil {
		fail(c, platform.BadRequest("invalid_body", "The body must be a JSON object of profile fields."))
		return
	}
	p, err := h.s.PutProfile(c.Request.Context(), in)
	if err != nil {
		fail(c, err)
		return
	}
	ok(c, p)
}

func (h *handlers) uploadLogo(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, MaxLogoBytes+64<<10)
	fh, err := c.FormFile("file")
	if err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			fail(c, platform.Errf(http.StatusRequestEntityTooLarge, "file_too_large", "The logo can be at most 2 MB."))
			return
		}
		fail(c, platform.BadRequest("missing_file", "Send the image as multipart field \"file\"."))
		return
	}
	if fh.Size > MaxLogoBytes {
		fail(c, platform.Errf(http.StatusRequestEntityTooLarge, "file_too_large", "The logo can be at most 2 MB."))
		return
	}
	f, err := fh.Open()
	if err != nil {
		fail(c, platform.BadRequest("unreadable_file", "The file couldn't be read."))
		return
	}
	defer f.Close()
	u, err := h.s.UploadLogo(c.Request.Context(), f)
	if err != nil {
		fail(c, err)
		return
	}
	ok(c, gin.H{"logo_url": u})
}

// ---- members ----

func (h *handlers) listMembers(c *gin.Context) {
	if _, err := platform.ParsePage(c); err != nil {
		fail(c, err)
		return
	}
	ms, err := h.s.ListMembers(c.Request.Context())
	if err != nil {
		fail(c, err)
		return
	}
	ok(c, list(ms))
}

func (h *handlers) changeRole(c *gin.Context) {
	var body struct {
		Role string `json:"role"`
	}
	if _, err := readJSON(c, &body); err != nil {
		fail(c, err)
		return
	}
	m, err := h.s.ChangeRole(c.Request.Context(), c.Param("userId"), body.Role)
	if err != nil {
		fail(c, err)
		return
	}
	ok(c, m)
}

func (h *handlers) removeMember(c *gin.Context) {
	var body confirmBody
	if _, err := readJSON(c, &body); err != nil {
		fail(c, err)
		return
	}
	if err := h.s.RemoveMember(c.Request.Context(), c.Param("userId"), body.Confirm); err != nil {
		fail(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

func (h *handlers) memberActivity(c *gin.Context) {
	p, err := platform.ParsePage(c)
	if err != nil {
		fail(c, err)
		return
	}
	rows, next, err := h.s.MemberActivity(c.Request.Context(), c.Param("userId"), p)
	if err != nil {
		fail(c, err)
		return
	}
	ok(c, platform.NewList(rows, next))
}

func (h *handlers) matrix(c *gin.Context) { ok(c, h.s.d.Matrix()) }

// ---- invites ----

func (h *handlers) createInvite(c *gin.Context) {
	var in InviteInput
	if _, err := readJSON(c, &in); err != nil {
		fail(c, err)
		return
	}
	inv, err := h.s.CreateInvite(c.Request.Context(), in)
	if err != nil {
		fail(c, err)
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusCreated, inv)
}

func (h *handlers) listInvites(c *gin.Context) {
	items, err := h.s.ListInvites(c.Request.Context())
	if err != nil {
		fail(c, err)
		return
	}
	ok(c, list(items))
}

func (h *handlers) revokeInvite(c *gin.Context) {
	id, err := uuid.Parse(c.Param("id"))
	if err != nil {
		fail(c, platform.NotFound())
		return
	}
	if err := h.s.RevokeInvite(c.Request.Context(), id); err != nil {
		fail(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

type tokenBody struct {
	Token string `json:"token"`
}

func (h *handlers) peekInvite(c *gin.Context) {
	var body tokenBody
	if _, err := readJSON(c, &body); err != nil {
		fail(c, platform.NotFound())
		return
	}
	p, err := h.s.PeekInvite(c.Request.Context(), body.Token)
	if err != nil {
		fail(c, err)
		return
	}
	c.Header("Cache-Control", "no-store")
	ok(c, p)
}

func (h *handlers) redeemInvite(c *gin.Context) {
	user := middleware.GetCurrentUser(c)
	if user == nil || user.ID == "" {
		fail(c, platform.Unauthorized("unauthenticated", "Sign in to continue."))
		return
	}
	var body tokenBody
	if _, err := readJSON(c, &body); err != nil {
		fail(c, platform.NotFound())
		return
	}
	ws, err := h.s.RedeemInvite(c.Request.Context(), user.ID, user.Email, body.Token)
	if err != nil {
		fail(c, err)
		return
	}
	ok(c, gin.H{"workspace_id": ws})
}

// ---- security ----

func tokens(c *gin.Context) []string { return middleware.SessionTokenCandidates(c.Request) }

func (h *handlers) listSessions(c *gin.Context) {
	items, err := h.s.ListSessions(c.Request.Context(), tokens(c))
	if err != nil {
		fail(c, err)
		return
	}
	ok(c, list(items))
}

func (h *handlers) revokeSession(c *gin.Context) {
	if err := h.s.RevokeSession(c.Request.Context(), c.Param("id"), tokens(c)); err != nil {
		fail(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

func (h *handlers) revokeOthers(c *gin.Context) {
	n, err := h.s.RevokeOtherSessions(c.Request.Context(), tokens(c))
	if err != nil {
		fail(c, err)
		return
	}
	ok(c, gin.H{"revoked": n})
}

func (h *handlers) signOutEverywhere(c *gin.Context) {
	if err := h.s.SignOutEverywhere(c.Request.Context()); err != nil {
		fail(c, err)
		return
	}
	clearSessionCookie(c)
	c.Status(http.StatusNoContent)
}

// clearSessionCookie mirrors upstream's clearSessionCookies (auth_cookie.go).
func clearSessionCookie(c *gin.Context) {
	prod := os.Getenv("ENVIRONMENT") == "production"
	same := http.SameSiteLaxMode // as upstream's since W01-SEC-15a: Lax everywhere
	domains := []string{""}
	if d := os.Getenv("COOKIE_DOMAIN"); d != "" && prod {
		domains = append(domains, d)
	}
	for _, d := range domains {
		http.SetCookie(c.Writer, &http.Cookie{Name: middleware.SessionCookieName, Value: "", Path: "/", Domain: d, MaxAge: -1, HttpOnly: true, Secure: prod, SameSite: same})
	}
}

func (h *handlers) changePassword(c *gin.Context) {
	var body struct {
		Current string `json:"current_password"`
		New     string `json:"new_password"`
	}
	if _, err := readJSON(c, &body); err != nil {
		fail(c, err)
		return
	}
	if err := h.s.ChangePassword(c.Request.Context(), body.Current, body.New, tokens(c)); err != nil {
		fail(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

// ---- appearance ----

func (h *handlers) getAppearance(c *gin.Context) {
	a, err := h.s.GetAppearance(c.Request.Context())
	if err != nil {
		fail(c, err)
		return
	}
	ok(c, a)
}

func (h *handlers) putAppearance(c *gin.Context) {
	var in Appearance
	if _, err := readJSON(c, &in); err != nil {
		fail(c, err)
		return
	}
	a, err := h.s.PutAppearance(c.Request.Context(), in)
	if err != nil {
		fail(c, err)
		return
	}
	setAppearanceCookie(c, a)
	ok(c, a)
}

// setAppearanceCookie writes the mirror web/index.html's pre-paint script
// reads (URL-encoded JSON). It is readable by script on purpose: it holds
// only display preferences.
func setAppearanceCookie(c *gin.Context, a Appearance) {
	b, _ := json.Marshal(a)
	prod := os.Getenv("ENVIRONMENT") == "production"
	// Lax everywhere (W01-SEC-15a): only the server's own page reads it.
	same := http.SameSiteLaxMode
	http.SetCookie(c.Writer, &http.Cookie{
		Name: AppearanceCookie, Value: url.QueryEscape(string(b)), Path: "/",
		MaxAge: int((365 * 24 * time.Hour).Seconds()), Secure: prod, SameSite: same,
	})
}

// ---- modules ----

func (h *handlers) listModules(c *gin.Context) {
	items, err := h.s.ListModules(c.Request.Context())
	if err != nil {
		fail(c, err)
		return
	}
	ok(c, gin.H{"items": items})
}

func (h *handlers) setModule(c *gin.Context) {
	var body struct {
		Enabled *bool `json:"enabled"`
	}
	module := c.Param("module")
	if !platform.KnownModule(module) {
		fail(c, platform.NotFound())
		return
	}
	if _, err := readJSON(c, &body); err != nil {
		fail(c, err)
		return
	}
	if platform.LockedModules[module] {
		fail(c, platform.Conflict("module_locked", "Home, Settings and Connections are always on."))
		return
	}
	if body.Enabled == nil {
		fail(c, platform.BadRequest("invalid_body", "Send {\"enabled\": true} or {\"enabled\": false}."))
		return
	}
	m, err := h.s.SetModule(c.Request.Context(), module, *body.Enabled)
	if err != nil {
		fail(c, err)
		return
	}
	ok(c, m)
}

// ---- departments ----

func (h *handlers) listDepartments(c *gin.Context) {
	items, err := h.s.ListDepartments(c.Request.Context())
	if err != nil {
		fail(c, err)
		return
	}
	ok(c, gin.H{"items": items})
}

func (h *handlers) createDepartment(c *gin.Context) {
	var in DepartmentInput
	if _, err := readJSON(c, &in); err != nil {
		fail(c, err)
		return
	}
	d, err := h.s.CreateDepartment(c.Request.Context(), in)
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusCreated, d)
}

func (h *handlers) updateDepartment(c *gin.Context) {
	id, err := uuid.Parse(c.Param("id"))
	if err != nil {
		fail(c, platform.NotFound())
		return
	}
	var in DepartmentInput
	raw, err := readJSON(c, &in)
	if err != nil {
		fail(c, err)
		return
	}
	var keys map[string]json.RawMessage
	_ = json.Unmarshal(raw, &keys)
	present := map[string]bool{}
	for k := range keys {
		present[k] = true
	}
	d, err := h.s.UpdateDepartment(c.Request.Context(), id, in, present)
	if err != nil {
		fail(c, err)
		return
	}
	ok(c, d)
}

func (h *handlers) reorderDepartments(c *gin.Context) {
	var body struct {
		IDs []uuid.UUID `json:"ids"`
	}
	if _, err := readJSON(c, &body); err != nil {
		fail(c, platform.BadRequest("invalid_order", "Send {\"ids\": [...]} with every department id once."))
		return
	}
	items, err := h.s.ReorderDepartments(c.Request.Context(), body.IDs)
	if err != nil {
		fail(c, err)
		return
	}
	ok(c, gin.H{"items": items})
}

func (h *handlers) deleteDepartment(c *gin.Context) {
	id, err := uuid.Parse(c.Param("id"))
	if err != nil {
		fail(c, platform.NotFound())
		return
	}
	var body confirmBody
	if _, err := readJSON(c, &body); err != nil {
		fail(c, err)
		return
	}
	if err := h.s.DeleteDepartment(c.Request.Context(), id, body.Confirm); err != nil {
		fail(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

// ---- models ----

func (h *handlers) getModels(c *gin.Context) {
	m, err := h.s.GetModels(c.Request.Context())
	if err != nil {
		fail(c, err)
		return
	}
	ok(c, m)
}

func (h *handlers) putModels(c *gin.Context) {
	var in ModelsInput
	if _, err := readJSON(c, &in); err != nil {
		fail(c, err)
		return
	}
	m, err := h.s.PutModels(c.Request.Context(), in)
	if err != nil {
		fail(c, err)
		return
	}
	ok(c, m)
}

// ---- onboarding ----

func (h *handlers) getOnboarding(c *gin.Context) {
	o, err := h.s.GetOnboarding(c.Request.Context())
	if err != nil {
		fail(c, err)
		return
	}
	ok(c, o)
}

func (h *handlers) onboardingStep(c *gin.Context) {
	var body struct {
		Step string `json:"step"`
		Skip bool   `json:"skip"`
	}
	if _, err := readJSON(c, &body); err != nil {
		fail(c, err)
		return
	}
	o, err := h.s.OnboardingStep(c.Request.Context(), body.Step, body.Skip)
	if err != nil {
		fail(c, err)
		return
	}
	ok(c, o)
}

func (h *handlers) startScan(c *gin.Context) {
	var body confirmBody
	if _, err := readJSON(c, &body); err != nil {
		fail(c, err)
		return
	}
	job, err := h.s.StartScan(c.Request.Context(), body.Confirm)
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusAccepted, gin.H{"job_id": job})
}

func (h *handlers) scanStream(c *gin.Context) {
	ws := platform.MustScope(c).WorkspaceID
	past, ch, stop := h.s.scans.subscribe(ws)
	defer stop()
	w := c.Writer
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	send := func(ev ScanEvent) bool {
		b, _ := json.Marshal(ev.Data)
		fmt.Fprintf(w, "event: %s\ndata: %s\n\n", ev.Event, b)
		w.Flush()
		return ev.Event == "scan.profile_ready" || ev.Event == "scan.failed"
	}
	for _, ev := range past {
		if send(ev) {
			return
		}
	}
	hb := time.NewTicker(h.s.d.Config.SSEHeartbeat)
	defer hb.Stop()
	for {
		select {
		case <-c.Request.Context().Done():
			return
		case ev := <-ch:
			if send(ev) {
				return
			}
		case <-hb.C:
			fmt.Fprint(w, ": heartbeat\n\n")
			w.Flush()
		}
	}
}

func (h *handlers) confirmProfile(c *gin.Context) {
	var body struct {
		BusinessProfile json.RawMessage `json:"business_profile"`
	}
	if _, err := readJSON(c, &body); err != nil {
		fail(c, err)
		return
	}
	if len(body.BusinessProfile) == 0 {
		fail(c, platform.BadRequest("invalid_business_profile", "Send {\"business_profile\": {...}}."))
		return
	}
	p, err := h.s.ConfirmProfile(c.Request.Context(), body.BusinessProfile)
	if err != nil {
		fail(c, err)
		return
	}
	ok(c, p)
}

func (h *handlers) completeOnboarding(c *gin.Context) {
	if err := h.s.CompleteOnboarding(c.Request.Context()); err != nil {
		fail(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

// ---- setup ----

func (h *handlers) getSetup(c *gin.Context) {
	st, err := h.s.GetSetup(c.Request.Context())
	if err != nil {
		fail(c, err)
		return
	}
	ok(c, st)
}

func (h *handlers) markStep(c *gin.Context) {
	if err := h.s.MarkStep(c.Request.Context(), c.Param("id")); err != nil {
		fail(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

func (h *handlers) unmarkStep(c *gin.Context) {
	if err := h.s.UnmarkStep(c.Request.Context(), c.Param("id")); err != nil {
		fail(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

// ---- danger zone ----

func (h *handlers) leave(c *gin.Context) {
	var body confirmBody
	if _, err := readJSON(c, &body); err != nil {
		fail(c, err)
		return
	}
	if err := h.s.LeaveWorkspace(c.Request.Context(), body.Confirm); err != nil {
		fail(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

func (h *handlers) transferOwnership(c *gin.Context) {
	var body struct {
		UserID      string `json:"user_id"`
		ConfirmName string `json:"confirm_name"`
		Confirm     bool   `json:"confirm"`
	}
	if _, err := readJSON(c, &body); err != nil {
		fail(c, err)
		return
	}
	if body.UserID == "" {
		fail(c, platform.BadRequest("invalid_body", "Send {\"user_id\", \"confirm_name\"}."))
		return
	}
	if err := h.s.TransferOwnership(c.Request.Context(), body.UserID, body.ConfirmName, body.Confirm); err != nil {
		fail(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

func (h *handlers) deleteWorkspace(c *gin.Context) {
	var body struct {
		ConfirmSlug string `json:"confirm_slug"`
		Confirm     bool   `json:"confirm"`
	}
	if _, err := readJSON(c, &body); err != nil {
		fail(c, err)
		return
	}
	job, err := h.s.DeleteWorkspace(c.Request.Context(), body.ConfirmSlug, body.Confirm)
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusAccepted, gin.H{"job_id": job})
}
