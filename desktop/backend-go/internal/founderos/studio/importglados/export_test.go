package importglados

// RawExec runs a statement on the snapshot's connection, past the guard, so
// the tests can show the connection itself refuses writes.
func (s *Source) RawExec(q string) error {
	_, err := s.lite.Exec(q)
	return err
}

// QueryOnly reads the connection's query_only pragma.
func (s *Source) QueryOnly() (int, error) {
	var n int
	err := s.lite.QueryRow(`PRAGMA query_only`).Scan(&n)
	return n, err
}
