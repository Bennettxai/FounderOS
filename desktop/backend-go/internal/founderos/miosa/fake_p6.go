package miosa

import (
	"encoding/json"
	"net/http"
)

// fakeP6 is the fake's P6 state: auto-stop seconds, the pricing body, and
// registered webhooks (M06 §6.8).
type fakeP6 struct {
	autoStop map[string]int
	pricing  json.RawMessage
	webhooks []map[string]any
}

// fakeSizes are the sizes the fake reports from GET /compute/sizes, in the
// SDK sandbox contract's numbers (M06 §4.2).
var fakeSizes = []map[string]any{
	{"id": "xs", "cpu_count": 1, "memory_mb": 2048, "disk_gb": 10},
	{"id": "small", "cpu_count": 2, "memory_mb": 4096, "disk_gb": 10},
	{"id": "medium", "cpu_count": 4, "memory_mb": 8192, "disk_gb": 20},
	{"id": "large", "cpu_count": 8, "memory_mb": 16384, "disk_gb": 40},
	{"id": "xl", "cpu_count": 16, "memory_mb": 32768, "disk_gb": 80},
}

// defaultPricing is a pricing body FounderOS can't read (no cents per hour by
// size), so the catalog never guesses a rate from it.
var defaultPricing = json.RawMessage(`{"data":[{"tier":"small","price":"see the dashboard"}]}`)

// SetPricing sets the body GET /compute/pricing answers (nil restores the
// unreadable default).
func (f *Fake) SetPricing(raw json.RawMessage) {
	f.mu.Lock()
	f.p6.pricing = raw
	f.mu.Unlock()
}

// AutoStop is a computer's auto-stop seconds as the fake holds them.
func (f *Fake) AutoStop(id string) (int, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	v, ok := f.p6.autoStop[id]
	return v, ok
}

// ComputerMeta and SandboxMeta read a resource's metadata (import tests).
func (f *Fake) ComputerMeta(id string) map[string]string {
	f.mu.Lock()
	defer f.mu.Unlock()
	if c, ok := f.computers[id]; ok {
		return c.Metadata
	}
	return nil
}

func (f *Fake) SandboxMeta(id string) map[string]string {
	f.mu.Lock()
	defer f.mu.Unlock()
	if s, ok := f.sandboxes[id]; ok {
		return s.Metadata
	}
	return nil
}

// SetStatus sets a resource's raw status (webhook and poll tests).
func (f *Fake) SetStatus(id, status string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if c, ok := f.computers[id]; ok {
		c.Status = status
	}
	if s, ok := f.sandboxes[id]; ok {
		s.Status = status
	}
}

// Webhooks are the registrations the fake received.
func (f *Fake) Webhooks() []map[string]any {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]map[string]any(nil), f.p6.webhooks...)
}

func (f *Fake) routesP6(m *http.ServeMux, p string) {
	m.HandleFunc("PATCH "+p+"/computers/{id}", f.withComputer(func(w http.ResponseWriter, r *http.Request, c *Computer) {
		var in struct {
			Name     *string           `json:"name"`
			Metadata map[string]string `json:"metadata"`
		}
		_ = decode(r, &in)
		if in.Name != nil {
			c.Name = *in.Name
		}
		if in.Metadata != nil {
			c.Metadata = in.Metadata
		}
		c.UpdatedAt = f.now()
		writeJSON(w, 200, map[string]any{"data": c})
	}))
	m.HandleFunc("PATCH "+p+"/sandboxes/{id}", f.withSandbox(func(w http.ResponseWriter, r *http.Request, s *Sandbox) {
		var in struct {
			Metadata map[string]string `json:"metadata"`
		}
		_ = decode(r, &in)
		if in.Metadata != nil {
			s.Metadata = in.Metadata
		}
		writeJSON(w, 200, map[string]any{"data": s})
	}))
	m.HandleFunc("GET "+p+"/computers/{id}/auto-stop", f.withComputer(func(w http.ResponseWriter, r *http.Request, c *Computer) {
		writeJSON(w, 200, map[string]any{"seconds": f.p6.autoStop[c.ID]})
	}))
	m.HandleFunc("PATCH "+p+"/computers/{id}/auto-stop", f.withComputer(func(w http.ResponseWriter, r *http.Request, c *Computer) {
		var in struct {
			Seconds int `json:"seconds"`
		}
		_ = decode(r, &in)
		if f.p6.autoStop == nil {
			f.p6.autoStop = map[string]int{}
		}
		f.p6.autoStop[c.ID] = in.Seconds
		writeJSON(w, 200, map[string]any{"seconds": in.Seconds})
	}))
	m.HandleFunc("GET "+p+"/compute/sizes", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, 200, map[string]any{"data": fakeSizes})
	})
	m.HandleFunc("GET "+p+"/compute/pricing", func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		body := f.p6.pricing
		f.mu.Unlock()
		if body == nil {
			body = defaultPricing
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(body)
	})
	m.HandleFunc("GET "+p+"/templates", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, 200, map[string]any{"data": []map[string]string{
			{"id": "miosa-sandbox", "name": "Sandbox"}, {"id": "nextjs", "name": "Next.js"},
			{"id": "nextjs-postgres", "name": "Next.js and Postgres"}, {"id": "fastapi-auth", "name": "FastAPI with auth"},
			{"id": "static-html", "name": "Static HTML"},
		}})
	})
	m.HandleFunc("POST "+p+"/webhooks", func(w http.ResponseWriter, r *http.Request) {
		var in map[string]any
		_ = decode(r, &in)
		delete(in, "secret")
		f.mu.Lock()
		f.p6.webhooks = append(f.p6.webhooks, in)
		f.mu.Unlock()
		writeJSON(w, 201, map[string]any{"data": map[string]any{"id": "wh_fake0001"}})
	})
}

// AddUntagged puts a resource on the fake account with no workspace tag
// (made outside FounderOS; Import offers it). kind is computer or sandbox.
func (f *Fake) AddUntagged(kind, name, size, status string) string {
	f.mu.Lock()
	defer f.mu.Unlock()
	if kind == "sandbox" {
		s := fixture[Sandbox]("sandbox.json")
		s.ID, s.Name, s.Slug, s.Size, s.Status, s.Metadata, s.CreatedAt = f.nextID("sbx"), name, name, size, status, nil, f.now()
		f.sandboxes[s.ID] = &s
		return s.ID
	}
	c := fixture[Computer]("computer.json")
	c.ID, c.Name, c.Slug, c.Size, c.Status, c.Metadata, c.CreatedAt = f.nextID("cmp"), name, name, size, status, nil, f.now()
	f.computers[c.ID] = &c
	return c.ID
}
