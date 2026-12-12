package platform

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/security"
)

// DefaultApprovalExpiry is §6.10's default (72 h). A kind can set less.
const DefaultApprovalExpiry = 72 * time.Hour

// ApprovalStatus is the row state.
type ApprovalStatus string

const (
	ApprovalPending   ApprovalStatus = "pending"
	ApprovalApproved  ApprovalStatus = "approved"
	ApprovalRejected  ApprovalStatus = "rejected"
	ApprovalExpired   ApprovalStatus = "expired"
	ApprovalCancelled ApprovalStatus = "cancelled"
)

// ApprovalExecutor runs an approved action. It is called at most once per
// approval (in-flight lock plus write-once executed_at). Its result is stored
// as the approval's result; an error is stored as exec_error.
type ApprovalExecutor func(ctx context.Context, a Approval) (any, error)

// ApprovalKind is registered by the module that owns the action.
type ApprovalKind struct {
	Name           string        // e.g. "studio.post", "agents.deliverable"
	Class          ActionClass   // write, spend, send or destroy
	Expiry         time.Duration // 0 means 72 h; may only be shorter
	ReasonRequired bool          // reject needs a reason (deliverable reviews); chat proposals don't
	DecideRole     Role          // the role needed to decide; default member
	Execute        ApprovalExecutor
}

// ApprovalRequest is what a caller asks to be approved.
type ApprovalRequest struct {
	Kind          string
	SubjectKind   string
	SubjectID     string
	Summary       string   // one sentence for the queue
	Statement     string   // the cost or loss statement; required for destroy
	Payload       any      // the exact payload that will run
	EstimateCents *float64 // nil when the cost isn't known ("Cost not given")
	ThreadID      *uuid.UUID
	Href          string
	DecideRole    Role // optional; can only raise the kind's role
}

// ActorJSON is {kind, id}.
type ActorJSON struct {
	Kind ActorKind `json:"kind"`
	ID   *string   `json:"id"`
}

// Approval is one fos_approvals row as the API returns it.
type Approval struct {
	ID             uuid.UUID       `json:"id"`
	Kind           string          `json:"kind"`
	ActionClass    ActionClass     `json:"action_class"`
	SubjectKind    *string         `json:"subject_kind"`
	SubjectID      *string         `json:"subject_id"`
	Summary        string          `json:"summary"`
	Statement      *string         `json:"statement"`
	Payload        json.RawMessage `json:"payload"`
	EstimateCents  *float64        `json:"estimate_cents"`
	RequestedBy    ActorJSON       `json:"requested_by"`
	ThreadID       *uuid.UUID      `json:"thread_id"`
	MinRole        string          `json:"min_role"`
	Href           *string         `json:"href"`
	Status         ApprovalStatus  `json:"status"`
	DecidedBy      *string         `json:"decided_by"`
	DecidedAt      *time.Time      `json:"decided_at"`
	Reason         *string         `json:"reason"`
	CreatedAt      time.Time       `json:"created_at"`
	ExpiresAt      time.Time       `json:"expires_at"`
	ExecutedAt     *time.Time      `json:"executed_at"`
	Result         json.RawMessage `json:"result"`
	ExecError      *string         `json:"exec_error"`
	ReasonRequired bool            `json:"reason_required"`
	CanDecide      bool            `json:"can_decide"`

	WorkspaceID   uuid.UUID  `json:"-"`
	execStartedAt *time.Time `json:"-"`
}

// ApprovalFilter narrows List.
type ApprovalFilter struct {
	Status      string // pending (default), approved, rejected, expired, cancelled, all
	Kind        string
	ThreadID    *uuid.UUID
	SubjectKind string
	SubjectID   string
}

// Approvals is the platform queue (§6.10).
type Approvals struct {
	db       Beginner
	activity *Activity
	now      func() time.Time
	log      *slog.Logger
	lockTTL  time.Duration

	mu    sync.RWMutex
	kinds map[string]ApprovalKind
	hooks ApprovalHooks
}

// ApprovalHooks let W14's notifier (internal/founderos/notify), which
// platform can't import, hear when an approval is asked for and when it
// settles. Both run after the commit, outside the transaction, with the
// request's scope; a nil hook is skipped.
type ApprovalHooks struct {
	// Requested runs once a pending approval is stored (Request).
	Requested func(ctx context.Context, a Approval)
	// Settled runs once a pending approval leaves pending. how is
	// approved, rejected, cancelled (a person cancelled it), withdrawn (the
	// system withdrew it) or expired.
	Settled func(ctx context.Context, a Approval, how string)
}

// SetHooks installs the notifier's hooks (boot wiring).
func (a *Approvals) SetHooks(h ApprovalHooks) {
	a.mu.Lock()
	a.hooks = h
	a.mu.Unlock()
}

func (a *Approvals) currentHooks() ApprovalHooks {
	a.mu.RLock()
	defer a.mu.RUnlock()
	return a.hooks
}

// afterRequested queues the Requested hook after the enclosing commit.
func (a *Approvals) afterRequested(ctx context.Context, ap Approval) {
	h := a.currentHooks().Requested
	if h == nil {
		return
	}
	AfterCommit(ctx, func() { h(OutsideTx(ctx), ap) })
}

// afterSettled queues the Settled hook after the enclosing commit.
func (a *Approvals) afterSettled(ctx context.Context, ap Approval, how string) {
	h := a.currentHooks().Settled
	if h == nil {
		return
	}
	AfterCommit(ctx, func() { h(OutsideTx(ctx), ap, how) })
}

// NewApprovals builds the queue.
func NewApprovals(db Beginner, act *Activity, now func() time.Time, log *slog.Logger) *Approvals {
	if now == nil {
		now = time.Now
	}
	if log == nil {
		log = slog.Default()
	}
	return &Approvals{db: db, activity: act, now: now, log: log, lockTTL: 15 * time.Minute, kinds: map[string]ApprovalKind{}}
}

// RegisterKind adds a kind. Modules call it from Register.
func (a *Approvals) RegisterKind(k ApprovalKind) error {
	if !typePattern.MatchString(k.Name) {
		return fmt.Errorf("approvals: bad kind name %q", k.Name)
	}
	if !k.Class.Valid() || k.Class == ClassRead {
		return fmt.Errorf("approvals: kind %s: class must be write, spend, send or destroy", k.Name)
	}
	if k.Expiry < 0 || k.Expiry > DefaultApprovalExpiry {
		return fmt.Errorf("approvals: kind %s: expiry must be between 0 and 72h", k.Name)
	}
	if k.Expiry == 0 {
		k.Expiry = DefaultApprovalExpiry
	}
	if k.DecideRole == RoleNone {
		k.DecideRole = RoleMember
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if _, dup := a.kinds[k.Name]; dup {
		return fmt.Errorf("approvals: kind %s registered twice", k.Name)
	}
	a.kinds[k.Name] = k
	return nil
}

// ClassFloor is the lowest role that may decide an approval of class c
// (W01-SEC-09d): spend and send need a manager, destroy an admin, write a
// member. A kind or a request may raise it, never lower it.
func ClassFloor(c ActionClass) Role {
	switch c {
	case ClassSpend, ClassSend:
		return RoleManager
	case ClassDestroy:
		return RoleAdmin
	default:
		return RoleMember
	}
}

// Kind returns a registered kind.
func (a *Approvals) Kind(name string) (ApprovalKind, bool) {
	a.mu.RLock()
	defer a.mu.RUnlock()
	k, ok := a.kinds[name]
	return k, ok
}

func (a *Approvals) prepare(ctx context.Context, r ApprovalRequest, floor bool) (Scope, ApprovalKind, newApproval, error) {
	s, ok := ScopeFrom(ctx)
	if !ok {
		return s, ApprovalKind{}, newApproval{}, ErrNoScope
	}
	k, ok := a.Kind(r.Kind)
	if !ok {
		return s, k, newApproval{}, fmt.Errorf("approvals: unknown kind %q", r.Kind)
	}
	if k.Class == ClassDestroy && strings.TrimSpace(r.Statement) == "" {
		return s, k, newApproval{}, BadRequest("loss_statement_required", "A destroy action must state what will be lost.")
	}
	payload := []byte("{}")
	if r.Payload != nil {
		b, err := json.Marshal(r.Payload)
		if err != nil {
			return s, k, newApproval{}, fmt.Errorf("approvals: payload: %w", err)
		}
		payload = b
	}
	role := max(k.DecideRole, r.DecideRole)
	if floor {
		// W01-SEC-09d: an approval someone else decides (an agent's call, a
		// queued request) is held to its class floor; a kind or a request
		// may raise it, never lower it. A person's own confirmed action
		// (Direct) keeps its route's role and the kind's.
		role = max(role, ClassFloor(k.Class))
	}
	now := a.now().UTC()
	kind, id := s.ActorRef()
	return s, k, newApproval{
		kind: k.Name, class: k.Class, subjectKind: r.SubjectKind, subjectID: r.SubjectID,
		summary: truncate(r.Summary, 500), statement: r.Statement, payload: payload,
		estimate: r.EstimateCents, byKind: kind, byID: id, threadID: r.ThreadID,
		minRole: role.String(), href: r.Href, createdAt: now, expiresAt: now.Add(k.Expiry),
	}, nil
}

// Request queues an approval for an action an agent (or a job) asks for.
func (a *Approvals) Request(ctx context.Context, r ApprovalRequest) (Approval, error) {
	_, _, row, err := a.prepare(ctx, r, true)
	if err != nil {
		return Approval{}, err
	}
	var out Approval
	err = WithWorkspaceTx(ctx, a.db, func(ctx context.Context, tx pgx.Tx) error {
		ap, err := insertApproval(ctx, tx, row)
		if err != nil {
			return err
		}
		out = ap
		_, err = a.activity.Write(ctx, tx, Entry{
			Topic: TopicApprovals, Type: "approval.requested", SubjectKind: "approval",
			SubjectID: ap.ID.String(), Summary: ap.Summary,
			Data: map[string]any{"kind": ap.Kind, "action_class": ap.ActionClass},
		})
		if err == nil {
			a.afterRequested(ctx, ap)
		}
		return err
	})
	return a.decorate(ctx, out), err
}

// Direct records an action a user does directly in the UI. The UI's own
// confirm dialog is the approval, so the row is written already approved by
// that user, then the action runs once (§6.10 "Who needs approval").
func (a *Approvals) Direct(ctx context.Context, r ApprovalRequest) (Approval, error) {
	s, _, row, err := a.prepare(ctx, r, false)
	if err != nil {
		return Approval{}, err
	}
	if s.Actor != ActorUser {
		return Approval{}, fmt.Errorf("approvals: Direct needs a user scope, got %s", s.Actor)
	}
	if !s.Role.AtLeast(ParseRole(row.minRole)) {
		return Approval{}, Forbidden("role_required", fmt.Sprintf("This needs the %s role or higher.", row.minRole))
	}
	row.decidedBy = s.UserID
	var id uuid.UUID
	err = WithWorkspaceTx(ctx, a.db, func(ctx context.Context, tx pgx.Tx) error {
		ap, err := insertApproval(ctx, tx, row)
		if err != nil {
			return err
		}
		id = ap.ID
		_, err = a.activity.Write(ctx, tx, Entry{
			Topic: TopicApprovals, Type: "approval.approved", SubjectKind: "approval",
			SubjectID: ap.ID.String(), Summary: ap.Summary,
			Data: map[string]any{"kind": ap.Kind, "direct": true},
		})
		return err
	})
	if err != nil {
		return Approval{}, err
	}
	return a.execute(ctx, id)
}

type decision string

const (
	decideApprove decision = "approve"
	decideReject  decision = "reject"
	decideCancel  decision = "cancel"
)

// Approve decides yes and runs the action exactly once.
func (a *Approvals) Approve(ctx context.Context, id uuid.UUID, reason string) (Approval, error) {
	return a.decide(ctx, id, decideApprove, reason)
}

// Reject decides no. A reason is required when the kind sets ReasonRequired.
func (a *Approvals) Reject(ctx context.Context, id uuid.UUID, reason string) (Approval, error) {
	return a.decide(ctx, id, decideReject, reason)
}

// Cancel withdraws a pending approval (its requester, or anyone who can decide it).
func (a *Approvals) Cancel(ctx context.Context, id uuid.UUID, reason string) (Approval, error) {
	return a.decide(ctx, id, decideCancel, reason)
}

func (a *Approvals) decide(ctx context.Context, id uuid.UUID, d decision, reason string) (Approval, error) {
	s, ok := ScopeFrom(ctx)
	if !ok {
		return Approval{}, ErrNoScope
	}
	reason = strings.TrimSpace(reason)
	if len(reason) > 2000 {
		return Approval{}, BadRequest("reason_too_long", "Keep the reason under 2,000 characters.")
	}
	var out Approval
	var refusal *Error
	err := WithWorkspaceTx(ctx, a.db, func(ctx context.Context, tx pgx.Tx) error {
		ap, err := lockApproval(ctx, tx, id)
		if errors.Is(err, pgx.ErrNoRows) {
			return NotFound()
		}
		if err != nil {
			return err
		}
		out = ap
		now := a.now().UTC()
		if ap.Status == ApprovalPending && !now.Before(ap.ExpiresAt) {
			if out, err = setApprovalStatus(ctx, tx, id, ApprovalExpired, "", ap.ExpiresAt, ""); err != nil {
				return err
			}
			if _, err := a.activity.Write(ctx, tx, Entry{
				Topic: TopicApprovals, Type: "approval.expired", SubjectKind: "approval",
				SubjectID: id.String(), Summary: ap.Summary, ActorKind: ActorSystem, ActorID: "approvals",
			}); err != nil {
				return err
			}
			a.afterSettled(ctx, out, string(ApprovalExpired))
			refusal = Conflict("approval_expired",
				fmt.Sprintf("This approval expired at %s, so it can't be %s.", ap.ExpiresAt.UTC().Format(time.RFC3339), pastTense(d)))
			return nil
		}
		if ap.Status != ApprovalPending {
			refusal = Conflict("approval_decided", fmt.Sprintf("This approval is already %s.", ap.Status))
			return nil
		}
		// The stored role, never below the class floor (a row written before
		// the floors, W01-SEC-09d, still needs them).
		minRole := max(ParseRole(ap.MinRole), ClassFloor(ap.ActionClass))
		isRequester := ap.RequestedBy.Kind == ActorUser && ap.RequestedBy.ID != nil && *ap.RequestedBy.ID == s.UserID
		switch {
		case s.Actor != ActorUser:
			refusal = Forbidden("user_required", "Only a person can decide an approval.")
			return nil
		case d == decideCancel && !isRequester && !s.Role.AtLeast(minRole):
			refusal = Forbidden("role_required", fmt.Sprintf("Cancelling this needs the %s role or higher, or being the one who asked.", minRole))
			return nil
		case d != decideCancel && !s.Role.AtLeast(minRole):
			refusal = Forbidden("role_required", fmt.Sprintf("Deciding this approval needs the %s role or higher.", minRole))
			return nil
		}
		kind, known := a.Kind(ap.Kind)
		if d == decideApprove && !known {
			refusal = Conflict("kind_unavailable", "This approval's action isn't available right now, so it can't run.")
			return nil
		}
		if d == decideReject && kind.ReasonRequired && reason == "" {
			refusal = BadRequest("reason_required", "Say why you're rejecting this.")
			return nil
		}
		status := map[decision]ApprovalStatus{decideApprove: ApprovalApproved, decideReject: ApprovalRejected, decideCancel: ApprovalCancelled}[d]
		if out, err = setApprovalStatus(ctx, tx, id, status, s.UserID, now, reason); err != nil {
			return err
		}
		// W01-SEC-16a: an approve or reject decision is a security event.
		if act, ok := map[decision]security.Action{decideApprove: security.ActApprovalApproved, decideReject: security.ActApprovalRejected}[d]; ok {
			if err := RecordSecurityEvent(ctx, a.db, security.Event{Action: act, TargetKind: "approval", TargetID: id.String(),
				Detail: map[string]any{"kind": ap.Kind, "min_role": ap.MinRole}}); err != nil {
				return err
			}
		}
		_, err = a.activity.Write(ctx, tx, Entry{
			Topic: TopicApprovals, Type: "approval." + string(status), SubjectKind: "approval",
			SubjectID: id.String(), Summary: ap.Summary,
			Data: map[string]any{"kind": ap.Kind, "reason": reason},
		})
		if err == nil {
			a.afterSettled(ctx, out, string(status))
		}
		return err
	})
	if err != nil {
		return Approval{}, err
	}
	if refusal != nil {
		return a.decorate(ctx, out), refusal
	}
	if d == decideApprove {
		return a.execute(ctx, id)
	}
	return a.decorate(ctx, out), nil
}

// execute runs an approved approval once: claim the in-flight lock, run the
// kind's executor outside any transaction, then set executed_at (write-once).
func (a *Approvals) execute(ctx context.Context, id uuid.UUID) (Approval, error) {
	var ap Approval
	var claimed bool
	err := WithWorkspaceTx(ctx, a.db, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		ap, claimed, err = claimApprovalExecution(ctx, tx, id, a.now().UTC(), a.lockTTL)
		return err
	})
	if err != nil {
		return Approval{}, err
	}
	if !claimed {
		return a.Get(ctx, id)
	}
	kind, _ := a.Kind(ap.Kind)
	var result any
	var runErr error
	if kind.Execute != nil {
		result, runErr = safeExecute(ctx, kind.Execute, a.decorate(ctx, ap))
	}
	var resultJSON []byte
	if runErr == nil && result != nil {
		if resultJSON, err = json.Marshal(result); err != nil {
			runErr = fmt.Errorf("result: %w", err)
		}
	}
	err = WithWorkspaceTx(context.WithoutCancel(ctx), a.db, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if runErr != nil {
			ap, err = failApprovalExecution(ctx, tx, id, runErr.Error())
			if err != nil {
				return err
			}
			_, err = a.activity.Write(ctx, tx, Entry{
				Topic: TopicApprovals, Type: "approval.failed", SubjectKind: "approval",
				SubjectID: id.String(), Summary: ap.Summary, Data: map[string]any{"error": runErr.Error()},
			})
			return err
		}
		ap, err = finishApprovalExecution(ctx, tx, id, a.now().UTC(), resultJSON)
		if err != nil {
			return err
		}
		_, err = a.activity.Write(ctx, tx, Entry{
			Topic: TopicApprovals, Type: "approval.executed", SubjectKind: "approval",
			SubjectID: id.String(), Summary: ap.Summary,
		})
		return err
	})
	if err != nil {
		return Approval{}, err
	}
	if runErr != nil {
		a.log.Warn("fos approval executor failed", "approval", id, "kind", ap.Kind, "err", runErr)
	}
	return a.decorate(ctx, ap), nil
}

func safeExecute(ctx context.Context, fn ApprovalExecutor, ap Approval) (res any, err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("executor panicked: %v", r)
		}
	}()
	return fn(ctx, ap)
}

// Withdraw cancels a pending approval for the system when the action it would
// run can no longer happen (the run that asked was cut off by a restart). It
// needs no person and writes approval.cancelled; a decided approval is
// returned unchanged.
func (a *Approvals) Withdraw(ctx context.Context, id uuid.UUID, reason string) (Approval, error) {
	var out Approval
	err := WithWorkspaceTx(ctx, a.db, func(ctx context.Context, tx pgx.Tx) error {
		ap, err := lockApproval(ctx, tx, id)
		if errors.Is(err, pgx.ErrNoRows) {
			return NotFound()
		}
		if err != nil {
			return err
		}
		out = ap
		if ap.Status != ApprovalPending {
			return nil
		}
		reason = truncate(strings.TrimSpace(reason), 2000)
		if out, err = setApprovalStatus(ctx, tx, id, ApprovalCancelled, "", a.now().UTC(), reason); err != nil {
			return err
		}
		_, err = a.activity.Write(ctx, tx, Entry{
			Topic: TopicApprovals, Type: "approval.cancelled", SubjectKind: "approval", SubjectID: id.String(),
			Summary: ap.Summary, Data: map[string]any{"kind": ap.Kind, "reason": reason, "withdrawn": true},
		})
		if err == nil {
			a.afterSettled(ctx, out, "withdrawn")
		}
		return err
	})
	return a.decorate(ctx, out), err
}

// Get returns one approval in the current workspace.
func (a *Approvals) Get(ctx context.Context, id uuid.UUID) (Approval, error) {
	var out Approval
	err := WithWorkspaceTx(ctx, a.db, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		out, err = getApproval(ctx, tx, id)
		if errors.Is(err, pgx.ErrNoRows) {
			return NotFound()
		}
		return err
	})
	return a.decorate(ctx, out), err
}

// List returns approvals the viewer can see (those they can decide plus
// their own requests), newest first. Expired pending rows are marked first.
func (a *Approvals) List(ctx context.Context, f ApprovalFilter, p Page) ([]Approval, *string, error) {
	s, ok := ScopeFrom(ctx)
	if !ok {
		return nil, nil, ErrNoScope
	}
	if f.Status == "" {
		f.Status = string(ApprovalPending)
	}
	var cur timeIDCursor
	if p.Cursor != "" {
		if err := DecodeCursor(p.Cursor, &cur); err != nil {
			return nil, nil, err
		}
	}
	var items []Approval
	err := WithWorkspaceTx(ctx, a.db, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := a.expireDue(ctx, tx); err != nil {
			return err
		}
		var err error
		items, err = listApprovals(ctx, tx, f, s, cur, p.Limit+1)
		return err
	})
	if err != nil {
		return nil, nil, err
	}
	var next *string
	if len(items) > p.Limit {
		items = items[:p.Limit]
		last := items[len(items)-1]
		c := EncodeCursor(timeIDCursor{At: last.CreatedAt, ID: last.ID.String()})
		next = &c
	}
	for i := range items {
		items[i] = a.decorate(ctx, items[i])
	}
	return items, next, nil
}

// PendingFor is Home's "Needs you" source (M01): pending approvals a viewer
// with role can decide, plus the viewer's own requests, and the total.
func (a *Approvals) PendingFor(ctx context.Context, role Role, limit int) ([]Approval, int, error) {
	s, ok := ScopeFrom(ctx)
	if !ok {
		return nil, 0, ErrNoScope
	}
	s.Role = role
	var items []Approval
	var total int
	err := WithWorkspaceTx(ctx, a.db, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := a.expireDue(ctx, tx); err != nil {
			return err
		}
		var err error
		if items, err = listApprovals(ctx, tx, ApprovalFilter{Status: string(ApprovalPending)}, s, timeIDCursor{}, limit); err != nil {
			return err
		}
		total, err = countPendingApprovals(ctx, tx, s)
		return err
	})
	for i := range items {
		items[i] = a.decorate(WithScope(ctx, s), items[i])
	}
	return items, total, err
}

// Sweep expires due approvals in the scope's workspace.
func (a *Approvals) Sweep(ctx context.Context) (int, error) {
	var n int
	err := WithWorkspaceTx(ctx, a.db, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		n, err = a.expireDue(ctx, tx)
		return err
	})
	return n, err
}

func (a *Approvals) expireDue(ctx context.Context, tx pgx.Tx) (int, error) {
	rows, err := expireDueApprovals(ctx, tx, a.now().UTC())
	if err != nil {
		return 0, err
	}
	for _, r := range rows {
		if _, err := a.activity.Write(ctx, tx, Entry{
			Topic: TopicApprovals, Type: "approval.expired", SubjectKind: "approval",
			SubjectID: r.ID.String(), Summary: r.Summary, ActorKind: ActorSystem, ActorID: "approvals",
		}); err != nil {
			return 0, err
		}
		a.afterSettled(ctx, r, string(ApprovalExpired))
	}
	return len(rows), nil
}

// decorate fills the viewer-relative fields.
func (a *Approvals) decorate(ctx context.Context, ap Approval) Approval {
	if ap.ID == uuid.Nil {
		return ap
	}
	k, ok := a.Kind(ap.Kind)
	ap.ReasonRequired = ok && k.ReasonRequired
	if s, ok := ScopeFrom(ctx); ok {
		ap.CanDecide = ap.Status == ApprovalPending && s.Actor == ActorUser && s.Role.AtLeast(max(ParseRole(ap.MinRole), ClassFloor(ap.ActionClass))) &&
			a.now().Before(ap.ExpiresAt)
	}
	if len(ap.Payload) == 0 {
		ap.Payload = json.RawMessage("{}")
	}
	return ap
}

func pastTense(d decision) string {
	switch d {
	case decideApprove:
		return "approved"
	case decideReject:
		return "rejected"
	default:
		return "cancelled"
	}
}

func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n-3] + "..."
}

// newApproval is the insert shape.
type newApproval struct {
	kind, subjectKind, subjectID, summary, statement, minRole, href, byID, decidedBy string
	class                                                                            ActionClass
	payload                                                                          []byte
	estimate                                                                         *float64
	byKind                                                                           ActorKind
	threadID                                                                         *uuid.UUID
	createdAt, expiresAt                                                             time.Time
}

// OutsideTx is ctx with its scope and values but no open transaction and no
// cancellation: for work queued with AfterCommit that opens transactions of
// its own (the approval hooks).
func OutsideTx(ctx context.Context) context.Context {
	return context.WithValue(context.WithoutCancel(ctx), txKey{}, (*txState)(nil))
}
