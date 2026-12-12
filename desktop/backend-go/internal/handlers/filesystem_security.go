//go:build !fos_hosted

package handlers

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// validatePathSafety checks for path traversal attacks and other malicious patterns.
// Returns the absolute, cleaned path and an error if the path is unsafe.
func validatePathSafety(inputPath string, baseDir string) (string, error) {
	// Reject paths containing dangerous patterns
	if strings.Contains(inputPath, "..") {
		return "", fmt.Errorf("path contains directory traversal sequence")
	}
	if strings.Contains(inputPath, "://") {
		return "", fmt.Errorf("path contains URL scheme")
	}

	// Get absolute path
	absPath, err := filepath.Abs(inputPath)
	if err != nil {
		return "", fmt.Errorf("failed to resolve absolute path: %w", err)
	}

	// Clean the path to remove any remaining dangerous elements
	cleanPath := filepath.Clean(absPath)

	// Validate that the resolved path stays within the allowed base directory
	if baseDir != "" {
		absBase, err := filepath.Abs(baseDir)
		if err != nil {
			return "", fmt.Errorf("failed to resolve base directory: %w", err)
		}

		// Ensure the clean path is within the base directory (strict prefix with separator)
		if !underDir(cleanPath, absBase) {
			return "", fmt.Errorf("path escapes base directory")
		}

		// FounderOS W01-SEC-07f: a symlink inside the base can point
		// anywhere, so compare the real paths too. The target may not exist
		// yet (upload, mkdir), so resolve its deepest existing ancestor.
		realBase, err := filepath.EvalSymlinks(absBase)
		if err != nil {
			return "", fmt.Errorf("failed to resolve base directory: %w", err)
		}
		realPath, err := evalExisting(cleanPath)
		if err != nil {
			return "", fmt.Errorf("failed to resolve path: %w", err)
		}
		if !underDir(realPath, realBase) {
			return "", fmt.Errorf("path escapes base directory")
		}
	}

	return cleanPath, nil
}

// underDir reports whether p is dir or inside it, comparing with a trailing
// separator so /home/user-other isn't inside /home/user (W01-SEC-07f, F-30).
func underDir(p, dir string) bool {
	if p == dir {
		return true
	}
	if !strings.HasSuffix(dir, string(filepath.Separator)) {
		dir += string(filepath.Separator)
	}
	return strings.HasPrefix(p, dir)
}

// evalExisting resolves every symlink in p. Components that don't exist yet
// are joined back onto the resolved deepest existing ancestor.
func evalExisting(p string) (string, error) {
	var rest []string
	cur := p
	for {
		real, err := filepath.EvalSymlinks(cur)
		if err == nil {
			for i := len(rest) - 1; i >= 0; i-- {
				real = filepath.Join(real, rest[i])
			}
			return real, nil
		}
		if !os.IsNotExist(err) {
			return "", err
		}
		parent := filepath.Dir(cur)
		if parent == cur {
			return "", err
		}
		rest = append(rest, filepath.Base(cur))
		cur = parent
	}
}

// validateContainerPath validates paths for container operations.
// Ensures paths stay within containerWorkspaceRoot.
func validateContainerPath(inputPath string) (string, error) {
	// Normalize path - default to workspace root
	dirPath := inputPath
	if dirPath == "" || dirPath == "~" || dirPath == "/" {
		dirPath = containerWorkspaceRoot
	}

	// Expand ~ to workspace root
	if strings.HasPrefix(dirPath, "~/") {
		dirPath = filepath.Join(containerWorkspaceRoot, dirPath[2:])
	}

	// Ensure path is under workspace. FounderOS W01-SEC-07f (F-30): with a
	// trailing separator, so /workspace-other isn't taken for /workspace.
	if !underDir(dirPath, containerWorkspaceRoot) {
		dirPath = filepath.Join(containerWorkspaceRoot, dirPath)
	}

	// Reject paths containing dangerous patterns
	if strings.Contains(dirPath, "..") {
		return "", fmt.Errorf("path contains directory traversal sequence")
	}
	if strings.Contains(dirPath, "://") {
		return "", fmt.Errorf("path contains URL scheme")
	}

	// Clean and validate
	cleanPath := filepath.Clean(dirPath)

	// Final check: ensure we're still within workspace
	if !underDir(cleanPath, containerWorkspaceRoot) {
		return "", fmt.Errorf("path escapes workspace boundary")
	}

	return cleanPath, nil
}
