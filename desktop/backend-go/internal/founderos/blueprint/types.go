// Package blueprint is M09 Blueprint (spec/modules/M09-blueprint.md): the
// system drawn from itself. GET /graph?view=blueprint is compiled on request
// from the live registries (agents, departments, people, skills,
// connectors, models, computers and the platform's started components), so
// it cannot drift from what runs. Nothing here is hand-listed: every node
// comes from a Contributor reading its owning module's service.
//
// The module also serves the inspector's node detail, a grounded Ask (one
// model call through the llm layer, answered only from the selected scope),
// per-user prefs and ask history, and three read tools for agents.
package blueprint

import (
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/graph"
)

// Module is the fos_modules id.
const Module = "blueprint"

// View is the graph view name.
const View = "blueprint"

// Node statuses (§5.1).
const (
	StatusLive       = "live"
	StatusConfigured = "configured"
	StatusError      = "error"
	StatusNotSetUp   = "not_set_up"
	StatusOff        = "off"
)

// Registry names, one per contributor (§6.1), in compile order.
const (
	RegWorkspace   = "workspace"
	RegDepartments = "departments"
	RegAgents      = "agents"
	RegPeople      = "people"
	RegSkills      = "skills"
	RegConnectors  = "connectors"
	RegModels      = "models"
	RegComputers   = "computers"
	RegServices    = "services"
)

// Registries is the §6.1 list.
var Registries = []string{RegWorkspace, RegDepartments, RegAgents, RegPeople, RegSkills, RegConnectors, RegModels, RegComputers, RegServices}

// Container kinds and ids (§6.3).
const (
	ContainerWorkspace = "workspace"
	ContainerMachine   = "machine"
	ContainerCloud     = "cloud"

	CWorkspace = "container:workspace"
	CInstall   = "container:install"
	CCloud     = "container:cloud"
)

// Group ids (§6.3).
const (
	GPeople      = "group:people"
	GDepartments = "group:departments"
	GUnassigned  = "group:unassigned"
	GSkills      = "group:skills"
	GStores      = "group:install:stores"
	GDaemons     = "group:install:daemons"
	GConnectors  = "group:cloud:connectors"
	GModels      = "group:cloud:models"
	GCloudStores = "group:cloud:stores"
)

// ContributorTimeout is each contributor's budget (§6.1).
const ContributorTimeout = 1500 * time.Millisecond

// CacheTTL keeps health states current (§4).
const CacheTTL = 60 * time.Second

// Limits of describeScope and find (§6.5, §3.3).
const (
	ScopeInside    = 60
	ScopeRelations = 60
	FindMax        = 16
)

// Summary is GET /blueprint/summary.
type Summary struct {
	Components int       `json:"components"`
	Agents     int       `json:"agents"`
	Daemons    int       `json:"daemons"`
	Machines   int       `json:"machines"`
	Problems   int       `json:"problems"`
	Failing    int       `json:"failing"`
	CompiledAt time.Time `json:"compiled_at"`
}

// Relation is one line of a node's relations.
type Relation struct {
	Dir     string `json:"dir"` // out | in
	OtherID string `json:"other_id"`
	Label   string `json:"label"`
	Kind    string `json:"kind"`
	Status  string `json:"status"`
}

// PathStep is one step of a node's chain to the workspace.
type PathStep struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	Kind  string `json:"kind"` // a node kind, group or container
}

// NodeDetail is GET /blueprint/nodes/:id (the inspector).
type NodeDetail struct {
	Node      ScopeItem             `json:"node"`
	Path      []PathStep            `json:"path"`
	Relations map[string][]Relation `json:"relations"`
	ScopeText string                `json:"scope_text"`
	Href      *string               `json:"href"`
	Problems  []graph.Problem       `json:"problems"`
	Inside    []ScopeThing          `json:"inside"`
	Source    *string               `json:"source"`
}

// ScopeItem is the selected thing in describeScope.
type ScopeItem struct {
	ID           string            `json:"id"`
	Name         string            `json:"name"`
	Kind         string            `json:"kind"` // node kind, group or container
	Status       *string           `json:"status"`
	StatusReason *string           `json:"status_reason"`
	What         string            `json:"what"`
	Facts        map[string]string `json:"facts"`
}

// ScopeThing is one thing inside a scope.
type ScopeThing struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Kind   string `json:"kind"`
	Status string `json:"status"`
}

// ScopeContainer is one container of the whole-system scope.
type ScopeContainer struct {
	Name  string   `json:"name"`
	What  string   `json:"what"`
	Holds []string `json:"holds"`
}

// Scope is describeScope's result (§6.5).
type Scope struct {
	Scope      string           `json:"scope"`
	Kind       string           `json:"kind"` // whole | a node kind | group | container
	Path       []string         `json:"path,omitempty"`
	Item       *ScopeItem       `json:"item,omitempty"`
	Inside     []ScopeThing     `json:"inside,omitempty"`
	InsideMore int              `json:"inside_more,omitempty"`
	Relations  []string         `json:"relations,omitempty"`
	RelMore    int              `json:"relations_more,omitempty"`
	Containers []ScopeContainer `json:"containers,omitempty"`
}

// Hit is one find result.
type Hit struct {
	ID     string   `json:"id"`
	Label  string   `json:"label"`
	Kind   string   `json:"kind"`
	Status string   `json:"status"`
	Path   []string `json:"path"`
}

// AskInput is POST /blueprint/ask.
type AskInput struct {
	Question  string  `json:"question"`
	Selected  *string `json:"selected"`
	Confirmed bool    `json:"confirmed"`
}

// AskResult is the POST /blueprint/ask answer.
type AskResult struct {
	Text  string    `json:"text"`
	Scope string    `json:"scope"`
	Model string    `json:"model"`
	AskID uuid.UUID `json:"ask_id"`
}

// Ask is one fos_blueprint_asks row as the API returns it.
type Ask struct {
	ID         uuid.UUID `json:"id"`
	Question   string    `json:"question"`
	ScopeID    *string   `json:"scope_id"`
	ScopeLabel string    `json:"scope_label"`
	Answer     string    `json:"answer"`
	Model      string    `json:"model"`
	CreatedAt  time.Time `json:"created_at"`
}

// Prefs is GET and PUT /blueprint/prefs.
type Prefs struct {
	Level         int       `json:"level"`
	HiddenKinds   []string  `json:"hidden_kinds"`
	InspectorOpen bool      `json:"inspector_open"`
	UpdatedAt     time.Time `json:"updated_at"`
}

// PrefsInput is the PUT body; nil fields are unchanged.
type PrefsInput struct {
	Level         *int      `json:"level"`
	HiddenKinds   *[]string `json:"hidden_kinds"`
	InspectorOpen *bool     `json:"inspector_open"`
}

// DefaultPrefs are a person's prefs before they change any.
func DefaultPrefs() Prefs { return Prefs{Level: 2, HiddenKinds: []string{}, InspectorOpen: true} }
