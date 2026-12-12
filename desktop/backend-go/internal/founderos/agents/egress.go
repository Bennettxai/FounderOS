package agents

// W01-SEC-09 (research 06 §4.7): what an agent's tool calls can carry out of
// FounderOS, and when a prompt injection could be steering them.
//
//   - 09a taint: a tool whose results carry text from outside the workspace's
//     own people (scraped posts, ingested pages, collaborator notes, machine
//     output, lead forms, imported skills) is untrusted. Once one has run in a
//     turn, or its row is in the thread's history, the turn is tainted, and
//     every egress call needs approval even when the grant auto-approves it.
//   - 09b egress: each gated tool names the arguments whose values leave
//     FounderOS when it runs (a URL fetched, a command run on a machine, a
//     recipient, a body), or says why none does (Local). The approval card
//     shows the egress arguments in full. TestEgressToolsDeclareArguments
//     fails a gated tool with neither.
//   - 09c never-auto: some tools (compute_exec) always ask, whatever the grant.
//   - 09e redaction: secret-looking values (provider keys, tokens, private
//     keys, this server's own key values) are replaced with [redacted] in a
//     call's arguments before anything else sees them: the gate, the approval
//     row and card, the tool itself. A key planted in untrusted content can't
//     ride a tool call out.
//
// Module tools declare these here, keyed by name, so the declarations sit in
// one reviewed place (W01 owns the class and egress declarations, master §4);
// a tool may also set the Tool fields itself (compute_exec does).

import (
	"encoding/json"
	"os"
	"regexp"
	"sort"
	"strings"
	"sync"
)

// egressTable is the 09b declaration of each module tool that is gated (or
// could be): Args leave FounderOS; Local says why nothing does.
var egressTable = map[string]EgressDecl{
	// agents
	"agents_delegate":         {Local: "hands work to another agent of this workspace"},
	"agents_dispatch_run":     {Args: []string{"request"}}, // a command on a cloud computer, or a task
	"agents_schedules_create": {Local: "a FounderOS schedule row"},
	"agents_tasks_create":     {Local: "a FounderOS task row"},
	"agents_tasks_update":     {Local: "a FounderOS task row"},
	// brain
	"brain_ingest_text": {Local: "stored in the workspace's own brain (OptimalEngine, part of FounderOS)"},
	"brain_ingest_url":  {Args: []string{"url"}}, // the page is fetched from the web
	// compute
	"compute_create": {Args: []string{"name"}},    // MIOSA makes a machine with this name
	"compute_exec":   {Args: []string{"command"}}, // runs on a machine with network access
	"compute_start":  {Local: "MIOSA gets only the machine's own id"},
	"compute_stop":   {Local: "MIOSA gets only the machine's own id"},
	// funnel
	"funnel_lead_magnet_delete":   {Local: "a FounderOS register row"},
	"funnel_lead_magnet_register": {Local: "a FounderOS register row (the link is stored, not fetched)"},
	"funnel_lead_magnet_update":   {Local: "a FounderOS register row (the link is stored, not fetched)"},
	// Content Lab
	"lab_add_source":        {Args: []string{"handle"}}, // Content Lab reads this account from the platform
	"lab_create_idea":       {Local: "a Content Lab idea row"},
	"lab_dismiss_idea":      {Local: "a Content Lab idea row"},
	"lab_freeze_prediction": {Local: "a Content Lab prediction row"},
	"lab_generate_ideas":    {Local: "the workspace's model provider, as for this chat"},
	"lab_remove_source":     {Local: "a Content Lab source row"},
	"lab_run":               {Args: []string{"scope"}}, // the run reads these accounts or queries from the platforms
	"lab_send_to_studio":    {Local: "a Studio idea row"},
	"lab_write_script":      {Local: "the workspace's model provider, as for this chat"},
	// settings and skills
	"settings_propose_department": {Local: "an approval row"},
	"skills_create":               {Local: "a FounderOS skill"},
	"skills_link_agent":           {Local: "a FounderOS skill link"},
	"skills_update_body":          {Local: "a FounderOS skill version"},
	// Studio
	"studio_add_note":         {Local: "a Studio note"},
	"studio_answer_run":       {Local: "the workspace's own Studio worker"},
	"studio_approve":          {Local: "a Studio edit's state"},
	"studio_assign_footage":   {Local: "Studio footage rows"},
	"studio_cancel_request":   {Local: "the workspace's own Studio worker"},
	"studio_capture_idea":     {Local: "a Studio idea"},
	"studio_mark_posted":      {Local: "a Studio post row (the link is stored, not fetched)"},
	"studio_mark_seen":        {Local: "a Studio version's seen mark"},
	"studio_reopen_note":      {Local: "a Studio note"},
	"studio_request_revision": {Local: "the workspace's own Studio worker"},
	"studio_resolve_note":     {Local: "a Studio note"},
	"studio_save_rule":        {Local: "a Studio rule"},
	"studio_start_edit":       {Local: "the workspace's own Studio worker"},
}

// untrustedTable lists the tools whose results carry outside text (09a),
// with why.
var untrustedTable = map[string]string{
	"agents_activity_recent":  "tool results and replies of other runs",
	"agents_dispatch_run":     "a cloud computer's command output",
	"brain_ask":               "answers built from ingested pages",
	"brain_files":             "ingested file names",
	"brain_read":              "ingested pages",
	"brain_search":            "ingested pages",
	"compute_exec":            "a machine's command output",
	"funnel_attention":        "lead form submissions",
	"funnel_journey":          "lead form submissions and contact facts",
	"funnel_journeys":         "lead form submissions",
	"lab_ask":                 "scraped posts",
	"lab_breakouts":           "scraped posts",
	"lab_playbook":            "scraped posts",
	"lab_post":                "a scraped post",
	"lab_radar":               "scraped events and posts",
	"lab_today":               "scraped posts",
	"skills_load":             "skills imported from outside repos",
	"skills_read_file":        "skills imported from outside repos",
	"studio_compare_versions": "collaborators' notes",
	"studio_get_edit":         "collaborators' notes",
	"studio_list_notes":       "collaborators' notes",
	"studio_search_footage":   "transcripts of footage",
}

// neverAutoTable lists the tools that always ask (09c), with why.
var neverAutoTable = map[string]string{
	"compute_exec": "a shell command on a machine with network access",
}

// EgressDecl is a tool's 09b declaration.
type EgressDecl struct {
	Args  []string // arguments whose values leave FounderOS
	Local string   // why no argument leaves
}

// declare fills t's 09 fields from the tables where the tool left them unset.
func declare(t Tool) Tool {
	if d, ok := egressTable[t.Name]; ok {
		if len(t.Egress) == 0 && t.Local == "" {
			t.Egress, t.Local = append([]string(nil), d.Args...), d.Local
		}
	}
	if _, ok := untrustedTable[t.Name]; ok {
		t.Untrusted = true
	}
	if _, ok := neverAutoTable[t.Name]; ok {
		t.NeverAuto = true
	}
	return t
}

// EgressArgs are the arguments whose values leave FounderOS (09b).
func (t Tool) EgressArgs() []string { return append([]string(nil), t.Egress...) }

// LocalReason is why no argument leaves, when the tool says so.
func (t Tool) LocalReason() string { return t.Local }

// IsUntrusted reports whether the tool's results carry outside text (09a).
func (t Tool) IsUntrusted() bool { return t.Untrusted }

// IsNeverAuto reports whether every call asks (09c).
func (t Tool) IsNeverAuto() bool { return t.NeverAuto }

// HasEgress reports whether a call can carry an argument out.
func (t Tool) HasEgress() bool { return len(t.Egress) > 0 }

// autoApproveAllowedFor is autoApproveAllowed for one tool: never for a
// never-auto tool.
func autoApproveAllowedFor(t Tool) bool { return autoApproveAllowed(t.Class) && !t.NeverAuto }

// NeedsApproval is the gate's 09 rule for a call that would otherwise run on
// its grant's auto-approve: a never-auto tool always asks, and an egress tool
// asks once the turn is tainted. Read calls never ask.
func NeedsApproval(t Tool, class string, autoApprove, tainted bool) bool {
	if class == "read" {
		return false
	}
	if !autoApprove || t.NeverAuto || !autoApproveAllowed(t.Class) {
		return true
	}
	return tainted && t.HasEgress()
}

// egressValues is each egress argument's value, in full, for the card.
func egressValues(t Tool, args json.RawMessage) map[string]any {
	if len(t.Egress) == 0 {
		return nil
	}
	var m map[string]any
	if json.Unmarshal(args, &m) != nil {
		return nil
	}
	out := map[string]any{}
	for _, k := range t.Egress {
		if v, ok := m[k]; ok {
			out[k] = v
		}
	}
	return out
}

// ---- 09e: redaction before execution ----

// Redacted replaces a secret-looking value.
const Redacted = "[redacted]"

var secretPatterns = []*regexp.Regexp{
	regexp.MustCompile(`-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z0-9 ]*PRIVATE KEY-----|$)`),
	regexp.MustCompile(`\bsk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_\-]{16,}`),             // Anthropic, OpenAI and look-alikes
	regexp.MustCompile(`\b[rs]k_(?:live|test)_[A-Za-z0-9]{10,}`),                          // Stripe
	regexp.MustCompile(`\b(?:AKIA|ASIA)[0-9A-Z]{16}\b`),                                   // AWS access key ids
	regexp.MustCompile(`\bgh[pousr]_[A-Za-z0-9]{30,}\b`),                                  // GitHub tokens
	regexp.MustCompile(`\bgithub_pat_[A-Za-z0-9_]{30,}\b`),                                // GitHub fine-grained tokens
	regexp.MustCompile(`\bxox[abprs]-[A-Za-z0-9-]{10,}`),                                  // Slack tokens
	regexp.MustCompile(`\bAIza[0-9A-Za-z\-_]{35}\b`),                                      // Google API keys
	regexp.MustCompile(`\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}`), // JWTs
	regexp.MustCompile(`\bfos_mt_[A-Za-z0-9_\-]{16,}`),                                    // FounderOS machine tokens
}

// keyAssignment catches "api_key=...", "token: ..." and the like; bearer
// catches "Bearer <token>".
var (
	keyAssignment = regexp.MustCompile(`(?i)\b(api[_-]?key|secret|token|password|passwd|authorization)(["']?\s*[:=]\s*["']?)([A-Za-z0-9_\-./+=]{12,})`)
	bearer        = regexp.MustCompile(`(?i)\b(bearer\s+)[A-Za-z0-9_\-./+=]{12,}`)
)

var (
	envSecretsOnce sync.Once
	envSecrets     []string
)

// serverSecrets are this server's own key values (env vars whose names say
// key, secret, token, password or URL with credentials), at least 12
// characters, longest first.
func serverSecrets() []string {
	envSecretsOnce.Do(func() {
		for _, kv := range os.Environ() {
			k, v, ok := strings.Cut(kv, "=")
			if !ok || len(v) < 12 {
				continue
			}
			uk := strings.ToUpper(k)
			for _, w := range []string{"KEY", "SECRET", "TOKEN", "PASSWORD", "DATABASE_URL", "DSN"} {
				if strings.Contains(uk, w) {
					envSecrets = append(envSecrets, v)
					break
				}
			}
		}
		sort.Slice(envSecrets, func(i, j int) bool { return len(envSecrets[i]) > len(envSecrets[j]) })
	})
	return envSecrets
}

// redactString replaces every secret-looking part of s.
func redactString(s string) (string, bool) {
	out := s
	for _, v := range serverSecrets() {
		out = strings.ReplaceAll(out, v, Redacted)
	}
	for _, re := range secretPatterns {
		out = re.ReplaceAllString(out, Redacted)
	}
	out = keyAssignment.ReplaceAllString(out, "${1}${2}"+Redacted)
	out = bearer.ReplaceAllString(out, "${1}"+Redacted)
	return out, out != s
}

// RedactArgs is 09e: args with every secret-looking string value replaced,
// at any depth, and whether anything changed. Invalid JSON is returned as is
// (the tool's own parse refuses it).
func RedactArgs(raw json.RawMessage) (json.RawMessage, bool) {
	if len(raw) == 0 {
		return raw, false
	}
	var v any
	if json.Unmarshal(raw, &v) != nil {
		return raw, false
	}
	changed := false
	var walk func(any) any
	walk = func(x any) any {
		switch t := x.(type) {
		case string:
			r, ch := redactString(t)
			changed = changed || ch
			return r
		case map[string]any:
			for k, e := range t {
				t[k] = walk(e)
			}
			return t
		case []any:
			for i, e := range t {
				t[i] = walk(e)
			}
			return t
		default:
			return x
		}
	}
	v = walk(v)
	if !changed {
		return raw, false
	}
	b, err := json.Marshal(v)
	if err != nil {
		return raw, false
	}
	return b, true
}
