package fakes

// SetAccounts replaces the posting fake's accounts (W12: the demo
// workspace's fake shows the world's owned accounts, never the fixture's).
func (z *ZernioFake) SetAccounts(acc map[string]ZernioAccount) {
	z.mu.Lock()
	defer z.mu.Unlock()
	z.Accounts = acc
}
