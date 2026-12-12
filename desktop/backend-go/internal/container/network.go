package container

// FounderOS 2.1 W01-SEC-07g (research 04 §2.2): a workspace container gets no
// network by default and never a route to the host. Upstream ran terminal
// containers on the bridge with host.docker.internal mapped to the host gateway, so a shell
// in one reached every service on the host (Postgres, Redis, the API). The
// operator may opt a terminal container into the bridge for npm, git and
// curl with FOS_CONTAINER_NETWORK=bridge; host networking, another
// container's namespace and the host gateway are never allowed.

import (
	"fmt"
	"strings"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/mount"
	"github.com/docker/docker/api/types/strslice"
)

// Network modes a workspace container may use.
const (
	NetworkNone   = "none"
	NetworkBridge = "bridge"
)

// NetworkFromEnv reads FOS_CONTAINER_NETWORK: empty or "none" is no network,
// "bridge" is outbound through Docker's bridge. Anything else (host,
// container:<id>, a named network) is refused.
func NetworkFromEnv(getenv func(string) string) (string, error) {
	switch v := strings.ToLower(strings.TrimSpace(getenv("FOS_CONTAINER_NETWORK"))); v {
	case "", NetworkNone:
		return NetworkNone, nil
	case NetworkBridge:
		return NetworkBridge, nil
	default:
		return "", fmt.Errorf("FOS_CONTAINER_NETWORK=%q: a workspace container may use %q (the default) or %q, never the host's network or another container's", v, NetworkNone, NetworkBridge)
	}
}

// networkMode is the manager's mode, none when unset.
func (m *ContainerManager) networkMode() string {
	if m.network == NetworkBridge {
		return NetworkBridge
	}
	return NetworkNone
}

// terminalHostConfig is a terminal container's host config: every security
// option upstream set, on network mode network (none or bridge), with no
// extra hosts, so host.docker.internal never resolves to the host.
func terminalHostConfig(volumeName, initScript, network string) *container.HostConfig {
	if network != NetworkBridge {
		network = NetworkNone
	}
	hc := &container.HostConfig{
		// Resource limits
		Resources: container.Resources{
			Memory:    defaultMemoryLimit,
			NanoCPUs:  0, // Set via CPUQuota/CPUPeriod instead
			CPUQuota:  defaultCPUQuota,
			CPUPeriod: defaultCPUPeriod,
			PidsLimit: newInt64(defaultPidsLimit),
		},

		// Security: Drop ALL capabilities, add only essential ones
		CapDrop: strslice.StrSlice{"ALL"},
		CapAdd: strslice.StrSlice{
			"CHOWN",  // Allow changing file ownership in /workspace
			"FOWNER", // Allow operations on files regardless of owner (needed for workspace)
		},

		// Seccomp profile blocks: mount, pivot_root, setns, ptrace, kernel modules, bpf
		SecurityOpt: []string{
			"no-new-privileges:true",
			"seccomp=" + SeccompProfile,
		},

		NetworkMode: container.NetworkMode(network),

		// Read-only root filesystem with tmpfs for required writable paths
		ReadonlyRootfs: true,
		Tmpfs: map[string]string{
			"/tmp":     "rw,noexec,nosuid,size=64m",
			"/var/tmp": "rw,noexec,nosuid,size=32m",
			"/run":     "rw,noexec,nosuid,size=16m",
		},

		// Mount user workspace volume and init script
		Mounts: []mount.Mount{
			{Type: mount.TypeVolume, Source: volumeName, Target: defaultWorkspaceMount},
			{Type: mount.TypeBind, Source: initScript, Target: "/etc/businessos/init.sh", ReadOnly: true},
		},

		AutoRemove: false,
		LogConfig: container.LogConfig{
			Type:   "json-file",
			Config: map[string]string{"max-size": "10m", "max-file": "3"},
		},
	}
	if network == NetworkBridge {
		// Public resolvers only on the bridge; with no network there is
		// nothing to resolve.
		hc.DNS = []string{"8.8.8.8", "8.8.4.4", "1.1.1.1"}
	}
	return hc
}

// filesystemHostConfig is the long-lived files container's host config: no
// network at all.
func filesystemHostConfig(volumeName string) *container.HostConfig {
	return &container.HostConfig{
		Resources: container.Resources{
			Memory:    128 * 1024 * 1024, // 128MB - minimal for filesystem ops
			CPUQuota:  10000,             // 10% CPU
			CPUPeriod: 100000,
			PidsLimit: newInt64(10), // Minimal processes
		},
		CapDrop:        strslice.StrSlice{"ALL"},
		CapAdd:         strslice.StrSlice{"CHOWN", "FOWNER"},
		SecurityOpt:    []string{"no-new-privileges:true", "seccomp=" + SeccompProfile},
		NetworkMode:    NetworkNone,
		ReadonlyRootfs: true,
		Tmpfs:          map[string]string{"/tmp": "rw,noexec,nosuid,size=16m"},
		Mounts: []mount.Mount{
			{Type: mount.TypeVolume, Source: volumeName, Target: defaultWorkspaceMount},
		},
		AutoRemove: false,
		RestartPolicy: container.RestartPolicy{
			Name: container.RestartPolicyUnlessStopped,
		},
	}
}
