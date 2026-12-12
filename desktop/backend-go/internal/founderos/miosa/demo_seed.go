package miosa

// Demo workspace helpers on the MIOSA fake (W12 §3.6, §3.8): the demo
// workspace's computers exist on the fake under fixed ids, tagged with the
// demo workspace, so compute's poll and actions find them, and their usage
// sessions are the world's. Nothing here reaches MIOSA.

import (
	"crypto/sha256"
	"encoding/hex"
	"time"

	"github.com/google/uuid"
)

// DemoID is the fixed provider id of a demo workspace's machine key: stable
// across restarts, never naming the fake (its ids are cmp_fake0001 and so on).
func DemoID(kind string, ws uuid.UUID, key string) string {
	h := sha256.Sum256([]byte(ws.String() + "|" + key))
	prefix := "cmp_"
	if kind == "sandbox" {
		prefix = "sbx_"
	}
	return prefix + hex.EncodeToString(h[:6])
}

// DemoPut puts (or replaces) a computer or sandbox on the fake with a fixed
// id, the demo workspace's tag and a raw status (active, stopped, paused,
// running). It returns the id.
func (f *Fake) DemoPut(kind string, ws uuid.UUID, key, name, size, status string, created time.Time) string {
	id := DemoID(kind, ws, key)
	meta := map[string]string{WorkspaceTag: ws.String()}
	at := created.UTC().Format(time.RFC3339)
	f.mu.Lock()
	defer f.mu.Unlock()
	if kind == "sandbox" {
		s := fixture[Sandbox]("sandbox.json")
		s.ID, s.Name, s.Slug, s.Size, s.Status, s.Metadata, s.CreatedAt = id, name, name, size, status, meta, at
		s.ExpiresAt = ""
		f.sandboxes[id] = &s
		return id
	}
	c := fixture[Computer]("computer.json")
	c.ID, c.Name, c.Slug, c.Size, c.Status, c.Metadata, c.CreatedAt, c.UpdatedAt = id, name, name, size, status, meta, at, at
	f.computers[id] = &c
	return id
}

// DemoHas reports whether the fake holds id (a computer or a sandbox).
func (f *Fake) DemoHas(id string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	_, c := f.computers[id]
	_, s := f.sandboxes[id]
	return c || s
}

// DemoDrop removes every resource tagged with ws (teardown).
func (f *Fake) DemoDrop(ws uuid.UUID) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for id, c := range f.computers {
		if c.Metadata[WorkspaceTag] == ws.String() {
			delete(f.computers, id)
		}
	}
	for id, s := range f.sandboxes {
		if s.Metadata[WorkspaceTag] == ws.String() {
			delete(f.sandboxes, id)
		}
	}
}
