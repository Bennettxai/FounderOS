package usage

import "github.com/google/uuid"

// OnlyWorkspaces limits the jobs to these workspaces (the shared test
// database holds other tests' rows).
func OnlyWorkspaces(s *Service, ids ...uuid.UUID) {
	s.mu.Lock()
	s.jobWS = ids
	s.mu.Unlock()
}
