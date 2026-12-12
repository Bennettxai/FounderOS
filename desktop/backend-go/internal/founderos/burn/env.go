package burn

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/rhl/businessos-backend/internal/founderos/security"
)

// Env names (W04 §3.8). TestUsageEnvDocumented checks every FOS_USAGE_*
// read here appears in .env.example and docs/founderos/SETUP.md.
const (
	EnvSources   = "FOS_USAGE_SOURCES"
	EnvMachine   = "FOS_USAGE_MACHINE"
	EnvWorkspace = "FOS_USAGE_WORKSPACE"
)

// DefaultSources is FOS_USAGE_SOURCES's default.
const DefaultSources = "claude=~/.claude/projects,codex=~/.codex/sessions"

// Env is burn's environment, read once at Attach.
type Env struct {
	// Off: FOS_USAGE_SOURCES=off.
	Off bool
	// Sources are the folders the local reader reads (tilde expanded).
	Sources []SourceDir
	// Machine is the name this host's readings carry.
	Machine string
	// Workspace is FOS_USAGE_WORKSPACE ("" for the operator's oldest).
	Workspace string
	// OperatorMode: a loopback SERVER_HOST and not ENVIRONMENT=production.
	OperatorMode bool
	// Problems are FOS_USAGE_SOURCES entries that weren't understood.
	Problems []string
}

// ParseSources reads FOS_USAGE_SOURCES: "off", or "claude=<dir>,codex=<dir>".
// A plan left out isn't read. "~" is the home folder.
func ParseSources(v, home string) (off bool, out []SourceDir, problems []string) {
	v = strings.TrimSpace(v)
	if v == "" {
		v = DefaultSources
	}
	if strings.EqualFold(v, "off") {
		return true, nil, nil
	}
	seen := map[string]bool{}
	for _, part := range strings.Split(v, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		k, dir, ok := strings.Cut(part, "=")
		k = strings.ToLower(strings.TrimSpace(k))
		dir = strings.TrimSpace(dir)
		if !ok || (k != PlanClaude && k != PlanCodex) || dir == "" {
			problems = append(problems, fmt.Sprintf("%s: each entry is claude=<folder> or codex=<folder>", EnvSources))
			continue
		}
		if seen[k] {
			problems = append(problems, fmt.Sprintf("%s names %s twice", EnvSources, k))
			continue
		}
		seen[k] = true
		if dir == "~" {
			dir = home
		} else if strings.HasPrefix(dir, "~/") {
			dir = filepath.Join(home, dir[2:])
		}
		out = append(out, SourceDir{Plan: k, Dir: filepath.Clean(dir)})
	}
	return false, out, problems
}

// MachineName is FOS_USAGE_MACHINE, else the host name without ".local".
func MachineName(getenv func(string) string) string {
	if v := strings.TrimSpace(getenv(EnvMachine)); v != "" {
		return clip(v, 120)
	}
	h, err := os.Hostname()
	if err != nil || h == "" {
		return "this-machine"
	}
	return clip(strings.TrimSuffix(h, ".local"), 120)
}

func clip(s string, n int) string {
	r := []rune(s)
	if len(r) > n {
		return string(r[:n])
	}
	return s
}

// LoadEnv reads burn's environment.
func LoadEnv(getenv func(string) string) Env {
	home, _ := os.UserHomeDir()
	off, srcs, problems := ParseSources(getenv(EnvSources), home)
	return Env{
		Off:          off,
		Sources:      srcs,
		Machine:      MachineName(getenv),
		Workspace:    strings.TrimSpace(getenv(EnvWorkspace)),
		OperatorMode: security.IsLoopbackHost(getenv("SERVER_HOST")) && !strings.EqualFold(strings.TrimSpace(getenv("ENVIRONMENT")), "production"),
		Problems:     problems,
	}
}
