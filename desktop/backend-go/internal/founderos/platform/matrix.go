package platform

import (
	"context"
	"fmt"
	"regexp"
	"sort"
	"sync"
)

// ToolInfo is what the permission matrix and the module switches need to know
// about an agent tool. The M05 tool registry declares every tool here; until
// it lands, modules declare their own (settings does).
type ToolInfo struct {
	Name   string      `json:"tool"`
	Module string      `json:"module"`
	Class  ActionClass `json:"class"`
}

// ToolIndex is the platform's list of agent tools.
type ToolIndex struct {
	mu   sync.Mutex
	list []ToolInfo
}

var toolNamePattern = regexp.MustCompile(`^[a-z][a-z0-9_]{2,63}$`)

// Declare adds a tool. A bad name or class, an unknown module or a duplicate
// panics at boot.
func (t *ToolIndex) Declare(ti ToolInfo) {
	if !toolNamePattern.MatchString(ti.Name) {
		panic(fmt.Sprintf("founderos: tool name %q must match %s", ti.Name, toolNamePattern))
	}
	if !ti.Class.Valid() {
		panic(fmt.Sprintf("founderos: tool %s has bad class %q", ti.Name, ti.Class))
	}
	if ti.Module == "" {
		panic(fmt.Sprintf("founderos: tool %s has no module", ti.Name))
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	for _, x := range t.list {
		if x.Name == ti.Name {
			panic(fmt.Sprintf("founderos: tool %s declared twice", ti.Name))
		}
	}
	t.list = append(t.list, ti)
}

// All returns every declared tool, sorted by name.
func (t *ToolIndex) All() []ToolInfo {
	t.mu.Lock()
	out := append([]ToolInfo(nil), t.list...)
	t.mu.Unlock()
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

// AvailableTools returns the tools agents may use in the scope's workspace:
// a switched-off module's tools are hidden (M12-B08).
func (d *Deps) AvailableTools(ctx context.Context) ([]ToolInfo, error) {
	off, err := d.DisabledModules(ctx)
	if err != nil {
		return nil, err
	}
	var out []ToolInfo
	for _, t := range d.Tools.All() {
		if !off[t.Module] {
			out = append(out, t)
		}
	}
	return out, nil
}

// MatrixRoute is one row of the permission matrix (M12 §5.1).
type MatrixRoute struct {
	Perm   string      `json:"perm"`
	Module string      `json:"module"`
	Method string      `json:"method"`
	Path   string      `json:"path"`
	Kind   RouteKind   `json:"kind"`
	Min    *string     `json:"min"` // null for routes without a session role (worker, hook, signed, public)
	Class  ActionClass `json:"class"`
}

// Matrix is every registered route and agent tool.
type Matrix struct {
	Routes []MatrixRoute `json:"routes"`
	Tools  []ToolInfo    `json:"tools"`
}

// Matrix builds the permission matrix from the registry.
func (d *Deps) Matrix() Matrix {
	m := Matrix{Routes: []MatrixRoute{}, Tools: []ToolInfo{}}
	for _, r := range d.Routes.All() {
		row := MatrixRoute{Perm: r.Perm, Module: r.Module, Method: r.Method, Path: r.Path, Kind: r.Kind, Class: r.Class}
		if r.Kind == KindSession {
			s := r.MinRole.String()
			row.Min = &s
		}
		m.Routes = append(m.Routes, row)
	}
	m.Tools = append(m.Tools, d.Tools.All()...)
	return m
}

// Roles lists the member roles from highest to lowest (§6.2).
var Roles = []Role{RoleOwner, RoleAdmin, RoleManager, RoleMember}

// ParseMemberRole parses one of the four member roles; anything else is false.
func ParseMemberRole(s string) (Role, bool) {
	r := ParseRole(s)
	return r, r != RoleNone
}
