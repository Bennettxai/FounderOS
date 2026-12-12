package terminals_test

// T-30, T-34, T-35 (the Go halves): presets as data, harnesses off outside
// local operator mode, and a guest-rooted launch refused at T's boundary.

import (
	"bytes"
	"context"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/security"
	"github.com/rhl/businessos-backend/internal/founderos/terminals"
)

var seedIDs = []string{"claude", "amp", "codex", "gemini", "mastracode", "opencode", "omp", "pi", "copilot", "vibe", "kimi", "grok", "cursor-agent", "droid", "polygraph", "kiro", "agy", "fx", "hermes"}

func TestSeedNineteen(t *testing.T) {
	e := newEnv(t)
	r := e.do(e.as(e.member), http.MethodGet, api+"/presets", nil)
	want(t, r, http.StatusOK)
	var rows []terminals.Preset
	r.json(t, &rows)
	if len(rows) != 19 {
		t.Fatalf("%d presets, want 19", len(rows))
	}
	got := map[string]bool{}
	for _, p := range rows {
		if !p.Builtin || p.Source != "seed" || p.SourceID == nil || !p.Enabled {
			t.Fatalf("seed row %+v", p)
		}
		got[*p.SourceID] = true
	}
	for _, id := range seedIDs {
		if !got[id] {
			t.Errorf("seed %s missing", id)
		}
	}
	// A second list writes nothing more; another workspace has none until it lists.
	want(t, e.do(e.as(e.owner), http.MethodGet, api+"/presets", nil), http.StatusOK)
	if n := e.count(`SELECT count(*) FROM fos_term_presets WHERE workspace_id = $1`, e.ws); n != 19 {
		t.Fatalf("%d rows after a second list", n)
	}
	// No seed carries an argument on S's list.
	for _, s := range terminals.Seeds() {
		for _, l := range [][]string{{s.Command}, s.Args, s.PromptArgs, s.ResumeArgs, s.ForkArgs, s.SessionIDArgs, s.ResumeLatestArgs} {
			for _, a := range l {
				if security.IsBypassFlag(a) {
					t.Errorf("seed %s carries a bypass flag", s.ID)
				}
			}
		}
	}
}

func TestSeedMatchesDesktop(t *testing.T) {
	_, file, _, _ := runtime.Caller(0)
	here, err := os.ReadFile(filepath.Join(filepath.Dir(file), "presets.seed.json"))
	if err != nil {
		t.Fatal(err)
	}
	desktop, err := os.ReadFile(filepath.Join(filepath.Dir(file), "..", "..", "..", "..", "src", "main", "terminals", "presets.seed.json"))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(here, desktop) {
		t.Fatal("presets.seed.json differs from desktop/src/main/terminals/presets.seed.json; copy it")
	}
}

func TestPresetHasNoEnvColumn(t *testing.T) {
	e := newEnv(t)
	if n := e.count(`SELECT count(*) FROM information_schema.columns WHERE table_name = 'fos_term_presets' AND column_name ILIKE '%env%'`); n != 0 {
		t.Fatalf("fos_term_presets has %d env-like columns", n)
	}
	// A body with an env field is refused, whatever its value.
	r := e.do(e.as(e.owner).operator(), http.MethodPost, api+"/presets", map[string]any{"label": "Mine", "command": "mine", "args": []string{}, "env": map[string]string{"A": "1"}})
	want(t, r, http.StatusBadRequest)
	r = e.do(e.as(e.owner).operator(), http.MethodPost, api+"/presets", map[string]any{"label": "Mine", "command": "mine", "env_json": "{}"})
	want(t, r, http.StatusBadRequest)
}

func TestPresetRejectsBypassFlags(t *testing.T) {
	e := newEnv(t)
	// Every entry of S's list, in each field and position, and as --flag=value.
	entries := append(append([]string{}, security.BypassList...), security.BypassAliases...)
	if len(entries) == 0 {
		t.Fatal("S's list is empty")
	}
	for _, flag := range entries {
		for _, body := range []map[string]any{
			{"label": "Bad", "command": "bad", "args": []string{flag}},
			{"label": "Bad", "command": "bad", "args": []string{"--model", "x", flag + "=1"}},
			{"label": "Bad", "command": "bad", "resume_args": []string{"--resume", flag}},
			{"label": "Bad", "command": "bad", "prompt_args": []string{flag}},
		} {
			r := e.do(e.as(e.owner).operator(), http.MethodPost, api+"/presets", body)
			want(t, r, http.StatusUnprocessableEntity)
			if _, reason := r.errOf(t); reason != "bypass_flag" {
				t.Fatalf("reason %q", reason)
			}
		}
	}
	if n := e.count(`SELECT count(*) FROM fos_term_presets WHERE source = 'manual' AND workspace_id = $1`, e.ws); n != 0 {
		t.Fatalf("%d refused presets were written", n)
	}
	// A clean one is kept; an edit to a bypass flag is refused; members can't write.
	r := e.do(e.as(e.owner).operator(), http.MethodPost, api+"/presets", map[string]any{"label": "Mine", "command": "mine", "args": []string{"--model", "x"}})
	want(t, r, http.StatusCreated)
	id := r.m(t)["id"].(string)
	r = e.do(e.as(e.owner).operator(), http.MethodPatch, api+"/presets/"+id, map[string]any{"args": []string{entries[0]}})
	want(t, r, http.StatusUnprocessableEntity)
	want(t, e.do(e.as(e.member), http.MethodPost, api+"/presets", map[string]any{"label": "M", "command": "m"}), http.StatusForbidden)
	// A built-in preset is switched off, never rewritten or deleted.
	var rows []terminals.Preset
	e.do(e.as(e.owner), http.MethodGet, api+"/presets", nil).json(t, &rows)
	var seed uuid.UUID
	for _, p := range rows {
		if p.Builtin {
			seed = p.ID
			break
		}
	}
	want(t, e.do(e.as(e.owner).operator(), http.MethodPatch, api+"/presets/"+seed.String(), map[string]any{"enabled": false}), http.StatusOK)
	want(t, e.do(e.as(e.owner).operator(), http.MethodPatch, api+"/presets/"+seed.String(), map[string]any{"command": "other"}), http.StatusBadRequest)
	want(t, e.do(e.as(e.owner).operator(), http.MethodDelete, api+"/presets/"+seed.String(), nil), http.StatusBadRequest)
	want(t, e.do(e.as(e.owner).operator(), http.MethodDelete, api+"/presets/"+id, nil), http.StatusNoContent)
}

// T-34: FOS_HARNESSES is on only in local operator mode; the value can turn
// harnesses off and never on elsewhere. T asks S's HarnessesOn (the bridge's
// Available and its socket); these are T's cases of that one answer.
func harnessCfg() security.HarnessConfig {
	return security.HarnessConfig{Setting: "", LoopbackBind: true, Operator: true}
}

func TestHarnessesOffWhenHosted(t *testing.T) {
	c := harnessCfg()
	c.Hosted = true
	c.Setting = "on"
	if ok, why := security.HarnessesAllowed(c); ok || why != security.HarnessesReasonHosted {
		t.Fatalf("hosted: %v %q", ok, why)
	}
}

func TestHarnessesOffWhenNotLoopback(t *testing.T) {
	c := harnessCfg()
	c.LoopbackBind = false
	if ok, why := security.HarnessesAllowed(c); ok || why != security.HarnessesReasonBind {
		t.Fatalf("non-loopback: %v %q", ok, why)
	}
	// The bridge says operator_only there, whatever is connected.
	e := newEnv(t)
	security.InstallOperator(security.Operator{Secret: testSecret, LoopbackBind: false})
	if ok, why := e.s.Bridge().Available(context.Background()); ok || why != terminals.ReasonOperatorOnly {
		t.Fatalf("bridge on a non-loopback bind: %v %q", ok, why)
	}
}

func TestHarnessesEnvCannotForceOn(t *testing.T) {
	for _, c := range []security.HarnessConfig{
		{Setting: "on", Production: true, LoopbackBind: true, Operator: true},
		{Setting: "on", LoopbackBind: true, Operator: false},
		{Setting: "ON", LoopbackBind: false, Operator: true},
	} {
		if ok, _ := security.HarnessesAllowed(c); ok {
			t.Fatalf("forced on: %+v", c)
		}
	}
	c := harnessCfg()
	c.Setting = "off"
	if ok, _ := security.HarnessesAllowed(c); ok {
		t.Fatal("off didn't turn it off")
	}
	if ok, _ := security.HarnessesAllowed(harnessCfg()); !ok {
		t.Fatal("local operator mode with the default is off")
	}
}

// T-35: a launch for a guest actor, or from a run carrying a guest's text,
// is refused at T's boundary before anything reaches Electron.
func TestGuestRootedLaunchRefused(t *testing.T) {
	e := newEnv(t)
	b := e.s.Bridge()
	for _, in := range []terminals.Initiator{{Kind: "guest"}, {Kind: "dispatch", RunID: "r1", GuestText: true}, {Kind: "owner", GuestText: true}} {
		if _, err := b.Launch(e.ownerCtx(), terminals.LaunchRequest{TermWorkspaceID: uuid.New(), PresetID: uuid.New(), Prompt: "hi", Initiator: in}); err != terminals.ErrGuestRooted {
			t.Fatalf("%+v: %v", in, err)
		}
	}
}
