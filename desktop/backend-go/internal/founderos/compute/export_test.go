package compute

import (
	"time"

	"github.com/google/uuid"

	"github.com/rhl/businessos-backend/internal/founderos/miosa"
)

// RenewAtForTest exposes renewAt to the external tests.
func RenewAtForTest(exp, now time.Time) time.Time { return renewAt(exp, now) }

// CapOutputForTest exposes the 1 MB output cap.
func CapOutputForTest(stdout, stderr string, limit int) ExecResult {
	return capOutput(miosa.ExecResult{Stdout: stdout, Stderr: stderr}, limit)
}

// OnlyWorkspaces limits the jobs to these workspaces (a shared test database
// holds other tests' rows, which this service's fake doesn't know).
func OnlyWorkspaces(s *Service, ids ...uuid.UUID) {
	s.mu.Lock()
	s.jobWS = ids
	s.mu.Unlock()
}
