// Package graph is the shared graph service (SPEC §7.4, M07 §6.3): one
// GET /api/v1/fos/graph?view= route for every graph view in FounderOS.
//
// A module registers a view with RegisterView (M07 registers knowledge; M08
// adds skills, M01 team, M09 blueprint), and RegisterContributor lets another
// module add nodes and edges to a view after its builder runs (M08 adds the
// skill ring to knowledge in P5). The service caches each (workspace, view)
// payload, builds it once for concurrent callers (single flight), rebuilds it
// when one of the view's §6.5 topics moves or its TTL runs out, and
// validates every build against the §7.4 kinds: a build that fails
// validation is logged and the last good payload is served.
package graph

import "time"

// Node kinds (SPEC §7.4). Grouping containers are not kinds: they go in
// Meta.Containers.
const (
	KindCore            = "core"
	KindDepartment      = "department"
	KindAgent           = "agent"
	KindPerson          = "person"
	KindTask            = "task"
	KindSkill           = "skill"
	KindTool            = "tool"
	KindKnowledgeFolder = "knowledge_folder"
	KindKnowledgePage   = "knowledge_page"
	KindComputer        = "computer"
	KindConnector       = "connector"
	KindModel           = "model"
	KindStore           = "store"
	KindDaemon          = "daemon"
)

// NodeKinds lists every node kind.
var NodeKinds = []string{
	KindCore, KindDepartment, KindAgent, KindPerson, KindTask, KindSkill, KindTool,
	KindKnowledgeFolder, KindKnowledgePage, KindComputer, KindConnector, KindModel, KindStore, KindDaemon,
}

// Edge kinds (SPEC §7.4).
const (
	EdgePillar     = "pillar"
	EdgeMemberOf   = "member_of"
	EdgeReportsTo  = "reports_to"
	EdgeDoes       = "does"
	EdgeUsesSkill  = "uses_skill"
	EdgeUsesTool   = "uses_tool"
	EdgeReads      = "reads"
	EdgeCites      = "cites"
	EdgeRunsOn     = "runs_on"
	EdgeUses       = "uses"
	EdgeDeliversTo = "delivers_to"
	EdgeWrites     = "writes"
	EdgeDependsOn  = "depends_on" // skill builds on skill
	EdgeRelated    = "related"    // OE co-occurrence
)

// EdgeKinds lists every edge kind.
var EdgeKinds = []string{
	EdgePillar, EdgeMemberOf, EdgeReportsTo, EdgeDoes, EdgeUsesSkill, EdgeUsesTool, EdgeReads,
	EdgeCites, EdgeRunsOn, EdgeUses, EdgeDeliversTo, EdgeWrites, EdgeDependsOn, EdgeRelated,
}

// Node is one graph node: {id, kind, label, parent_id?, ring?, status, data}.
type Node struct {
	ID       string         `json:"id"`
	Kind     string         `json:"kind"`
	Label    string         `json:"label"`
	ParentID *string        `json:"parent_id,omitempty"`
	Ring     *int           `json:"ring,omitempty"`
	Status   string         `json:"status"`
	Data     map[string]any `json:"data"`
}

// Edge is one graph edge: {source, target, kind}, plus optional data (the
// shared entity of a related edge).
type Edge struct {
	Source string         `json:"source"`
	Target string         `json:"target"`
	Kind   string         `json:"kind"`
	Data   map[string]any `json:"data,omitempty"`
}

// OEMeta is the OptimalEngine state model in meta (M07 §3.5).
type OEMeta struct {
	State       string     `json:"state"` // live | snapshot | down | none
	AgeS        *int64     `json:"age_s"`
	CapturedAt  *time.Time `json:"captured_at"`
	KeywordOnly bool       `json:"keyword_only"`
	Degraded    []string   `json:"degraded"`
	Warnings    []string   `json:"warnings"`
	Error       *string    `json:"error"`
}

// CapsHit flags the OE caps a build hit (M07 §6.3).
type CapsHit struct {
	Contexts bool `json:"contexts"`
	Edges    bool `json:"edges"`
	Entities bool `json:"entities"`
}

// Container is a grouping (machine, cloud, group) carried in meta. The
// blueprint view (M09 §5.1) adds the node that stands for the container
// (the core node for the workspace, a computer node for a machine) and its
// drawing order.
type Container struct {
	ID      string   `json:"id"`
	Kind    string   `json:"kind"`
	Label   string   `json:"label"`
	Members []string `json:"members"`
	NodeID  *string  `json:"node_id,omitempty"`
	Order   *int     `json:"order,omitempty"`
}

// Group is a box of things inside a container (M09 §6.3): Level is the
// disclosure level at which it opens, KindFilter the node kinds it holds.
// Unavailable is the real error when the registry behind it failed.
type Group struct {
	ID          string   `json:"id"`
	Label       string   `json:"label"`
	ContainerID string   `json:"container_id"`
	ParentID    *string  `json:"parent_id"`
	Level       int      `json:"level"`
	KindFilter  []string `json:"kind_filter"`
	NodeID      *string  `json:"node_id"`
	Members     []string `json:"members"`
	Unavailable *string  `json:"unavailable"`
}

// Problem is one validation finding (M09 §6.4). Problems never stop a build.
type Problem struct {
	Code    string  `json:"code"`
	Message string  `json:"message"`
	NodeID  *string `json:"node_id,omitempty"`
	Edge    *Edge   `json:"edge,omitempty"`
}

// SourceState is one registry's read (M09 §6.1): ok or unavailable with
// its real error.
type SourceState struct {
	Registry string   `json:"registry"`
	State    string   `json:"state"` // ok | unavailable
	Rows     int      `json:"rows"`
	Error    *string  `json:"error,omitempty"`
	Groups   []string `json:"groups"`
}

// Ref names a thing that isn't drawn (a department with no workers).
type Ref struct {
	ID    string `json:"id"`
	Label string `json:"label"`
}

// Meta is the payload's meta.
type Meta struct {
	View             string            `json:"view"`
	BuiltAt          time.Time         `json:"built_at"`
	ContentKey       string            `json:"content_key"`
	OE               *OEMeta           `json:"oe,omitempty"`
	Counts           map[string]int    `json:"counts"`
	CapsHit          CapsHit           `json:"caps_hit"`
	Stats            map[string]*int64 `json:"stats"`
	Containers       []Container       `json:"containers"`
	EmptyDepartments []Ref             `json:"empty_departments,omitempty"`
	// The blueprint view (M09 §5.1): when the registries were read, the
	// groups inside the containers, validation problems and each source.
	CompiledAt *time.Time    `json:"compiled_at,omitempty"`
	Groups     []Group       `json:"groups,omitempty"`
	Problems   []Problem     `json:"problems,omitempty"`
	Sources    []SourceState `json:"sources,omitempty"`
	// The brain views (W06 §10). Each is set by its own view and omitted
	// everywhere else, so the other views' meta is unchanged.
	*BrainMeta
	*BrainCoreMeta
	// The blueprint view's chain of command (W08 §9), set by view=blueprint
	// only, so the other views' meta is unchanged.
	*BlueprintSpineMeta
	// The skills view's domains (W07 §10), set by view=skills only, so the
	// other views' meta is unchanged.
	*SkillsMeta
	// KeyParts is what the builder adds to the content key (OE host, latest
	// modified_at). It isn't sent.
	KeyParts []string `json:"-"`
}

// SkillsMeta is view=skills' W07 addition: the drawn (non-archived) skills
// per domain, each skill counted once (not once per sector copy), domains by
// count descending then name, and groups likewise.
type SkillsMeta struct {
	Domains []SkillsDomainCount `json:"domains"`
}

// SkillsDomainCount is one domain with its skill count and groups.
type SkillsDomainCount struct {
	Name   string             `json:"name"`
	Count  int                `json:"count"`
	Groups []SkillsGroupCount `json:"groups"`
}

// SkillsGroupCount is one group inside a domain; Name is the bare group
// name ("Calls"), not "Domain/Group".
type SkillsGroupCount struct {
	Name  string `json:"name"`
	Count int    `json:"count"`
}

// BlueprintSpineMeta is view=blueprint's W08 additions: the owner's person
// node (the operator drawn above the workspace, null when the owner has no
// person node) and the spine "Trace the chain" walks, top to bottom.
type BlueprintSpineMeta struct {
	OperatorID *string     `json:"operator_id"`
	Spine      []SpineStep `json:"spine"`
}

// SpineStep is one step of the spine: one node down to the nodes under it.
type SpineStep struct {
	From string   `json:"from"`
	To   []string `json:"to"`
}

// BrainMeta is view=brain's meta: every department with its OE mapping and
// files, the caps applied server-side, and what the core holds.
type BrainMeta struct {
	Departments []BrainDepartment `json:"departments"`
	Caps        BrainCaps         `json:"caps"`
	Core        BrainCore         `json:"core"`
}

// BrainDepartment is one department's mapping. FilesTotal is null when the
// department is unmapped or there is no OE read.
type BrainDepartment struct {
	ID         string  `json:"id"`
	OENode     *string `json:"oe_node"`
	Mapping    string  `json:"mapping"` // owner | name | slug | none
	FilesTotal *int    `json:"files_total"`
	FilesShown int     `json:"files_shown"`
}

// BrainCaps are the rest set's caps.
type BrainCaps struct {
	AgentsPerDepartment int `json:"agents_per_department"`
	SkillsPerAgent      int `json:"skills_per_agent"`
	FilesPerDepartment  int `json:"files_per_department"`
}

// BrainCore is what the core holds; both are null with no OE read.
type BrainCore struct {
	PagesTotal  *int `json:"pages_total"`
	PagesInCore *int `json:"pages_in_core"`
}

// BrainCoreMeta is view=brain_core's meta.
type BrainCoreMeta struct {
	PagesTotal *int `json:"pages_total"`
	PagesDrawn int  `json:"pages_drawn"`
}

// Payload is GET /graph's body.
type Payload struct {
	Nodes []Node `json:"nodes"`
	Edges []Edge `json:"edges"`
	Meta  Meta   `json:"meta"`
}

// Ptr is a helper for optional string fields.
func Ptr[T any](v T) *T { return &v }
