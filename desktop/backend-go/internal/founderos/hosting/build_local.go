//go:build !fos_hosted

package hosting

// HostedBuild is false in the local build (make fos-dev, make fos-app, the
// packaged app's own server).
const HostedBuild = false
