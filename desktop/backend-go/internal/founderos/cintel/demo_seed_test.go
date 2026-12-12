package cintel

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/demo/world"
)

// TestDemoProjectionHasNoDenyWords (W12-16, W12-23): the Content Lab views a
// demo workspace reads name Pinecrest's account and creators, and no value
// shows a word the demo workspace never shows.
func TestDemoProjectionHasNoDenyWords(t *testing.T) {
	w, err := world.Generate(42, time.Date(2026, 11, 24, 0, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}
	base, err := LoadWorld("full")
	if err != nil {
		t.Fatal(err)
	}
	p, err := Project(base, w)
	if err != nil {
		t.Fatal(err)
	}
	all, _ := json.Marshal(p)
	s := string(all)
	for _, bad := range []string{"brodyautomates", "example.invalid", "@creator1\"", "My post 1:"} {
		if strings.Contains(s, bad) {
			t.Errorf("projection still has %q", bad)
		}
	}
	if !strings.Contains(s, w.Accounts[0].Handle) || !strings.Contains(s, w.Creators[0].Handle) {
		t.Error("projection lacks the world's account or creators")
	}
	if !strings.Contains(s, "2026-11-2") {
		t.Errorf("dates not near the world's today")
	}
	if len(p.Pages) != len(base.Pages) || len(p.Sheets) != len(base.Sheets) {
		t.Fatal("projection dropped views")
	}
}
