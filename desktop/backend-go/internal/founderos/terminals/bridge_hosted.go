//go:build fos_hosted

package terminals

import "github.com/rhl/businessos-backend/internal/founderos/platform"

// registerBridge mounts nothing in the hosted build (CR68): there is no
// route, no connection and no Electron, so Available answers operator_only.
func registerBridge(*platform.Deps, *Service) {}
