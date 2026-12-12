//go:build !fos_hosted

package security

// hostedBuild mirrors hosting.HostedBuild. security can't import hosting:
// hosting's tests import platform, which imports security, so that import
// is a cycle in `go test ./internal/founderos/hosting`.
// TestHostedBuildMirrorsHosting keeps the two equal.
const hostedBuild = false
