package importglados_test

import (
	"context"
	"errors"
	"io"
	"strings"
	"testing"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/studio/importglados"
)

// TestFlagsAndRole (W09-40): §7.1's flags and their defaults, and --as must
// be an owner or admin of --workspace.
func TestFlagsAndRole(t *testing.T) {
	ws := "6b1f2c3d-0000-4000-8000-000000000001"
	o, err := importglados.ParseFlags([]string{"--sqlite", "x.db", "--library", "/lib", "--workspace", ws, "--as", "u1"}, io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	if o.Media != "copy" || o.Apply || o.Prefer != "founderos" || strings.Join(o.Only, ",") != "skills,styles,assets,rules,ideas" || o.WithEdits() ||
		o.SetAsideOlderThan != 14*24*time.Hour || o.Workspace.String() != ws {
		t.Fatalf("defaults %+v", o)
	}
	o, err = importglados.ParseFlags([]string{"--sqlite", "x.db", "--workspace", ws, "--as", "u1", "--only", "styles,ideas", "--with", "edits",
		"--set-aside-older-than", "30d", "--apply", "--prefer", "source", "--report", "out.json", "--media", "link"}, io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	// No --library means no media.
	if o.Media != "none" || !o.Apply || o.Prefer != "source" || strings.Join(o.Only, ",") != "styles,ideas" || !o.WithEdits() || o.SetAsideOlderThan != 30*24*time.Hour || o.Report != "out.json" {
		t.Fatalf("set %+v", o)
	}
	for _, bad := range [][]string{
		{"--workspace", ws, "--as", "u1"},
		{"--sqlite", "x.db", "--as", "u1"},
		{"--sqlite", "x.db", "--workspace", "nope", "--as", "u1"},
		{"--sqlite", "x.db", "--workspace", ws},
		{"--sqlite", "x.db", "--workspace", ws, "--as", "u1", "--media", "stream", "--library", "/l"},
		{"--sqlite", "x.db", "--workspace", ws, "--as", "u1", "--prefer", "newest"},
		{"--sqlite", "x.db", "--workspace", ws, "--as", "u1", "--only", "styles,crm"},
		{"--sqlite", "x.db", "--workspace", ws, "--as", "u1", "--with", "footage"},
		{"--sqlite", "x.db", "--workspace", ws, "--as", "u1", "--set-aside-older-than", "soon"},
		{"--sqlite", "x.db", "--workspace", ws, "--as", "u1", "stray"},
	} {
		if _, err := importglados.ParseFlags(bad, io.Discard); !errors.Is(err, importglados.ErrUsage) {
			t.Errorf("%v: %v", bad, err)
		}
	}

	// The role: owner and admin may; manager and strangers may not.
	e := newEnv(t)
	for _, as := range []string{e.owner.ID, e.admin.ID} {
		o := e.opts(false)
		o.As = as
		if _, err := importglados.Run(context.Background(), e.d, o); err != nil {
			t.Fatalf("%s refused: %v", as, err)
		}
	}
	stranger := fostest.NewUser(t, e.pool, "imp-stranger")
	for _, as := range []string{e.mgr.ID, stranger.ID} {
		o := e.opts(false)
		o.As = as
		if _, err := importglados.Run(context.Background(), e.d, o); !errors.Is(err, importglados.ErrRefused) {
			t.Fatalf("%s: %v", as, err)
		}
	}
}
