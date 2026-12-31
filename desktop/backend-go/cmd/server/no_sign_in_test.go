package main

import (
	"strings"
	"testing"
)

func TestNoSignInWarning(t *testing.T) {
	for _, c := range []struct {
		name    string
		value   string
		wantLog bool
	}{
		{"unset (empty)", "", true},
		{"0", "0", true},
		{"true", "true", true},
		{"1", "1", false},
		{"1 with spaces", " 1 ", false},
	} {
		t.Run(c.name, func(t *testing.T) {
			t.Setenv("FOS_SIGN_IN", c.value)
			warning := noSignInWarning()
			if c.wantLog && !strings.Contains(warning, "POST /api/v1/auth/local") {
				t.Fatalf("FOS_SIGN_IN=%q: warning = %q, want the local no sign-in warning", c.value, warning)
			}
			if c.wantLog && !strings.Contains(warning, "FOS_SIGN_IN=1") {
				t.Fatalf("FOS_SIGN_IN=%q: warning = %q, want it to name FOS_SIGN_IN=1", c.value, warning)
			}
			if !c.wantLog && warning != "" {
				t.Fatalf("FOS_SIGN_IN=%q: warning = %q, want none", c.value, warning)
			}
		})
	}
}
