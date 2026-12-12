package modules_test

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/modules"
)

type listBody struct {
	V       float64            `json:"v"`
	Modules []modules.Manifest `json:"modules"`
}

func (b listBody) find(id string) (modules.Manifest, bool) {
	for _, m := range b.Modules {
		if m.ID == id {
			return m, true
		}
	}
	return modules.Manifest{}, false
}

// P-04: GET /modules and /modules/{id}.
func TestModulesHandlers(t *testing.T) {
	e := newEnv(t) // no fakes: Content Lab's service and the model provider are unset
	a := e.tenant("handlers-a")

	// No session (an anonymous or guest cookie) is 401.
	want(t, e.do(http.MethodGet, api+"/modules", nil, a.ws, nil), http.StatusUnauthorized)
	want(t, e.do(http.MethodGet, api+"/modules", nil, a.ws, nil, &http.Cookie{Name: "fos_guest", Value: "g-" + uuid.NewString()}), http.StatusUnauthorized)
	want(t, e.do(http.MethodGet, api+"/apps/state", nil, a.ws, nil), http.StatusUnauthorized)

	r := e.do(http.MethodGet, api+"/modules", &a.member, a.ws, nil)
	want(t, r, http.StatusOK)
	if strings.Contains(string(r.body), "x_fos") || strings.Contains(string(r.body), "private_paths") {
		t.Fatalf("served list carries x_fos: %s", r.body)
	}
	var doc any
	_ = json.Unmarshal(r.body, &doc)
	if err := modules.ValidateList(doc); err != nil {
		t.Fatalf("list does not validate: %v", err)
	}
	var list listBody
	r.json(t, &list)
	if list.V != 1.1 || len(list.Modules) != 15 {
		t.Fatalf("v %v, %d modules", list.V, len(list.Modules))
	}
	lab, _ := list.find("contentlab")
	if lab.Available != "needs_setup" {
		t.Fatalf("contentlab with its service unset is %q, want needs_setup", lab.Available)
	}
	funnel, _ := list.find("funnel")
	if funnel.Available != "yes" {
		t.Fatalf("funnel is %q, want yes (it has no setup slugs)", funnel.Available)
	}

	// One manifest; unknown is not_found.
	r = e.do(http.MethodGet, api+"/modules/funnel", &a.member, a.ws, nil)
	want(t, r, http.StatusOK)
	var one modules.Manifest
	r.json(t, &one)
	if one.ID != "funnel" || one.XFOS != nil || len(one.Windows) != 3 {
		t.Fatalf("funnel: %s", r.body)
	}
	r = e.do(http.MethodGet, api+"/modules/acme", &a.member, a.ws, nil)
	want(t, r, http.StatusNotFound)
	if c := r.errCode(t); c != "not_found" {
		t.Fatalf("unknown id: %s", c)
	}

	// Switching Funnel off removes it from the list and its manifest.
	e.switchOff(a.ws, "funnel")
	r = e.do(http.MethodGet, api+"/modules", &a.member, a.ws, nil)
	list = listBody{}
	r.json(t, &list)
	if _, ok := list.find("funnel"); ok || len(list.Modules) != 14 {
		t.Fatalf("funnel switched off is still listed (%d)", len(list.Modules))
	}
	want(t, e.do(http.MethodGet, api+"/modules/funnel", &a.member, a.ws, nil), http.StatusNotFound)
	// Home can't be switched off (Q-P-8).
	e.switchOff(a.ws, "home")
	want(t, e.do(http.MethodGet, api+"/modules/home", &a.member, a.ws, nil), http.StatusOK)

	// Another workspace's member can't read this workspace's list.
	b := e.tenant("handlers-b")
	want(t, e.do(http.MethodGet, api+"/modules", &b.member, a.ws, nil), http.StatusNotFound)
}

// P-04: with Content Lab's service set (its fake on), contentlab is yes.
func TestModulesAvailableWithService(t *testing.T) {
	e := newEnv(t, "cintel", "llm", "miosa", "oe")
	a := e.tenant("avail")
	r := e.do(http.MethodGet, api+"/modules", &a.member, a.ws, nil)
	want(t, r, http.StatusOK)
	var list listBody
	r.json(t, &list)
	for _, id := range []string{"contentlab", "studio", "chat", "agents"} {
		m, _ := list.find(id)
		if m.Available != "yes" {
			t.Errorf("%s is %q with its services faked, want yes", id, m.Available)
		}
	}
}

// P-16: GET /apps/state carries the landing.
func TestAppsStateLanding(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("landing")
	t.Setenv("FOS_LANDING", "home")
	r := e.do(http.MethodGet, api+"/apps/state", &a.member, a.ws, nil)
	want(t, r, http.StatusOK)
	var st modules.State
	r.json(t, &st)
	if st.Landing != "home" || st.Pins == nil || len(st.Pins) != 0 {
		t.Fatalf("state %s", r.body)
	}
	t.Setenv("FOS_LANDING", "banana")
	r = e.do(http.MethodGet, api+"/apps/state", &a.member, a.ws, nil)
	r.json(t, &st)
	if st.Landing != "work" {
		t.Fatalf("banana landed on %q", st.Landing)
	}
}
