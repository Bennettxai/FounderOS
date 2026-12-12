package fakes

import (
	"context"
	"errors"
	"testing"
	"testing/fstest"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

func TestScenarioFromEnv(t *testing.T) {
	env := map[string]string{"FOS_FAKE_SCENARIO": "slow", "FOS_FAKE_SCENARIO_MIOSA": "error"}
	get := func(k string) string { return env[k] }
	if ScenarioFor(get, "miosa") != ScenarioError || ScenarioFor(get, "oe") != ScenarioSlow {
		t.Fatal("per-service override or global scenario not read")
	}
	if ScenarioFor(func(string) string { return "bogus" }, "oe") != ScenarioOK {
		t.Fatal("unknown scenario should default to ok")
	}
}

func TestSwitchApply(t *testing.T) {
	sw := NewSwitch(ScenarioOK)
	ctx := context.Background()
	if err := sw.Apply(ctx, "X"); err != nil {
		t.Fatal(err)
	}
	var pe *platform.Error
	sw.Set(ScenarioError)
	if err := sw.Apply(ctx, "X"); !errors.As(err, &pe) || pe.Status != 502 {
		t.Fatalf("error: %v", err)
	}
	sw.Set(ScenarioNotConfigured)
	if err := sw.Apply(ctx, "X"); !errors.As(err, &pe) || pe.Status != 503 {
		t.Fatalf("not_configured: %v", err)
	}
	sw.Set(ScenarioSlow)
	sw.SlowDelay = time.Second
	tctx, cancel := context.WithTimeout(ctx, 20*time.Millisecond)
	defer cancel()
	if err := sw.Apply(tctx, "X"); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("slow ignored the deadline: %v", err)
	}
	for _, s := range []Scenario{ScenarioOK, ScenarioSlow, ScenarioError, ScenarioNotConfigured} {
		sw.Set(s)
		for _, key := range []bool{true, false} {
			if h := sw.Health(key); h.State == platform.StateLive || !h.Fake {
				t.Fatalf("%s: a fake reported %+v", s, h)
			}
		}
	}
	sw.Set(ScenarioOK)
	if sw.Health(true).State != platform.StateKeySaved || sw.Health(false).State != platform.StateNotSetUp {
		t.Fatal("ok fake should describe the real key")
	}
}

func TestFixturesNeedASourceMarker(t *testing.T) {
	fsys := fstest.MapFS{
		"good.json":   {Data: []byte(`{"_fixture":{"source":"research/05","verified":false},"id":"a"}`)},
		"marked.json": {Data: []byte(`{"id":"a"}`)},
	}
	var v struct{ ID string }
	if err := LoadFixture(fsys, "good.json", &v); err != nil || v.ID != "a" {
		t.Fatalf("good fixture %v %v", v, err)
	}
	if err := LoadFixture(fsys, "marked.json", &v); err == nil {
		t.Fatal("a fixture without _fixture loaded")
	}
}

func TestPlaceholders(t *testing.T) {
	cfg := platform.ConfigFrom(func(k string) string { return map[string]string{"FOS_FAKES": "apify"}[k] })
	d := platform.NewDeps(cfg, nil, nil, nil)
	Placeholders(d, func(k string) string { return map[string]string{"STRIPE_SECRET_KEY": "sk_test"}[k] })
	got := map[string]platform.ServiceHealth{}
	for _, h := range d.Services.Check(context.Background(), true) {
		got[h.Service] = h
	}
	if h := got["apify"]; !h.Fake || h.State == platform.StateLive {
		t.Fatalf("apify %+v", h)
	}
	if h := got["stripe"]; h.Fake || h.State != platform.StateKeySaved {
		t.Fatalf("stripe %+v", h)
	}
	if h := got["zernio"]; h.State != platform.StateNotSetUp || h.Setup != "/connections#zernio" {
		t.Fatalf("zernio %+v", h)
	}
	if h := got["worker"]; h.State != platform.StateNotSetUp {
		t.Fatalf("worker %+v", h)
	}
	if f, ok := From(d, "apify").(*Simple); !ok || f.Name != "apify" {
		t.Fatalf("From apify %T", From(d, "apify"))
	}
}
