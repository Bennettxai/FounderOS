package connections_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"strings"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/connections"
	"github.com/rhl/businessos-backend/internal/founderos/connections/secret"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// M10-B03: the secrets service.

func TestSecretRoundTrip(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("secrets-rt")
	const key = "attio_live_key_0123456789"
	r := e.do("PUT", base+"/attio/secrets", &a.admin, a.ws, map[string]any{"values": map[string]string{"ATTIO_API_KEY": key}})
	want(t, r, 200)
	if bytes.Contains(r.body, []byte(key)) {
		t.Fatal("the saved key came back in the response")
	}
	var d connections.EntryDetail
	r.json(t, &d)
	if d.State != connections.StateKeySaved || d.CheckNote == nil || *d.CheckNote != "queued" || d.Source == nil || *d.Source != "workspace" {
		t.Fatalf("after save: %+v", d.EntryView)
	}
	if d.Fields[0].Name != "ATTIO_API_KEY" || !d.Fields[0].Set || d.Fields[0].Last4 == nil || *d.Fields[0].Last4 != "6789" {
		t.Fatalf("field: %+v", d.Fields[0])
	}
	// Sealed at rest: the ciphertext isn't the key.
	var ct []byte
	if err := e.pool.QueryRow(context.Background(), `SELECT ciphertext FROM fos_workspace_secrets WHERE workspace_id = $1 AND slug = 'attio'`, a.ws).Scan(&ct); err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(ct, []byte(key)) || len(ct) == 0 {
		t.Fatal("the key is stored in the clear")
	}
	// Only service code reads it back.
	v, err := e.s.Credential(as(a.ws, a.admin, platform.RoleAdmin), "attio", "ATTIO_API_KEY")
	if err != nil || v.Reveal() != key {
		t.Fatalf("credential: %v", err)
	}
	// Remove: 412 with the loss sentence, then 204.
	r = e.do("DELETE", base+"/attio/secrets/ATTIO_API_KEY", &a.admin, a.ws, nil)
	wantErr(t, r, 412, "confirm_required")
	if !strings.Contains(string(r.body), "Funnel stops reading and writing Attio records.") {
		t.Fatalf("412 without the loss sentence: %s", r.body)
	}
	want(t, e.do("DELETE", base+"/attio/secrets/ATTIO_API_KEY", &a.admin, a.ws, map[string]bool{"confirm": true}), 204)
	want(t, e.do("DELETE", base+"/attio/secrets/ATTIO_API_KEY", &a.admin, a.ws, map[string]bool{"confirm": true}), 404)
	if d := e.entry(a, &a.member, "attio"); d.State != connections.StateNotSetUp {
		t.Fatalf("after remove: %s", d.State)
	}
	// Activity has the events and no value.
	if n := e.count(`SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND type IN ('connections.secret_set', 'connections.secret_removed')`, a.ws); n != 2 {
		t.Fatalf("activity rows %d", n)
	}
	// Validation and gates.
	wantErr(t, e.do("PUT", base+"/attio/secrets", &a.admin, a.ws, map[string]any{"values": map[string]string{"NOPE": "x"}}), 400, "unknown_field")
	wantErr(t, e.do("PUT", base+"/attio/secrets", &a.admin, a.ws, map[string]any{"values": map[string]string{"ATTIO_API_KEY": ""}}), 400, "invalid_value")
	wantErr(t, e.do("PUT", base+"/attio/secrets", &a.admin, a.ws, map[string]any{"values": map[string]string{"ATTIO_API_KEY": strings.Repeat("x", 4097)}}), 400, "invalid_value")
	wantErr(t, e.do("PUT", base+"/zoom/secrets", &a.admin, a.ws, map[string]any{"values": map[string]string{"X": "y"}}), 400, "catalogue_only")
	wantErr(t, e.do("PUT", base+"/miosa/secrets", &a.admin, a.ws, map[string]any{"values": map[string]string{"FOS_MIOSA_API_KEY": "abc"}}), 409, "install_scope")
	wantErr(t, e.do("PUT", base+"/attio/secrets", &a.manager, a.ws, map[string]any{"values": map[string]string{"ATTIO_API_KEY": "x"}}), 403, "role_required")
	want(t, e.do("GET", base+"/nope", &a.member, a.ws, nil), 404)
}

func TestLast4Rule(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("last4")
	put := func(slug, field, v string) {
		t.Helper()
		want(t, e.do("PUT", base+"/"+slug+"/secrets", &a.admin, a.ws, map[string]any{"values": map[string]string{field: v}}), 200)
	}
	put("apify", "APIFY_TOKEN", "short-11ch")     // under 12: no last 4 at all
	put("attio", "ATTIO_API_KEY", "twelve-chars") // 12: last 4 kept
	field := func(u, slug string) connections.FieldView {
		var d connections.EntryDetail
		r := e.do("GET", base+"/"+slug, &a.member, a.ws, nil)
		if u == "manager" {
			r = e.do("GET", base+"/"+slug, &a.manager, a.ws, nil)
		}
		want(t, r, 200)
		r.json(t, &d)
		return d.Fields[0]
	}
	if f := field("manager", "apify"); f.Last4 != nil || !f.Set {
		t.Fatalf("short key keeps a last 4: %+v", f)
	}
	if e.count(`SELECT count(*) FROM fos_workspace_secrets WHERE workspace_id = $1 AND slug = 'apify' AND last4 IS NOT NULL`, a.ws) != 0 {
		t.Fatal("short key stored a last 4")
	}
	if f := field("manager", "attio"); f.Last4 == nil || *f.Last4 != "hars" {
		t.Fatalf("manager sees no last 4: %+v", f)
	}
	if f := field("member", "attio"); f.Last4 != nil || !f.Set {
		t.Fatalf("member sees a last 4: %+v", f)
	}
}

func TestValueRedactsEverywhere(t *testing.T) {
	const marker = "sk_live_REDACT_ME_123456"
	v := secret.New(marker)
	var buf bytes.Buffer
	log := slog.New(slog.NewJSONHandler(&buf, nil))
	log.Info("x", "v", v, "p", &v, "s", struct{ K secret.Value }{v})
	j, _ := json.Marshal(map[string]any{"v": v, "s": struct{ K secret.Value }{v}})
	txt, _ := v.MarshalText()
	outs := []string{
		v.String(), fmt.Sprint(v), fmt.Sprintf("%v %+v %#v %s %q %x %d", v, v, v, v, v, v, v), fmt.Sprintf("%v", struct{ K secret.Value }{v}),
		fmt.Sprintf("%+v", &struct{ K secret.Value }{v}), string(j), string(txt), buf.String(),
	}
	for _, o := range outs {
		if strings.Contains(o, marker) || strings.Contains(o, "REDACT") {
			t.Fatalf("leaked: %s", o)
		}
	}
	if v.Reveal() != marker || v.Len() != len(marker) || secret.New("").String() != "" || !secret.New("").Empty() {
		t.Fatal("Reveal/Len/Empty")
	}
}

func TestRedactorStripsCredential(t *testing.T) {
	r := connections.NewRedactor("ghl-secret-value-123", "abc", "")
	for in, out := range map[string]string{
		"GoHighLevel said: bad key ghl-secret-value-123 for location": "GoHighLevel said: bad key [redacted] for location",
		"Authorization: Bearer eyJhbGciOi.payload.sig was refused":    "Authorization: Bearer [redacted] was refused",
		"invalid api key sk_live_51Habcdefghijk":                      "invalid api key [redacted]",
		"x-api-key: sk-ant-api03-ABCDEFGHIJKLMNOP":                    "x-api-key: [redacted]",
		"short abc stays": "short abc stays",
	} {
		if got := r.Redact(in); got != out {
			t.Errorf("Redact(%q) = %q, want %q", in, got, out)
		}
	}
	if got := r.Redact(strings.Repeat("a", 600)); len(got) != 500 {
		t.Fatalf("detail not capped at 500: %d", len(got))
	}
	// Through the real path: a provider that echoes the key back.
	e := newEnv(t)
	a := e.tenant("redact")
	const key = "manychat-echoed-key-0001"
	e.vars.set("MANYCHAT_API_KEY", key)
	f := loadFixture(t, "manychat", "unauthorized")
	f.Body = []byte(`{"status":"error","message":"Wrong token ` + key + `"}`)
	srv := serveFixture(t, f)
	e.s.SetBase("manychat", srv.URL)
	if _, _, err := e.s.CheckNow(as(a.ws, a.owner, platform.RoleOwner), "manychat", ""); err != nil {
		t.Fatal(err)
	}
	if n := e.count(`SELECT count(*) FROM fos_connection_status WHERE workspace_id = $1 AND detail LIKE '%' || $2 || '%'`, a.ws, key); n != 0 {
		t.Fatal("the echoed key was stored in detail")
	}
	d := e.entry(a, &a.owner, "manychat")
	if d.State != connections.StateError || d.LastCheck == nil || !strings.Contains(*d.LastCheck.Detail, "[redacted]") {
		t.Fatalf("detail: %+v", d.LastCheck)
	}
}

func TestConfigRefusesSecretField(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("config")
	wantErr(t, e.do("PUT", base+"/gohighlevel/config", &a.admin, a.ws, map[string]any{"values": map[string]string{"GHL_API_KEY": "x"}}), 400, "secret_field")
	wantErr(t, e.do("PUT", base+"/gohighlevel/config", &a.admin, a.ws, map[string]any{"values": map[string]string{"NOPE": "x"}}), 400, "unknown_field")
	wantErr(t, e.do("PUT", base+"/optimalengine/config", &a.admin, a.ws, map[string]any{"values": map[string]string{"OPTIMAL_ENGINE_URL": "http://x"}}), 409, "install_scope")
	r := e.do("PUT", base+"/gohighlevel/config", &a.admin, a.ws, map[string]any{"values": map[string]string{"GHL_LOCATION_ID": "loc_123"}})
	want(t, r, 200)
	var d connections.EntryDetail
	r.json(t, &d)
	var loc connections.FieldView
	for _, f := range d.Fields {
		if f.Name == "GHL_LOCATION_ID" {
			loc = f
		}
	}
	if !loc.Set || loc.Source == nil || *loc.Source != "workspace" || loc.UpdatedByName == nil {
		t.Fatalf("config field: %+v", loc)
	}
	if d.State != connections.StateNotSetUp {
		t.Fatalf("a location id alone is not a credential: %s", d.State)
	}
	// Workspace config wins over the install's env.
	e.vars.set("GHL_LOCATION_ID", "loc_install")
	v, err := e.s.Credential(as(a.ws, a.admin, platform.RoleAdmin), "gohighlevel", "GHL_LOCATION_ID")
	if err != nil || v.Reveal() != "loc_123" {
		t.Fatalf("config precedence: %v", err)
	}
	// An empty value clears it.
	want(t, e.do("PUT", base+"/gohighlevel/config", &a.admin, a.ws, map[string]any{"values": map[string]string{"GHL_LOCATION_ID": ""}}), 200)
	if v, _ := e.s.Credential(as(a.ws, a.admin, platform.RoleAdmin), "gohighlevel", "GHL_LOCATION_ID"); v.Reveal() != "loc_install" {
		t.Fatal("clearing the workspace value didn't fall back to the install")
	}
}
