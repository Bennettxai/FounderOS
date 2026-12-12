package agents

import (
	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// An agent's runner settings (A §3.7, §3.11, A-26): Hire agent's Runner
// (FounderOS, This Mac with a preset, or Cloud) and the Fallback for cloud
// agents. A harness agent names its K10 preset; no other runner carries
// one. The fallback is native by default, none, or harness (This Mac; the
// MIOSA runner uses it only in operator mode, Q-A6).
func applyRunnerInput(a *Agent, in AgentInput, create bool) error {
	if create {
		if a.Runner == "" {
			a.Runner = RunnerNative
		}
		if a.FallbackRunner == "" {
			a.FallbackRunner = RunnerNative
		}
	}
	if in.Runner != nil {
		if !ValidRunner(*in.Runner) {
			return platform.BadRequest("invalid_runner", "runner must be native (FounderOS), harness (This Mac) or miosa (Cloud).")
		}
		a.Runner = *in.Runner
	}
	if in.HarnessPreset != nil || in.clear["harness_preset"] {
		if in.HarnessPreset == nil || *in.HarnessPreset == "" {
			a.HarnessPreset = nil
		} else {
			id, err := uuid.Parse(*in.HarnessPreset)
			if err != nil {
				return platform.BadRequest("invalid_harness_preset", "harness_preset is a preset id from Terminals.")
			}
			v := id.String()
			a.HarnessPreset = &v
		}
	}
	if in.FallbackRunner != nil {
		switch *in.FallbackRunner {
		case FallbackNone, RunnerNative, RunnerHarness:
			a.FallbackRunner = *in.FallbackRunner
		default:
			return platform.BadRequest("invalid_fallback_runner", "fallback_runner must be native, harness or none.")
		}
	}
	if a.Runner != RunnerHarness {
		a.HarnessPreset = nil
	} else if a.HarnessPreset == nil {
		return platform.BadRequest("harness_preset_required", "A This Mac agent needs a harness preset.")
	}
	return nil
}
