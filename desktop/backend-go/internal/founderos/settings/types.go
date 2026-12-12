// Package settings is M12 (spec/modules/M12-settings.md): the workspace
// profile, people and roles, invite links, personal security and appearance,
// module switches, departments, model settings, first-run onboarding and the
// bring-up checklist, and the danger zone.
//
// Files follow SPEC §6.1: routes.go registers, handlers.go parses and writes,
// service*.go holds the logic, store.go holds every SQL statement (always
// inside platform.WithWorkspaceTx, as fos_app), types.go the shapes.
package settings

import (
	"context"
	"encoding/json"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Module is this package's fos_modules id.
const Module = "settings"

// ---- profile ----

// Profile is GET /settings/profile.
type Profile struct {
	Name               string           `json:"name"`
	Tagline            *string          `json:"tagline"`
	Description        *string          `json:"description"`
	Website            *string          `json:"website"`
	Timezone           *string          `json:"timezone"`
	LogoURL            *string          `json:"logo_url"`
	BusinessProfile    *BusinessProfile `json:"business_profile"`
	ProfileSource      *string          `json:"profile_source"`
	ProfileConfirmedAt *time.Time       `json:"profile_confirmed_at"`
}

// ProfileInput is PUT /settings/profile. A nil field is left as it is.
type ProfileInput struct {
	Name            *string          `json:"name"`
	Tagline         *string          `json:"tagline"`
	Description     *string          `json:"description"`
	Website         *string          `json:"website"`
	Timezone        *string          `json:"timezone"`
	BusinessProfile *json.RawMessage `json:"business_profile"`

	present map[string]bool // keys the JSON body named (null clears a field)
}

// ParseProfileInput decodes a PUT /settings/profile body, remembering which
// keys it named so an explicit null clears a field and an omitted one stays.
func ParseProfileInput(raw []byte) (ProfileInput, error) {
	var in ProfileInput
	if err := json.Unmarshal(raw, &in); err != nil {
		return in, err
	}
	var keys map[string]json.RawMessage
	_ = json.Unmarshal(raw, &keys)
	in.present = map[string]bool{}
	for k := range keys {
		in.present[k] = true
	}
	return in, nil
}

// Confidence of a business profile.
const (
	ConfidenceLow    = "low"
	ConfidenceMedium = "medium"
	ConfidenceHigh   = "high"
)

// BusinessProfile is §5.4. Unknown keys are dropped.
type BusinessProfile struct {
	Summary              string   `json:"summary"`
	Industry             string   `json:"industry"`
	Offers               []string `json:"offers"`
	Audience             string   `json:"audience"`
	ToolsDetected        []string `json:"tools_detected"`
	SuggestedDepartments []string `json:"suggested_departments"`
	Confidence           string   `json:"confidence"`
}

// ---- members ----

// Member is one row of GET /settings/members. Email shows to managers and
// up, last active to admins and up.
type Member struct {
	UserID       string     `json:"user_id"`
	Name         string     `json:"name"`
	Email        *string    `json:"email,omitempty"`
	Role         string     `json:"role"`
	Status       string     `json:"status"`
	JoinedAt     *time.Time `json:"joined_at"`
	LastActiveAt *time.Time `json:"last_active_at,omitempty"`
}

// ActivityRow is a fos_activity row minus data (§5.4).
type ActivityRow struct {
	ID          int64              `json:"id"`
	At          time.Time          `json:"at"`
	ActorKind   platform.ActorKind `json:"actor_kind"`
	ActorID     *string            `json:"actor_id"`
	Topic       string             `json:"topic"`
	Type        string             `json:"type"`
	SubjectKind *string            `json:"subject_kind"`
	SubjectID   *string            `json:"subject_id"`
	Summary     string             `json:"summary"`
}

// ---- invites ----

// InviteInput is POST /settings/invites.
type InviteInput struct {
	Role          string  `json:"role"`
	Email         *string `json:"email"`
	ExpiresInDays *int    `json:"expires_in_days"`
	Note          *string `json:"note"`
}

// CreatedInvite is the only response that carries the link.
type CreatedInvite struct {
	ID        uuid.UUID `json:"id"`
	Link      string    `json:"link"`
	ExpiresAt time.Time `json:"expires_at"`
}

// Invite states.
const (
	InviteOpen    = "open"
	InviteUsed    = "used"
	InviteExpired = "expired"
	InviteRevoked = "revoked"
)

// Invite is one row of GET /settings/invites. It never holds the token.
type Invite struct {
	ID            uuid.UUID `json:"id"`
	Role          string    `json:"role"`
	EmailMasked   *string   `json:"email_masked"`
	Note          *string   `json:"note"`
	CreatedByName string    `json:"created_by_name"`
	CreatedAt     time.Time `json:"created_at"`
	ExpiresAt     time.Time `json:"expires_at"`
	State         string    `json:"state"`
}

// InvitePeek is POST /invites/peek.
type InvitePeek struct {
	WorkspaceName string    `json:"workspace_name"`
	Role          string    `json:"role"`
	InvitedByName string    `json:"invited_by_name"`
	ExpiresAt     time.Time `json:"expires_at"`
	EmailHint     *string   `json:"email_hint,omitempty"`
}

// ---- security ----

// Session is one row of GET /settings/security/sessions. Never the token.
type Session struct {
	ID           string    `json:"id"`
	Current      bool      `json:"current"`
	Device       string    `json:"device"`
	Browser      string    `json:"browser"`
	IP           *string   `json:"ip"`
	CreatedAt    time.Time `json:"created_at"`
	LastActiveAt time.Time `json:"last_active_at"`
	ExpiresAt    time.Time `json:"expires_at"`
}

// ---- appearance ----

// Appearance is the per-user appearance (SPEC §6.6), stored in upstream
// user_settings.custom_settings under fos_appearance.
type Appearance struct {
	Ground       string `json:"ground"`
	Accent       string `json:"accent"`
	Transparency string `json:"transparency"`
	Motion       string `json:"motion"`
}

// AppearanceCookie is the mirror the pre-paint script in web/index.html reads.
const AppearanceCookie = "fos-appearance"

// ---- modules ----

// ModuleSwitch is one row of GET /settings/modules.
type ModuleSwitch struct {
	Module  string `json:"module"`
	Enabled bool   `json:"enabled"`
	Locked  bool   `json:"locked"`
}

// ---- departments ----

// DepartmentColours are the library chart tokens (M12 Q8).
var DepartmentColours = []string{"chart-1", "chart-2", "chart-3", "chart-4", "chart-5"}

// MaxDepartments per workspace.
const MaxDepartments = 24

// Department is one row of GET /settings/departments.
type Department struct {
	ID          uuid.UUID `json:"id"`
	Name        string    `json:"name"`
	Slug        string    `json:"slug"`
	Tagline     *string   `json:"tagline"`
	ColourToken *string   `json:"colour_token"`
	Position    int       `json:"position"`
	Refs        int       `json:"refs"`
}

// DepartmentInput is POST and PATCH /settings/departments.
type DepartmentInput struct {
	Name        *string `json:"name"`
	Tagline     *string `json:"tagline"`
	ColourToken *string `json:"colour_token"`
}

// DepartmentRefs counts what points at a department in one module (M05 agents,
// R10 people). Modules register one with RegisterDepartmentRefs.
type DepartmentRefs struct {
	Module string
	Noun   string // plural, for the 409 sentence: "agents"
	Count  func(ctx context.Context, departmentID uuid.UUID) (int, error)
}

// ---- models ----

// Model roles (SPEC §6.9).
var ModelRoles = []string{"agent", "router", "deep", "cheap"}

// DefaultModels are the SPEC §6.9 defaults.
var DefaultModels = map[string]string{
	"agent":  "claude-sonnet-5-5",
	"router": "claude-haiku-5-5",
	"deep":   "claude-opus-5-5",
	"cheap":  "claude-haiku-5-5",
}

// Providers a workspace can pick.
var Providers = []string{"install", "anthropic", "openai_compat"}

// ProviderView is GET /settings/models .provider.
type ProviderView struct {
	Selected  string `json:"selected"`
	Effective string `json:"effective"`
	Source    string `json:"source"` // workspace, install, default
	State     string `json:"state"`  // live, key_saved, error, not_set_up (M10 wording)
	Fake      bool   `json:"fake"`
}

// RoleModel is one role of GET /settings/models.
type RoleModel struct {
	Model     *string  `json:"model"`
	Effective string   `json:"effective"`
	Source    string   `json:"source"` // workspace, install, default
	PriceIn   *float64 `json:"price_in"`
	PriceOut  *float64 `json:"price_out"`
}

// Models is GET /settings/models.
type Models struct {
	Provider  ProviderView         `json:"provider"`
	Roles     map[string]RoleModel `json:"roles"`
	Available []string             `json:"available"`
}

// ModelsInput is PUT /settings/models.
type ModelsInput struct {
	Provider    string  `json:"provider"`
	ModelAgent  *string `json:"model_agent"`
	ModelRouter *string `json:"model_router"`
	ModelDeep   *string `json:"model_deep"`
	ModelCheap  *string `json:"model_cheap"`
}

// Resolved is what ResolveModel gives the llm layer.
type Resolved struct {
	Provider       string // anthropic, openai_compat (or what LLM_PROVIDER says)
	ProviderSource string // workspace, install, default
	Model          string
	ModelSource    string // workspace, install, default
}

// ---- onboarding ----

// Onboarding steps in order (§3.9).
var OnboardingSteps = []string{"workspace", "profile", "departments", "connections", "team", "done"}

// Scan states.
const (
	ScanIdle    = "idle"
	ScanRunning = "running"
	ScanReady   = "ready"
	ScanFailed  = "failed"
)

// Onboarding is GET /settings/onboarding.
type Onboarding struct {
	Step         string           `json:"step"`
	Skipped      []string         `json:"skipped"`
	ScanState    string           `json:"scan_state"`
	ScanError    *string          `json:"scan_error"`
	ProfileDraft *BusinessProfile `json:"profile_draft,omitempty"`
	Needs        OnboardingNeeds  `json:"needs"`
	CompletedAt  *time.Time       `json:"completed_at"`
}

// OnboardingNeeds says whether the scan can run.
type OnboardingNeeds struct {
	Gmail bool `json:"gmail"`
	LLM   bool `json:"llm"`
}

// ---- bring-up ----

// Step kinds.
const (
	StepAuto   = "auto"
	StepManual = "manual"
)

// Step statuses.
const (
	StatusVerified = "verified"
	StatusMarked   = "marked"
	StatusOpen     = "open"
)

// Step is one bring-up step (§6). Modules register their own with
// RegisterStep, so later phases add steps without editing M12.
type Step struct {
	ID        string
	Phase     int
	Title     string
	Detail    string
	Why       string
	Kind      string // auto or manual
	Required  bool
	Module    string
	Href      string
	SetupSlug string
	// Verify checks an auto step live. ctx carries the workspace scope.
	Verify func(ctx context.Context) (ok bool, detail string, err error)
}

// StepView is one step of GET /settings/setup.
type StepView struct {
	ID        string  `json:"id"`
	Title     string  `json:"title"`
	Detail    string  `json:"detail"`
	Why       string  `json:"why"`
	Kind      string  `json:"kind"`
	Status    string  `json:"status"`
	Required  bool    `json:"required"`
	Module    string  `json:"module"`
	Href      *string `json:"href"`
	SetupSlug *string `json:"setup_slug"`
	Check     *string `json:"check"` // what the live check said, when it isn't verified
}

// PhaseView is one phase of GET /settings/setup.
type PhaseView struct {
	N     int        `json:"n"`
	Title string     `json:"title"`
	Steps []StepView `json:"steps"`
}

// SetupTotals counts steps.
type SetupTotals struct {
	Verified     int `json:"verified"`
	Marked       int `json:"marked"`
	Open         int `json:"open"`
	Total        int `json:"total"`
	RequiredOpen int `json:"required_open"`
}

// Setup is GET /settings/setup.
type Setup struct {
	Phases      []PhaseView `json:"phases"`
	Totals      SetupTotals `json:"totals"`
	CompletedAt *time.Time  `json:"completed_at"`
	Regressed   bool        `json:"regressed"`
}

// PhaseTitles are the bring-up phases.
var PhaseTitles = map[int]string{1: "Foundation", 2: "Keys and connectors", 3: "Team", 4: "Hands-on"}

// ---- danger zone ----

// TeardownCount is one line of the delete statement ("3 agents").
type TeardownCount struct {
	Noun  string `json:"noun"`
	Count int    `json:"count"`
}

// TeardownStep is one external resource the workspace delete removes, in
// order (§6: MIOSA, CINTEL, OE, storage, then the upstream row). Modules
// register theirs with RegisterTeardown.
type TeardownStep struct {
	Name  string // miosa, cintel, oe, storage
	Order int    // 10 miosa, 20 cintel, 30 oe, 40 storage
	// What names what goes ("MIOSA computers tagged with this workspace").
	What  string
	Count func(ctx context.Context) ([]TeardownCount, error)
	Run   func(ctx context.Context, workspaceID uuid.UUID) error
}

// DeleteStatement is the 412 detail of POST /settings/danger/delete-workspace.
type DeleteStatement struct {
	Counts   []TeardownCount `json:"counts"`
	External []string        `json:"external"`
	Slug     string          `json:"slug"`
}
