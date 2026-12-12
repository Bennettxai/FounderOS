package settings

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/storage"
	"github.com/rhl/businessos-backend/internal/security"
)

// setupCacheTTL is how long an evaluation is reused (§6 fos-bringup-eval).
const setupCacheTTL = 60 * time.Second

// setupTopics are the event topics whose activity can change an auto step.
var setupTopics = []string{"connections", "agents", "compute", "usage", "activity", "settings"}

type setupCacheEntry struct {
	at      time.Time
	marker  int64
	results map[string]stepResult
}

type stepResult struct {
	ok     bool
	detail string
}

func (s *Service) forgetSetup(ws uuid.UUID) { s.setupCache.Delete(ws) }

// registerOwnSteps adds M12's own bring-up steps (§6 table).
func (s *Service) registerOwnSteps() {
	s.steps = append(s.steps,
		Step{ID: "foundation.encryption", Phase: 1, Kind: StepAuto, Required: true, Module: Module,
			Title:  "Encryption key works",
			Detail: "TOKEN_ENCRYPTION_KEY is set and an encrypt and decrypt round trip passes.",
			Why:    "Every saved service key is sealed with it. Without it no key can be stored.",
			Href:   "/settings/setup", Verify: s.verifyEncryption},
		Step{ID: "foundation.storage", Phase: 1, Kind: StepAuto, Required: true, Module: Module,
			Title:  "Media storage works",
			Detail: "A probe file can be written, read back and deleted.",
			Why:    "Logos, renders and uploads live there.",
			Href:   "/settings/setup", Verify: s.verifyStorage},
		Step{ID: "foundation.links", Phase: 1, Kind: StepAuto, Required: true, Module: Module,
			Title:  "Service links are healthy",
			Detail: "This workspace is linked to its brain, content and compute workspaces.",
			Why:    "Each module reaches its service through these links.",
			Href:   "/connections", Verify: s.verifyLinks},
		Step{ID: "foundation.profile", Phase: 1, Kind: StepAuto, Required: true, Module: Module,
			Title:  "Business profile confirmed",
			Detail: "Built from Gmail or written by hand, then confirmed.",
			Why:    "Agents use it to know what the business does.",
			Href:   "/settings", Verify: s.verifyProfile},
		Step{ID: "foundation.departments", Phase: 1, Kind: StepAuto, Required: true, Module: Module,
			Title:  "At least one department",
			Detail: "Name the parts of the business agents work in.",
			Why:    "Agents, people and the knowledge tree hang off departments.",
			Href:   "/settings", Verify: s.verifyDepartments},
		Step{ID: "team.second_member", Phase: 3, Kind: StepAuto, Required: false, Module: Module,
			Title:  "A second person joined",
			Detail: "Invite someone from People.",
			Why:    "Approvals and reviews work best with two people.",
			Href:   "/settings/people", Verify: s.verifySecondMember},
		Step{ID: "manual.recovery", Phase: 4, Kind: StepManual, Required: true, Module: Module,
			Title:  "Encryption key stored safely",
			Detail: "TOKEN_ENCRYPTION_KEY is stored somewhere safe. Losing it makes every saved key unreadable.",
			Why:    "There is no way to recover keys without it."},
		Step{ID: "manual.backup", Phase: 4, Kind: StepManual, Required: false, Module: Module,
			Title:  "Backups are running",
			Detail: "Postgres data and FOS_STORAGE_DIR are backed up.",
			Why:    "A lost disk otherwise loses the workspace."},
		Step{ID: "manual.oauth_apps", Phase: 4, Kind: StepManual, Required: false, Module: Module,
			Title:  "OAuth apps exist",
			Detail: "OAuth apps exist for the providers you use, with their redirect URIs set.",
			Why:    "Google and other sign-ins need them."},
	)
}

func (s *Service) verifyEncryption(ctx context.Context) (bool, string, error) {
	key := s.d.Config.TokenEncryptionKey
	if key == "" {
		return false, "TOKEN_ENCRYPTION_KEY is not set.", nil
	}
	te, err := security.NewTokenEncryption(key)
	if err != nil {
		return false, "TOKEN_ENCRYPTION_KEY is not a valid key: " + err.Error(), nil
	}
	sealed, err := te.Encrypt("founderos-probe")
	if err != nil {
		return false, "Encrypting failed: " + err.Error(), nil
	}
	plain, err := te.Decrypt(sealed)
	if err != nil || plain != "founderos-probe" {
		return false, "The round trip didn't give the same text back.", nil
	}
	return true, "", nil
}

func (s *Service) verifyStorage(ctx context.Context) (bool, string, error) {
	st := s.store()
	if st == nil {
		return false, "Media storage is not set up.", nil
	}
	key, err := storage.Key(scope(ctx).WorkspaceID, "settings", "probe", "check.txt")
	if err != nil {
		return false, err.Error(), nil
	}
	body := []byte("founderos storage probe")
	if _, err := st.Put(ctx, key, bytes.NewReader(body), storage.PutOptions{ContentType: "text/plain"}); err != nil {
		return false, "Writing failed: " + err.Error(), nil
	}
	if o, err := st.Stat(ctx, key); err != nil || o.Size != int64(len(body)) {
		return false, "Reading back failed.", nil
	}
	rc, _, err := st.Get(ctx, key, nil)
	if err != nil {
		return false, "Reading back failed: " + err.Error(), nil
	}
	got, _ := io.ReadAll(rc)
	rc.Close()
	if !bytes.Equal(got, body) {
		return false, "The probe read back differently.", nil
	}
	if err := st.Delete(ctx, key); err != nil {
		return false, "Deleting failed: " + err.Error(), nil
	}
	return true, "", nil
}

func (s *Service) verifyLinks(ctx context.Context) (bool, string, error) {
	var state string
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		state, err = serviceLinkState(ctx, tx, scope(ctx).WorkspaceID)
		return err
	})
	switch {
	case err != nil:
		return false, "", err
	case state == "":
		return false, "This workspace has no service links yet.", nil
	case state != "ok":
		return false, "Service links are " + state + ".", nil
	}
	return true, "", nil
}

func (s *Service) verifyProfile(ctx context.Context) (bool, string, error) {
	var ok bool
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		row, found, err := getProfileRow(ctx, tx, scope(ctx).WorkspaceID)
		ok = found && row.ProfileConfirmedAt != nil
		return err
	})
	if err != nil || ok {
		return ok, "", err
	}
	return false, "No business profile is confirmed yet.", nil
}

func (s *Service) verifyDepartments(ctx context.Context) (bool, string, error) {
	var n int
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		n, err = departmentCount(ctx, tx, scope(ctx).WorkspaceID)
		return err
	})
	if err != nil || n > 0 {
		return n > 0, "", err
	}
	return false, "No departments yet.", nil
}

func (s *Service) verifySecondMember(ctx context.Context) (bool, string, error) {
	var n int
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		n, err = activeMemberCount(ctx, tx, scope(ctx).WorkspaceID)
		return err
	})
	if err != nil || n >= 2 {
		return n >= 2, "", err
	}
	return false, "Only one person is in this workspace.", nil
}

func (s *Service) findStep(id string) (Step, bool) {
	for _, st := range s.Steps() {
		if st.ID == id {
			return st, true
		}
	}
	return Step{}, false
}

// evaluate runs every auto step's live check, reusing a fresh cache entry
// (60 s, and only while no activity on the topics that matter has landed).
func (s *Service) evaluate(ctx context.Context, steps []Step) (map[string]stepResult, error) {
	ws := scope(ctx).WorkspaceID
	var marker int64
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		marker, err = latestActivityID(ctx, tx, ws, setupTopics)
		return err
	}); err != nil {
		return nil, err
	}
	if v, ok := s.setupCache.Load(ws); ok {
		e := v.(setupCacheEntry)
		if e.marker == marker && time.Since(e.at) < setupCacheTTL {
			return e.results, nil
		}
	}
	out := map[string]stepResult{}
	for _, st := range steps {
		if st.Kind != StepAuto {
			continue
		}
		ok, detail, err := safeVerify(ctx, st)
		if err != nil {
			ok, detail = false, err.Error()
		}
		out[st.ID] = stepResult{ok: ok, detail: detail}
	}
	s.setupCache.Store(ws, setupCacheEntry{at: time.Now(), marker: marker, results: out})
	return out, nil
}

func safeVerify(ctx context.Context, st Step) (ok bool, detail string, err error) {
	defer func() {
		if r := recover(); r != nil {
			ok, detail, err = false, "", fmt.Errorf("the %s check crashed: %v", st.ID, r)
		}
	}()
	vctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	return st.Verify(vctx)
}

// GetSetup is GET /settings/setup. When every required step is verified or
// marked, checklist_completed_at is set once and stays (a later regression
// shows the step Open with regressed true, but completion stays recorded).
func (s *Service) GetSetup(ctx context.Context) (Setup, error) {
	sc := scope(ctx)
	steps := s.Steps()
	results, err := s.evaluate(ctx, steps)
	if err != nil {
		return Setup{}, err
	}
	var marks map[string]markRow
	var ob onboardingRow
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if marks, err = setupMarks(ctx, tx, sc.WorkspaceID); err != nil {
			return err
		}
		ob, _, err = getOnboarding(ctx, tx, sc.WorkspaceID, false)
		return err
	}); err != nil {
		return Setup{}, err
	}
	out := Setup{}
	byPhase := map[int]*PhaseView{}
	for _, st := range steps {
		v := StepView{ID: st.ID, Title: st.Title, Detail: st.Detail, Why: st.Why, Kind: st.Kind, Required: st.Required, Module: st.Module, Status: StatusOpen}
		if st.Href != "" {
			h := st.Href
			v.Href = &h
		}
		if st.SetupSlug != "" {
			sl := st.SetupSlug
			v.SetupSlug = &sl
		}
		if st.Kind == StepAuto {
			r := results[st.ID]
			if r.ok {
				v.Status = StatusVerified
			} else if r.detail != "" {
				d := r.detail
				v.Check = &d
			}
		} else if _, ok := marks[st.ID]; ok {
			v.Status = StatusMarked
		}
		switch v.Status {
		case StatusVerified:
			out.Totals.Verified++
		case StatusMarked:
			out.Totals.Marked++
		default:
			out.Totals.Open++
			if st.Required {
				out.Totals.RequiredOpen++
			}
		}
		out.Totals.Total++
		p := byPhase[st.Phase]
		if p == nil {
			p = &PhaseView{N: st.Phase, Title: PhaseTitles[st.Phase], Steps: []StepView{}}
			byPhase[st.Phase] = p
		}
		p.Steps = append(p.Steps, v)
	}
	for n := 1; n <= 4; n++ {
		if p := byPhase[n]; p != nil {
			out.Phases = append(out.Phases, *p)
		}
	}
	out.CompletedAt = ob.ChecklistCompletedAt
	if out.Totals.RequiredOpen == 0 && out.CompletedAt == nil {
		now := s.now()
		var first bool
		if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			var err error
			first, err = setChecklistCompleted(ctx, tx, sc.WorkspaceID, now, sc.UserID)
			if err != nil || !first {
				return err
			}
			return s.activity(ctx, tx, "bringup_complete", "workspace", sc.WorkspaceID.String(), "Bring-up checklist complete", nil)
		}); err != nil {
			return Setup{}, err
		}
		out.CompletedAt = &now
	}
	out.Regressed = out.CompletedAt != nil && out.Totals.RequiredOpen > 0
	return out, nil
}

// MarkStep is POST /settings/setup/steps/:id/mark (admin): manual steps only.
func (s *Service) MarkStep(ctx context.Context, id string) error {
	sc := scope(ctx)
	st, ok := s.findStep(id)
	if !ok {
		return platform.NotFound()
	}
	if st.Kind == StepAuto {
		return platform.Conflict("auto_step", "This step checks itself.")
	}
	return s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if err := putMark(ctx, tx, sc.WorkspaceID, id, sc.UserID); err != nil {
			return err
		}
		return s.activity(ctx, tx, "step_marked", "setup_step", id, "Marked done: "+st.Title, nil)
	})
}

// UnmarkStep is DELETE /settings/setup/steps/:id/mark (admin).
func (s *Service) UnmarkStep(ctx context.Context, id string) error {
	sc := scope(ctx)
	st, ok := s.findStep(id)
	if !ok {
		return platform.NotFound()
	}
	if st.Kind == StepAuto {
		return platform.Conflict("auto_step", "This step checks itself.")
	}
	return s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if err := dropMark(ctx, tx, sc.WorkspaceID, id); err != nil {
			return err
		}
		return s.activity(ctx, tx, "step_unmarked", "setup_step", id, "Unmarked: "+st.Title, nil)
	})
}

// SetupStatus is the agent tool's summary: totals and the open required steps.
func (s *Service) SetupStatus(ctx context.Context) (SetupTotals, []string, error) {
	st, err := s.GetSetup(ctx)
	if err != nil {
		return SetupTotals{}, nil, err
	}
	var open []string
	for _, p := range st.Phases {
		for _, v := range p.Steps {
			if v.Required && v.Status == StatusOpen {
				open = append(open, v.Title)
			}
		}
	}
	return st.Totals, open, nil
}
