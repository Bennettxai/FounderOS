package connections

import (
	"context"
	"errors"
	"net/http"
	"os"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/fakes"
	"github.com/rhl/businessos-backend/internal/founderos/links"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/integrations"
	"github.com/rhl/businessos-backend/internal/security"
)

// ForceEnv forces every entry to Not set up for the honesty test (§5.1).
const ForceEnv = "FOS_TEST_FORCE_CONNECTIONS"

// OAuthProvider is the part of upstream's integrations.Provider M10 uses,
// in process only (§5.4).
type OAuthProvider interface {
	Name() string
	GetAuthURL(state string) string
	GetConnectionStatus(ctx context.Context, userID string) (*integrations.ConnectionStatus, error)
	GetToken(ctx context.Context, userID string) (*integrations.Token, error)
	Disconnect(ctx context.Context, userID string) error
}

// Service is M10's logic. One per Deps (From).
type Service struct {
	d       *platform.Deps
	env     func(string) string
	enc     *security.TokenEncryption
	fpKey   []byte
	hc      *http.Client
	timeout time.Duration
	forced  bool

	mu        sync.RWMutex
	bases     map[string]string // check base URL overrides (tests point them at fixture servers)
	providers func(name string) (OAuthProvider, bool)
	scenarios map[string]fakes.Scenario
	onRead    bool

	inflight sync.Map // ws|slug|cap|user -> struct{}
	limits   *limiter
	bg       sync.WaitGroup

	demoAccounts func(ctx context.Context) map[string]string // W12: the world's connected services
}

type svcKey struct{}

// From returns the service on d, creating it on first use.
func From(d *platform.Deps) *Service {
	if v, ok := d.Lookup(svcKey{}); ok {
		return v.(*Service)
	}
	s := newService(d, os.Getenv)
	d.Provide(svcKey{}, s)
	return s
}

func newService(d *platform.Deps, getenv func(string) string) *Service {
	s := &Service{
		d:         d,
		env:       getenv,
		fpKey:     []byte(d.Config.TokenEncryptionKey),
		hc:        platform.OutboundClient("connections", 15*time.Second),
		timeout:   10 * time.Second,
		bases:     map[string]string{},
		providers: upstreamProvider,
		scenarios: map[string]fakes.Scenario{},
		onRead:    true,
		limits:    newLimiter(),
	}
	if k := d.Config.TokenEncryptionKey; k != "" {
		if enc, err := security.NewTokenEncryption(k); err == nil {
			s.enc = enc
		}
	}
	s.forced = strings.TrimSpace(getenv(ForceEnv)) == string(StateNotSetUp)
	return s
}

func upstreamProvider(name string) (OAuthProvider, bool) {
	p, ok := integrations.Get(name)
	if !ok {
		return nil, false
	}
	return p, true
}

// ForceFlag reads FOS_TEST_FORCE_CONNECTIONS. The server refuses to boot
// with it set unless ENVIRONMENT=test (§5.1).
func ForceFlag(getenv func(string) string) (bool, error) {
	v := strings.TrimSpace(getenv(ForceEnv))
	if v == "" {
		return false, nil
	}
	if v != string(StateNotSetUp) {
		return false, errors.New(ForceEnv + " only takes not_set_up")
	}
	if strings.TrimSpace(getenv("ENVIRONMENT")) != "test" {
		return false, errors.New(ForceEnv + " is set but ENVIRONMENT is not test; refusing to start")
	}
	return true, nil
}

// ---- test and wiring knobs ----

// SetEnv replaces the env lookup (tests).
func (s *Service) SetEnv(getenv func(string) string) {
	s.mu.Lock()
	s.env = getenv
	s.forced = strings.TrimSpace(getenv(ForceEnv)) == string(StateNotSetUp)
	s.mu.Unlock()
}

// SetBase points a slug's check at another base URL (tests: a fixture server).
func (s *Service) SetBase(slug, base string) {
	s.mu.Lock()
	s.bases[slug] = base
	s.mu.Unlock()
}

// SetProviders replaces the upstream provider lookup (tests).
func (s *Service) SetProviders(fn func(name string) (OAuthProvider, bool)) {
	s.mu.Lock()
	s.providers = fn
	s.mu.Unlock()
}

// SetFakeScenario overrides a fake's scenario (tests).
func (s *Service) SetFakeScenario(fake string, sc fakes.Scenario) {
	s.mu.Lock()
	s.scenarios[fake] = sc
	s.mu.Unlock()
}

// SetTimeout sets the per-check timeout (default 10 s).
func (s *Service) SetTimeout(d time.Duration) {
	s.mu.Lock()
	s.timeout = d
	s.mu.Unlock()
}

// SetCheckOnRead turns the on-read recheck on or off (default on).
func (s *Service) SetCheckOnRead(on bool) {
	s.mu.Lock()
	s.onRead = on
	s.mu.Unlock()
}

// SetForced sets the honesty force flag (tests).
func (s *Service) SetForced(on bool) {
	s.mu.Lock()
	s.forced = on
	s.mu.Unlock()
}

// Wait blocks until background checks finish (tests).
func (s *Service) Wait() { s.bg.Wait() }

func (s *Service) getenv(k string) string {
	s.mu.RLock()
	fn := s.env
	s.mu.RUnlock()
	return strings.TrimSpace(fn(k))
}

func (s *Service) isForced() bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.forced
}

func (s *Service) provider(name string) (OAuthProvider, bool) {
	s.mu.RLock()
	fn := s.providers
	s.mu.RUnlock()
	if fn == nil || name == "" {
		return nil, false
	}
	return fn(name)
}

func (s *Service) now() time.Time { return s.d.Now().UTC() }

func scope(ctx context.Context) platform.Scope {
	sc, _ := platform.ScopeFrom(ctx)
	return sc
}

// installValue is a field's install value: the platform config for the
// fields it reads, the env for the rest. Upstream's MIOSA_API_KEY is never
// read (R5).
func (s *Service) installValue(name string) string {
	c := s.d.Config
	switch name {
	case "OPTIMAL_ENGINE_URL":
		return c.OE.URL
	case "OPTIMAL_BOOTSTRAP_KEY":
		return c.OE.BootstrapKey
	case "FOS_MIOSA_API_KEY":
		return c.MIOSA.APIKey
	case "MIOSA_BASE_URL":
		return c.MIOSA.BaseURL
	case "CINTEL_URL":
		return c.CINTEL.URL
	case "CINTEL_INTERNAL_KEY":
		return c.CINTEL.InternalKey
	case "ANTHROPIC_API_KEY":
		if c.LLM.AnthropicKey != "" {
			return c.LLM.AnthropicKey
		}
	case "LLM_GATEWAY_URL":
		if c.LLM.GatewayURL != "" {
			return c.LLM.GatewayURL
		}
	case "LLM_GATEWAY_KEY":
		if c.LLM.GatewayKey != "" {
			return c.LLM.GatewayKey
		}
	case "workspace_key", "MIOSA_API_KEY":
		return ""
	}
	return s.getenv(name)
}

// fakeActive reports whether FOS_FAKES covers e.
func (s *Service) fakeActive(e *Entry) bool { return e.Fake != "" && s.d.Clients.InstallFake(e.Fake) }

// fakeScenario is the scenario a fake answers a check with.
func (s *Service) fakeScenario(name string) fakes.Scenario {
	s.mu.RLock()
	sc, ok := s.scenarios[name]
	s.mu.RUnlock()
	if ok {
		return sc
	}
	return fakes.ScenarioFor(s.getenv, name)
}

// ---- the workspace snapshot ----

// snap is one read of a workspace's credentials and checks.
type snap struct {
	secrets map[string]map[string]secretRow // slug -> name -> row
	plain   map[string]map[string]string    // slug -> name -> opened value
	config  map[string]map[string]configRow
	status  map[statusKey]StatusRow
	names   map[string]string // user id -> name
	members map[string][]string
	openErr error // a secret that wouldn't open
}

func (s *Service) load(ctx context.Context) (*snap, error) {
	sn := &snap{secrets: map[string]map[string]secretRow{}, plain: map[string]map[string]string{},
		config: map[string]map[string]configRow{}, names: map[string]string{}, members: map[string][]string{}}
	if s.d.DB == nil {
		return nil, platform.NotConfigured("The database", "")
	}
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		secs, err := loadSecrets(ctx, tx)
		if err != nil {
			return err
		}
		cfg, err := loadConfig(ctx, tx)
		if err != nil {
			return err
		}
		if sn.status, err = loadStatus(ctx, tx); err != nil {
			return err
		}
		var ids []string
		for _, r := range secs {
			if sn.secrets[r.slug] == nil {
				sn.secrets[r.slug] = map[string]secretRow{}
				sn.plain[r.slug] = map[string]string{}
			}
			sn.secrets[r.slug][r.name] = r
			if s.enc != nil && s.d.Secrets != nil {
				// W01-SEC-11a: through the platform store, so the key id
				// and the workspace/slug/name binding apply here too.
				sc, _ := platform.ScopeFrom(ctx)
				v, err := s.d.Secrets.Open(sc.WorkspaceID, r.slug, r.name, r.keyID, r.aadVersion, r.nonce, r.ciphertext)
				if err == nil {
					sn.plain[r.slug][r.name] = v
				} else {
					sn.openErr = err
				}
			}
			if r.createdBy != nil {
				ids = append(ids, userIDOf(*r.createdBy))
			}
		}
		for _, r := range cfg {
			if sn.config[r.slug] == nil {
				sn.config[r.slug] = map[string]configRow{}
			}
			sn.config[r.slug][r.name] = r
			if r.updatedBy != nil {
				ids = append(ids, userIDOf(*r.updatedBy))
			}
		}
		for _, e := range catalogue {
			if e.Kind != KindOAuth || sn.members[e.Provider] != nil {
				continue
			}
			m, err := connectionMembers(ctx, tx, e.Provider)
			if err != nil {
				return err
			}
			sn.members[e.Provider] = m
		}
		sn.names, err = userNames(ctx, tx, ids)
		return err
	})
	if err != nil {
		return nil, err
	}
	return sn, nil
}

// userIDOf strips the "user:" actor prefix platform.Secrets writes.
func userIDOf(by string) string {
	if k, id, ok := strings.Cut(by, ":"); ok && k == string(platform.ActorUser) {
		return id
	}
	return by
}

// secretSlug is where an entry's managed field lives (the OE scoped key is
// the links package's row).
func secretSlug(e *Entry, f Field) (string, string) {
	if e.Slug == "optimalengine" && f.Name == "workspace_key" {
		return links.SecretSlug, links.SecretName
	}
	return e.Slug, f.Name
}

// fieldValue resolves one field: a workspace value first where the scope
// allows, then the install's.
func (s *Service) fieldValue(sn *snap, e *Entry, f Field) (string, string) {
	if f.Managed {
		sl, nm := secretSlug(e, f)
		if v := sn.plain[sl][nm]; v != "" {
			return v, SourceWorkspace
		}
		return "", ""
	}
	if e.Scope == ScopeWorkspaceOrInstall {
		if f.Secret {
			if v := sn.plain[e.Slug][f.Name]; v != "" {
				return v, SourceWorkspace
			}
		} else if r, ok := sn.config[e.Slug][f.Name]; ok && r.value != "" {
			return r.value, SourceWorkspace
		}
	}
	if e.Scope == ScopeInstall || e.Scope == ScopeWorkspaceOrInstall {
		if v := s.installValue(f.Name); v != "" {
			return v, SourceInstall
		}
	}
	return "", ""
}

// resolved is an entry's credential in a workspace (for one user for OAuth).
type resolved struct {
	e       *Entry
	values  map[string]string // every field that has a value
	sources map[string]string
	cred    map[string]string // the credential the check uses
	group   []string          // its fields
	has     bool
	source  string
	fp      []byte

	// OAuth.
	user       string
	appOK      bool
	connected  bool
	status     *integrations.ConnectionStatus
	oauthError string
}

func (s *Service) resolve(ctx context.Context, sn *snap, e *Entry, user string) resolved {
	r := resolved{e: e, values: map[string]string{}, sources: map[string]string{}, user: user}
	switch e.Kind {
	case KindCatalogue:
		return r
	case KindOAuth:
		return s.resolveOAuth(ctx, r)
	}
	for _, f := range e.Fields {
		if v, src := s.fieldValue(sn, e, f); v != "" {
			r.values[f.Name], r.sources[f.Name] = v, src
		}
	}
	for _, g := range e.credentialGroups() {
		all := true
		for _, n := range g {
			if r.values[n] == "" {
				all = false
				break
			}
		}
		if !all {
			continue
		}
		r.has, r.group, r.cred = true, g, map[string]string{}
		r.source = SourceInstall
		for _, n := range g {
			r.cred[n] = r.values[n]
			if r.sources[n] == SourceWorkspace {
				r.source = SourceWorkspace
			}
		}
		// Optional checked fields ride along (the base URL, the scoped key).
		for _, f := range e.Fields {
			if v := r.values[f.Name]; v != "" && !f.NotChecked {
				r.cred[f.Name] = v
			}
		}
		break
	}
	if r.has {
		r.fp = credFP(s.fpKey, r.cred)
	}
	return r
}

func (s *Service) resolveOAuth(ctx context.Context, r resolved) resolved {
	e := r.e
	p, ok := s.provider(e.Provider)
	r.appOK = ok && (e.OAuthApp == "" || s.getenv(e.OAuthApp) != "")
	if !r.appOK || r.user == "" {
		return r
	}
	st, err := p.GetConnectionStatus(ctx, r.user)
	if err != nil {
		r.oauthError = err.Error()
		return r
	}
	if st == nil || !st.Connected {
		return r
	}
	r.status, r.connected, r.has, r.source = st, true, true, SourceUser
	id := map[string]string{"user": r.user, "account": st.AccountID + "|" + st.AccountEmail}
	if st.ConnectedAt != nil {
		id["connected_at"] = st.ConnectedAt.UTC().Format(time.RFC3339Nano)
	}
	r.fp = credFP(s.fpKey, id)
	return r
}

// mainRow is the subject's latest main check.
func mainRow(sn *snap, r resolved, capID string) *StatusRow {
	k := statusKey{slug: r.e.Slug, capability: capID}
	if r.e.Kind == KindOAuth {
		k.subject = r.user
	}
	if row, ok := sn.status[k]; ok {
		return &row
	}
	return nil
}

func (s *Service) deriveFor(sn *snap, r resolved, capID string) Derived {
	in := DeriveInput{
		Catalogue: r.e.Kind == KindCatalogue, HasCred: r.has, FP: r.fp, Check: mainRow(sn, r, capID),
		FakeActive: s.fakeActive(r.e), Forced: s.isForced(), Now: s.now(), NoCheck: noCheckDetail[r.e.Slug],
	}
	if r.e.Kind == KindOAuth && !r.has {
		in.HasCred = false
	}
	out := derive(in)
	if r.e.Kind == KindOAuth && out.State == StateNotSetUp && !in.Forced {
		switch {
		case !r.appOK:
			out.Detail = "This install has no " + oauthAppName(r.e) + " OAuth app."
			if r.e.Slug == "fathom" {
				out.Detail = "Fathom isn't available on this install."
			}
		case r.oauthError != "":
			out.Detail = "Couldn't read your connection: " + trimMsg(r.oauthError)
		default:
			out.Detail = "You haven't connected " + r.e.Name + "."
		}
	}
	return out
}

func oauthAppName(e *Entry) string {
	switch e.Provider {
	case "google":
		return "Google"
	case "microsoft":
		return "Microsoft"
	}
	return e.Name
}

// capabilities derives each capability's state.
func (s *Service) capabilities(sn *snap, r resolved, main Derived) []CapabilityView {
	out := []CapabilityView{}
	for _, c := range r.e.Capabilities {
		v := CapabilityView{ID: c.ID, Label: c.Label, State: main.State, Detail: main.Detail}
		switch {
		case main.State == StateNotSetUp:
		case r.e.Kind == KindOAuth:
			granted, known := scopeGranted(r.status, c.Scope)
			switch {
			case !known:
				if v.State == StateLive {
					v.State = StateKeySaved
				}
				v.Detail = "The provider didn't report scopes."
			case !granted:
				v.State, v.Detail = StateNotSetUp, "Not granted. Reconnect to grant it."
			}
		default:
			d := s.deriveFor(sn, r, c.ID)
			v.State, v.Detail = d.State, d.Detail
		}
		out = append(out, v)
	}
	return out
}

// scopeGranted reports whether any of want's "|" alternatives appears in
// the granted scopes; known is false when the provider reported none.
func scopeGranted(st *integrations.ConnectionStatus, want string) (granted, known bool) {
	if st == nil || len(st.Scopes) == 0 {
		return false, false
	}
	for _, alt := range strings.Split(want, "|") {
		for _, sc := range st.Scopes {
			if strings.Contains(strings.ToLower(sc), strings.ToLower(alt)) {
				return true, true
			}
		}
	}
	return false, true
}

// view builds one EntryView.
func (s *Service) view(sn *snap, r resolved) (EntryView, Derived) {
	e := r.e
	d := s.deriveFor(sn, r, "")
	v := EntryView{
		Slug: e.Slug, Name: e.Name, Tagline: e.Tagline, Category: e.Category, Kind: e.Kind, Scope: e.Scope, Popular: e.Popular,
		State: d.State, Label: d.State.Label(), Tone: d.State.Tone(), Usable: d.Usable, Fake: d.Fake, Detail: d.Detail,
		SetupHref: SetupHref(e.Slug), Capabilities: s.capabilities(sn, r, d),
	}
	if r.has && !s.isForced() {
		src := r.source
		v.Source = &src
	}
	if row := mainRow(sn, r, ""); row != nil && r.has && !s.isForced() {
		at := row.CheckedAt
		v.CheckedAt = &at
	}
	if e.Kind == KindOAuth {
		n := len(sn.members[e.Provider])
		if s.isForced() {
			n = 0
		}
		v.ConnectedMembers = &n
	}
	return v, d
}

// ---- reads ----

// List is GET /connections: the whole catalogue (a bounded list), filtered.
func (s *Service) List(ctx context.Context, f Filter) (List, error) {
	sn, err := s.load(ctx)
	if err != nil {
		return List{}, err
	}
	user := scope(ctx).UserID
	out := List{Items: []EntryView{}}
	var stale []resolved
	q := strings.ToLower(strings.TrimSpace(f.Q))
	for i := range catalogue {
		e := &catalogue[i]
		r := s.resolve(ctx, sn, e, user)
		v, d := s.view(sn, r)
		out.Summary.add(d.State, e.Connectable())
		if s.needsRecheck(sn, r, RecheckOnRead) {
			stale = append(stale, r)
		}
		if f.Category != "" && e.Category != f.Category {
			continue
		}
		if f.State != "" && v.State != f.State {
			continue
		}
		if f.Kind != "" && e.Kind != f.Kind {
			continue
		}
		if q != "" && !matches(e, q) {
			continue
		}
		out.Items = append(out.Items, v)
	}
	out.Summary.Fakes = s.fakesOn()
	if s.inDemo(ctx) {
		s.demoList(ctx, &out) // W12: no rechecks, the world's services Live
		return out, nil
	}
	s.recheckLater(ctx, stale)
	return out, nil
}

func matches(e *Entry, q string) bool {
	hay := strings.ToLower(e.Slug + " " + e.Name + " " + e.Tagline + " " + e.Category + " " + strings.Join(e.Aliases, " "))
	return strings.Contains(hay, q)
}

func (sm *Summary) add(st State, connectable bool) {
	if !connectable {
		sm.NotSetUp++
		return
	}
	sm.Connectable++
	switch st {
	case StateLive:
		sm.Live++
	case StateKeySaved:
		sm.KeySaved++
	case StateError:
		sm.Error++
	default:
		sm.NotSetUp++
	}
}

func (s *Service) fakesOn() []string { return s.d.Clients.InstallFakes() }

// SummaryOf is GET /connections/summary.
func (s *Service) SummaryOf(ctx context.Context) (Summary, error) {
	l, err := s.List(ctx, Filter{})
	if err != nil {
		return Summary{}, err
	}
	return l.Summary, nil
}

// Get is GET /connections/:slug.
func (s *Service) Get(ctx context.Context, slug string) (EntryDetail, error) {
	e, ok := Resolve(slug)
	if !ok {
		return EntryDetail{}, platform.NotFound()
	}
	sn, err := s.load(ctx)
	if err != nil {
		return EntryDetail{}, err
	}
	r := s.resolve(ctx, sn, e, scope(ctx).UserID)
	if s.inDemo(ctx) {
		out := s.detail(sn, r)
		s.demoView(&out.EntryView, s.demoConnected(ctx), s.now())
		out.LastCheck = nil
		// A demo check answers in this process (demoTest): it calls no
		// provider endpoint, so the sheet names none.
		out.CheckCall = ""
		return out, nil
	}
	if s.needsRecheck(sn, r, RecheckOnRead) {
		s.recheckLater(ctx, []resolved{r})
	}
	return s.detail(sn, r), nil
}

func (s *Service) detail(sn *snap, r resolved) EntryDetail {
	e := r.e
	v, _ := s.view(sn, r)
	out := EntryDetail{EntryView: v, Fields: []FieldView{}, Docs: "SETUP.md#" + e.Docs, CheckCall: e.Check, Env: []string{}, Loss: lossOf(e)}
	if e.Docs == "" {
		out.Docs = ""
	}
	forced := s.isForced()
	for _, f := range e.Fields {
		fv := FieldView{Name: f.Name, Label: f.Label, Secret: f.Secret, Required: f.Required, Managed: f.Managed}
		if !f.Managed {
			out.Env = append(out.Env, f.Name)
		}
		val, src := s.fieldValue(sn, e, f)
		if val != "" && !forced {
			fv.Set = true
			fv.Source = &src
			if src == SourceWorkspace {
				if f.Secret {
					sl, nm := secretSlug(e, f)
					row := sn.secrets[sl][nm]
					at := row.updatedAt
					fv.UpdatedAt = &at
					fv.Last4 = row.last4
					if row.createdBy != nil {
						if n, ok := sn.names[userIDOf(*row.createdBy)]; ok {
							fv.UpdatedByName = &n
						}
					}
				} else {
					row := sn.config[e.Slug][f.Name]
					at := row.updatedAt
					fv.UpdatedAt = &at
					if row.updatedBy != nil {
						if n, ok := sn.names[userIDOf(*row.updatedBy)]; ok {
							fv.UpdatedByName = &n
						}
					}
				}
			}
		}
		out.Fields = append(out.Fields, fv)
	}
	if row := mainRow(sn, r, ""); row != nil && r.has && !forced {
		lc := &LastCheck{OK: row.OK, At: row.CheckedAt, LatencyMS: row.LatencyMS, HTTPStatus: row.HTTPStatus, ErrorCode: row.ErrorCode,
			Detail: row.Detail, Degraded: row.Degraded, Warnings: nonNilStrings(row.Warnings)}
		if lm, ok := row.Meta["livemode"].(bool); ok && !lm {
			lc.TestMode = true
		}
		out.LastCheck = lc
	}
	if e.Kind == KindOAuth {
		ov := &OAuthView{Scopes: []string{}, AppConfigured: r.appOK}
		if r.connected && !forced {
			ov.ConnectedForMe = true
			if h := accountHint(r.status); h != "" {
				ov.AccountHint = &h
			}
			if r.status.Scopes != nil {
				ov.Scopes = r.status.Scopes
			}
		}
		out.OAuth = ov
	}
	return out
}

// accountHint masks the account: "b***@domain.com".
func accountHint(st *integrations.ConnectionStatus) string {
	if st == nil {
		return ""
	}
	e := st.AccountEmail
	if at := strings.LastIndex(e, "@"); at > 0 {
		return e[:1] + "***" + e[at:]
	}
	if st.AccountName != "" {
		n := []rune(st.AccountName)
		return string(n[:1]) + "***"
	}
	return ""
}

func lossOf(e *Entry) string {
	if e.Loss != "" {
		return e.Loss
	}
	return e.Name + " stops working in FounderOS until it's set up again."
}

// RedactFor applies the role rules to a detail: last 4 only for managers
// and up.
func RedactFor(d EntryDetail, role platform.Role) EntryDetail {
	if role.AtLeast(platform.RoleManager) {
		return d
	}
	fields := make([]FieldView, len(d.Fields))
	for i, f := range d.Fields {
		f.Last4 = nil
		fields[i] = f
	}
	d.Fields = fields
	return d
}

// ---- Go API for modules (§5.2) ----

// Status is one entry's (or "entry.capability"'s) honest state for the
// caller's workspace (and user, for OAuth).
func (s *Service) Status(ctx context.Context, ref string) (StatusInfo, error) {
	e, capID, ok := ResolveRef(ref)
	if !ok {
		return StatusInfo{}, platform.NotFound()
	}
	if s.inDemo(ctx) {
		return s.demoStatus(ctx, e), nil
	}
	sn, err := s.load(ctx)
	if err != nil {
		return StatusInfo{}, err
	}
	r := s.resolve(ctx, sn, e, scope(ctx).UserID)
	v, d := s.view(sn, r)
	out := StatusInfo{State: d.State, Usable: d.Usable, Fake: d.Fake, Detail: d.Detail, CheckedAt: v.CheckedAt, Href: SetupHref(e.Slug)}
	if capID != "" {
		for _, c := range v.Capabilities {
			if c.ID == capID {
				out.State, out.Detail = c.State, c.Detail
				out.Usable = d.Fake || c.State == StateLive || c.State == StateKeySaved
				if s.isForced() {
					out.Usable = false
				}
			}
		}
	}
	return out, nil
}

// Require is nil when ref is usable, else the 503 not_configured error with
// its Set up href (§5.2). Handlers call it before any service call.
func (s *Service) Require(ctx context.Context, ref string) error {
	st, err := s.Status(ctx, ref)
	if err != nil {
		return err
	}
	if st.Usable {
		return nil
	}
	e, _, _ := ResolveRef(ref)
	msg := e.Name + " is not set up"
	if st.State == StateError {
		msg = e.Name + " is failing: " + st.Detail
	}
	return &platform.Error{Status: http.StatusServiceUnavailable, Code: "not_configured", Message: msg,
		Detail: map[string]string{"slug": e.Slug}, Setup: st.Href}
}

// ---- background rechecks ----

// needsRecheck reports whether r has a credential and no check within age.
func (s *Service) needsRecheck(sn *snap, r resolved, age time.Duration) bool {
	if !r.has || s.isForced() || (!HasCheck(r.e.Slug) && !s.fakeActive(r.e)) {
		return false
	}
	row := mainRow(sn, r, "")
	return row == nil || s.now().Sub(row.CheckedAt) > age || !equalFP(row.CredFP, r.fp)
}

func equalFP(a, b []byte) bool { return string(a) == string(b) }

// recheckLater runs checks in the background; it never blocks the caller.
func (s *Service) recheckLater(ctx context.Context, rs []resolved) {
	s.mu.RLock()
	on := s.onRead
	s.mu.RUnlock()
	if !on || len(rs) == 0 {
		return
	}
	sc := scope(ctx)
	base := platform.WithScope(context.WithoutCancel(ctx), sc)
	for _, r := range rs {
		r := r
		s.bg.Add(1)
		go func() {
			defer s.bg.Done()
			if _, err := s.check(base, r.e, r.user); err != nil && !errors.Is(err, errBusy) {
				s.d.Log.Warn("fos connections: background check", "slug", r.e.Slug, "err", err)
			}
		}()
	}
}

// ---- rate limits ----

type limiter struct {
	mu   sync.Mutex
	hits map[string][]time.Time
}

func newLimiter() *limiter { return &limiter{hits: map[string][]time.Time{}} }

// allow records a hit on key unless max hits already happened within per.
func (l *limiter) allow(key string, max int, per time.Duration, now time.Time) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	keep := l.hits[key][:0]
	for _, t := range l.hits[key] {
		if now.Sub(t) < per {
			keep = append(keep, t)
		}
	}
	if len(keep) >= max {
		l.hits[key] = keep
		return false
	}
	l.hits[key] = append(keep, now)
	return true
}

func wsKey(ctx context.Context, parts ...string) string {
	return scope(ctx).WorkspaceID.String() + "|" + strings.Join(parts, "|")
}

// sortedKeys returns m's keys in order.
func sortedKeys[V any](m map[string]V) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}
