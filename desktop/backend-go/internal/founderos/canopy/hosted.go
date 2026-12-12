//go:build fos_hosted

// Package canopy is empty in the hosted build (-tags fos_hosted, W13-34):
// Canopy's terminals and runtimes run as the host user, so a hosted install
// has no Canopy route, proxy or sidecar code path. A per-workspace Canopy on
// a MIOSA computer comes with hosting (W15, D14).
package canopy
