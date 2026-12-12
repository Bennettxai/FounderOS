package security_test

import (
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/hosting"
	"github.com/rhl/businessos-backend/internal/founderos/security"
)

// security's copy of the build flag (build_local.go, build_hosted.go) is
// hosting's, in both builds.
func TestHostedBuildMirrorsHosting(t *testing.T) {
	if security.HostedBuild() != hosting.HostedBuild {
		t.Fatalf("security says hosted=%v, hosting says %v", security.HostedBuild(), hosting.HostedBuild)
	}
}
