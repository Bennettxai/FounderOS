package terminals

import (
	"bytes"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"unicode/utf8"
)

// K10 import records (CONTRACTS K10, contracts/import/records.json). The
// server refuses secret shapes whatever the client sends (S I9, S-I-10):
// every record is closed (no field outside the schema), and every free
// string refuses an email, a NAME=value assignment, a URL and the known
// token shapes. TestRecordsMatchContractFixtures runs the contract's valid
// and invalid fixtures through this file, so the two can't drift.

// Record is one K10 record as the importer sends it.
type ProjectRecord struct {
	ID            string  `json:"id"`
	MachineID     string  `json:"machine_id"`
	Source        string  `json:"source"`
	SourceID      string  `json:"source_id"`
	Tool          *string `json:"tool,omitempty"`
	Name          string  `json:"name"`
	Color         *string `json:"color,omitempty"`
	RepoPath      string  `json:"repo_path"`
	RemoteURL     *string `json:"remote_url,omitempty"`
	DefaultBranch *string `json:"default_branch,omitempty"`
}

type WorkspaceRecord struct {
	ID        string  `json:"id"`
	ProjectID string  `json:"project_id"`
	Source    string  `json:"source"`
	SourceID  string  `json:"source_id"`
	Kind      string  `json:"kind"`
	Path      string  `json:"path"`
	Branch    *string `json:"branch,omitempty"`
	Archived  *bool   `json:"archived"`
}

type PresetRecord struct {
	ID              string   `json:"id"`
	Source          string   `json:"source"`
	Label           string   `json:"label"`
	Command         string   `json:"command"`
	Args            []string `json:"args"`
	PromptTransport string   `json:"prompt_transport"`
	PromptArgs      []string `json:"prompt_args,omitempty"`
	SessionIDArgs   []string `json:"session_id_args,omitempty"`
	ResumeArgs      []string `json:"resume_args,omitempty"`
	ForkArgs        []string `json:"fork_args,omitempty"`
}

type PreviewSkip struct {
	Reason string `json:"reason"`
}

type PreviewSource struct {
	Source string `json:"source"`
	Found  struct {
		Projects   *int `json:"projects"`
		Workspaces *int `json:"workspaces"`
		Presets    *int `json:"presets"`
	} `json:"found"`
	Skipped []PreviewSkip `json:"skipped"`
}

type PreviewRecord struct {
	Sources []PreviewSource `json:"sources"`
}

var (
	k10Sources = map[string]bool{"paradev-v2": true, "paradev-v1": true, "orca": true, "detector": true, "disk": true}
	k10Kinds   = map[string]bool{"worktree": true, "session": true, "local": true}
	// SkipReasons is K10's skipped.reason enum (P-T-1, CP-S-6, CR73).
	SkipReasons = map[string]bool{
		"deleted": true, "archived": true, "detached": true, "outside_home": true, "not_git": true,
		"bypass_flag": true, "never_read": true, "parse_error": true,
		"cli_unavailable": true, "locked": true, "unreadable": true,
	}

	reEmail   = regexp.MustCompile(`[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}`)
	reAssign  = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*=`)
	reURL     = regexp.MustCompile(`[A-Za-z][A-Za-z0-9+.-]*://`)
	reToken   = regexp.MustCompile(`(sk-[A-Za-z0-9_-]{8,}|sk_(live|test)_|gh[pousr]_[A-Za-z0-9]{8,}|github_pat_|xox[abprs]-|AKIA[0-9A-Z]{12}|fos_sh_|[Bb]earer\s|eyJ[A-Za-z0-9_-]{10,}\.)`)
	rePath    = regexp.MustCompile(`^(/|[A-Za-z]:\\)`)
	reUUID    = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)
	reUUID7   = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-7[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$`)
	reTool    = regexp.MustCompile(`^[a-z0-9][a-z0-9_.-]*$`)
	reColor   = regexp.MustCompile(`^#?[A-Za-z0-9]{1,31}$`)
	reRemote  = regexp.MustCompile(`^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?/[^\s@?#]*$`)
	errClosed = fmt.Errorf("a field outside K10")
)

// safe is K10's safe_string: no email, no NAME=value, no URL, no token shape.
func safe(field, v string, max int) error {
	switch {
	case !utf8.ValidString(v) || strings.ContainsRune(v, 0):
		return fmt.Errorf("%s: not text", field)
	case utf8.RuneCountInString(v) > max:
		return fmt.Errorf("%s: longer than %d", field, max)
	case reEmail.MatchString(v):
		return fmt.Errorf("%s: holds an email", field)
	case reAssign.MatchString(v):
		return fmt.Errorf("%s: holds an assignment", field)
	case reURL.MatchString(v):
		return fmt.Errorf("%s: holds a URL", field)
	case reToken.MatchString(v):
		return fmt.Errorf("%s: holds a token", field)
	}
	return nil
}

func safePath(field, v string) error {
	if v == "" || !rePath.MatchString(v) {
		return fmt.Errorf("%s: not an absolute path", field)
	}
	return safe(field, v, 1024)
}

func safeList(field string, vs []string, maxItems, maxLen int) error {
	if len(vs) > maxItems {
		return fmt.Errorf("%s: more than %d", field, maxItems)
	}
	for _, v := range vs {
		if err := safe(field, v, maxLen); err != nil {
			return err
		}
	}
	return nil
}

// decodeClosed decodes raw into v and refuses any field v doesn't name.
func decodeClosed(raw json.RawMessage, v any) error {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		if strings.Contains(err.Error(), "unknown field") {
			return errClosed
		}
		return fmt.Errorf("not the record's shape")
	}
	if dec.More() {
		return fmt.Errorf("trailing data")
	}
	return nil
}

// requireKeys refuses a record missing a required key (JSON null counts as
// present only where the schema allows it, which K10 never does).
func requireKeys(raw json.RawMessage, keys ...string) error {
	var m map[string]json.RawMessage
	if err := json.Unmarshal(raw, &m); err != nil {
		return fmt.Errorf("not an object")
	}
	for _, k := range keys {
		v, ok := m[k]
		if !ok || string(v) == "null" {
			return fmt.Errorf("%s is required", k)
		}
	}
	return nil
}

// ParseProject validates one K10 Project.
func ParseProject(raw json.RawMessage) (ProjectRecord, error) {
	var p ProjectRecord
	if err := requireKeys(raw, "id", "machine_id", "source", "source_id", "name", "repo_path"); err != nil {
		return p, err
	}
	if err := decodeClosed(raw, &p); err != nil {
		return p, err
	}
	if !reUUID7.MatchString(p.ID) || !reUUID.MatchString(p.MachineID) {
		return p, fmt.Errorf("ids")
	}
	if !k10Sources[p.Source] {
		return p, fmt.Errorf("source")
	}
	if err := safe("source_id", p.SourceID, 256); err != nil {
		return p, err
	}
	if p.Tool != nil {
		if err := safe("tool", *p.Tool, 64); err != nil || !reTool.MatchString(*p.Tool) {
			return p, fmt.Errorf("tool")
		}
	}
	if err := safe("name", p.Name, 200); err != nil {
		return p, err
	}
	if p.Color != nil {
		if err := safe("color", *p.Color, 32); err != nil || !reColor.MatchString(*p.Color) {
			return p, fmt.Errorf("color")
		}
	}
	if err := safePath("repo_path", p.RepoPath); err != nil {
		return p, err
	}
	if p.RemoteURL != nil && (len(*p.RemoteURL) > 1024 || !reRemote.MatchString(*p.RemoteURL)) {
		return p, fmt.Errorf("remote_url")
	}
	if p.DefaultBranch != nil {
		if err := safe("default_branch", *p.DefaultBranch, 255); err != nil {
			return p, err
		}
	}
	return p, nil
}

// ParseWorkspace validates one K10 Workspace.
func ParseWorkspace(raw json.RawMessage) (WorkspaceRecord, error) {
	var w WorkspaceRecord
	if err := requireKeys(raw, "id", "project_id", "source", "source_id", "kind", "path", "archived"); err != nil {
		return w, err
	}
	if err := decodeClosed(raw, &w); err != nil {
		return w, err
	}
	if !reUUID7.MatchString(w.ID) || !reUUID7.MatchString(w.ProjectID) {
		return w, fmt.Errorf("ids")
	}
	if !k10Sources[w.Source] || !k10Kinds[w.Kind] {
		return w, fmt.Errorf("source or kind")
	}
	if err := safe("source_id", w.SourceID, 256); err != nil {
		return w, err
	}
	if err := safePath("path", w.Path); err != nil {
		return w, err
	}
	if w.Branch != nil {
		if err := safe("branch", *w.Branch, 255); err != nil {
			return w, err
		}
	}
	return w, nil
}

// ParsePreset validates one K10 Preset. There is no env field: the closed
// decode refuses one (D45).
func ParsePreset(raw json.RawMessage) (PresetRecord, error) {
	var p PresetRecord
	if err := requireKeys(raw, "id", "source", "label", "command", "args", "prompt_transport"); err != nil {
		return p, err
	}
	if err := decodeClosed(raw, &p); err != nil {
		return p, err
	}
	if !reUUID7.MatchString(p.ID) || !k10Sources[p.Source] {
		return p, fmt.Errorf("id or source")
	}
	if p.PromptTransport != "argument" && p.PromptTransport != "stdin" {
		return p, fmt.Errorf("prompt_transport")
	}
	if err := safe("label", p.Label, 80); err != nil {
		return p, err
	}
	if p.Command == "" {
		return p, fmt.Errorf("command")
	}
	if err := safe("command", p.Command, 512); err != nil {
		return p, err
	}
	if err := safeList("args", p.Args, 64, 1024); err != nil {
		return p, err
	}
	for name, l := range map[string][]string{"prompt_args": p.PromptArgs, "session_id_args": p.SessionIDArgs, "resume_args": p.ResumeArgs, "fork_args": p.ForkArgs} {
		if err := safeList(name, l, 16, 1024); err != nil {
			return p, err
		}
	}
	return p, nil
}

// ParsePreview validates a K10 Preview: counts and reasons, nothing else.
func ParsePreview(raw json.RawMessage) (PreviewRecord, error) {
	var p PreviewRecord
	if err := requireKeys(raw, "sources"); err != nil {
		return p, err
	}
	if err := decodeClosed(raw, &p); err != nil {
		return p, err
	}
	if len(p.Sources) > 16 {
		return p, fmt.Errorf("sources")
	}
	var srcs []json.RawMessage
	var outer struct {
		Sources []json.RawMessage `json:"sources"`
	}
	_ = json.Unmarshal(raw, &outer)
	srcs = outer.Sources
	for i, s := range p.Sources {
		if err := requireKeys(srcs[i], "source", "found", "skipped"); err != nil {
			return p, err
		}
		var f struct {
			Found json.RawMessage `json:"found"`
		}
		_ = json.Unmarshal(srcs[i], &f)
		if err := requireKeys(f.Found, "projects", "workspaces", "presets"); err != nil {
			return p, err
		}
		if !k10Sources[s.Source] || len(s.Skipped) > 10000 {
			return p, fmt.Errorf("source")
		}
		for _, n := range []*int{s.Found.Projects, s.Found.Workspaces, s.Found.Presets} {
			if n == nil || *n < 0 {
				return p, fmt.Errorf("found")
			}
		}
		for _, k := range s.Skipped {
			if !SkipReasons[k.Reason] {
				return p, fmt.Errorf("reason")
			}
		}
	}
	return p, nil
}

// ParseAnyRecord is records.json's anyOf: one of the four shapes.
func ParseAnyRecord(raw json.RawMessage) error {
	if _, err := ParseProject(raw); err == nil {
		return nil
	}
	if _, err := ParseWorkspace(raw); err == nil {
		return nil
	}
	if _, err := ParsePreset(raw); err == nil {
		return nil
	}
	if _, err := ParsePreview(raw); err == nil {
		return nil
	}
	return fmt.Errorf("not a K10 record")
}
