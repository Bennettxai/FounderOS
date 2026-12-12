//go:build !darwin && !linux

package importglados

// readDriveID: Drive for desktop's xattrs exist on macOS (and Linux mounts).
func readDriveID(string) string { return "" }
