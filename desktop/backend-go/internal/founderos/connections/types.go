package connections

import "time"

// Module is the fos_modules id (Connections can't be switched off).
const Module = "connections"

// Kind is how an entry connects (§4.3).
type Kind string

const (
	KindOAuth     Kind = "oauth"     // upstream OAuth provider, tokens per user
	KindService   Kind = "service"   // a FounderOS service key
	KindCatalogue Kind = "catalogue" // listed only; nothing to connect
)

// Scope is where an entry's credential may come from.
type Scope string

const (
	ScopeUser               Scope = "user"                 // a user's OAuth token
	ScopeInstall            Scope = "install"              // the install's env only
	ScopeWorkspaceOrInstall Scope = "workspace_or_install" // a workspace key wins over env
	ScopeNone               Scope = "none"                 // catalogue-only
)

// State is the §6.7 connection state.
type State string

const (
	StateLive     State = "live"
	StateKeySaved State = "key_saved"
	StateError    State = "error"
	StateNotSetUp State = "not_set_up"
)

// States in board order.
var States = []State{StateLive, StateKeySaved, StateError, StateNotSetUp}

// Valid reports whether s is one of the four states.
func (s State) Valid() bool {
	switch s {
	case StateLive, StateKeySaved, StateError, StateNotSetUp:
		return true
	}
	return false
}

// Label is the only wording for a state (§5.1 connectionStatus).
func (s State) Label() string {
	switch s {
	case StateLive:
		return "Live"
	case StateKeySaved:
		return "Key saved"
	case StateError:
		return "Error"
	default:
		return "Not set up"
	}
}

// Tone is the state's badge tone: ok, warn, err or off.
func (s State) Tone() string {
	switch s {
	case StateLive:
		return "ok"
	case StateKeySaved:
		return "warn"
	case StateError:
		return "err"
	default:
		return "off"
	}
}

// Bring-up weight of an entry (§6 Bring-up).
const (
	BringupRequired = "required"
	BringupOptional = "optional"
)

// Field is one value an entry needs.
type Field struct {
	Name     string `json:"name"` // the env var name, also the secret/config name
	Label    string `json:"label"`
	Secret   bool   `json:"secret"`
	Required bool   `json:"required"`
	Pattern  string `json:"pattern,omitempty"` // a regexp the value must match
	// Managed fields are written by FounderOS itself (the OE scoped key).
	Managed bool `json:"-"`
	// NotChecked fields are stored but no check uses them (Stripe's webhook secret).
	NotChecked bool `json:"-"`
}

// Capability is one part of an entry with its own state (Gmail read, send).
type Capability struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	// Scope is the OAuth scope substring that grants it (OAuth entries).
	Scope string `json:"-"`
}

// Entry is one catalogue row (§4.3). The catalogue is code: catalog.go.
type Entry struct {
	Slug         string
	Name         string
	Tagline      string
	Category     string
	Kind         Kind
	Provider     string // upstream provider name (OAuth only)
	Scope        Scope
	Fields       []Field
	Capabilities []Capability
	Check        string // what the check calls, in words; "" means no free check exists
	Fake         string // the FOS_FAKES key
	Popular      bool
	Aliases      []string
	Bringup      string
	Docs         string // SETUP.md anchor
	// OAuthApp is the env var that says the install has the provider's OAuth app.
	OAuthApp string
	// Loss is the sentence the remove and disconnect dialogs show.
	Loss string
	// Groups are the alternative credential sets (llm: Anthropic or a
	// gateway). Empty means one set: every required field.
	Groups [][]string
}

// Connectable reports whether the entry can hold a credential.
func (e *Entry) Connectable() bool { return e.Kind != KindCatalogue }

// Field returns the named field.
func (e *Entry) Field(name string) (Field, bool) {
	for _, f := range e.Fields {
		if f.Name == name {
			return f, true
		}
	}
	return Field{}, false
}

// Capability returns the capability with id.
func (e *Entry) Capability(id string) (Capability, bool) {
	for _, c := range e.Capabilities {
		if c.ID == id {
			return c, true
		}
	}
	return Capability{}, false
}

// credentialGroups returns the alternative field sets that make a credential.
func (e *Entry) credentialGroups() [][]string {
	if len(e.Groups) > 0 {
		return e.Groups
	}
	var g []string
	for _, f := range e.Fields {
		if f.Required && !f.Managed {
			g = append(g, f.Name)
		}
	}
	if len(g) == 0 {
		return nil
	}
	return [][]string{g}
}

// ---- API shapes (§5.3) ----

// CapabilityView is one capability's state.
type CapabilityView struct {
	ID     string `json:"id"`
	Label  string `json:"label"`
	State  State  `json:"state"`
	Detail string `json:"detail"`
}

// EntryView is one entry in GET /connections.
type EntryView struct {
	Slug             string           `json:"slug"`
	Name             string           `json:"name"`
	Tagline          string           `json:"tagline"`
	Category         string           `json:"category"`
	Kind             Kind             `json:"kind"`
	Scope            Scope            `json:"scope"`
	Popular          bool             `json:"popular"`
	State            State            `json:"state"`
	Label            string           `json:"label"`
	Tone             string           `json:"tone"`
	Usable           bool             `json:"usable"`
	Fake             bool             `json:"fake"`
	Detail           string           `json:"detail"`
	CheckedAt        *time.Time       `json:"checked_at"`
	Source           *string          `json:"source"`
	Capabilities     []CapabilityView `json:"capabilities"`
	ConnectedMembers *int             `json:"connected_members,omitempty"`
	SetupHref        string           `json:"setup_href"`
}

// FieldView is one field of EntryDetail. It never holds a value.
type FieldView struct {
	Name          string     `json:"name"`
	Label         string     `json:"label"`
	Secret        bool       `json:"secret"`
	Required      bool       `json:"required"`
	Set           bool       `json:"set"`
	Last4         *string    `json:"last4"`
	Source        *string    `json:"source"`
	Managed       bool       `json:"managed"`
	UpdatedAt     *time.Time `json:"updated_at"`
	UpdatedByName *string    `json:"updated_by_name"`
}

// LastCheck is the latest check of the entry's main credential.
type LastCheck struct {
	OK         bool      `json:"ok"`
	At         time.Time `json:"at"`
	LatencyMS  *int      `json:"latency_ms"`
	HTTPStatus *int      `json:"http_status"`
	ErrorCode  *string   `json:"error_code"`
	Detail     *string   `json:"detail"`
	Degraded   bool      `json:"degraded"`
	Warnings   []string  `json:"warnings"`
	TestMode   bool      `json:"test_mode"`
}

// OAuthView is the caller's own OAuth connection.
type OAuthView struct {
	ConnectedForMe bool     `json:"connected_for_me"`
	AccountHint    *string  `json:"account_hint"`
	Scopes         []string `json:"scopes"`
	AppConfigured  bool     `json:"app_configured"`
}

// EntryDetail is GET /connections/:slug.
type EntryDetail struct {
	EntryView
	Fields    []FieldView `json:"fields"`
	LastCheck *LastCheck  `json:"last_check"`
	OAuth     *OAuthView  `json:"oauth,omitempty"`
	Docs      string      `json:"docs"`
	CheckCall string      `json:"check_call"`
	Env       []string    `json:"env"`
	Loss      string      `json:"loss"`
	CheckNote *string     `json:"check,omitempty"` // "queued" right after a key is saved`
}

// Summary is GET /connections/summary.
type Summary struct {
	Live        int      `json:"live"`
	KeySaved    int      `json:"key_saved"`
	Error       int      `json:"error"`
	NotSetUp    int      `json:"not_set_up"`
	Connectable int      `json:"connectable"`
	Fakes       []string `json:"fakes"`
}

// List is GET /connections.
type List struct {
	Items      []EntryView `json:"items"`
	Summary    Summary     `json:"summary"`
	NextCursor *string     `json:"next_cursor"`
}

// TestResult is POST /connections/:slug/test.
type TestResult struct {
	State        State            `json:"state"`
	OK           bool             `json:"ok"`
	LatencyMS    *int             `json:"latency_ms"`
	Detail       string           `json:"detail"`
	CheckedAt    *time.Time       `json:"checked_at"`
	Capabilities []CapabilityView `json:"capabilities"`
}

// Filter is the GET /connections query.
type Filter struct {
	Q        string
	Category string
	State    State
	Kind     Kind
}

// StatusInfo is what modules get from Status (§5.2).
type StatusInfo struct {
	State     State
	Usable    bool
	Fake      bool
	Detail    string
	CheckedAt *time.Time
	Href      string
}

// Sources of a credential.
const (
	SourceWorkspace = "workspace"
	SourceInstall   = "install"
	SourceUser      = "user"
)
