package skills

// SetSyncIndex makes indexing run inline after commit (tests).
func SetSyncIndex(s *Service, v bool) { s.syncIndex = v }
