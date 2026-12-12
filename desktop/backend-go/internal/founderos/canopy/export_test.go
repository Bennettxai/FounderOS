//go:build !fos_hosted

package canopy

import "github.com/google/uuid"

// ForgetProbes drops the cached health probes (tests).
func ForgetProbes(s *Service) {
	s.mu.Lock()
	s.health = map[string]probe{}
	s.mu.Unlock()
}

// ForgetPushes drops the record of pushed keys (tests).
func ForgetPushes(s *Service) {
	s.mu.Lock()
	s.pushed = map[uuid.UUID]string{}
	s.mu.Unlock()
}
