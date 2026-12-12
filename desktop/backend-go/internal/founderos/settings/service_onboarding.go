package settings

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"sync"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// ScanMaxEmails is how many recent emails the upstream scan reads.
const ScanMaxEmails = 250

func stepIndex(step string) int { return slices.Index(OnboardingSteps, step) }

func (s *Service) needs(ctx context.Context) OnboardingNeeds {
	s.mu.RLock()
	sc, pr := s.scanner, s.profiler
	s.mu.RUnlock()
	return OnboardingNeeds{
		Gmail: sc != nil && s.connection(ctx, "gmail").Usable,
		LLM:   pr != nil && s.connection(ctx, "llm").Usable,
	}
}

func (s *Service) onboardingView(ctx context.Context, r onboardingRow) Onboarding {
	out := Onboarding{Step: r.Step, Skipped: r.Skipped, ScanState: r.ScanState, ScanError: r.ScanError, Needs: s.needs(ctx), CompletedAt: r.CompletedAt}
	if out.Skipped == nil {
		out.Skipped = []string{}
	}
	if len(r.ProfileDraft) > 0 {
		if bp, err := ParseBusinessProfile(r.ProfileDraft); err == nil {
			out.ProfileDraft = &bp
		}
	}
	return out
}

// GetOnboarding is GET /settings/onboarding. A workspace with no row is at
// the first step.
func (s *Service) GetOnboarding(ctx context.Context) (Onboarding, error) {
	var r onboardingRow
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		r, _, err = getOnboarding(ctx, tx, scope(ctx).WorkspaceID, false)
		return err
	})
	if err != nil {
		return Onboarding{}, err
	}
	return s.onboardingView(ctx, r), nil
}

// OnboardingStep is POST /settings/onboarding/step (owner). Sending the
// current step finishes it (or skips it) and moves to the next one; sending an
// earlier step goes back to it ("Run onboarding again"); a later step is a
// 409. The workspace step can't be skipped.
func (s *Service) OnboardingStep(ctx context.Context, step string, skip bool) (Onboarding, error) {
	sc := scope(ctx)
	idx := stepIndex(step)
	if idx < 0 || step == "done" {
		return Onboarding{}, platform.BadRequest("invalid_step", "Step must be workspace, profile, departments, connections or team.")
	}
	if skip && step == "workspace" {
		return Onboarding{}, platform.BadRequest("not_skippable", "The workspace step can't be skipped.")
	}
	var r onboardingRow
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if err := ensureOnboarding(ctx, tx, sc.WorkspaceID, sc.UserID); err != nil {
			return err
		}
		var err error
		r, _, err = getOnboarding(ctx, tx, sc.WorkspaceID, true)
		if err != nil {
			return err
		}
		cur := stepIndex(r.Step)
		switch {
		case idx > cur:
			return platform.Conflict("onboarding_order", fmt.Sprintf("Finish the %s step first.", r.Step))
		case idx < cur:
			r.Step = step
		default:
			r.Skipped = slices.DeleteFunc(r.Skipped, func(x string) bool { return x == step })
			if skip {
				r.Skipped = append(r.Skipped, step)
			}
			r.Step = OnboardingSteps[idx+1]
		}
		return setOnboardingStep(ctx, tx, sc.WorkspaceID, r.Step, r.Skipped)
	})
	if err != nil {
		return Onboarding{}, err
	}
	return s.onboardingView(ctx, r), nil
}

// ConfirmProfile is PUT /settings/onboarding/profile (owner): the draft (as
// edited) becomes the workspace's business profile.
func (s *Service) ConfirmProfile(ctx context.Context, raw json.RawMessage) (Profile, error) {
	sc := scope(ctx)
	bp, err := ParseBusinessProfile(raw)
	if err != nil {
		return Profile{}, err
	}
	b, _ := json.Marshal(bp)
	err = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		ob, _, err := getOnboarding(ctx, tx, sc.WorkspaceID, false)
		if err != nil {
			return err
		}
		source := "manual"
		if ob.ScanState == ScanReady && len(ob.ProfileDraft) > 0 {
			source = "gmail"
		}
		row, found, err := getProfileRow(ctx, tx, sc.WorkspaceID)
		if err != nil {
			return err
		}
		if !found {
			row.Timezone = "UTC"
		}
		now := s.now()
		row.BusinessProfile, row.ProfileSource, row.ProfileConfirmedAt = b, &source, &now
		if err := putProfileRow(ctx, tx, sc.WorkspaceID, row, sc.UserID); err != nil {
			return err
		}
		s.forgetSetup(sc.WorkspaceID)
		return s.activity(ctx, tx, "profile_updated", "workspace", sc.WorkspaceID.String(), "Business profile confirmed ("+source+")", map[string]string{"source": source})
	})
	if err != nil {
		return Profile{}, err
	}
	return s.GetProfile(ctx)
}

// CompleteOnboarding is POST /settings/onboarding/complete (owner). Upstream's
// complete-onboarding flag is set too, so both agree.
func (s *Service) CompleteOnboarding(ctx context.Context) error {
	sc := scope(ctx)
	return s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if err := ensureOnboarding(ctx, tx, sc.WorkspaceID, sc.UserID); err != nil {
			return err
		}
		if err := completeOnboarding(ctx, tx, sc.WorkspaceID, s.now()); err != nil {
			return err
		}
		if err := upstreamOnboardingComplete(ctx, tx); err != nil {
			return err
		}
		return s.activity(ctx, tx, "onboarding_complete", "workspace", sc.WorkspaceID.String(), "Onboarding finished", nil)
	})
}

// ---- the scan ----

func (s *Service) scanParts() (Scanner, Profiler) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.scanner, s.profiler
}

// scanEstimate is the 412 statement's cost; nil when the price isn't known.
func (s *Service) scanEstimate(ctx context.Context) (*float64, error) {
	_, pr := s.scanParts()
	ws := scope(ctx).WorkspaceID
	in := ScanInput{Emails: ScanMaxEmails}
	_ = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		in.Workspace, _, _, _ = workspaceInfo(ctx, tx, ws)
		return nil
	})
	return pr.Estimate(ctx, in)
}

// StartScan is POST /settings/onboarding/scan (owner, spend). Without Gmail or
// a model it is 503 not_configured; without confirm, 412 with the estimate;
// while one runs, 409. Then the job runs in the background and streams.
func (s *Service) StartScan(ctx context.Context, confirm bool) (uuid.UUID, error) {
	sc := scope(ctx)
	scanner, profiler := s.scanParts()
	needs := s.needs(ctx)
	if !needs.Gmail || scanner == nil {
		return uuid.Nil, platform.NotConfigured("Gmail", "/connections#gmail")
	}
	if !needs.LLM || scanner == nil || profiler == nil {
		return uuid.Nil, platform.NotConfigured("The model", "/connections#llm")
	}
	var cur onboardingRow
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		cur, _, err = getOnboarding(ctx, tx, sc.WorkspaceID, false)
		return err
	}); err != nil {
		return uuid.Nil, err
	}
	if cur.ScanState == ScanRunning {
		return uuid.Nil, platform.Conflict("scan_running", "A scan is already running.")
	}
	cents, err := s.scanEstimate(ctx)
	if err != nil {
		return uuid.Nil, platform.UpstreamFailed("The model", err)
	}
	if !confirm {
		msg := "Reading your recent Gmail and building the profile uses one model call. Its cost is not given for this model."
		if cents != nil {
			msg = fmt.Sprintf("Reading your recent Gmail and building the profile costs about %s in model spend.", formatCents(*cents))
		}
		return uuid.Nil, platform.ConfirmRequired(msg).WithDetail(map[string]any{"estimate_cents": cents})
	}
	job := uuid.New()
	err = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if err := ensureOnboarding(ctx, tx, sc.WorkspaceID, sc.UserID); err != nil {
			return err
		}
		row, _, err := getOnboarding(ctx, tx, sc.WorkspaceID, true)
		if err != nil {
			return err
		}
		if row.ScanState == ScanRunning {
			return platform.Conflict("scan_running", "A scan is already running.")
		}
		return setScan(ctx, tx, sc.WorkspaceID, ScanRunning, nil, &job, nil, nil)
	})
	if err != nil {
		return uuid.Nil, err
	}
	s.scans.reset(sc.WorkspaceID)
	jctx := platform.WithScope(context.WithoutCancel(ctx), platform.Scope{WorkspaceID: sc.WorkspaceID, Actor: platform.ActorUser, UserID: sc.UserID, Role: sc.Role})
	s.jobs.Add(1)
	go func() {
		defer s.jobs.Done()
		s.runScan(jctx, scanner, profiler)
	}()
	return job, nil
}

func formatCents(c float64) string {
	if c < 1 {
		return "under 1 cent"
	}
	return fmt.Sprintf("$%.2f", c/100)
}

// runScan is the fos-onboarding-scan job: the upstream Gmail scan for the
// owner, then one model call over aggregates only, schema-checked with one
// retry on invalid output.
func (s *Service) runScan(ctx context.Context, scanner Scanner, profiler Profiler) {
	sc := scope(ctx)
	fail := func(code string, err error) {
		msg := err.Error()
		if len(msg) > 2000 {
			msg = msg[:2000]
		}
		_ = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			return setScan(ctx, tx, sc.WorkspaceID, ScanFailed, &msg, nil, nil, nil)
		})
		s.scans.publish(sc.WorkspaceID, ScanEvent{Event: "scan.failed", Data: map[string]string{"code": code, "message": msg}})
	}
	session, err := scanner.Scan(ctx, sc.UserID, func(read int, total *int) {
		s.scans.publish(sc.WorkspaceID, ScanEvent{Event: "scan.progress", Data: map[string]any{"read": read, "total": total}})
	})
	if err != nil {
		fail("gmail_failed", fmt.Errorf("Gmail scan failed: %w", err))
		return
	}
	var in ScanInput
	err = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		a, err := myScanAggregates(ctx, tx, session)
		if err != nil {
			return err
		}
		name, _, _, _ := workspaceInfo(ctx, tx, sc.WorkspaceID)
		in = ScanInput{Emails: a.Emails, SenderDomains: a.SenderDomains, Tools: a.Tools, Topics: a.Topics, Categories: a.Categories, FirstAt: a.FirstAt, LastAt: a.LastAt, Workspace: name}
		return setScan(ctx, tx, sc.WorkspaceID, ScanRunning, nil, nil, &session, nil)
	})
	if err != nil {
		fail("aggregate_failed", err)
		return
	}
	s.scans.publish(sc.WorkspaceID, ScanEvent{Event: "scan.progress", Data: map[string]any{"read": in.Emails, "total": in.Emails, "phase": "Building your profile"}})
	var bp BusinessProfile
	var lastErr error
	for attempt := 0; attempt < 2; attempt++ {
		raw, err := profiler.Profile(ctx, in)
		if err != nil {
			fail("model_failed", fmt.Errorf("The model failed: %w", err))
			return
		}
		bp, lastErr = ParseBusinessProfile(raw)
		if lastErr == nil {
			break
		}
	}
	if lastErr != nil {
		fail("invalid_profile", errors.New("The model's profile didn't match the schema twice. Write it by hand, or try again."))
		return
	}
	draft, _ := json.Marshal(bp)
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if err := setScan(ctx, tx, sc.WorkspaceID, ScanReady, nil, nil, nil, draft); err != nil {
			return err
		}
		return s.activity(ctx, tx, "profile_drafted", "workspace", sc.WorkspaceID.String(), fmt.Sprintf("Profile drafted from %d emails", in.Emails), nil)
	}); err != nil {
		fail("save_failed", err)
		return
	}
	s.scans.publish(sc.WorkspaceID, ScanEvent{Event: "scan.profile_ready", Data: map[string]any{"draft": bp}})
}

// ScanEvent is one SSE event of GET /settings/onboarding/scan/stream.
type ScanEvent struct {
	Event string
	Data  any
}

// scanBroker keeps each workspace's scan events (replayed to a late
// subscriber) and fans them out.
type scanBroker struct {
	mu   sync.Mutex
	log  map[uuid.UUID][]ScanEvent
	subs map[uuid.UUID]map[chan ScanEvent]struct{}
}

func newScanBroker() *scanBroker {
	return &scanBroker{log: map[uuid.UUID][]ScanEvent{}, subs: map[uuid.UUID]map[chan ScanEvent]struct{}{}}
}

func (b *scanBroker) reset(ws uuid.UUID) {
	b.mu.Lock()
	b.log[ws] = nil
	b.mu.Unlock()
}

func (b *scanBroker) publish(ws uuid.UUID, ev ScanEvent) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if len(b.log[ws]) < 1000 {
		b.log[ws] = append(b.log[ws], ev)
	}
	for c := range b.subs[ws] {
		select {
		case c <- ev:
		default:
		}
	}
}

// subscribe returns the events so far and a channel for the rest.
func (b *scanBroker) subscribe(ws uuid.UUID) ([]ScanEvent, chan ScanEvent, func()) {
	b.mu.Lock()
	defer b.mu.Unlock()
	c := make(chan ScanEvent, 64)
	if b.subs[ws] == nil {
		b.subs[ws] = map[chan ScanEvent]struct{}{}
	}
	b.subs[ws][c] = struct{}{}
	past := append([]ScanEvent(nil), b.log[ws]...)
	return past, c, func() {
		b.mu.Lock()
		delete(b.subs[ws], c)
		b.mu.Unlock()
	}
}
