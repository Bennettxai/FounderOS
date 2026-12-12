//go:build darwin || linux

package importglados

import (
	"strings"

	"golang.org/x/sys/unix"
)

// readDriveID reads Drive for desktop's file id from the xattr (read only).
func readDriveID(p string) string {
	buf := make([]byte, 256)
	n, err := unix.Getxattr(p, DriveIDAttr, buf)
	if err != nil || n <= 0 {
		return ""
	}
	return strings.TrimSpace(strings.TrimRight(string(buf[:n]), "\x00"))
}
