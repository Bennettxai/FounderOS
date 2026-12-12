package security_test

// S-H-09 (S §3 H7, §11): HarnessesAllowed keeps local agent harnesses off
// in production, under fos_hosted, on a non-loopback bind and without
// operator mode. FOS_HARNESSES=on in any of those logs a refusal and stays
// off; it can only turn harnesses off where they'd be on.
//
//	go test ./internal/founderos/security -run TestHarnessesOffOutsideOperatorMode

import (
	"bytes"
	"log/slog"
	"strings"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/security"
)

func TestHarnessesOffOutsideOperatorMode(t *testing.T) {
	local := security.HarnessConfig{LoopbackBind: true, Operator: true}
	cases := []struct {
		name   string
		mutate func(c *security.HarnessConfig)
		on     bool
		reason string
	}{
		{"production", func(c *security.HarnessConfig) { c.Production = true; c.Operator = false }, false, security.HarnessesReasonProduction},
		{"fos_hosted", func(c *security.HarnessConfig) { c.Hosted = true }, false, security.HarnessesReasonHosted},
		{"non-loopback bind", func(c *security.HarnessConfig) { c.LoopbackBind = false; c.Operator = false }, false, security.HarnessesReasonBind},
		{"no operator mode", func(c *security.HarnessConfig) { c.Operator = false }, false, security.HarnessesReasonNoOperator},
		{"turned off on the owner's Mac", func(c *security.HarnessConfig) { c.Setting = "off" }, false, security.HarnessesReasonSetting},
		{"local operator mode", func(c *security.HarnessConfig) {}, true, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			for _, setting := range []string{"", "on", "ON ", "1"} {
				if tc.reason == security.HarnessesReasonSetting && setting != "" {
					continue // the off case has its own setting
				}
				var buf bytes.Buffer
				c := local
				c.Setting = setting
				tc.mutate(&c)
				c.Log = slog.New(slog.NewTextHandler(&buf, nil))
				on, reason := security.HarnessesAllowed(c)
				if on != tc.on || reason != tc.reason {
					t.Fatalf("FOS_HARNESSES=%q: got (%v, %q), want (%v, %q)", setting, on, reason, tc.on, tc.reason)
				}
				explicitOn := strings.TrimSpace(setting) != ""
				logged := strings.Contains(buf.String(), "FOS_HARNESSES=on refused")
				switch {
				case !tc.on && tc.reason != security.HarnessesReasonSetting && explicitOn && !logged:
					t.Errorf("FOS_HARNESSES=%q was refused (%s) without a log line", setting, reason)
				case (tc.on || !explicitOn) && buf.Len() > 0:
					t.Errorf("FOS_HARNESSES=%q logged %q", setting, buf.String())
				}
				if logged && !strings.Contains(buf.String(), "reason="+tc.reason) {
					t.Errorf("the refusal line doesn't name its reason: %q", buf.String())
				}
			}
		})
	}

	// The process answer follows the installed operator mode: none installed
	// (or one that can't exist) is off.
	t.Setenv("FOS_HARNESSES", "on")
	security.InstallOperator(security.Operator{})
	t.Cleanup(func() { security.InstallOperator(security.Operator{}) })
	if security.HostedBuild() {
		// -tags fos_hosted: off for the hosted build whatever is installed.
		for _, op := range []security.Operator{{}, {Secret: strings.Repeat("s", 32), LoopbackBind: true}} {
			security.InstallOperator(op)
			if on, reason := security.HarnessesOn(); on || reason != security.HarnessesReasonHosted {
				t.Fatalf("hosted build: HarnessesOn = (%v, %q)", on, reason)
			}
		}
		return
	}
	if on, reason := security.HarnessesOn(); on || reason != security.HarnessesReasonBind {
		t.Fatalf("no operator mode: HarnessesOn = (%v, %q)", on, reason)
	}
	security.InstallOperator(security.Operator{Secret: strings.Repeat("s", 32), LoopbackBind: true, Production: true})
	if on, reason := security.HarnessesOn(); on || reason != security.HarnessesReasonProduction {
		t.Fatalf("production: HarnessesOn = (%v, %q)", on, reason)
	}
	security.InstallOperator(security.Operator{Secret: strings.Repeat("s", 32), LoopbackBind: true})
	if on, _ := security.HarnessesOn(); !on {
		t.Fatal("local operator mode: HarnessesOn is off")
	}
	t.Setenv("FOS_HARNESSES", "off")
	if on, reason := security.HarnessesOn(); on || reason != security.HarnessesReasonSetting {
		t.Fatalf("FOS_HARNESSES=off: HarnessesOn = (%v, %q)", on, reason)
	}
}
