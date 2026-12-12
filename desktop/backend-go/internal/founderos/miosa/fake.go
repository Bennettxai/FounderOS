package miosa

import (
	"context"
	"embed"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/fakes"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

//go:embed fixtures/*.json
var fixtureFS embed.FS

// Fixtures are the recorded MIOSA shapes (each marked with _fixture).
func Fixtures() embed.FS { return fixtureFS }

func fixture[T any](name string) T {
	var v T
	if err := fakes.LoadFixture(fixtureFS, "fixtures/"+name, &v); err != nil {
		panic(err)
	}
	return v
}

// Fake is an in-memory MIOSA REST API (FOS_FAKES=miosa). It serves the
// pinned fixture shapes, keeps computers, sandboxes, files and hosts in
// memory, replays Idempotency-Key requests, and runs the scenario switch.
type Fake struct {
	*fakes.Switch
	mux *http.ServeMux

	mu        sync.Mutex
	seq       int
	computers map[string]*Computer
	sandboxes map[string]*Sandbox
	hosts     map[string]*Host
	files     map[string]map[string][]byte
	idem      map[string]fakeReply
	ticks     map[string]int
	sessions  []*fakeSession
	mode      string
	p6        fakeP6
	// Requests records "METHOD path idem-key" for tests.
	Requests []string
	// Now is the fake's clock (deterministic in tests).
	Now func() time.Time
	// DesktopBase, when set, makes embed links point at the API's own fake
	// desktop page (<base>/api/v1/fos-fake/miosa/desktop/<id>, M06 §6.8).
	DesktopBase string
}

// The MIOSA fake's own scenarios (M06 §6.8), on top of the shared ok, slow,
// error and not_configured switch. FOS_FAKE_SCENARIO_MIOSA may name one.
const (
	ModeNoRate        = "no_rate"        // sandbox usage reports no rates
	ModeCreditsLow    = "credits_low"    // 402 on start, create and resume
	ModeResizeRestart = "resize_restart" // resize answers 409, then 202 with a new id
	ModeEmbedBadHost  = "embed_bad_host" // embed links point at a host outside the allow list
	ModeListDataShape = "list_data_shape"
	ModeGone          = "gone"        // every resource has vanished
	ModeNoMetadata    = "no_metadata" // sandbox create refuses metadata (the name prefix tags it)
)

// Modes lists the fake's own scenarios.
var Modes = []string{ModeNoRate, ModeCreditsLow, ModeResizeRestart, ModeEmbedBadHost, ModeListDataShape, ModeGone, ModeNoMetadata}

// SetMode switches the fake's own scenario ("" for none).
func (f *Fake) SetMode(m string) {
	f.mu.Lock()
	f.mode = m
	f.mu.Unlock()
}

// Mode returns the fake's own scenario.
func (f *Fake) Mode() string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.mode
}

func (f *Fake) is(m string) bool { return f.mode == m } // callers hold f.mu

// SessionRates are the fake's credits per hour by size (M06 §6.8).
var SessionRates = map[string]float64{"xs": 4, "small": 8, "medium": 16, "large": 32, "xl": 64}

type fakeSession struct {
	ID         string
	ComputerID string
	Size       string
	Started    time.Time
	Ended      *time.Time
	Credits    *float64 // fixed credits (AddSession); nil accrues at the size rate
}

// AddSession adds a usage session the fake reports (tests of the M11 pull).
func (f *Fake) AddSession(s UsageSession) {
	f.mu.Lock()
	defer f.mu.Unlock()
	fs := &fakeSession{ID: s.ID, ComputerID: s.ComputerID, Credits: s.CreditsUsed}
	if s.StartedAt != nil {
		fs.Started, _ = time.Parse(time.RFC3339, *s.StartedAt)
	}
	if s.EndedAt != nil {
		t, _ := time.Parse(time.RFC3339, *s.EndedAt)
		fs.Ended = &t
	}
	for i, old := range f.sessions {
		if old.ID == s.ID {
			f.sessions[i] = fs
			return
		}
	}
	f.sessions = append(f.sessions, fs)
}

func (f *Fake) openSession(id, size string) {
	for _, s := range f.sessions {
		if s.ComputerID == id && s.Ended == nil {
			return
		}
	}
	f.seq++
	f.sessions = append(f.sessions, &fakeSession{ID: fmt.Sprintf("ses_fake%04d", f.seq), ComputerID: id, Size: size, Started: f.Now().UTC()})
}

func (f *Fake) closeSession(id string) {
	now := f.Now().UTC()
	for _, s := range f.sessions {
		if s.ComputerID == id && s.Ended == nil {
			s.Ended = &now
		}
	}
}

func (s *fakeSession) wire(now time.Time) UsageSession {
	start := s.Started.UTC().Format(time.RFC3339)
	out := UsageSession{ID: s.ID, ComputerID: s.ComputerID, StartedAt: &start}
	end := now
	if s.Ended != nil {
		e := s.Ended.UTC().Format(time.RFC3339)
		out.EndedAt = &e
		end = *s.Ended
	}
	if s.Credits != nil {
		v := *s.Credits
		out.CreditsUsed = &v
	} else if r, ok := SessionRates[s.Size]; ok {
		v := float64(int64(r*end.Sub(s.Started).Hours()*100)) / 100
		out.CreditsUsed = &v
	}
	return out
}

type fakeReply struct {
	status int
	body   []byte
}

// NewFake builds an empty fake with the scenario from env.
func NewFake() *Fake {
	f := &Fake{
		Switch:    fakes.NewSwitch(fakes.ScenarioFor(nil, "miosa")),
		computers: map[string]*Computer{}, sandboxes: map[string]*Sandbox{}, hosts: map[string]*Host{},
		files: map[string]map[string][]byte{}, idem: map[string]fakeReply{}, ticks: map[string]int{},
		Now: time.Now,
	}
	if m := strings.ToLower(strings.TrimSpace(os.Getenv("FOS_FAKE_SCENARIO_MIOSA"))); m != "" {
		for _, k := range Modes {
			if k == m {
				f.mode = m
			}
		}
	}
	f.routes()
	return f
}

// Client returns a REST client wired to this fake in-process (no network).
func (f *Fake) Client() *REST {
	return NewREST(Options{
		BaseURL: "http://miosa.fake/api/v1", APIKey: "msk_fake_key", Fake: true,
		HTTP: platform.InProcessClient(fakeTransport{f}, 30*time.Second), Backoff: time.Millisecond,
	})
}

type fakeTransport struct{ f *Fake }

func (t fakeTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	if err := t.f.Apply(r.Context(), "MIOSA"); err != nil {
		return nil, err
	}
	w := httptest.NewRecorder()
	t.f.ServeHTTP(w, r)
	return w.Result(), nil
}

// ServeHTTP serves the fake API (also usable behind an httptest.Server).
func (f *Fake) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if !strings.HasPrefix(r.Header.Get("Authorization"), "Bearer ") || len(r.Header.Get("Authorization")) < 10 {
		writeJSON(w, 401, map[string]any{"error": map[string]string{"code": "unauthorized", "message": "Missing API key."}})
		return
	}
	key := r.Header.Get("Idempotency-Key")
	f.mu.Lock()
	f.Requests = append(f.Requests, strings.TrimSpace(r.Method+" "+r.URL.Path+" "+key))
	if key != "" {
		if rep, ok := f.idem[key+"|"+r.Method+" "+r.URL.Path]; ok {
			f.mu.Unlock()
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Idempotent-Replayed", "true")
			w.WriteHeader(rep.status)
			_, _ = w.Write(rep.body)
			return
		}
	}
	f.mu.Unlock()
	if key == "" {
		f.mux.ServeHTTP(w, r)
		return
	}
	rec := httptest.NewRecorder()
	f.mux.ServeHTTP(rec, r)
	f.mu.Lock()
	f.idem[key+"|"+r.Method+" "+r.URL.Path] = fakeReply{rec.Code, rec.Body.Bytes()}
	f.mu.Unlock()
	for k, v := range rec.Header() {
		w.Header()[k] = v
	}
	w.WriteHeader(rec.Code)
	_, _ = w.Write(rec.Body.Bytes())
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("X-Request-Id", "req_fake")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func notFound(w http.ResponseWriter) {
	writeJSON(w, 404, map[string]any{"error": map[string]string{"code": "not_found", "message": "Not found."}})
}

func (f *Fake) nextID(prefix string) string {
	f.seq++
	return fmt.Sprintf("%s_fake%04d", prefix, f.seq)
}

func decode(r *http.Request, v any) error {
	b, err := io.ReadAll(r.Body)
	if err != nil {
		return err
	}
	if len(b) == 0 {
		return nil
	}
	return json.Unmarshal(b, v)
}

func (f *Fake) now() string { return f.Now().UTC().Format(time.RFC3339) }

func refuseCredits(w http.ResponseWriter) {
	writeJSON(w, 402, map[string]any{"error": map[string]string{"code": "insufficient_credits", "message": "Not enough compute credits."}})
}

// list writes the live {total, <key>} shape, or {data} in list_data_shape.
func (f *Fake) list(w http.ResponseWriter, key string, items any, n int) {
	f.mu.Lock()
	dataShape := f.is(ModeListDataShape)
	f.mu.Unlock()
	if dataShape {
		writeJSON(w, 200, map[string]any{"data": items})
		return
	}
	writeJSON(w, 200, map[string]any{"total": n, key: items})
}

func (f *Fake) routes() {
	m := http.NewServeMux()
	p := "/api/v1"

	// computers
	m.HandleFunc("GET "+p+"/computers", func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		list := make([]Computer, 0, len(f.computers))
		for _, c := range f.computers {
			if !f.is(ModeGone) {
				list = append(list, *c)
			}
		}
		f.mu.Unlock()
		sort.Slice(list, func(i, j int) bool { return list[i].ID < list[j].ID })
		f.list(w, "computers", list, len(list)) // the live {total, computers} shape
	})
	m.HandleFunc("POST "+p+"/computers", func(w http.ResponseWriter, r *http.Request) {
		var in CreateComputerInput
		if err := decode(r, &in); err != nil || in.Name == "" {
			writeJSON(w, 422, map[string]any{"error": map[string]string{"code": "invalid", "message": "name is required"}})
			return
		}
		c := fixture[Computer]("computer.json")
		f.mu.Lock()
		if f.is(ModeCreditsLow) {
			f.mu.Unlock()
			refuseCredits(w)
			return
		}
		c.ID, c.Name, c.Slug, c.Status = f.nextID("cmp"), in.Name, strings.ToLower(in.Name), "provisioning"
		c.Size, c.TemplateType, c.Visibility, c.Metadata = orStr(in.Size, "small"), in.TemplateType, in.Visibility, in.Metadata
		c.CreatedAt, c.UpdatedAt = f.now(), f.now()
		f.computers[c.ID] = &c
		f.mu.Unlock()
		writeJSON(w, 201, c)
	})
	m.HandleFunc("GET "+p+"/computers/{id}", f.withComputer(func(w http.ResponseWriter, r *http.Request, c *Computer) {
		// A transitional computer settles after 3 reads (the track job's ticks).
		switch c.Status {
		case "provisioning", "starting":
			if f.ticks[c.ID]++; f.ticks[c.ID] >= 3 {
				c.Status, c.UpdatedAt = "active", f.now()
				f.openSession(c.ID, c.Size)
			}
		case "stopping":
			if f.ticks[c.ID]++; f.ticks[c.ID] >= 3 {
				c.Status, c.UpdatedAt = "stopped", f.now()
			}
		}
		writeJSON(w, 200, map[string]any{"data": c})
	}))
	m.HandleFunc("DELETE "+p+"/computers/{id}", f.withComputer(func(w http.ResponseWriter, r *http.Request, c *Computer) {
		f.closeSession(c.ID)
		delete(f.computers, c.ID)
		w.WriteHeader(204)
	}))
	for action, status := range map[string]string{"start": "active", "stop": "stopped", "restart": "active"} {
		st := status
		act := action
		m.HandleFunc("POST "+p+"/computers/{id}/"+action, f.withComputer(func(w http.ResponseWriter, r *http.Request, c *Computer) {
			if act == "start" && f.is(ModeCreditsLow) {
				refuseCredits(w)
				return
			}
			c.Status, c.UpdatedAt = st, f.now()
			if st == "active" {
				f.openSession(c.ID, c.Size)
			} else {
				f.closeSession(c.ID)
			}
			writeJSON(w, 200, map[string]any{"data": c})
		}))
	}
	m.HandleFunc("POST "+p+"/computers/{id}/resize", f.withComputer(func(w http.ResponseWriter, r *http.Request, c *Computer) {
		var in struct{ Size string }
		_ = decode(r, &in)
		if in.Size == "xlarge" {
			in.Size = "xl"
		}
		if f.is(ModeResizeRestart) {
			// It can't change size live: a new copy with a new id; the old one pauses.
			n := *c
			n.ID, n.Size, n.Status = f.nextID("cmp"), in.Size, "active"
			f.computers[n.ID] = &n
			c.Status = "paused"
			f.closeSession(c.ID)
			f.openSession(n.ID, n.Size)
			writeJSON(w, 200, map[string]any{"data": n})
			return
		}
		c.Size = in.Size
		writeJSON(w, 200, map[string]any{"data": c})
	}))
	m.HandleFunc("GET "+p+"/computers/{id}/embed", f.withComputer(func(w http.ResponseWriter, r *http.Request, c *Computer) {
		e := fixture[Embed]("embed.json")
		e.URL = strings.Replace(e.URL, "fos-editor-7k2", c.Slug, 1)
		switch {
		case f.is(ModeEmbedBadHost):
			e.URL = "https://desktop.evil.example/embed?token=fake"
		case f.DesktopBase != "":
			e.URL = strings.TrimRight(f.DesktopBase, "/") + "/api/v1/fos-fake/miosa/desktop/" + c.ID
			e.ExpiresAt = f.Now().Add(55 * time.Minute).UTC().Format(time.RFC3339)
		}
		writeJSON(w, 200, e)
	}))
	m.HandleFunc("POST "+p+"/computers/{id}/stream-token", f.withComputer(func(w http.ResponseWriter, r *http.Request, c *Computer) {
		writeJSON(w, 200, fixture[StreamToken]("stream_token.json"))
	}))
	execH := func(w http.ResponseWriter, r *http.Request, id string) {
		var in struct{ Command, Code string }
		_ = decode(r, &in)
		res := fixture[ExecResult]("exec_result.json")
		out := "ran: " + in.Command + in.Code + "\n"
		if strings.HasPrefix(in.Command, "echo ") {
			out = strings.TrimPrefix(in.Command, "echo ") + "\n"
		}
		if f.shell(id, in.Command) {
			out = ""
		}
		if fields := strings.Fields(in.Command); len(fields) == 2 && fields[0] == "cat" {
			if b, ok := f.files[id][unquote(fields[1])]; ok {
				out = string(b) // "cat <file>" prints it (exec output tests)
			}
		}
		res.Stdout, res.Output = out, out
		if in.Command == "false" || strings.HasPrefix(in.Command, "false ") {
			res.ExitCode, res.Stdout, res.Output = 1, "", ""
		}
		writeJSON(w, 200, res)
	}
	m.HandleFunc("POST "+p+"/computers/{id}/exec", f.withComputer(func(w http.ResponseWriter, r *http.Request, c *Computer) { execH(w, r, c.ID) }))
	m.HandleFunc("POST "+p+"/computers/{id}/exec/python", f.withComputer(func(w http.ResponseWriter, r *http.Request, c *Computer) { execH(w, r, c.ID) }))
	m.HandleFunc("POST "+p+"/computers/{id}/files/write", f.withComputer(func(w http.ResponseWriter, r *http.Request, c *Computer) {
		var in struct {
			Path          string `json:"path"`
			ContentBase64 string `json:"content_base64"`
		}
		_ = decode(r, &in)
		b, err := base64.StdEncoding.DecodeString(in.ContentBase64)
		if err != nil || in.Path == "" {
			writeJSON(w, 422, map[string]any{"error": map[string]string{"code": "invalid", "message": "path and content_base64 required"}})
			return
		}
		if f.files[c.ID] == nil {
			f.files[c.ID] = map[string][]byte{}
		}
		f.files[c.ID][in.Path] = b
		writeJSON(w, 200, map[string]any{"ok": true})
	}))
	m.HandleFunc("GET "+p+"/computers/{id}/files", f.withComputer(func(w http.ResponseWriter, r *http.Request, c *Computer) {
		writeJSON(w, 200, map[string]any{"data": f.listFiles(c.ID, r.URL.Query().Get("path"))})
	}))
	m.HandleFunc("GET "+p+"/computers/{id}/files/download", f.withComputer(func(w http.ResponseWriter, r *http.Request, c *Computer) {
		b, ok := f.files[c.ID][r.URL.Query().Get("path")]
		if !ok {
			notFound(w)
			return
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		_, _ = w.Write(b)
	}))

	// sandboxes
	m.HandleFunc("GET "+p+"/sandboxes", func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		list := make([]Sandbox, 0, len(f.sandboxes))
		for _, s := range f.sandboxes {
			if !f.is(ModeGone) {
				list = append(list, *s)
			}
		}
		f.mu.Unlock()
		sort.Slice(list, func(i, j int) bool { return list[i].ID < list[j].ID })
		f.list(w, "sandboxes", list, len(list))
	})
	m.HandleFunc("POST "+p+"/sandboxes", func(w http.ResponseWriter, r *http.Request) {
		var in CreateSandboxInput
		if err := decode(r, &in); err != nil || in.Name == "" {
			writeJSON(w, 422, map[string]any{"error": map[string]string{"code": "invalid", "message": "name is required"}})
			return
		}
		if in.TimeoutSec > 86400 {
			writeJSON(w, 422, map[string]any{"error": map[string]string{"code": "invalid", "message": "timeout_sec above 86400"}})
			return
		}
		s := fixture[Sandbox]("sandbox.json")
		f.mu.Lock()
		if f.is(ModeCreditsLow) {
			f.mu.Unlock()
			refuseCredits(w)
			return
		}
		if f.is(ModeNoMetadata) && len(in.Metadata) > 0 {
			f.mu.Unlock()
			writeJSON(w, 422, map[string]any{"error": map[string]string{"code": "invalid_field", "message": "metadata is not accepted on sandboxes"}})
			return
		}
		s.ID, s.Name, s.Slug, s.Status = f.nextID("sbx"), in.Name, strings.ToLower(in.Name), "running"
		s.Size, s.TemplateID, s.TimeoutSec, s.Metadata, s.CreatedAt = orStr(in.Size, "small"), in.TemplateID, in.TimeoutSec, in.Metadata, f.now()
		f.sandboxes[s.ID] = &s
		f.mu.Unlock()
		writeJSON(w, 201, map[string]any{"data": s})
	})
	m.HandleFunc("GET "+p+"/sandboxes/{id}", f.withSandbox(func(w http.ResponseWriter, r *http.Request, s *Sandbox) { writeJSON(w, 200, s) }))
	m.HandleFunc("DELETE "+p+"/sandboxes/{id}", f.withSandbox(func(w http.ResponseWriter, r *http.Request, s *Sandbox) {
		delete(f.sandboxes, s.ID)
		w.WriteHeader(204)
	}))
	for action, status := range map[string]string{"pause": "paused", "resume": "running", "stop": "paused"} {
		st := status
		act := action
		m.HandleFunc("POST "+p+"/sandboxes/{id}/"+action, f.withSandbox(func(w http.ResponseWriter, r *http.Request, s *Sandbox) {
			if act == "resume" && f.is(ModeCreditsLow) {
				refuseCredits(w)
				return
			}
			s.Status = st
			writeJSON(w, 200, s)
		}))
	}
	m.HandleFunc("POST "+p+"/sandboxes/{id}/extend", f.withSandbox(func(w http.ResponseWriter, r *http.Request, s *Sandbox) {
		var in struct {
			TimeoutSec int `json:"timeout_sec"`
		}
		_ = decode(r, &in)
		if in.TimeoutSec > 86400 {
			writeJSON(w, 422, map[string]any{"error": map[string]string{"code": "invalid", "message": "timeout_sec above 86400"}})
			return
		}
		s.TimeoutSec = in.TimeoutSec
		writeJSON(w, 200, s)
	}))
	m.HandleFunc("PATCH "+p+"/sandboxes/{id}/resources", f.withSandbox(func(w http.ResponseWriter, r *http.Request, s *Sandbox) {
		var in struct {
			Restart  bool `json:"restart"`
			CPUCount int  `json:"cpu_count"`
		}
		_ = decode(r, &in)
		size := map[int]string{1: "xs", 2: "small", 4: "medium", 8: "large", 16: "xl"}[in.CPUCount]
		if f.is(ModeResizeRestart) {
			if !in.Restart {
				writeJSON(w, 409, map[string]any{"error": map[string]string{"code": "RESIZE_REQUIRES_RESTART", "message": "Resizing needs a restart."}})
				return
			}
			n := *s
			n.ID = f.nextID("sbx")
			n.Size, n.Status = orStr(size, s.Size), "running"
			f.sandboxes[n.ID] = &n
			s.Status = "paused"
			writeJSON(w, 202, map[string]any{"restarted": true, "new_sandbox": n, "source_sandbox": s})
			return
		}
		if size != "" {
			s.Size = size
		}
		u := f.usage(s)
		writeJSON(w, 200, u)
	}))
	m.HandleFunc("GET "+p+"/sandboxes/{id}/usage", f.withSandbox(func(w http.ResponseWriter, r *http.Request, s *Sandbox) {
		writeJSON(w, 200, f.usage(s))
	}))
	m.HandleFunc("POST "+p+"/sandboxes/{id}/exec", f.withSandbox(func(w http.ResponseWriter, r *http.Request, s *Sandbox) { execH(w, r, s.ID) }))
	m.HandleFunc("GET "+p+"/sandboxes/{id}/files", f.withSandbox(func(w http.ResponseWriter, r *http.Request, s *Sandbox) {
		writeJSON(w, 200, map[string]any{"data": f.listFiles(s.ID, r.URL.Query().Get("path"))})
	}))
	m.HandleFunc("GET "+p+"/sandboxes/{id}/files/download", f.withSandbox(func(w http.ResponseWriter, r *http.Request, s *Sandbox) {
		b, ok := f.files[s.ID][r.URL.Query().Get("path")]
		if !ok {
			notFound(w)
			return
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		_, _ = w.Write(b)
	}))
	m.HandleFunc("POST "+p+"/sandboxes/{id}/files/write", f.withSandbox(func(w http.ResponseWriter, r *http.Request, s *Sandbox) {
		var in struct {
			Path          string `json:"path"`
			ContentBase64 string `json:"content_base64"`
		}
		_ = decode(r, &in)
		b, err := base64.StdEncoding.DecodeString(in.ContentBase64)
		if err != nil || in.Path == "" {
			writeJSON(w, 422, map[string]any{"error": map[string]string{"code": "invalid", "message": "path and content_base64 required"}})
			return
		}
		if f.files[s.ID] == nil {
			f.files[s.ID] = map[string][]byte{}
		}
		f.files[s.ID][in.Path] = b
		writeJSON(w, 200, map[string]any{"ok": true})
	}))

	// credits, usage
	m.HandleFunc("GET "+p+"/usage/sessions", func(w http.ResponseWriter, r *http.Request) {
		page := fixture[SessionsPage]("usage_sessions.json")
		f.mu.Lock()
		now := f.Now()
		want := r.URL.Query().Get("computer_id")
		for _, s := range f.sessions {
			if want == "" || s.ComputerID == want {
				page.Sessions = append(page.Sessions, s.wire(now))
			}
		}
		f.mu.Unlock()
		writeJSON(w, 200, map[string]any{"data": page.Sessions, "next_cursor": nil})
	})
	for path, name := range map[string]string{
		"/credits/balance": "credits_balance.json", "/credits/usage": "credits_usage.json",
		"/credits/transactions": "credits_transactions.json", "/usage/summary": "usage_summary.json",
	} {
		n := name
		m.HandleFunc("GET "+p+path, func(w http.ResponseWriter, r *http.Request) {
			b, _ := fixtureFS.ReadFile("fixtures/" + n)
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write(b)
		})
	}

	// openComputers
	m.HandleFunc("GET "+p+"/opencomputers/hosts", func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		list := make([]Host, 0, len(f.hosts))
		for _, h := range f.hosts {
			c := *h
			c.HostKey = nil
			list = append(list, c)
		}
		f.mu.Unlock()
		writeJSON(w, 200, map[string]any{"data": list})
	})
	m.HandleFunc("POST "+p+"/opencomputers/hosts", func(w http.ResponseWriter, r *http.Request) {
		var in RegisterHostInput
		if err := decode(r, &in); err != nil || in.Name == "" {
			writeJSON(w, 422, map[string]any{"error": map[string]string{"code": "invalid", "message": "name is required"}})
			return
		}
		h := fixture[Host]("host.json")
		f.mu.Lock()
		h.ID, h.Name, h.Labels, h.Status, h.CreatedAt = f.nextID("host"), in.Name, in.Labels, "pending", f.now()
		key := "hk_" + h.ID
		h.HostKey = &key
		f.hosts[h.ID] = &h
		f.mu.Unlock()
		writeJSON(w, 201, map[string]any{"data": h})
	})
	m.HandleFunc("DELETE "+p+"/opencomputers/hosts/{id}", func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		if _, ok := f.hosts[r.PathValue("id")]; !ok {
			notFound(w)
			return
		}
		delete(f.hosts, r.PathValue("id"))
		w.WriteHeader(204)
	})
	f.routesP6(m, p)
	f.mux = m
}

func (f *Fake) withComputer(h func(http.ResponseWriter, *http.Request, *Computer)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		c, ok := f.computers[r.PathValue("id")]
		if !ok || f.is(ModeGone) {
			notFound(w)
			return
		}
		h(w, r, c)
	}
}

func (f *Fake) withSandbox(h func(http.ResponseWriter, *http.Request, *Sandbox)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		s, ok := f.sandboxes[r.PathValue("id")]
		if !ok || f.is(ModeGone) {
			notFound(w)
			return
		}
		h(w, r, s)
	}
}

// usage is a sandbox's /usage: the fixture's rates, or none in no_rate.
func (f *Fake) usage(s *Sandbox) SandboxUsage {
	u := fixture[SandboxUsage]("sandbox_usage.json")
	u.SandboxID, u.Status = s.ID, s.Status
	if f.is(ModeNoRate) {
		u.BillingRateCentsHour, u.PausedRateCentsHour = nil, nil
	}
	return u
}

func (f *Fake) listFiles(id, dir string) []FileEntry {
	dir = strings.TrimRight(dir, "/")
	out := []FileEntry{}
	for path, b := range f.files[id] {
		if strings.HasPrefix(path, dir+"/") {
			out = append(out, FileEntry{Name: path[strings.LastIndex(path, "/")+1:], Path: path, Size: int64(len(b))})
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Path < out[j].Path })
	return out
}

// shell runs the tiny command subset FounderOS itself sends on the fake's
// in-memory file system: "cat a b > c" and "rm -f a b", joined with &&. It
// reports whether it understood the command.
func (f *Fake) shell(id, cmd string) bool {
	parts := strings.Split(cmd, "&&")
	for _, part := range parts {
		fields := strings.Fields(part)
		switch {
		case len(fields) >= 4 && fields[0] == "cat" && fields[len(fields)-2] == ">":
		case len(fields) >= 3 && fields[0] == "rm" && fields[1] == "-f":
		default:
			return false
		}
	}
	if f.files[id] == nil {
		f.files[id] = map[string][]byte{}
	}
	for _, part := range parts {
		fields := strings.Fields(part)
		if fields[0] == "cat" {
			var out []byte
			for _, src := range fields[1 : len(fields)-2] {
				out = append(out, f.files[id][unquote(src)]...)
			}
			f.files[id][unquote(fields[len(fields)-1])] = out
		} else {
			for _, src := range fields[2:] {
				delete(f.files[id], unquote(src))
			}
		}
	}
	return true
}

func unquote(s string) string { return strings.Trim(s, "'\"") }

func orStr(v, d string) string {
	if v == "" {
		return d
	}
	return v
}

// ---- wiring ----

type depKey struct{}

// New builds both clients: the REST client on FOS_MIOSA_API_KEY and
// MIOSA_BASE_URL (answering not_configured without a key) and the fake. The
// fake is returned as the install's when FOS_FAKES names miosa; Attach wraps
// them in the per-scope switch, so a demo workspace always gets the fake.
func New(cfg platform.Config) (Client, *Fake) {
	return NewREST(Options{BaseURL: cfg.MIOSA.BaseURL, APIKey: cfg.MIOSA.APIKey}), NewFake()
}

// Attach registers the pair with the client resolver, puts the per-scope
// client on d and registers its health.
func Attach(d *platform.Deps, real Client, f *Fake) {
	if f == nil {
		f = NewFake()
	}
	fc := f.Client()
	d.Clients.MustRegister("miosa", platform.ClientSpec{Real: func() any { return real }, Fake: func() any { return Client(fc) }})
	sc := NewScoped(d, real, f)
	sc.fc = fc
	d.Provide(depKey{}, Client(sc))
	realKey := d.Config.MIOSA.APIKey != ""
	d.Services.Register("miosa", "MIOSA", func(ctx context.Context) platform.ServiceHealth {
		if d.Clients.UseFake(ctx, "miosa") {
			return f.Switch.Health(realKey)
		}
		return real.Health(ctx)
	})
}

// ScopedFrom returns the per-scope client Attach put on d.
func ScopedFrom(d *platform.Deps) *Scoped {
	s, _ := From(d).(*Scoped)
	return s
}

// From returns the attached client (nil before Attach).
func From(d *platform.Deps) Client {
	if d == nil {
		return nil
	}
	v, _ := d.Lookup(depKey{})
	c, _ := v.(Client)
	return c
}
