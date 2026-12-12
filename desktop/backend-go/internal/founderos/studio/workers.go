package studio

import (
	"context"
	"fmt"
	"math"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// capsFor is what a machine needs for a job kind (§6.1).
func capsFor(kind string) []string {
	switch kind {
	case "grade":
		return []string{"grade"}
	case "skill_train", "skill_revise":
		return []string{"train"}
	case "footage_index":
		return []string{"render"}
	}
	return []string{"edit", "render"}
}

func missing(need, have []string) []string {
	out := []string{}
	for _, n := range need {
		found := false
		for _, h := range have {
			if h == n {
				found = true
			}
		}
		if !found {
			out = append(out, n)
		}
	}
	return out
}

func (w workerRow) online(now time.Time) bool {
	return w.LastSeenAt != nil && now.Sub(*w.LastSeenAt) <= OnlineWindow
}

// expectedRelease is what this worker should run: the fake release for a
// fake worker, Go's release otherwise.
func (s *Service) expectedRelease(w workerRow) string {
	if w.Fake {
		return FakeRelease()
	}
	return s.env.Release()
}

// derive fills the §6.5 worker state and the display fields.
func (s *Service) derive(w *workerRow, now time.Time) {
	w.Online = w.online(now)
	busy := w.CurrentJobID != nil
	switch {
	case w.Status == "asleep":
		w.State = "asleep"
	case w.Status == "stopped":
		w.State = "stopped"
	case w.Status == "stopping" || (w.Paused && busy):
		w.State = "stopping"
	case w.Kind == "cloud" && w.Status == "error" && w.BootLog != nil:
		w.State = "failed"
	case w.Kind == "cloud" && (w.Status == "making" || w.Status == "starting" || (w.SetupStep > 0 && w.SetupStep < 7)):
		w.State = "starting"
	case !w.Online:
		w.State = "offline"
	case busy:
		w.State = "busy"
	default:
		w.State = "idle"
	}
	w.Behind = s.env.ShaSet && w.BundleVersion != nil && *w.BundleVersion != s.expectedRelease(*w)
	w.MissingCaps = missing(capsFor("start_edit"), w.Caps)
	if w.Caps == nil {
		w.Caps = []string{}
	}
	switch {
	case w.Kind == "mac":
		w.RateText = "No compute cost"
	case w.CentsPerHour != nil:
		w.RateText = fmt.Sprintf("about $%.2f/h", *w.CentsPerHour/100)
	default:
		w.RateText = "Rate not given"
	}
}

func (s *Service) workerByComputer(ctx context.Context, tx pgx.Tx, computer uuid.UUID) (Worker, error) {
	w, err := getWorkerByComputer(ctx, tx, computer)
	if err != nil {
		return Worker{}, err
	}
	s.derive(&w, s.now())
	return w.Worker, nil
}

func (s *Service) loadWorker(ctx context.Context, tx pgx.Tx, id uuid.UUID) (workerRow, error) {
	w, err := getWorker(ctx, tx, id)
	if err != nil {
		return w, err
	}
	s.derive(&w, s.now())
	return w, nil
}

func (s *Service) workers(ctx context.Context, tx pgx.Tx) ([]workerRow, error) {
	ws, err := listWorkers(ctx, tx)
	if err != nil {
		return nil, err
	}
	now := s.now()
	for i := range ws {
		s.derive(&ws[i], now)
	}
	return ws, nil
}

// ListWorkers is GET /workers.
func (s *Service) ListWorkers(ctx context.Context) (WorkerList, error) {
	a := actorFrom(ctx)
	out := WorkerList{Items: []Worker{}}
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		ws, err := s.workers(ctx, tx)
		if err != nil {
			return err
		}
		var cents float64
		known := false
		for _, w := range ws {
			if !a.atLeast(platform.RoleManager) {
				w.BootLog, w.Wake, w.SelfCheck = nil, nil, nil
			}
			out.Items = append(out.Items, w.Worker)
			if w.Kind == "cloud" && (w.State == "idle" || w.State == "busy" || w.State == "starting") {
				out.Spend.On++
				if w.CentsPerHour != nil {
					cents += *w.CentsPerHour
					known = true
				} else {
					out.Spend.UnknownRateCount++
					out.Spend.RateNotGivenWorkers = append(out.Spend.RateNotGivenWorkers, w.Name)
				}
			}
		}
		if known {
			out.Spend.CentsPerHour = ptr(math.Round(cents*100) / 100)
			out.Spend.CentsPerDayEstimate = ptr(math.Round(cents*24*100) / 100)
		}
		return nil
	})
	if out.Spend.RateNotGivenWorkers == nil {
		out.Spend.RateNotGivenWorkers = []string{}
	}
	return out, err
}

// CreateWorker is POST /workers: the Studio profile of an M06 machine
// registered with role studio_worker (R1). It has no token, name or
// liveness of its own.
func (s *Service) CreateWorker(ctx context.Context, in WorkerCreate) (Worker, error) {
	a := actorFrom(ctx)
	if !s.pipelineConfigured(ctx) {
		return Worker{}, platform.NotConfigured("The render pipeline", "/connections#glassjaw")
	}
	sc, _ := platform.ScopeFrom(ctx)
	var out Worker
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		c, err := getComputerLite(ctx, tx, in.ComputerID)
		if err != nil || c.DeletedAt != nil {
			return platform.NotFound()
		}
		if c.Role != string(compute.RoleStudioWorker) {
			return platform.Conflict("not_studio_role", c.Name+" isn't registered as a Studio worker. Register it with role studio_worker in Compute.")
		}
		kind := "cloud"
		if c.Kind == string(compute.KindMac) {
			kind = "mac"
		}
		if in.CanGrade && kind != "mac" {
			return platform.BadRequest("cannot_grade", "Only a Mac with DaVinci Resolve can grade.")
		}
		id, err := insertWorker(ctx, tx, sc.WorkspaceID, c.ID, kind, in.CanGrade, 15, c.Size, nil, a.ref())
		if isUnique(err, "") {
			return platform.Conflict("profile_exists", c.Name+" already has a Studio profile.")
		}
		if err != nil {
			return err
		}
		w, err := s.loadWorker(ctx, tx, id)
		if err != nil {
			return err
		}
		out = w.Worker
		return s.event(ctx, tx, "worker.state", "worker", id.String(), c.Name+" can now take Studio work.", map[string]any{"worker_id": id, "state": w.State})
	})
	return out, err
}

// PatchWorker is PATCH /workers/:id (takes_work is manager; the rest admin).
func (s *Service) PatchWorker(ctx context.Context, id uuid.UUID, p WorkerPatch) (Worker, error) {
	a := actorFrom(ctx)
	if (p.Enabled != nil || p.IdleStopMin != nil || p.CanGrade != nil) && !a.atLeast(platform.RoleAdmin) {
		return Worker{}, platform.Forbidden("role_required", "Only an admin can switch a worker off, change its idle minutes or its grading.")
	}
	if p.IdleStopMin != nil && (*p.IdleStopMin < 5 || *p.IdleStopMin > 240) {
		return Worker{}, platform.BadRequest("invalid_idle_stop_min", "Idle minutes are 5 to 240.")
	}
	if p.Device != nil && !validDevice[*p.Device] {
		return Worker{}, platform.BadRequest("invalid_device", "device is macbook, imac, mac_mini, mac_studio, mac_pro, cloud, or empty for a generic Mac.")
	}
	var out Worker
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		w, err := s.loadWorker(ctx, tx, id)
		if err != nil {
			return err
		}
		if p.CanGrade != nil && *p.CanGrade && w.Kind != "mac" {
			return platform.BadRequest("cannot_grade", "Only a Mac with DaVinci Resolve can grade.")
		}
		if p.Device != nil && *p.Device != "" && (w.Kind == "cloud") != (*p.Device == "cloud") {
			return platform.BadRequest("invalid_device", "A cloud worker is pictured as cloud; a Mac as one of the Mac models.")
		}
		if err := patchWorker(ctx, tx, id, p); err != nil {
			return err
		}
		if w, err = s.loadWorker(ctx, tx, id); err != nil {
			return err
		}
		out = w.Worker
		return s.event(ctx, tx, "worker.state", "worker", id.String(), w.Name+" settings changed.", map[string]any{"worker_id": id, "state": w.State})
	})
	return out, err
}

var validDevice = map[string]bool{"": true, "macbook": true, "imac": true, "mac_mini": true, "mac_studio": true, "mac_pro": true, "cloud": true}

// PauseWorker stops a worker taking work (its running job finishes).
func (s *Service) PauseWorker(ctx context.Context, id uuid.UUID, paused bool) (Worker, error) {
	var out Worker
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if err := setWorkerPaused(ctx, tx, id, paused); err != nil {
			return err
		}
		w, err := s.loadWorker(ctx, tx, id)
		if err != nil {
			return err
		}
		out = w.Worker
		verb := "is paused"
		if !paused {
			verb = "takes work again"
		}
		return s.event(ctx, tx, "worker.state", "worker", id.String(), w.Name+" "+verb+".", map[string]any{"worker_id": id, "state": w.State})
	})
	return out, err
}

// ResumeWorker unpauses; a sleeping cloud worker is woken, which is spend
// (412 with rate × idle minutes until confirmed).
func (s *Service) ResumeWorker(ctx context.Context, id uuid.UUID, confirm bool) (Worker, error) {
	var w workerRow
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		w, err = s.loadWorker(ctx, tx, id)
		return err
	}); err != nil {
		return Worker{}, err
	}
	if w.Kind == "cloud" && (w.State == "asleep" || w.State == "stopped") {
		est, stmt := s.wakeEstimate(w)
		r, err := s.reserve(ctx, platform.SpendScope{Kind: platform.UsageCompute, Module: Module, ComputerID: &w.ComputerID, UserID: actorFrom(ctx).UserID}, est, stmt, confirm, "studio.wake")
		if err != nil {
			return Worker{}, err
		}
		if _, err := compute.From(s.d).Wake(ctx, compute.Actor{Kind: platform.ActorUser, ID: actorFrom(ctx).UserID, Role: actorFrom(ctx).Role, Module: Module}, w.ComputerID); err != nil {
			_ = s.d.Spend.Release(context.WithoutCancel(ctx), r)
			return Worker{}, err
		}
		_ = s.d.Spend.Settle(context.WithoutCancel(ctx), r, nil, nil)
	}
	return s.PauseWorker(ctx, id, false)
}

func (s *Service) wakeEstimate(w workerRow) (*float64, string) {
	if w.CentsPerHour == nil {
		return nil, w.Name + " hasn't reported its rate. It bills by the hour while it runs."
	}
	est := *w.CentsPerHour * float64(w.IdleStopMin) / 60
	return &est, fmt.Sprintf("Wakes %s: about $%.2f/h while it runs (est. $%.2f).", w.Name, *w.CentsPerHour/100, est/100)
}

// ---- settings ----

// SettingsNow reads the settings, or the defaults before the first write.
func (s *Service) SettingsNow(ctx context.Context, tx pgx.Tx) (Settings, error) {
	st, ok, err := getSettingsRow(ctx, tx)
	if err != nil {
		return st, err
	}
	if !ok {
		st = Settings{AutoWake: true, MemberLinkHosts: []string{"instagram.com", "youtube.com", "youtu.be"},
			MemberPostsPerHour: 6, MemberPostsPerDay: 20, DefaultPlatforms: []string{"instagram", "facebook"},
			Timezone: "UTC", IndexFootage: true}
	}
	return st, nil
}

// GetSettings is GET /settings.
func (s *Service) GetSettings(ctx context.Context) (Settings, error) {
	var st Settings
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		st, err = s.SettingsNow(ctx, tx)
		return err
	})
	return st, err
}

var hostRe = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$`)

// PatchSettings is PATCH /settings (admin).
func (s *Service) PatchSettings(ctx context.Context, p SettingsPatch) (Settings, error) {
	if len(p.MemberLinkHosts) > 30 {
		return Settings{}, platform.BadRequest("invalid_hosts", "At most 30 link hosts.")
	}
	for i, h := range p.MemberLinkHosts {
		h = strings.ToLower(strings.TrimSpace(h))
		if !hostRe.MatchString(h) {
			return Settings{}, platform.BadRequest("invalid_hosts", fmt.Sprintf("%q isn't a host name.", h))
		}
		p.MemberLinkHosts[i] = h
	}
	if p.MemberPostsPerHour != nil && (*p.MemberPostsPerHour < 1 || *p.MemberPostsPerHour > 60) {
		return Settings{}, platform.BadRequest("invalid_limit", "Posts an hour is 1 to 60.")
	}
	if p.MemberPostsPerDay != nil && (*p.MemberPostsPerDay < 1 || *p.MemberPostsPerDay > 200) {
		return Settings{}, platform.BadRequest("invalid_limit", "Posts a day is 1 to 200.")
	}
	for _, pl := range p.DefaultPlatforms {
		if !validPlatform(pl) {
			return Settings{}, platform.BadRequest("invalid_platform", pl+" isn't a platform.")
		}
	}
	if p.Timezone != nil {
		if _, err := time.LoadLocation(*p.Timezone); err != nil || *p.Timezone == "" {
			return Settings{}, platform.BadRequest("invalid_timezone", "That isn't an IANA time zone.")
		}
	}
	if p.ExportDriveFolderID != nil && *p.ExportDriveFolderID != "" && !driveIDRe.MatchString(*p.ExportDriveFolderID) {
		return Settings{}, platform.BadRequest("invalid_folder", "That isn't a Drive folder id.")
	}
	sc, _ := platform.ScopeFrom(ctx)
	var out Settings
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if err := ensureSettings(ctx, tx, sc.WorkspaceID); err != nil {
			return err
		}
		if err := patchSettings(ctx, tx, p, sc.UserID, s.now()); err != nil {
			return err
		}
		var err error
		if out, err = s.SettingsNow(ctx, tx); err != nil {
			return err
		}
		return s.event(ctx, tx, "settings.changed", "settings", sc.WorkspaceID.String(), "Studio settings changed.", p)
	})
	return out, err
}

var platforms = []string{"instagram", "facebook", "tiktok", "youtube", "linkedin", "x"}

func validPlatform(p string) bool {
	for _, x := range platforms {
		if x == p {
			return true
		}
	}
	return false
}

var driveIDRe = regexp.MustCompile(`^[A-Za-z0-9_-]{10,80}$`)

// ---- presets ----

// Presets lists the builtins then the custom ones.
func (s *Service) Presets(ctx context.Context) ([]Preset, error) {
	out := append([]Preset{}, BuiltinPresets...)
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		ps, err := listPresets(ctx, tx)
		out = append(out, ps...)
		return err
	})
	return out, err
}

func builtinPreset(id string) (Preset, bool) {
	for _, p := range BuiltinPresets {
		if p.ID == id {
			return p, true
		}
	}
	return Preset{}, false
}

var sizes = map[string]bool{"xs": true, "small": true, "medium": true, "large": true, "xl": true}

func (s *Service) presetFor(ctx context.Context, tx pgx.Tx, id string) (Preset, error) {
	if p, ok := builtinPreset(id); ok {
		return p, nil
	}
	u, err := uuid.Parse(id)
	if err != nil {
		return Preset{}, platform.BadRequest("unknown_preset", "That preset doesn't exist.")
	}
	p, err := getPreset(ctx, tx, u)
	if err != nil {
		return Preset{}, platform.BadRequest("unknown_preset", "That preset doesn't exist.")
	}
	return p, nil
}

// ---- handlers ----

func (s *Service) hWorkers(c *gin.Context) {
	v, err := s.ListWorkers(ctxOf(c))
	out(c, 200, v, err)
}

func (s *Service) hWorkerCreate(c *gin.Context) {
	in, ok := body[WorkerCreate](c)
	if !ok {
		return
	}
	v, err := s.CreateWorker(ctxOf(c), in)
	out(c, 201, v, err)
}

func (s *Service) hWorkerPatch(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[WorkerPatch](c)
	if !ok {
		return
	}
	v, err := s.PatchWorker(ctxOf(c), id, in)
	out(c, 200, v, err)
}

func (s *Service) hWorkerPause(c *gin.Context) {
	id, _ := pid(c, "id")
	v, err := s.PauseWorker(ctxOf(c), id, true)
	out(c, 200, v, err)
}

func (s *Service) hWorkerResume(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[ConfirmBody](c)
	if !ok {
		return
	}
	v, err := s.ResumeWorker(ctxOf(c), id, in.Confirm)
	out(c, 200, v, err)
}

func (s *Service) hSettings(c *gin.Context) {
	v, err := s.GetSettings(ctxOf(c))
	out(c, 200, v, err)
}

func (s *Service) hSettingsPatch(c *gin.Context) {
	in, ok := body[SettingsPatch](c)
	if !ok {
		return
	}
	v, err := s.PatchSettings(ctxOf(c), in)
	out(c, 200, v, err)
}

func (s *Service) hPresets(c *gin.Context) {
	v, err := s.Presets(ctxOf(c))
	out(c, 200, List[Preset]{Items: v}, err)
}

func (s *Service) hPresetCreate(c *gin.Context) {
	in, ok := body[PresetInput](c)
	if !ok {
		return
	}
	name, size := strings.TrimSpace(deref(in.Name)), deref(in.Size)
	if name == "" || len([]rune(name)) > 40 || !sizes[size] {
		platform.Fail(c, platform.BadRequest("invalid_preset", "A preset needs a name (1 to 40) and a size (xs, small, medium, large, xl)."))
		return
	}
	idle := 15
	if in.IdleStopMin != nil {
		idle = *in.IdleStopMin
	}
	if idle < 5 || idle > 240 {
		platform.Fail(c, platform.BadRequest("invalid_idle_stop_min", "Idle minutes are 5 to 240."))
		return
	}
	sc := platform.MustScope(c)
	var p Preset
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		id, err := insertPreset(ctx, tx, sc.WorkspaceID, name, size, idle, ptr(sc.UserID))
		if err != nil {
			return err
		}
		p, err = getPreset(ctx, tx, id)
		return err
	})
	out(c, 201, p, err)
}

func (s *Service) presetParam(c *gin.Context) (uuid.UUID, bool) {
	if _, ok := builtinPreset(c.Param("id")); ok {
		platform.Fail(c, platform.Conflict("preset_builtin", "The built-in presets can't be changed."))
		return uuid.Nil, false
	}
	return pid(c, "id")
}

func (s *Service) hPresetPatch(c *gin.Context) {
	id, ok := s.presetParam(c)
	if !ok {
		return
	}
	var p Preset
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		if _, err := getPreset(ctx, tx, id); err != nil {
			return err
		}
		in, ok := body[PresetInput](c)
		if !ok {
			return errHandled
		}
		if in.Size != nil && !sizes[*in.Size] {
			return platform.BadRequest("invalid_preset", "Size is xs, small, medium, large or xl.")
		}
		if err := updatePreset(ctx, tx, id, in); err != nil {
			return err
		}
		var err error
		p, err = getPreset(ctx, tx, id)
		return err
	})
	if err == errHandled {
		return
	}
	out(c, 200, p, err)
}

func (s *Service) hPresetDelete(c *gin.Context) {
	id, ok := s.presetParam(c)
	if !ok {
		return
	}
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		if _, err := getPreset(ctx, tx, id); err != nil {
			return err
		}
		return deletePreset(ctx, tx, id)
	})
	out(c, http.StatusNoContent, nil, err)
}

// errHandled means the handler already wrote the answer.
var errHandled = fmt.Errorf("handled")
