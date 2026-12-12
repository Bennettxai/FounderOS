package compute

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/miosa"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// SetupHref is the Set up link for FounderOS Compute (M10's slug).
const SetupHref = "/connections#miosa"

// BudgetLiner gives the budget sentence a 412 shows (M11 usage.BudgetLine).
type BudgetLiner interface {
	BudgetLine(ctx context.Context, s platform.SpendScope) (string, bool)
}

// Service is M06's registry and the Go interface other modules call (§5.4).
type Service struct {
	d      *platform.Deps
	signer confirmSigner
	log    *slog.Logger

	embedHosts  []string
	fakeDesktop string // base URL of the fake desktop page (FOS_FAKES=miosa)
	wakePoll    time.Duration

	mu        sync.Mutex
	src       pollState
	misses    map[string]int
	beats     map[uuid.UUID][]Beat
	lastBeat  map[uuid.UUID]time.Time
	online    map[uuid.UUID]bool
	lastPoll  time.Time
	queued    func(ctx context.Context, computerID uuid.UUID) bool
	budgetFor func(d *platform.Deps) BudgetLiner
	jobWS     []uuid.UUID // tests: the workspaces jobs visit (nil = all)

	agentLink   AgentLink // M05's agent computer setter (assignment mirror)
	notify      Notify    // M11's delivery through upstream notifications
	lastHook    time.Time // the last good webhook delivery (polling slows while they arrive)
	lastRefresh time.Time
}

type pollState struct {
	at         *time.Time
	err        *SourceError
	sandboxErr *SourceError
}

type depKey struct{}

// New builds the service on d.
func New(d *platform.Deps) *Service {
	s := &Service{
		d: d, signer: newConfirmSigner(d.Config.SecretKey), log: d.Log, wakePoll: 2 * time.Second,
		misses: map[string]int{}, beats: map[uuid.UUID][]Beat{}, lastBeat: map[uuid.UUID]time.Time{}, online: map[uuid.UUID]bool{},
	}
	hosts := strings.TrimSpace(os.Getenv("FOS_COMPUTE_EMBED_HOSTS"))
	if hosts == "" {
		hosts = "*.founderos.sh,*.miosa.ai"
	}
	for _, h := range strings.Split(hosts, ",") {
		if h = strings.ToLower(strings.TrimSpace(h)); h != "" {
			s.embedHosts = append(s.embedHosts, h)
		}
	}
	return s
}

// Attach builds the service, puts it on d, makes it the machine-token
// registry (§5.3), and points the MIOSA fake's embed links at the fake
// desktop page.
func Attach(d *platform.Deps) *Service {
	s := New(d)
	d.Provide(depKey{}, s)
	d.Machines = s
	if os.Getenv("MIOSA_API_KEY") != "" {
		// R5: upstream's /api/computer and /api/miosa routes act on this key
		// without FounderOS roles or the spend gate.
		d.Log.Warn("compute: MIOSA_API_KEY is set; FounderOS reads FOS_MIOSA_API_KEY only, and upstream's unscoped compute routes are live while it is set (SPEC 8.1 R5)")
	}
	if f := FakeOf(d); f != nil {
		s.fakeDesktop = localAPIBase()
		f.DesktopBase = s.fakeDesktop
	}
	return s
}

// From returns the attached service (nil before Attach).
func From(d *platform.Deps) *Service {
	if d == nil {
		return nil
	}
	v, _ := d.Lookup(depKey{})
	s, _ := v.(*Service)
	return s
}

// SetBudgetLiner plugs in M11's budget sentence (usage.Attach calls it).
func (s *Service) SetBudgetLiner(f func(d *platform.Deps) BudgetLiner) {
	s.mu.Lock()
	s.budgetFor = f
	s.mu.Unlock()
}

// SetQueueProbe lets M02 say whether a studio worker has work queued, for
// the keepalive job (§6.5).
func (s *Service) SetQueueProbe(f func(ctx context.Context, computerID uuid.UUID) bool) {
	s.mu.Lock()
	s.queued = f
	s.mu.Unlock()
}

func (s *Service) now() time.Time { return s.d.Now() }

func (s *Service) client() miosa.Client { return miosa.From(s.d) }

// configured reports whether FounderOS Compute can be called at all: the
// fake is on, or FOS_MIOSA_API_KEY is set (R5: the only key read).
func (s *Service) configured(ctx context.Context) bool {
	return s.client() != nil && (s.d.Clients.UseFake(ctx, "miosa") || s.d.Config.MIOSA.APIKey != "")
}

// live reports real spend: a real key and not the fake.
func (s *Service) live(ctx context.Context) bool {
	c := s.client()
	return c != nil && !s.d.Clients.UseFake(ctx, "miosa") && s.d.Config.MIOSA.APIKey != ""
}

func localAPIBase() string {
	port := strings.TrimSpace(os.Getenv("SERVER_PORT"))
	if port == "" {
		port = "8001"
	}
	return "http://127.0.0.1:" + port
}

// FakeOf finds the MIOSA fake when FOS_FAKES names it.
func FakeOf(d *platform.Deps) *miosa.Fake {
	if v, ok := d.Lookup(miosaFakeKey{}); ok {
		f, _ := v.(*miosa.Fake)
		return f
	}
	return nil
}

type miosaFakeKey struct{}

// ProvideFake records the MIOSA fake for compute (founderos.Build calls it
// next to miosa.Attach).
func ProvideFake(d *platform.Deps, f *miosa.Fake) {
	if f != nil {
		d.Provide(miosaFakeKey{}, f)
	}
}

// ---- reading ----

// Source is the FounderOS Compute state the list and summary show.
func (s *Service) Source(ctx context.Context) Source {
	setup := SetupHref
	if !s.configured(ctx) {
		return Source{State: SourceNotSetUp, Setup: &setup}
	}
	if s.d.InDemo(ctx) {
		// A demo workspace's computers are all fakes, shown as live (W12
		// §3.13); the install's own MIOSA read never shows there.
		at := s.now()
		return Source{State: SourceLive, ReadAt: &at}
	}
	s.mu.Lock()
	st := s.src
	s.mu.Unlock()
	out := Source{State: SourceLive, ReadAt: st.at, SandboxError: st.sandboxErr}
	if s.d.Clients.UseFake(ctx, "miosa") {
		out.State = SourceFake
	}
	if st.err != nil {
		out.State, out.Error = SourceFailed, st.err
	}
	return out
}

func (s *Service) decorate(ctx context.Context, c *Computer) {
	now := s.now()
	c.StatusText = StatusText(c.Status, c.ProviderStatus)
	if c.Status == StatusOffline && c.LastSeenAt != nil {
		c.StatusText = "Offline, last seen " + ago(now, *c.LastSeenAt) + " ago"
	}
	if c.StatusReason != nil {
		v := Scrub(*c.StatusReason)
		c.StatusReason = &v
	}
	switch c.AssignedKind {
	case AssignNone, "":
		c.Assigned = nil
	default:
		label := map[AssignKind]string{AssignStudio: "Studio", AssignAgent: "Agent", AssignPerson: "Person"}[c.AssignedKind]
		if c.AssignedKind == AssignPerson && c.Kind == KindMac {
			label = "Owner"
		}
		c.Assigned = &Assigned{Kind: c.AssignedKind, ID: c.AssignedID, Label: label}
	}
	c.Rate = Rate{CentsPerHour: c.CostCents, PausedCentsPerHour: c.PausedCents, Source: c.RateSource, At: c.RateAt}
	c.Rate.Text = RateText(c.CostCents)
	if c.Kind == KindMac {
		c.Rate = Rate{Text: MacRateText}
	}
	c.AutoOff = c.AutoOffSince != nil
	if c.Kind == KindMac || c.Role == RoleStudioWorker {
		on := workerOnline(c, now)
		c.WorkerOnline = &on
	}
	c.ActionsAllowed = actionsAllowed(c, s.configured(ctx))
}

func (s *Service) load(ctx context.Context, id uuid.UUID) (*Computer, error) {
	var c *Computer
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		c, err = getComputer(ctx, tx, id, false)
		return err
	})
	if err != nil {
		return nil, err
	}
	s.decorate(ctx, c)
	return c, nil
}

// Get returns one machine with its worker panel (M01, M02, M05, M09).
func (s *Service) Get(ctx context.Context, id uuid.UUID) (*ComputerDetail, error) {
	var out *ComputerDetail
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		c, err := getComputer(ctx, tx, id, false)
		if err != nil {
			return err
		}
		if err := s.labelAll(ctx, tx, []*Computer{c}); err != nil {
			return err
		}
		out = &ComputerDetail{Computer: *c, PreviewURLs: []string{}}
		if c.SupersededBy != nil {
			var name *string
			_ = tx.QueryRow(ctx, `SELECT name FROM fos_computers WHERE id = $1`, *c.SupersededBy).Scan(&name)
			out.SupersededByName = name
		}
		if c.Kind == KindMac || c.Role == RoleStudioWorker {
			tok, err := liveToken(ctx, tx, c.ID)
			if err != nil {
				return err
			}
			s.mu.Lock()
			beats := append([]Beat(nil), s.beats[c.ID]...)
			s.mu.Unlock()
			w := &WorkerInfo{Token: tok, Online: c.WorkerOnline != nil && *c.WorkerOnline, Beats: beats, Caps: c.Caps,
				Failing: []string{}, Bundle: c.BundleVersion}
			if w.Beats == nil {
				w.Beats = []Beat{}
			}
			if c.SelfCheck != nil {
				w.Failing = c.SelfCheck.Failing
			}
			out.Worker = w
		}
		return nil
	})
	return out, err
}

// List returns registry rows with the FounderOS Compute source.
func (s *Service) List(ctx context.Context, f Filter) (ListResult, error) {
	var res ListResult
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		items, next, err := listComputers(ctx, tx, f)
		if err != nil {
			return err
		}
		res.Items, res.NextCursor = items, next
		ptrs := make([]*Computer, len(items))
		for i := range res.Items {
			ptrs[i] = &res.Items[i]
		}
		return s.labelAll(ctx, tx, ptrs)
	})
	if err != nil {
		return res, err
	}
	if res.Items == nil {
		res.Items = []Computer{}
	}
	res.Source = s.Source(ctx)
	return res, nil
}

// Summary is the header numbers (M01 Home reads it). Burn counts running
// cloud machines with a known rate; the rest are unknown_rate_count.
func (s *Service) Summary(ctx context.Context) (Summary, error) {
	var out Summary
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		all, err := allComputers(ctx, tx)
		if err != nil {
			return err
		}
		now := s.now()
		var burn float64
		known := false
		for i := range all {
			c := &all[i]
			if c.Kind == KindMac {
				if c.Status != StatusGone {
					out.MacsTotal++
					if workerOnline(c, now) {
						out.MacsOnline++
					}
				}
				continue
			}
			switch c.Status {
			case StatusRunning:
				out.Running++
				if c.CostCents != nil {
					burn += *c.CostCents
					known = true
				} else {
					out.UnknownRateCount++
				}
			case StatusAsleep:
				out.Asleep++
			case StatusStopped:
				out.Stopped++
			}
		}
		if known {
			out.BurnCentsPerHour = &burn
		}
		return nil
	})
	if !s.configured(ctx) {
		out.BurnCentsPerHour, out.UnknownRateCount = nil, 0
	}
	out.Source = s.Source(ctx)
	return out, err
}

// Picker is the computer-picker data (§3.6): "Any free machine" first,
// then each machine with whether it takes work, or why not.
func (s *Service) Picker(ctx context.Context, forWhat, agentID, needs string) (PickerResult, error) {
	res := PickerResult{Options: []PickerOption{{ID: "any", Name: "Any free machine", StatusText: "", RateText: "", TakesWork: true, Caps: []string{}}}}
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		all, err := allComputers(ctx, tx)
		if err != nil {
			return err
		}
		now := s.now()
		cfg := s.configured(ctx)
		anyFree := false
		for i := range all {
			c := &all[i]
			if c.Status == StatusGone {
				continue
			}
			if forWhat == "studio" && c.Role != RoleStudioWorker {
				continue
			}
			if c.Kind.Cloud() && !cfg {
				continue
			}
			s.decorate(ctx, c)
			k, st := c.Kind, c.Status
			o := PickerOption{ID: c.ID.String(), Name: c.Name, Kind: &k, Status: &st, StatusText: c.StatusText, RateText: c.Rate.Text, TakesWork: true, Caps: c.Caps}
			why := func(r string) { o.TakesWork, o.Reason = false, reason(r) }
			switch {
			case c.Kind == KindMac && !workerOnline(c, now):
				if c.LastSeenAt == nil {
					why("Waiting for its first heartbeat")
				} else {
					why("Offline " + ago(now, *c.LastSeenAt))
				}
			case needs == "grade" && c.Kind.Cloud():
				why("Can't grade")
			case needs != "" && c.Kind == KindMac && !contains(c.Caps, needs):
				why("Can't " + needs)
			case c.SelfCheck != nil && !c.SelfCheck.OK:
				why("Bundle out of date")
			case c.Status == StatusAsleep || c.Status == StatusStopped:
				if c.Role == RoleStudioWorker {
					o.Reason = reason("Asleep, wakes on demand")
				} else {
					why(c.StatusText)
				}
			case c.Status == StatusError || c.Status == StatusUnknown:
				why(c.StatusText)
			case c.Status.Transitional():
				why(c.StatusText)
			}
			if forWhat == "agent" && agentID != "" && c.AssignedKind == AssignAgent && c.AssignedID != nil && *c.AssignedID != agentID {
				why("Assigned to another agent")
			}
			if o.TakesWork {
				anyFree = true
			}
			res.Options = append(res.Options, o)
		}
		if !anyFree {
			res.Options[0].TakesWork = false
			res.Options[0].Reason = reason("No machine takes work right now")
		}
		return nil
	})
	res.Source = s.Source(ctx)
	return res, err
}

func contains(xs []string, v string) bool {
	for _, x := range xs {
		if x == v {
			return true
		}
	}
	return false
}

// ---- writes ----

// PatchInput is PATCH /computers/:id.
type PatchInput struct {
	Name        *string   `json:"name"`
	Tags        *[]string `json:"tags"`
	IdleStopMin *int      `json:"idle_stop_min"`
	AlwaysOn    *bool     `json:"always_on"`
}

// Patch renames, retags or changes the idle rules (§5.2, §5.6).
func (s *Service) Patch(ctx context.Context, a Actor, id uuid.UUID, in PatchInput) (*Computer, error) {
	if in.AlwaysOn != nil && a.Kind == platform.ActorUser && !a.Role.AtLeast(platform.RoleAdmin) {
		return nil, platform.Forbidden("role_required", "Always on needs the admin role or higher.")
	}
	if in.Name != nil {
		n := strings.TrimSpace(*in.Name)
		if n == "" || len([]rune(n)) > 60 {
			return nil, platform.BadRequest("invalid_name", "A name is 1 to 60 characters.")
		}
		in.Name = &n
	}
	if in.IdleStopMin != nil && (*in.IdleStopMin < 5 || *in.IdleStopMin > 1440) {
		return nil, platform.BadRequest("invalid_idle_stop_min", "Idle minutes are 5 to 1,440.")
	}
	if in.Tags != nil {
		if len(*in.Tags) > 20 {
			return nil, platform.BadRequest("invalid_tags", "A computer holds at most 20 tags.")
		}
		for _, t := range *in.Tags {
			if !tagPattern(t) {
				return nil, platform.BadRequest("invalid_tags", fmt.Sprintf("%q isn't a tag: lowercase letters, digits and dashes, up to 32.", t))
			}
		}
	}
	var out *Computer
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		c, err := getComputer(ctx, tx, id, true)
		if err != nil {
			return err
		}
		if c.Status == StatusGone {
			return platform.Conflict("state_conflict", "It was deleted, so it can't change.")
		}
		var fields []string
		if in.Name != nil {
			fields = append(fields, "name")
		}
		if in.Tags != nil {
			fields = append(fields, "tags")
		}
		if in.IdleStopMin != nil {
			fields = append(fields, "idle_stop_min")
		}
		if in.AlwaysOn != nil {
			fields = append(fields, "always_on")
		}
		if _, err := tx.Exec(ctx, `UPDATE fos_computers SET name = coalesce($2, name), tags = coalesce($3, tags),
			idle_stop_min = coalesce($4, idle_stop_min), always_on = coalesce($5, always_on) WHERE id = $1`,
			id, in.Name, in.Tags, in.IdleStopMin, in.AlwaysOn); err != nil {
			return err
		}
		if out, err = getComputer(ctx, tx, id, false); err != nil {
			return err
		}
		_, err = s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicCompute, Type: "computer.updated",
			SubjectKind: "computer", SubjectID: id.String(), Summary: "Changed " + out.Name + ".",
			Data: map[string]any{"id": id, "fields": fields}})
		return err
	})
	if err != nil {
		return nil, err
	}
	s.decorate(ctx, out)
	return out, nil
}

func tagPattern(t string) bool {
	if len(t) == 0 || len(t) > 32 {
		return false
	}
	for i, r := range t {
		ok := (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || (r == '-' && i > 0)
		if !ok {
			return false
		}
	}
	return true
}

// SetRunningJob marks a machine busy with an M02 job, or idle (nil). The
// idle sleep clock restarts when the job clears.
func (s *Service) SetRunningJob(ctx context.Context, id uuid.UUID, job *uuid.UUID) error {
	return s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `UPDATE fos_computers SET running_job_id = $2,
			idle_since = CASE WHEN $2::uuid IS NULL AND running_job_id IS NOT NULL THEN $3 ELSE idle_since END
			WHERE id = $1`, id, job, s.now())
		if err == nil && tag.RowsAffected() == 0 {
			return platform.NotFound()
		}
		return err
	})
}

// ---- machine tokens (§5.3, §6.4) ----

const tokenPrefix = "fosw_"

// mintToken returns a new token for workspace ws: fosw_<ws, 32 hex>_<32
// random bytes, base64url>. Only its SHA-256 is stored.
func mintToken(ws uuid.UUID) (string, [32]byte, string) {
	var b [32]byte
	_, _ = rand.Read(b[:])
	tok := tokenPrefix + strings.ReplaceAll(ws.String(), "-", "") + "_" + base64.RawURLEncoding.EncodeToString(b[:])
	return tok, sha256.Sum256([]byte(tok)), tok[len(tok)-4:]
}

// tokenWorkspace reads the workspace a token names.
func tokenWorkspace(tok string) (uuid.UUID, bool) {
	if !strings.HasPrefix(tok, tokenPrefix) || len(tok) < len(tokenPrefix)+33 || tok[len(tokenPrefix)+32] != '_' {
		return uuid.Nil, false
	}
	raw, err := hex.DecodeString(tok[len(tokenPrefix) : len(tokenPrefix)+32])
	if err != nil {
		return uuid.Nil, false
	}
	id, err := uuid.FromBytes(raw)
	return id, err == nil && id != uuid.Nil
}

var errTokenInvalid = platform.Unauthorized("token_invalid", "That machine token isn't valid.")

// MachineByToken is WorkerAuth's lookup (platform.MachineTokenLookup): it
// reads the workspace from the token, opens WithWorkspaceTx on it, and looks
// up the hash under RLS. A token for workspace A can't name B's machines: the
// hash covers the workspace part, and B's rows are invisible in A's scope.
func (s *Service) MachineByToken(ctx context.Context, tok string) (platform.Machine, error) {
	ws, ok := tokenWorkspace(tok)
	if !ok {
		return platform.Machine{}, errTokenInvalid
	}
	var m platform.Machine
	jctx := platform.JobScope(ctx, ws, "compute.worker_auth")
	err := s.d.Tx(jctx, func(ctx context.Context, tx pgx.Tx) error {
		t, err := tokenByHash(ctx, tx, sha256.Sum256([]byte(tok)))
		if err != nil {
			return err
		}
		if t == nil {
			return errTokenInvalid
		}
		if t.RevokedAt != nil {
			return platform.Unauthorized("token_revoked", "This machine's token was revoked. Add it again from Compute.")
		}
		c, err := getComputer(ctx, tx, t.ComputerID, false)
		if err != nil {
			return errTokenInvalid
		}
		if c.Status == StatusGone || c.DeletedAt != nil {
			return platform.Unauthorized("token_revoked", "This machine was removed from FounderOS.")
		}
		if _, err := tx.Exec(ctx, `UPDATE fos_worker_tokens SET last_used_at = $2 WHERE id = $1`, t.ID, s.now()); err != nil {
			return err
		}
		m = platform.Machine{ID: c.ID, WorkspaceID: ws, Name: c.Name, Kind: string(c.Kind), Role: string(c.Role)}
		return nil
	})
	return m, err
}

// MachineByTokenHash is the hash-only lookup. M06 tokens are looked up by
// MachineByToken (the workspace comes from the token), so a bare hash, which
// names no workspace, never matches: there is no cross-workspace query.
func (s *Service) MachineByTokenHash(context.Context, [32]byte) (platform.Machine, error) {
	return platform.Machine{}, platform.ErrMachineNotFound
}

func (s *Service) installInfo() Install {
	base, reachable := strings.TrimRight(s.d.Config.WorkerPublicURL, "/"), true
	if base == "" {
		base, reachable = localAPIBase(), false
	}
	return Install{APIURL: base, Reachable: reachable,
		Command: "curl -fsSL " + base + platform.PrefixWorker + "/install.sh | sh"}
}

// RegisterMachine adds a Mac (POST /machines, §6.4 step 1): an own_machine
// row assigned to the caller, waiting for its first heartbeat, and a token
// shown once. Studio's Register a Mac passes role studio_worker (R1).
func (s *Service) RegisterMachine(ctx context.Context, a Actor, name, plat string, role Role) (MachineResult, error) {
	if role == "" {
		role = RoleGeneral
	}
	if role != RoleGeneral && role != RoleStudioWorker {
		return MachineResult{}, platform.BadRequest("invalid_role", "role is general or studio_worker.")
	}
	return s.registerMachine(ctx, a, name, plat, role)
}

// RegisterReporter adds a usage_reporter Mac for Usage's reporter tokens
// (CR11, W04-10): an admin's call only, since its token pushes into the
// workspace's burn. Compute's own POST /machines can't make one.
func (s *Service) RegisterReporter(ctx context.Context, a Actor, name string) (MachineResult, error) {
	if a.Kind != platform.ActorUser || !a.Role.AtLeast(platform.RoleAdmin) {
		return MachineResult{}, platform.Forbidden("role_required", "Only an owner or an admin can make a reporter token.")
	}
	return s.registerMachine(ctx, a, name, "macos", RoleUsageReporter)
}

func (s *Service) registerMachine(ctx context.Context, a Actor, name, plat string, role Role) (MachineResult, error) {
	name = strings.TrimSpace(name)
	if name == "" || len([]rune(name)) > 60 {
		return MachineResult{}, platform.BadRequest("invalid_name", "A name is 1 to 60 characters.")
	}
	if plat == "" {
		plat = "macos"
	}
	if plat != "macos" {
		return MachineResult{}, platform.BadRequest("invalid_platform", "Only Macs can be added (platform macos).")
	}
	sc, _ := platform.ScopeFrom(ctx)
	var out MachineResult
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('fos_machines'), hashtext($1))`, sc.WorkspaceID.String()); err != nil {
			return err
		}
		n, err := countMachines(ctx, tx)
		if err != nil {
			return err
		}
		if n >= MaxMachines {
			return platform.Conflict("machine_limit", fmt.Sprintf("This workspace already has %d Macs, the most it can hold. Remove one first.", MaxMachines))
		}
		assigned := AssignPerson
		var assignedID *string
		if a.Kind == platform.ActorUser {
			assignedID = &a.ID
		} else {
			assigned = AssignNone
		}
		c, err := insertComputer(ctx, tx, sc.WorkspaceID, newComputer{Kind: KindMac, Role: role, Name: name, Status: StatusWaiting,
			AssignedKind: assigned, AssignedID: assignedID, Platform: &plat, CreatedKind: actorKind(a), CreatedBy: a.ID}, s.now())
		if err != nil {
			return err
		}
		tok, hash, hint := mintToken(sc.WorkspaceID)
		if err := insertToken(ctx, tx, sc.WorkspaceID, c.ID, hash, hint, a.ID, s.now()); err != nil {
			return err
		}
		s.decorate(ctx, c)
		out = MachineResult{Computer: *c, Token: tok, Install: s.installInfo()}
		summary := "Added the Mac " + c.Name + "."
		if role == RoleUsageReporter {
			summary = "Made a usage reporter token for " + c.Name + "."
		}
		_, err = s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicCompute, Type: "computer.created",
			SubjectKind: "computer", SubjectID: c.ID.String(), Summary: summary,
			Data: map[string]any{"computer": c}})
		return err
	})
	return out, err
}

func actorKind(a Actor) string {
	switch a.Kind {
	case platform.ActorUser:
		return "user"
	case platform.ActorAgent:
		return "agent"
	}
	return "system"
}

// canManageToken is §5.6 "Rotate or revoke a token": the Mac's own person,
// or admin and up.
func canManageToken(a Actor, c *Computer) bool {
	if a.Kind == platform.ActorSystem {
		return true
	}
	if a.Kind != platform.ActorUser {
		return false
	}
	if a.Role.AtLeast(platform.RoleAdmin) {
		return true
	}
	return c.Kind == KindMac && c.AssignedKind == AssignPerson && c.AssignedID != nil && *c.AssignedID == a.ID
}

// RotateToken revokes the live token and mints a new one, shown once.
func (s *Service) RotateToken(ctx context.Context, a Actor, id uuid.UUID) (TokenResult, error) {
	var out TokenResult
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		c, err := getComputer(ctx, tx, id, true)
		if err != nil {
			return err
		}
		if !canManageToken(a, c) {
			return platform.Forbidden("role_required", "Only the Mac's owner or an admin can change its token.")
		}
		if c.Kind != KindMac && c.Role != RoleStudioWorker {
			return platform.Conflict("wrong_kind", "Only Macs and studio workers have a machine token.")
		}
		if c.Status == StatusGone {
			return platform.Conflict("state_conflict", "It was removed, so it has no token.")
		}
		tok, hash, hint := mintToken(c.WorkspaceID)
		if err := insertToken(ctx, tx, c.WorkspaceID, c.ID, hash, hint, a.ID, s.now()); err != nil {
			return err
		}
		out = TokenResult{Token: tok, Hint: hint}
		_, err = s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicCompute, Type: "computer.updated",
			SubjectKind: "computer", SubjectID: c.ID.String(), Summary: "Made a new token for " + c.Name + "; the old one stopped working.",
			Data: map[string]any{"id": c.ID, "fields": []string{"token"}}})
		return err
	})
	return out, err
}

// MintWorkerToken mints the token a cloud studio worker boots with (M02
// writes it into the box over Files.Put). It is returned once.
func (s *Service) MintWorkerToken(ctx context.Context, id uuid.UUID) (string, error) {
	r, err := s.RotateToken(ctx, SystemActor("compute.mint_worker_token"), id)
	return r.Token, err
}

// RevokeToken revokes a machine's token. A Mac then goes to gone (its
// watcher gets 401 on the next beat and exits); the row stays for history.
func (s *Service) RevokeToken(ctx context.Context, a Actor, id uuid.UUID) error {
	return s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		c, err := getComputer(ctx, tx, id, true)
		if err != nil {
			return err
		}
		if !canManageToken(a, c) {
			return platform.Forbidden("role_required", "Only the Mac's owner or an admin can revoke its token.")
		}
		n, err := revokeTokens(ctx, tx, c.ID, "revoked", s.now())
		if err != nil {
			return err
		}
		if n == 0 {
			return platform.Conflict("state_conflict", "It has no live token.")
		}
		summary := "Revoked the token for " + c.Name + "."
		if c.Kind == KindMac {
			why, from := "Its token was revoked.", c.Status
			if _, err := setStatus(ctx, tx, c, StatusGone, nil, &why, "action", s.now()); err != nil {
				return err
			}
			summary = "Removed the Mac " + c.Name + "; its token no longer works."
			if err := s.writeStatus(ctx, tx, c, from, "action"); err != nil {
				return err
			}
		}
		_, err = s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicCompute, Type: "computer.updated",
			SubjectKind: "computer", SubjectID: c.ID.String(), Summary: summary,
			Data: map[string]any{"id": c.ID, "fields": []string{"token"}}})
		return err
	})
}

// writeStatus records a computer.status activity row (it reaches SSE after
// commit). from is the status before the change.
func (s *Service) writeStatus(ctx context.Context, tx pgx.Tx, c *Computer, from Status, source string) error {
	_, err := s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicCompute, Type: "computer.status",
		SubjectKind: "computer", SubjectID: c.ID.String(),
		Summary: fmt.Sprintf("%s is %s.", c.Name, strings.ToLower(StatusText(c.Status, c.ProviderStatus))),
		Data:    map[string]any{"id": c.ID, "from": from, "to": c.Status, "provider_status": c.ProviderStatus, "reason": c.StatusReason, "source": source}})
	return err
}

// ---- heartbeat (§5.3) ----

var errBeatTooFast = platform.RateLimited("One heartbeat a second at most.")

// Heartbeat records a machine's beat (the machine comes from RequireWorker's
// scope). A Mac waiting or offline becomes Running; worker.online is sent on
// change only, never per beat.
func (s *Service) Heartbeat(ctx context.Context, hb Heartbeat) (HeartbeatReply, error) {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok || sc.Actor != platform.ActorMachine {
		return HeartbeatReply{}, platform.Unauthorized("machine_token_required", "This route needs a machine token.")
	}
	now := s.now()
	s.mu.Lock()
	if last, ok := s.lastBeat[sc.MachineID]; ok && now.Sub(last) < time.Second {
		s.mu.Unlock()
		return HeartbeatReply{}, errBeatTooFast
	}
	s.lastBeat[sc.MachineID] = now
	s.mu.Unlock()

	caps := []string{}
	for _, c := range hb.Caps {
		if contains([]string{"edit", "train", "render", "grade", "post"}, c) && !contains(caps, c) {
			caps = append(caps, c)
		}
	}
	failing := hb.SelfCheck.Failing
	if failing == nil {
		failing = []string{}
	}
	selfCheck := SelfCheck{OK: hb.SelfCheck.OK && len(failing) == 0, Failing: failing}
	var reply HeartbeatReply
	var cameOnline bool
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		c, err := getComputer(ctx, tx, sc.MachineID, true)
		if err != nil {
			return err
		}
		wasOnline := workerOnline(c, now)
		var cpu, mem *int
		if c.Kind == KindMac {
			if hb.Resources.CPUCount > 0 {
				cpu = &hb.Resources.CPUCount
			}
			if hb.Resources.MemoryMB > 0 {
				mem = &hb.Resources.MemoryMB
			}
		}
		sc, _ := jsonOf(selfCheck)
		if _, err := tx.Exec(ctx, `UPDATE fos_computers SET last_seen_at = $2, caps = $3, bundle_version = $4,
			self_check = $5, running_job_id = $6, platform = coalesce($7, platform), hostname = coalesce($8, hostname),
			cpu_count = coalesce($9, cpu_count), memory_mb = coalesce($10, memory_mb),
			idle_since = CASE WHEN $6::uuid IS NULL AND running_job_id IS NOT NULL THEN $2 ELSE idle_since END
			WHERE id = $1`, c.ID, now, caps, nullable(hb.BundleVersion), sc, hb.RunningJobID,
			nullable(hb.Platform), nullable(hb.Hostname), cpu, mem); err != nil {
			return err
		}
		if c.Kind == KindMac && (c.Status == StatusWaiting || c.Status == StatusOffline) {
			from := c.Status
			if _, err := setStatus(ctx, tx, c, StatusRunning, nil, nil, "heartbeat", now); err != nil {
				return err
			}
			if err := s.writeStatus(ctx, tx, c, from, "heartbeat"); err != nil {
				return err
			}
		}
		if !wasOnline {
			cameOnline = true
			if _, err := s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicCompute, Type: "worker.online",
				SubjectKind: "computer", SubjectID: c.ID.String(), Summary: c.Name + " is online.",
				Data: map[string]any{"id": c.ID, "last_seen_at": now}}); err != nil {
				return err
			}
		}
		reply = HeartbeatReply{ComputerID: c.ID, Status: c.Status, NextBeatMS: int(BeatInterval / time.Millisecond), ServerTime: now}
		return nil
	})
	if err != nil {
		return reply, err
	}
	s.mu.Lock()
	b := append(s.beats[sc.MachineID], Beat{At: now, OK: selfCheck.OK, Failing: failing})
	if len(b) > 40 {
		b = b[len(b)-40:]
	}
	s.beats[sc.MachineID] = b
	if cameOnline {
		s.online[sc.MachineID] = true
	}
	s.mu.Unlock()
	return reply, nil
}

// ---- viewer (§6.3) ----

// Viewer mints a fresh desktop link for a running cloud computer. It is never
// cached or logged: the URL carries a credential.
func (s *Service) Viewer(ctx context.Context, a Actor, id uuid.UUID) (Viewer, error) {
	c, err := s.load(ctx, id)
	if err != nil {
		return Viewer{}, err
	}
	if err := s.mayOperate(a, c, ActOpen); err != nil {
		return Viewer{}, err
	}
	if r := refusal(c, ActOpen, s.configured(ctx)); r != nil {
		return Viewer{}, refusalError(r)
	}
	e, err := s.client().ComputerEmbed(ctx, *c.ProviderID)
	if err != nil {
		return Viewer{}, providerError(err)
	}
	return s.viewerFrom(ctx, e, s.now())
}

func (s *Service) viewerFrom(ctx context.Context, e miosa.Embed, now time.Time) (Viewer, error) {
	u, err := url.Parse(e.URL)
	if err != nil || u.Host == "" || !s.hostAllowed(ctx, u) {
		host := ""
		if u != nil {
			host = u.Hostname()
		}
		return Viewer{}, (&platform.Error{Status: 502, Code: "viewer_host_refused",
			Message: "FounderOS Compute sent a desktop link on a host FounderOS doesn't allow (" + host + ")."}).WithDetail(map[string]any{"host": host})
	}
	exp := now.Add(55 * time.Minute)
	if t, err := time.Parse(time.RFC3339, e.ExpiresAt); err == nil && t.After(now) {
		exp = t
	}
	return Viewer{URL: e.URL, Host: u.Hostname(), ExpiresAt: exp, RenewAt: renewAt(exp, now)}, nil
}

// renewAt is max(expires_at - 5 min, now + 30 s) (GladOS).
func renewAt(exp, now time.Time) time.Time {
	r := exp.Add(-5 * time.Minute)
	if floor := now.Add(30 * time.Second); r.Before(floor) {
		return floor
	}
	return r
}

// hostAllowed checks the viewer link: https on FOS_COMPUTE_EMBED_HOSTS
// ("*." matches one or more labels), or the API's own fake desktop page
// while the MIOSA fake is on.
func (s *Service) hostAllowed(ctx context.Context, u *url.URL) bool {
	host := strings.ToLower(u.Hostname())
	if s.d.Clients.UseFake(ctx, "miosa") && s.fakeDesktop != "" {
		if fu, err := url.Parse(s.fakeDesktop); err == nil && u.Scheme == fu.Scheme && u.Host == fu.Host {
			return true
		}
	}
	if u.Scheme != "https" {
		return false
	}
	for _, p := range s.embedHosts {
		if strings.HasPrefix(p, "*.") {
			if strings.HasSuffix(host, p[1:]) && len(host) > len(p)-1 {
				return true
			}
		} else if host == p {
			return true
		}
	}
	return false
}

// ---- errors ----

func refusalError(r *refused) error {
	switch r.code {
	case "not_configured":
		return platform.NotConfigured("FounderOS Compute", SetupHref)
	case "wrong_kind", "not_live", "state_conflict":
		return platform.Conflict(r.code, r.msg)
	}
	return platform.Conflict("state_conflict", r.msg)
}

// providerError maps a MIOSA client error onto §5.1, in MIOSA's own words
// with the vendor name scrubbed.
func providerError(err error) error {
	if err == nil {
		return nil
	}
	var me *miosa.Error
	hasME := errors.As(err, &me)
	var pe *platform.Error
	if !errors.As(err, &pe) {
		return platform.UpstreamFailed("FounderOS Compute", errors.New(Scrub(err.Error())))
	}
	switch {
	case pe.Status == 503:
		return platform.NotConfigured("FounderOS Compute", SetupHref)
	case pe.Status == 422:
		msg := Scrub(pe.Message)
		if pe.Code == "miosa_credits" || (hasME && me.Status == 402) {
			msg = "Not enough compute credits."
		}
		return &platform.Error{Status: 422, Code: "provider_refused", Message: msg, Cause: err}
	case pe.Status == 404:
		return platform.NotFound()
	case pe.Status == 429:
		return platform.RateLimited("FounderOS Compute is busy; try again shortly.")
	case pe.Status >= 500:
		detail := map[string]any{"provider_status": nil, "provider_code": nil, "request_id": nil}
		msg := "FounderOS Compute didn't answer."
		if hasME {
			detail = map[string]any{"provider_status": me.Status, "provider_code": me.Code, "request_id": me.RequestID}
			if me.Message != "" {
				msg = "FounderOS Compute didn't answer: " + Scrub(me.Message)
			}
		} else if pe.Cause != nil {
			msg = "FounderOS Compute didn't answer: " + Scrub(pe.Cause.Error())
		}
		return (&platform.Error{Status: 502, Code: "miosa_error", Message: msg, Cause: err}).WithDetail(detail)
	}
	return pe
}

func jsonOf(v any) ([]byte, error) { return json.Marshal(v) }
