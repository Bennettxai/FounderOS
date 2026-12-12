package connections

import (
	"context"
	"net/http"
)

// Test-only access to internals for the external test package.

var (
	Derive         = derive
	CredFP         = credFP
	CronFor        = cronFor
	CheckSlugs     = func() []string { return sortedKeys(checks) }
	NoCheckDetails = noCheckDetail
)

// RunCheckFn runs slug's check function directly against base.
func RunCheckFn(ctx context.Context, slug string, creds map[string]string, token, base string, hc *http.Client) CheckResult {
	return checks[slug](ctx, checkInput{creds: creds, token: token, hc: hc, base: base})
}

// CheckNow runs the full check path (dedup, status row, transitions).
func (s *Service) CheckNow(ctx context.Context, slug, user string) (State, bool, error) {
	e, ok := Resolve(slug)
	if !ok {
		return "", false, nil
	}
	out, err := s.check(ctx, e, user)
	return out.After.State, out.Checked, err
}

// IsBusy reports whether err is the dedup refusal.
func IsBusy(err error) bool { return err == errBusy }
