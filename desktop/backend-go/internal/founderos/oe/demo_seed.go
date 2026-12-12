package oe

// Demo workspace helpers on the OptimalEngine fake (W12 §3.10): a demo
// workspace's Brain is a corpus on the fake, kept per OE workspace. Nothing
// here reaches a real engine.

import (
	"fmt"
	"strings"
	"time"
)

// DemoDoc is one document of a demo workspace's corpus.
type DemoDoc struct {
	Key, Title, Text, Node string
	At                     time.Time
}

// DemoLoad replaces ws's corpus on the fake with docs (idempotent: a rerun
// at boot gives the same corpus, with stable ids and links).
func (f *Fake) DemoLoad(ws string, docs []DemoDoc) {
	out := make([]fakeDoc, 0, len(docs))
	for _, d := range docs {
		node := strings.TrimSpace(d.Node)
		if node == "" {
			node = "inbox"
		}
		id := "sig_" + d.Key
		out = append(out, fakeDoc{ID: id, Title: d.Title, Text: d.Text, URI: fmt.Sprintf("optimal://%s/%s/signals/%s", ws, node, id),
			Node: node, Genre: "note", At: d.At.UTC()})
	}
	f.mu.Lock()
	f.docs[ws] = out
	f.mu.Unlock()
}

// DemoCount is how many documents ws holds on the fake.
func (f *Fake) DemoCount(ws string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.docs[ws])
}

// DemoDrop removes ws's corpus (teardown).
func (f *Fake) DemoDrop(ws string) {
	f.mu.Lock()
	delete(f.docs, ws)
	f.mu.Unlock()
}

// DemoTrust makes the fake answer key for workspace ws as a scoped key, and
// know ws, as a fresh process must after a restart: the workspace's link
// and key are in the database, the fake's memory is new (W12 §3.6).
func (f *Fake) DemoTrust(key, ws, externalID string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if _, ok := f.workspaces[ws]; !ok {
		slug := strings.TrimPrefix(ws, "default:")
		f.workspaces[ws] = &Workspace{ID: ws, TenantID: "default", Slug: slug, Name: slug, Status: "active", ExternalID: externalID}
	}
	if _, ok := f.keys[key]; !ok && key != "" {
		f.seq++
		f.keys[key] = &fakeKey{id: fmt.Sprintf("%024x", f.seq), scope: []string{ws}}
	}
}
