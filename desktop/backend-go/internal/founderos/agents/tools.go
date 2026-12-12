package agents

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Tool is one agent tool (§7.1). Every module registers its tools with
// RegisterTool from its Register; a contract breach panics at boot.
type Tool struct {
	Name        string                                           // ^[a-z][a-z0-9_]{2,63}$, "<module>_<verb>", unique
	Module      string                                           // owning module package
	Description string                                           // shown to the model and in the UI, <= 400 chars
	Class       platform.ActionClass                             // read | write | spend | send | destroy
	Args        any                                              // a Go struct; JSON Schema generated (SchemaOf), secret:"true" redacts
	Estimate    func(ToolCtx, json.RawMessage) (Estimate, error) // required for spend (and for ClassFor)
	Loss        func(ToolCtx, json.RawMessage) (string, error)   // required for destroy
	Configured  func(ToolCtx) (ok bool, setupHref string)        // nil = always configured
	Run         func(ToolCtx, json.RawMessage) (ToolResult, error)

	// ClassFor picks the class per call when it depends on state (R3: a
	// command on a running computer is write, one that must wake it first is
	// spend; see ExecClass). It may only return Class or a stricter class.
	ClassFor func(ToolCtx, json.RawMessage) (platform.ActionClass, error)
	// DefaultAutoApprove starts every grant with auto_approve on (R12). Not
	// allowed for send or destroy tools.
	DefaultAutoApprove bool
	// Locked (R12) fixes the grant on the owning module's built-in agents: no
	// one can change or remove it there. Other agents grant it as usual.
	Locked bool
	// ApprovalKind names the fos_approvals kind for this tool's gated calls
	// (M02: "studio.<tool>"). Default agents.tool_call. M05 registers the kind
	// with its own run-once executor, so it must not exist yet.
	ApprovalKind string
	// ApprovalExpiry shortens the approval's 72 h expiry (needs ApprovalKind).
	ApprovalExpiry time.Duration
	// RejectReasonOptional lets a person decline without a reason (needs
	// ApprovalKind; Studio's one-tap decline). The default kinds require one.
	RejectReasonOptional bool
	// Proposal adds a summary and extra payload fields to the approval card.
	Proposal func(ToolCtx, json.RawMessage) (Proposal, error)
	// Connection names the M10 catalogue entry the tool depends on (its
	// slug), so the agent sheet's Connected to shows that entry's honest
	// state. Empty: the slug in Configured's Set up href, else none.
	Connection string

	// W01-SEC-09 (egress.go). Egress names the arguments whose values leave
	// FounderOS when the tool runs; Local says why none does. Every gated
	// tool declares one (TestEgressToolsDeclareArguments). Untrusted: its
	// results carry outside text, so a turn that ran it asks before any
	// egress call. NeverAuto: every call asks, whatever the grant.
	Egress    []string
	Local     string
	Untrusted bool
	NeverAuto bool

	schema  map[string]any
	secrets []string
}

// ToolCtx is what a tool runs with. Ctx carries the run's workspace scope
// (an agent acting for the user) and, inside Run, the workspace transaction.
type ToolCtx struct {
	Ctx         context.Context
	WorkspaceID string
	AgentID     string
	RunID       string
	ThreadID    string
	UserID      string
	Deps        *platform.Deps
}

// ToolResult is what a tool returns. Summary is the one line the tool row and
// later turns show; Data is what the model reads this turn.
type ToolResult struct {
	Summary string
	Data    any
	Links   []Link
	Usage   []UsageRef
}

// Link is a link on a tool row.
type Link struct {
	Label string `json:"label"`
	Href  string `json:"href"`
}

// UsageRef points at a fos_usage_events row the tool's module wrote.
type UsageRef struct {
	UsageEventID uuid.UUID `json:"usage_event_id"`
}

// Estimate is a spend tool's cost before it runs. Cents nil means unknown
// ("Cost not given"); Kind is the usage kind it spends (default other).
type Estimate struct {
	Cents     *float64
	Kind      platform.UsageKind
	Statement string
	Live      bool // real money on a paid service (not a fake)
}

// Proposal shapes the approval card for a gated call.
type Proposal struct {
	Summary string
	Extra   map[string]any
}

// DefaultApprovalKind is the kind a gated call of class c uses unless the
// tool names its own: agents.tool_write, _spend, _send or _destroy, so the
// approval row carries the call's real class.
func DefaultApprovalKind(c platform.ActionClass) string { return "agents.tool_" + string(c) }

// ExecClass is the R3 class of running a command on a computer: write when it
// is already running, spend when it has to be started or woken first (the
// wake goes through the spend gate). M06's exec tool returns it from ClassFor.
func ExecClass(running bool) platform.ActionClass {
	if running {
		return platform.ClassWrite
	}
	return platform.ClassSpend
}

// classRank orders the classes by strictness.
var classRank = map[platform.ActionClass]int{
	platform.ClassRead: 0, platform.ClassWrite: 1, platform.ClassSpend: 2, platform.ClassSend: 3, platform.ClassDestroy: 4,
}

var toolName = regexp.MustCompile(`^[a-z][a-z0-9_]{2,63}$`)

// Validate checks t against the §7.1 contract.
func (t *Tool) Validate() error {
	var errs []string
	bad := func(f string, a ...any) { errs = append(errs, fmt.Sprintf(f, a...)) }
	if !toolName.MatchString(t.Name) {
		bad("name must match %s", toolName)
	}
	if strings.TrimSpace(t.Module) == "" {
		bad("no module")
	} else if t.Name != "" && !strings.HasPrefix(t.Name, strings.ReplaceAll(t.Module, "-", "_")+"_") {
		bad("name must start with %q (<module>_<verb>)", t.Module+"_")
	}
	if d := strings.TrimSpace(t.Description); d == "" || len([]rune(d)) > 400 {
		bad("description must be 1 to 400 characters")
	}
	if !t.Class.Valid() {
		bad("no action class (read, write, spend, send or destroy)")
	}
	if t.Args == nil {
		bad("no args schema (Args must be a struct)")
	} else if s, secrets, err := SchemaOf(t.Args); err != nil {
		bad("args schema: %v", err)
	} else {
		t.schema, t.secrets = s, secrets
	}
	if t.Run == nil {
		bad("no Run")
	}
	if t.Class == platform.ClassSpend && t.Estimate == nil {
		bad("a spend tool needs an Estimate")
	}
	if t.ClassFor != nil && t.Estimate == nil {
		bad("a tool with ClassFor may become spend, so it needs an Estimate")
	}
	if t.Class == platform.ClassDestroy && t.Loss == nil {
		bad("a destroy tool needs a Loss statement")
	}
	if t.DefaultAutoApprove && (t.Class == platform.ClassSend || t.Class == platform.ClassDestroy) {
		bad("send and destroy tools can't default to auto-approve")
	}
	if t.ApprovalExpiry < 0 || t.ApprovalExpiry > platform.DefaultApprovalExpiry {
		bad("approval expiry must be between 0 and 72h")
	}
	if (t.ApprovalExpiry > 0 || t.RejectReasonOptional) && t.ApprovalKind == "" {
		bad("a shorter approval expiry or an optional reject reason needs its own ApprovalKind")
	}
	// W01-SEC-09b, 09c.
	if len(t.Egress) > 0 && t.Local != "" {
		bad("a tool declares egress arguments or a local reason, not both")
	}
	if len(t.Egress) > 0 && t.Class == platform.ClassRead && t.ClassFor == nil {
		bad("a read tool runs without approval, so it can't send arguments out; make it write or stricter")
	}
	if t.NeverAuto && t.DefaultAutoApprove {
		bad("a never-auto tool can't default to auto-approve")
	}
	if len(t.Egress) > 0 && t.schema != nil {
		props, _ := t.schema["properties"].(map[string]any)
		for _, a := range t.Egress {
			if _, ok := props[a]; !ok {
				bad("egress argument %q isn't in the args schema", a)
			}
		}
	}
	if len(errs) > 0 {
		return fmt.Errorf("agent tool %q: %s", t.Name, strings.Join(errs, "; "))
	}
	return nil
}

// Schema is the generated JSON Schema of the tool's args.
func (t Tool) Schema() map[string]any { return t.schema }

// Secrets are the args fields redacted in steps and on cards.
func (t Tool) Secrets() []string { return append([]string(nil), t.secrets...) }

// kind is the approval kind a gated call of class c uses.
func (t Tool) kind(c platform.ActionClass) string {
	if t.ApprovalKind != "" {
		return t.ApprovalKind
	}
	return DefaultApprovalKind(c)
}

// Gated reports whether a call can ever need approval.
func (t Tool) Gated() bool { return t.Class != platform.ClassRead || t.ClassFor != nil }

// classOf is the call's class (ClassFor may only make it stricter).
func (t Tool) classOf(tc ToolCtx, args json.RawMessage) (platform.ActionClass, error) {
	if t.ClassFor == nil {
		return t.Class, nil
	}
	c, err := t.ClassFor(tc, args)
	if err != nil {
		return "", err
	}
	if !c.Valid() || classRank[c] < classRank[t.Class] {
		return "", fmt.Errorf("tool %s: ClassFor returned %q, which is not %s or stricter", t.Name, c, t.Class)
	}
	return c, nil
}

// configured reports Configured (nil = always).
func (t Tool) configured(tc ToolCtx) (bool, string) {
	if t.Configured == nil {
		return true, ""
	}
	return t.Configured(tc)
}

// Registry is a Deps' tool registry.
type Registry struct {
	d     *platform.Deps
	mu    sync.RWMutex
	tools map[string]*Tool
	kinds map[string]bool
}

type regKey struct{}

var regMu sync.Mutex

// registry returns d's registry, creating it (and the default approval kind)
// on first use, so modules can register tools in any order.
func registry(d *platform.Deps) *Registry {
	regMu.Lock()
	defer regMu.Unlock()
	if v, ok := d.Lookup(regKey{}); ok {
		return v.(*Registry)
	}
	r := &Registry{d: d, tools: map[string]*Tool{}, kinds: map[string]bool{}}
	d.Provide(regKey{}, r)
	for _, c := range []platform.ActionClass{platform.ClassWrite, platform.ClassSpend, platform.ClassSend, platform.ClassDestroy} {
		r.ensureKind(DefaultApprovalKind(c), c, 0, true)
	}
	return r
}

// ensureKind registers an approval kind run by M05's executor.
func (r *Registry) ensureKind(name string, class platform.ActionClass, expiry time.Duration, reasonRequired bool) {
	if r.kinds[name] {
		return
	}
	if _, exists := r.d.Approvals.Kind(name); exists {
		panic(fmt.Sprintf("founderos: approval kind %s is already registered by another module; an agent tool can't reuse it", name))
	}
	d := r.d
	err := d.Approvals.RegisterKind(platform.ApprovalKind{
		Name: name, Class: class, Expiry: expiry, ReasonRequired: reasonRequired, DecideRole: platform.RoleMember,
		Execute: func(ctx context.Context, ap platform.Approval) (any, error) { return From(d).executeApproval(ctx, ap) },
	})
	if err != nil {
		panic("founderos: " + err.Error())
	}
	r.kinds[name] = true
}

// RegisterTool adds t to d's registry (call it from the module's Register).
// It panics on any §7.1 contract breach or a duplicate name, and declares the
// tool in the platform's tool index (the permission matrix, module switches).
func RegisterTool(d *platform.Deps, t Tool) {
	t = declare(t) // W01-SEC-09: the egress, taint and never-auto tables
	if err := t.Validate(); err != nil {
		panic("founderos: " + err.Error())
	}
	r := registry(d)
	r.mu.Lock()
	defer r.mu.Unlock()
	if _, dup := r.tools[t.Name]; dup {
		panic(fmt.Sprintf("founderos: agent tool %s registered twice", t.Name))
	}
	declared := false
	for _, x := range d.Tools.All() {
		if x.Name == t.Name {
			if x.Module != t.Module || x.Class != t.Class {
				panic(fmt.Sprintf("founderos: agent tool %s is declared as %s/%s in the platform index but registers as %s/%s", t.Name, x.Module, x.Class, t.Module, t.Class))
			}
			declared = true
		}
	}
	if !declared {
		d.Tools.Declare(platform.ToolInfo{Name: t.Name, Module: t.Module, Class: t.Class})
	}
	if t.Gated() && t.ApprovalKind != "" {
		class := t.Class
		if class == platform.ClassRead {
			class = platform.ClassWrite
		}
		regMu.Lock()
		r.ensureKind(t.ApprovalKind, class, t.ApprovalExpiry, !t.RejectReasonOptional)
		regMu.Unlock()
	}
	cp := t
	r.tools[t.Name] = &cp
}

// SimpleTool adapts a module tool written before this registry (settings'
// Tool: a name, class, description, args and a Run returning any).
type SimpleTool struct {
	Name, Module, Description string
	Class                     platform.ActionClass
	Args                      any
	Run                       func(ctx context.Context, args json.RawMessage) (any, error)
}

// RegisterSimple registers a SimpleTool: its result is the data the model
// reads, summarised in one line.
func RegisterSimple(d *platform.Deps, s SimpleTool) {
	run := s.Run
	RegisterTool(d, Tool{
		Name: s.Name, Module: s.Module, Description: s.Description, Class: s.Class, Args: s.Args,
		Run: func(tc ToolCtx, args json.RawMessage) (ToolResult, error) {
			v, err := run(tc.Ctx, args)
			if err != nil {
				return ToolResult{}, err
			}
			return ToolResult{Summary: summarize(v), Data: v}, nil
		},
	})
}

// summarize is a one-line view of a result.
func summarize(v any) string {
	switch x := v.(type) {
	case nil:
		return "Done."
	case string:
		return clip(x, 200)
	}
	b, err := json.Marshal(v)
	if err != nil {
		return "Done."
	}
	var arr []any
	if json.Unmarshal(b, &arr) == nil {
		if len(arr) == 1 {
			return "1 item."
		}
		return fmt.Sprintf("%d items.", len(arr))
	}
	return clip(string(b), 200)
}

// Tools lists d's registered tools by name.
func Tools(d *platform.Deps) []Tool {
	r := registry(d)
	r.mu.RLock()
	defer r.mu.RUnlock()
	out := make([]Tool, 0, len(r.tools))
	for _, t := range r.tools {
		out = append(out, *t)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

// LookupTool finds a registered tool.
func LookupTool(d *platform.Deps, name string) (Tool, bool) {
	r := registry(d)
	r.mu.RLock()
	defer r.mu.RUnlock()
	t, ok := r.tools[name]
	if !ok {
		return Tool{}, false
	}
	return *t, true
}

// ToolView is one GET /agents/tools row.
type ToolView struct {
	Name               string         `json:"name"`
	Module             string         `json:"module"`
	Class              string         `json:"class"`
	Description        string         `json:"description"`
	ArgsSchema         map[string]any `json:"args_schema"`
	Configured         bool           `json:"configured"`
	SetupHref          *string        `json:"setup_href"`
	DefaultAutoApprove bool           `json:"default_auto_approve"`
	Locked             bool           `json:"locked"`
	AutoApproveAllowed bool           `json:"auto_approve_allowed"`
}

// autoApproveAllowed: never for send or destroy (§5.1, every role).
func autoApproveAllowed(c platform.ActionClass) bool {
	return c != platform.ClassSend && c != platform.ClassDestroy
}

// errToolUnknown is a grant for a tool nobody registers.
var errToolUnknown = errors.New("unknown tool")
