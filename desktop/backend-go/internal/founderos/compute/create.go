package compute

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/miosa"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Create (M06-B11): POST /computers and the Go path M02 and the agent tool
// share. Every create states its cost (412), passes the spend gate, takes an
// Idempotency-Key, tags the resource with the workspace and is never public.

// actAssign is the assignment, for the permission check only (it writes no
// action row).
const actAssign Action = "assign"

// AssignInput is an assignment: none, agent (id), studio or person (id).
type AssignInput struct {
	Kind AssignKind `json:"kind"`
	ID   *string    `json:"id"`
}

// CreateInput is POST /computers.
type CreateInput struct {
	Kind         Kind         `json:"kind"`
	Name         string       `json:"name"`
	Size         string       `json:"size"`
	Template     string       `json:"template"`
	TTLSec       int          `json:"ttl_sec"`
	IdleStopMin  int          `json:"idle_stop_min"`
	AlwaysOn     bool         `json:"always_on"`
	Role         Role         `json:"role"`
	Preset       string       `json:"preset"`
	Assign       *AssignInput `json:"assign"`
	Tags         []string     `json:"tags"`
	ConfirmToken string       `json:"confirm_token"`
}

// ComputerTemplates are the templates a cloud computer is made from (§4.2).
var ComputerTemplates = []string{"miosa-desktop", "miosa-sandbox"}

// SandboxTemplates are the sandbox templates used when the live template
// list doesn't parse (§4.2).
var SandboxTemplates = []string{"miosa-sandbox", "nextjs", "nextjs-postgres", "fastapi-auth", "static-html"}

// createSubject is what a create's confirm token binds to: the cost-bearing
// choices the person saw.
type createSubject struct {
	Kind     Kind   `json:"kind"`
	Template string `json:"template"`
	Size     string `json:"size"`
	TTLSec   int    `json:"ttl_sec"`
	AlwaysOn bool   `json:"always_on"`
	Role     Role   `json:"role"`
}

// Create makes a cloud computer or sandbox (POST /computers).
func (s *Service) Create(ctx context.Context, a Actor, in CreateInput, idemKey string) (*Computer, error) {
	return s.create(ctx, a, in, Confirm{Token: in.ConfirmToken}, idemKey, false)
}

// CreateConfirmed is Create for a caller whose cost was already accepted (an
// approval, or the agent's auto-approve budget).
func (s *Service) CreateConfirmed(ctx context.Context, a Actor, in CreateInput, idemKey string) (*Computer, error) {
	return s.create(ctx, a, in, Confirm{Approved: true}, idemKey, false)
}

func validTag(tags []string) error {
	if len(tags) > 20 {
		return platform.BadRequest("invalid_tags", "A computer holds at most 20 tags.")
	}
	for _, t := range tags {
		if !tagPattern(t) {
			return platform.BadRequest("invalid_tags", fmt.Sprintf("%q isn't a tag: lowercase letters, digits and dashes, up to 32.", t))
		}
	}
	return nil
}

func (s *Service) create(ctx context.Context, a Actor, in CreateInput, cf Confirm, key string, studioDefaults bool) (*Computer, error) {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return nil, platform.ErrNoScope
	}
	if !in.Kind.Cloud() {
		return nil, platform.BadRequest("invalid_kind", "Make a miosa_computer (Cloud computer) or a miosa_sandbox (Cloud sandbox). Macs are added with Add a Mac.")
	}
	name := strings.TrimSpace(in.Name)
	if name == "" || len([]rune(name)) > 60 {
		return nil, platform.BadRequest("invalid_name", "A name is 1 to 60 characters.")
	}
	role := in.Role
	if role == "" {
		role = RoleGeneral
	}
	if role != RoleGeneral && role != RoleStudioWorker {
		return nil, platform.BadRequest("invalid_role", "role is general or studio_worker.")
	}
	size := in.Size
	if in.Preset != "" {
		if a.Kind == platform.ActorAgent {
			return nil, platform.Forbidden("role_required", "Studio worker presets aren't available to agents.")
		}
		ps, ok := Presets[in.Preset]
		if !ok {
			return nil, platform.BadRequest("invalid_preset", "The preset is light, standard or heavy.")
		}
		size, role = ps, RoleStudioWorker
	}
	if _, ok := Sizes[size]; !ok {
		return nil, platform.BadRequest("invalid_size", "The size is xs, small, medium, large or xl.")
	}
	template := in.Template
	ttl := in.TTLSec
	if in.Kind == KindSandbox {
		if template == "" {
			template = "miosa-sandbox"
		}
		if ttl == 0 {
			ttl = TTLDefaultSec
		}
		if ttl < TTLMinSec || ttl > TTLMaxSec {
			return nil, platform.BadRequest("invalid_ttl", "A sandbox lives 1 minute to 1 day (60 to 86,400 seconds).")
		}
	} else {
		if template == "" {
			template = "miosa-desktop"
		}
		if ttl != 0 {
			return nil, platform.BadRequest("invalid_ttl", "Only cloud sandboxes have a time to live.")
		}
		if !contains(ComputerTemplates, template) {
			return nil, platform.BadRequest("invalid_template", "A cloud computer is made from miosa-desktop or miosa-sandbox.")
		}
	}
	if in.IdleStopMin != 0 && (in.IdleStopMin < 5 || in.IdleStopMin > 1440) {
		return nil, platform.BadRequest("invalid_idle_stop_min", "Idle minutes are 5 to 1,440.")
	}
	if in.AlwaysOn && a.Kind == platform.ActorAgent {
		return nil, platform.Forbidden("role_required", "Always on needs the admin role or higher.")
	}
	if err := validTag(in.Tags); err != nil {
		return nil, err
	}
	assign := AssignInput{Kind: AssignNone}
	if in.Assign != nil {
		assign = *in.Assign
	} else if studioDefaults && role == RoleStudioWorker {
		assign.Kind = AssignStudio
	}
	if a.Kind == platform.ActorAgent {
		id := a.ID
		assign = AssignInput{Kind: AssignAgent, ID: &id}
	}
	if key == "" {
		return nil, platform.BadRequest("idempotency_key_required", "Send an Idempotency-Key when making a computer.")
	}
	if row, ok, err := s.priorAction(ctx, ActCreate, key); err != nil {
		return nil, err
	} else if ok {
		if row.ComputerID == nil {
			msg := "That machine couldn't be made. Try again with a new Idempotency-Key."
			if row.ErrorMsg != nil {
				msg = *row.ErrorMsg
			}
			return nil, platform.Conflict("state_conflict", msg)
		}
		return s.load(ctx, *row.ComputerID)
	}
	var assignID *string
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		assignID, err = s.validateAssign(ctx, tx, KindSandbox, assign)
		return err
	}); err != nil {
		return nil, err
	}
	if in.Kind == KindSandbox && template != "miosa-sandbox" && !contains(s.sandboxTemplates(ctx), template) {
		return nil, platform.BadRequest("invalid_template", "That isn't a sandbox template FounderOS Compute offers.")
	}
	draft := &Computer{Kind: in.Kind, Role: role, Name: name, WorkspaceID: sc.WorkspaceID, AssignedKind: assign.Kind, AssignedID: assignID}
	if err := s.mayOperate(a, draft, ActCreate); err != nil {
		return nil, err
	}
	if !s.configured(ctx) {
		return nil, platform.NotConfigured("FounderOS Compute", SetupHref)
	}
	if s.live(ctx) && !s.d.Config.LiveSpendOK {
		return nil, liveSpendOff
	}
	now := s.now()
	rate := s.accountRate(ctx, in.Kind, size)
	p := ActionParams{TTLSec: ttl, Size: size}
	if in.Kind == KindComputer {
		p.TTLSec = 0
	}
	est := estimateFor(ActCreate, p, rate)
	spendSc := s.spendScope(draft, a)
	noun := "computer"
	lines := []string{fmt.Sprintf("%s, %s.", template, size)}
	if in.Kind == KindSandbox {
		noun = "sandbox"
		lines = []string{fmt.Sprintf("%s, %s, live for %s unless extended.", template, size, ttlWords(ttl))}
	}
	if rate != nil {
		lines = append(lines, fmt.Sprintf("A %s %s on this account bills %s.", size, noun, RateText(rate)))
	} else {
		lines = append(lines, fmt.Sprintf("No %s machine on this account has reported a rate yet.", size))
	}
	stmt := strings.Join(lines, " ")
	subj := confirmSubject{Workspace: sc.WorkspaceID, Computer: "new:" + name, Action: ActCreate,
		Params: createSubject{Kind: in.Kind, Template: template, Size: size, TTLSec: p.TTLSec, AlwaysOn: in.AlwaysOn, Role: role}, Estimate: est, Rate: rate}
	confirmed := a.Kind == platform.ActorSystem || cf.Approved ||
		(a.Kind == platform.ActorUser && cf.Token != "" && s.signer.valid(cf.Token, subj, now))
	if !confirmed {
		extra, err := s.gate(ctx, spendSc, est, stmt)
		if err != nil {
			return nil, err
		}
		lines = append(lines, extra...)
		return nil, s.confirmRequired("Make "+name+"?", lines, "Make it", false, est, rate, s.budgetLine(ctx, spendSc), subj)
	}

	var row actionRow
	var replayed bool
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		row, replayed, err = insertAction(ctx, tx, sc.WorkspaceID, nil, ActCreate, p, a, stmt, key, est, now)
		return err
	}); err != nil {
		return nil, err
	}
	if replayed {
		if row.ComputerID == nil {
			return nil, platform.Conflict("state_conflict", "That machine couldn't be made. Try again with a new Idempotency-Key.")
		}
		return s.load(ctx, *row.ComputerID)
	}
	res, err := s.d.Spend.Reserve(ctx, platform.SpendRequest{Scope: spendSc, EstimateCents: est, Statement: stmt, Confirmed: true, Live: s.live(ctx), TTL: meterHold})
	if err != nil {
		_ = s.d.Tx(context.WithoutCancel(ctx), func(ctx context.Context, tx pgx.Tx) error {
			pe := platform.AsError(err)
			return markAction(ctx, tx, row.ID, "failed", nil, pe.Code, pe.Message, "", s.now())
		})
		return nil, err
	}
	pname := ProviderName(sc.WorkspaceID, name)
	var exp *time.Time
	if in.Kind == KindSandbox {
		t := now.Add(time.Duration(ttl) * time.Second)
		exp = &t
	}
	var c *Computer
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		c, err = insertComputer(ctx, tx, sc.WorkspaceID, newComputer{Kind: in.Kind, Role: role, Name: name, ProviderName: &pname,
			Template: &template, Size: &size, Status: StatusMaking, AssignedKind: assign.Kind, AssignedID: assignID,
			TTLExpiresAt: exp, IdleStopMin: in.IdleStopMin, AlwaysOn: in.AlwaysOn, CreatedKind: actorKind(a), CreatedBy: a.ID}, now)
		if err != nil {
			return err
		}
		if len(in.Tags) > 0 {
			if _, err := tx.Exec(ctx, `UPDATE fos_computers SET tags = $2 WHERE id = $1`, c.ID, in.Tags); err != nil {
				return err
			}
			c.Tags = in.Tags
		}
		if _, err := tx.Exec(ctx, `UPDATE fos_compute_actions SET computer_id = $2, reservation_id = $3, state = 'sent', sent_at = $4 WHERE id = $1`,
			row.ID, c.ID, res.ID, now); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `UPDATE fos_spend_reservations SET scope = scope || jsonb_build_object('computer_id', $2::text) WHERE id = $1`, res.ID, c.ID)
		return err
	}); err != nil {
		_ = s.d.Spend.Release(context.WithoutCancel(ctx), res)
		return nil, err
	}
	pid, raw, err := s.makeOnProvider(ctx, c, sc.WorkspaceID, pname, template, size, ttl, key)
	if err != nil {
		perr := providerError(err)
		_ = s.d.Spend.Release(context.WithoutCancel(ctx), res)
		_ = s.d.Tx(context.WithoutCancel(ctx), func(ctx context.Context, tx pgx.Tx) error {
			pe := platform.AsError(perr)
			if err := markAction(ctx, tx, row.ID, "failed", nil, pe.Code, pe.Message, requestID(err), s.now()); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `UPDATE fos_compute_actions SET computer_id = NULL WHERE id = $1`, row.ID); err != nil {
				return err
			}
			_, err := tx.Exec(ctx, `DELETE FROM fos_computers WHERE id = $1`, c.ID)
			return err
		})
		return nil, perr
	}
	if err := s.d.Tx(context.WithoutCancel(ctx), func(ctx context.Context, tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE fos_computers SET provider_id = $2 WHERE id = $1`, c.ID, pid); err != nil {
			return err
		}
		c.ProviderID = &pid
		from := c.Status
		if _, err := setStatus(ctx, tx, c, MapProvider(in.Kind, raw), &raw, nil, "action", s.now()); err != nil {
			return err
		}
		if err := markAction(ctx, tx, row.ID, "done", nil, "", "", "", s.now()); err != nil {
			return err
		}
		if assign.Kind == AssignAgent && assignID != nil {
			if err := s.linkAgent(ctx, *assignID, &c.ID); err != nil {
				return err
			}
		}
		s.decorate(ctx, c)
		what := "cloud sandbox"
		if in.Kind == KindComputer {
			what = "cloud computer"
		}
		if _, err := s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicCompute, Type: "computer.created",
			SubjectKind: "computer", SubjectID: c.ID.String(), Summary: "Made the " + what + " " + c.Name + ".",
			Data: map[string]any{"computer": c}}); err != nil {
			return err
		}
		if from != c.Status {
			return s.writeStatus(ctx, tx, c, from, "action")
		}
		return nil
	}); err != nil {
		return nil, err
	}
	if in.Kind == KindComputer {
		s.applyAutoStop(ctx, c.ID, pid, in.IdleStopMin, in.AlwaysOn, role)
	}
	cur, err := s.load(ctx, c.ID)
	if err != nil {
		return nil, err
	}
	s.rateFor(ctx, cur)
	return s.load(ctx, c.ID)
}

// makeOnProvider makes the resource on FounderOS Compute, tagged with the
// workspace and the registry id, non-public. A sandbox create that refuses
// metadata is sent again without it: the fos-<ws>- name prefix carries the
// workspace (§4.2 fallback).
func (s *Service) makeOnProvider(ctx context.Context, c *Computer, ws uuid.UUID, pname, template, size string, ttl int, key string) (string, string, error) {
	meta := map[string]string{"fos_computer_id": c.ID.String()}
	if c.Kind == KindComputer {
		cm, err := s.client().CreateComputer(ctx, miosa.CreateComputerInput{WorkspaceID: ws, Name: pname, Size: size,
			TemplateType: template, Visibility: miosa.DefaultVisibility, Metadata: meta}, key)
		return cm.ID, cm.Status, err
	}
	in := miosa.CreateSandboxInput{WorkspaceID: ws, Name: pname, TemplateID: template, Size: size, TimeoutSec: ttl,
		Visibility: miosa.DefaultVisibility, Metadata: meta}
	sb, err := s.client().CreateSandbox(ctx, in, key)
	if err != nil && metadataRefused(err) {
		in.NoMetadata = true
		sb, err = s.client().CreateSandbox(ctx, in, key+":no-metadata")
	}
	return sb.ID, sb.Status, err
}

func metadataRefused(err error) bool {
	pe := platform.AsError(err)
	return pe.Status == 422 && strings.Contains(strings.ToLower(pe.Message), "metadata")
}

// applyAutoStop sets MIOSA's idle auto-stop from idle_stop_min (0 when
// always on). A failure is noted on the machine's activity, never fatal.
func (s *Service) applyAutoStop(ctx context.Context, id uuid.UUID, pid string, idleMin int, alwaysOn bool, role Role) {
	if idleMin == 0 {
		idleMin = 30
		if role == RoleStudioWorker {
			idleMin = 15
		}
	}
	secs := idleMin * 60
	if alwaysOn {
		secs = 0
	}
	if err := s.client().SetAutoStop(ctx, pid, secs); err != nil {
		_, _ = s.d.Activity.Record(ctx, s.d.DB, platform.Entry{Topic: platform.TopicCompute, Type: "computer.auto_stop_failed",
			SubjectKind: "computer", SubjectID: id.String(), Summary: "FounderOS Compute didn't take the idle auto-stop: " + Scrub(platform.AsError(err).Message),
			Data: map[string]any{"id": id}})
	}
}

// accountRate is the rate of a same-kind, same-size machine on the account
// (§3.7 create hint): the registry first, then the parsed pricing.
func (s *Service) accountRate(ctx context.Context, kind Kind, size string) *float64 {
	var rate *float64
	_ = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT cost_cents_per_hour::float8 FROM fos_computers
			WHERE kind = $1 AND size = $2 AND cost_cents_per_hour IS NOT NULL ORDER BY rate_at DESC NULLS LAST LIMIT 1`, kind, size).Scan(&rate)
	})
	if rate != nil {
		return rate
	}
	if raw, err := s.client().Pricing(ctx); err == nil {
		if r := parsePricing(raw)[kind][size]; r != nil {
			return r
		}
	}
	return nil
}

// ---- catalog (GET /catalog) ----

// SizeInfo is one size: a sandbox's resources (SDK contract) and a
// computer's only when FounderOS Compute reports them.
type SizeInfo struct {
	ID       string     `json:"id"`
	Sandbox  Resources  `json:"sandbox"`
	Computer *Resources `json:"computer"`
}

// PresetInfo is a Studio worker preset.
type PresetInfo struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	Size  string `json:"size"`
}

// Templates lists what each kind is made from.
type Templates struct {
	Computer []string `json:"computer"`
	Sandbox  []string `json:"sandbox"`
}

// Catalog is GET /catalog.
type Catalog struct {
	Sizes      []SizeInfo                   `json:"sizes"`
	Templates  Templates                    `json:"templates"`
	TTLChoices []int                        `json:"ttl_choices"`
	Presets    []PresetInfo                 `json:"presets"`
	Rates      map[Kind]map[string]*float64 `json:"rates"`
	RateTexts  map[Kind]map[string]string   `json:"rate_texts"`
	Source     Source                       `json:"source"`
}

// SizeOrder is the order sizes are offered in.
var SizeOrder = []string{"xs", "small", "medium", "large", "xl"}

// Catalog is the make-a-computer form's choices with honest rates: a rate
// comes from a machine on the account or from pricing that parses, never a
// guess (TestCatalogNeverGuessesRate).
func (s *Service) Catalog(ctx context.Context) (Catalog, error) {
	out := Catalog{Templates: Templates{Computer: ComputerTemplates, Sandbox: SandboxTemplates}, TTLChoices: TTLChoices,
		Presets:   []PresetInfo{{"light", "Light", "small"}, {"standard", "Standard", "medium"}, {"heavy", "Heavy render", "large"}},
		Rates:     map[Kind]map[string]*float64{KindComputer: {}, KindSandbox: {}},
		RateTexts: map[Kind]map[string]string{KindComputer: {}, KindSandbox: {}}}
	var computerRes map[string]Resources
	var pricing map[Kind]map[string]*float64
	if s.configured(ctx) {
		if raw, err := s.client().Sizes(ctx); err == nil {
			computerRes = parseSizes(raw)
		}
		if raw, err := s.client().Pricing(ctx); err == nil {
			pricing = parsePricing(raw)
		}
		out.Templates.Sandbox = s.sandboxTemplates(ctx)
	}
	for _, id := range SizeOrder {
		si := SizeInfo{ID: id, Sandbox: Sizes[id]}
		if r, ok := computerRes[id]; ok {
			rr := r
			si.Computer = &rr
		}
		out.Sizes = append(out.Sizes, si)
	}
	known := map[Kind]map[string]*float64{KindComputer: {}, KindSandbox: {}}
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT DISTINCT ON (kind, size) kind, size, cost_cents_per_hour::float8 FROM fos_computers
			WHERE kind <> 'own_machine' AND size IS NOT NULL AND cost_cents_per_hour IS NOT NULL
			ORDER BY kind, size, rate_at DESC NULLS LAST`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var k Kind
			var size string
			var v float64
			if err := rows.Scan(&k, &size, &v); err != nil {
				return err
			}
			vv := v
			known[k][size] = &vv
		}
		return rows.Err()
	})
	if err != nil {
		return out, err
	}
	for _, k := range []Kind{KindComputer, KindSandbox} {
		for _, id := range SizeOrder {
			r := known[k][id]
			if r == nil && pricing != nil {
				r = pricing[k][id]
			}
			if !s.configured(ctx) {
				r = nil
			}
			out.Rates[k][id] = r
			out.RateTexts[k][id] = RateText(r)
		}
	}
	out.Source = s.Source(ctx)
	return out, nil
}

// sandboxTemplates reads the live template list when it parses, else the
// default list (§4.2).
func (s *Service) sandboxTemplates(ctx context.Context) []string {
	if !s.configured(ctx) {
		return SandboxTemplates
	}
	raw, err := s.client().Templates(ctx)
	if err != nil {
		return SandboxTemplates
	}
	if t := parseTemplates(raw); len(t) > 0 {
		return t
	}
	return SandboxTemplates
}

// listOf finds the array in an untyped body: a bare array, or the first of
// keys that holds one.
func listOf(raw json.RawMessage, keys ...string) []json.RawMessage {
	var arr []json.RawMessage
	if json.Unmarshal(raw, &arr) == nil {
		return arr
	}
	var m map[string]json.RawMessage
	if json.Unmarshal(raw, &m) != nil {
		return nil
	}
	for _, k := range append(keys, "data", "items") {
		if json.Unmarshal(m[k], &arr) == nil && arr != nil {
			return arr
		}
	}
	return nil
}

func num(m map[string]any, keys ...string) (float64, bool) {
	for _, k := range keys {
		if v, ok := m[k].(float64); ok {
			return v, true
		}
	}
	return 0, false
}

func str(m map[string]any, keys ...string) string {
	for _, k := range keys {
		if v, ok := m[k].(string); ok && v != "" {
			return v
		}
	}
	return ""
}

// parseTemplates reads template ids from [{id|slug}] or ["id"].
func parseTemplates(raw json.RawMessage) []string {
	var out []string
	for _, item := range listOf(raw, "templates") {
		var id string
		if json.Unmarshal(item, &id) == nil && id != "" {
			out = append(out, id)
			continue
		}
		var m map[string]any
		if json.Unmarshal(item, &m) == nil {
			if id := str(m, "id", "slug", "template_id"); id != "" {
				out = append(out, id)
			}
		}
	}
	return out
}

// parseSizes reads computer resources from [{id|size|name, cpu_count|cpu|
// vcpu, memory_mb|memory_gb, disk_gb}]. A size missing any number is left
// out: unknown resources aren't shown.
func parseSizes(raw json.RawMessage) map[string]Resources {
	out := map[string]Resources{}
	for _, item := range listOf(raw, "sizes") {
		var m map[string]any
		if json.Unmarshal(item, &m) != nil {
			continue
		}
		id := str(m, "id", "size", "name", "slug")
		if id == "xlarge" {
			id = "xl"
		}
		cpu, ok1 := num(m, "cpu_count", "vcpu", "cpu", "vcpus")
		mem, ok2 := num(m, "memory_mb")
		if !ok2 {
			if gb, ok := num(m, "memory_gb", "ram_gb"); ok {
				mem, ok2 = gb*1024, true
			}
		}
		disk, ok3 := num(m, "disk_gb", "storage_gb")
		if _, known := Sizes[id]; !known || !ok1 || !ok2 || !ok3 {
			continue
		}
		out[id] = Resources{CPUCount: int(cpu), MemoryMB: int(mem), DiskGB: int(disk)}
	}
	return out
}

// parsePricing reads cents per hour by kind and size from either
// {"computer"|"sandbox": {"<size>": cents}} or [{kind|type, size,
// cents_per_hour|credits_per_hour}]. Anything else gives no rates.
func parsePricing(raw json.RawMessage) map[Kind]map[string]*float64 {
	out := map[Kind]map[string]*float64{KindComputer: {}, KindSandbox: {}}
	kindOf := func(s string) Kind {
		switch strings.ToLower(s) {
		case "computer", "computers", "miosa_computer", "desktop":
			return KindComputer
		case "sandbox", "sandboxes", "miosa_sandbox":
			return KindSandbox
		}
		return ""
	}
	put := func(k Kind, size string, v float64) {
		if size == "xlarge" {
			size = "xl"
		}
		if _, ok := Sizes[size]; ok && k != "" && v >= 0 {
			vv := v
			out[k][size] = &vv
		}
	}
	var byKind map[string]map[string]any
	if json.Unmarshal(raw, &byKind) == nil {
		for ks, sizes := range byKind {
			for size, v := range sizes {
				if f, ok := v.(float64); ok {
					put(kindOf(ks), size, f)
				}
			}
		}
	}
	for _, item := range listOf(raw, "prices", "pricing") {
		var m map[string]any
		if json.Unmarshal(item, &m) != nil {
			continue
		}
		k := kindOf(str(m, "kind", "type", "resource"))
		size := str(m, "size", "tier")
		if v, ok := num(m, "cents_per_hour", "price_cents_per_hour", "rate_cents_per_hour"); ok {
			put(k, size, v)
		} else if v, ok := num(m, "credits_per_hour"); ok {
			put(k, size, v*CentsPerCredit())
		}
	}
	return out
}
