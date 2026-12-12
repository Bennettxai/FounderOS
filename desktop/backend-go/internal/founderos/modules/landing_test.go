package modules_test

import (
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/modules"
)

// P-16: FOS_LANDING resolves to work or home; anything else is work, with
// one warning.
func TestLanding(t *testing.T) {
	var warned []string
	warn := func(v string) { warned = append(warned, v) }
	for in, want := range map[string]string{"": "work", "work": "work", "home": "home", " HOME ": "home", "Work": "work"} {
		if got := modules.Landing(env("FOS_LANDING", in), warn); got != want {
			t.Errorf("FOS_LANDING=%q gave %q, want %q", in, got, want)
		}
	}
	if len(warned) != 0 {
		t.Fatalf("warned on a known value: %v", warned)
	}
	if got := modules.Landing(env("FOS_LANDING", "banana"), warn); got != "work" {
		t.Fatalf("banana gave %q, want work", got)
	}
	if len(warned) != 1 || warned[0] != "banana" {
		t.Fatalf("warnings %v, want one for banana", warned)
	}
}
