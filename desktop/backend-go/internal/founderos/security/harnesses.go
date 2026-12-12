package security

// HarnessesAllowed (S §3 H7, §11, item S-H-09): the one answer to "may local
// agent harnesses run here at all". Claude Code, Codex and the rest run in
// terminals on the owner's Mac (D45), so they are on only in local operator
// mode (2.1 CR4): never in the hosted build (-tags fos_hosted), never in
// production, never on a server bound beyond loopback, and never where
// operator mode can't exist (no FOS_OPERATOR_SECRET). FOS_HARNESSES can turn
// them off; it can never turn them on anywhere else. Setting it to on where
// that's refused logs one refusal line and they stay off.
//
// This is the server-wide answer. Each request still needs operator mode
// itself (Operator.Allows), and T's terminals package asks HarnessesOn
// before it reports the harness bridge available or sends it anything.

import (
	"log/slog"
	"os"
	"strings"
	"sync"
)

// Reasons HarnessesAllowed answers with when harnesses are off.
const (
	HarnessesReasonHosted     = "hosted_build"
	HarnessesReasonProduction = "production"
	HarnessesReasonBind       = "non_loopback_bind"
	HarnessesReasonNoOperator = "no_operator_mode"
	HarnessesReasonSetting    = "turned_off"
)

// HarnessConfig is what the answer depends on.
type HarnessConfig struct {
	// Setting is FOS_HARNESSES as given ("" means the default, on in local
	// operator mode).
	Setting string
	// Hosted is the hosted build (hosting.HostedBuild, mirrored as hostedBuild).
	Hosted bool
	// Production is ENVIRONMENT=production.
	Production bool
	// LoopbackBind is SERVER_HOST being a loopback address.
	LoopbackBind bool
	// Operator is whether local operator mode can exist on this server at
	// all (Operator.Available: a secret, loopback, not production).
	Operator bool
	// Log gets the refusal line; nil uses slog.Default.
	Log *slog.Logger
}

// HarnessConfigFrom builds the config from the installed operator mode, the
// build and FOS_HARNESSES.
func HarnessConfigFrom(op Operator, getenv func(string) string) HarnessConfig {
	return HarnessConfig{
		Setting:      getenv("FOS_HARNESSES"),
		Hosted:       hostedBuild,
		Production:   op.Production,
		LoopbackBind: op.LoopbackBind,
		Operator:     op.Available(),
	}
}

// settingOff reports whether FOS_HARNESSES asks for off.
func settingOff(v string) bool {
	switch strings.ToLower(strings.TrimSpace(v)) {
	case "off", "0", "false", "no":
		return true
	}
	return false
}

// settingOn reports whether FOS_HARNESSES explicitly asks for on.
func settingOn(v string) bool {
	switch strings.ToLower(strings.TrimSpace(v)) {
	case "on", "1", "true", "yes":
		return true
	}
	return false
}

// HarnessesAllowed answers whether harnesses may run on this server, and if
// not, why. When FOS_HARNESSES=on is refused, it logs the refusal.
func HarnessesAllowed(cfg HarnessConfig) (bool, string) {
	reason := ""
	switch {
	case cfg.Hosted:
		reason = HarnessesReasonHosted
	case cfg.Production:
		reason = HarnessesReasonProduction
	case !cfg.LoopbackBind:
		reason = HarnessesReasonBind
	case !cfg.Operator:
		reason = HarnessesReasonNoOperator
	case settingOff(cfg.Setting):
		return false, HarnessesReasonSetting
	default:
		return true, ""
	}
	if settingOn(cfg.Setting) {
		log := cfg.Log
		if log == nil {
			log = slog.Default()
		}
		log.Warn("founderos: FOS_HARNESSES=on refused; local agent harnesses stay off",
			"reason", reason, "rule", "harnesses run only in local operator mode (S H7)")
	}
	return false, reason
}

var refusedOnce sync.Map // reason -> struct{}: one refusal line per reason per process

// HarnessesOn is HarnessesAllowed for this process: the installed operator
// mode, this build and FOS_HARNESSES. A refused FOS_HARNESSES=on is logged
// once per reason, not on every call.
func HarnessesOn() (bool, string) {
	cfg := HarnessConfigFrom(CurrentOperator(), os.Getenv)
	if settingOn(cfg.Setting) {
		probe := cfg
		probe.Log = slog.New(slog.DiscardHandler)
		if ok, reason := HarnessesAllowed(probe); !ok {
			if _, seen := refusedOnce.LoadOrStore(reason, struct{}{}); seen {
				return false, reason
			}
		}
	}
	return HarnessesAllowed(cfg)
}

// HostedBuild reports the build flag security was compiled with.
func HostedBuild() bool { return hostedBuild }
