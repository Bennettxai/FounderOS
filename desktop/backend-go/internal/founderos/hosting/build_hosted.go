//go:build fos_hosted

package hosting

// HostedBuild is true in the hosted build (-tags fos_hosted, the one-box API
// image: deploy/onebox/Dockerfile.api).
const HostedBuild = true
