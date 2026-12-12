package handlers

// FounderOS W01-SEC-05g, 06b, 06e: the hooks FounderOS's auth routes call
// back into upstream's auth with (the session they issue, the password a
// re-auth checks), in one exported place so the security suite can mount
// upstream's real sign-in handlers without the whole route table.

import (
	"sync/atomic"

	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/oauth2"
)

// signUpHashes counts the bcrypt hashes SignUp has made (W01-SEC-06f): every
// sign-up, refused or not, makes exactly one, which the security suite
// checks instead of timing a loaded machine.
var signUpHashes atomic.Int64

// SignUpHashCount is how many passwords SignUp has hashed in this process.
func SignUpHashCount() int64 { return signUpHashes.Load() }

// InstallFounderOSAuthHooks installs the session issuer (the desktop
// exchange and the MFA step make the same session a sign-in does) and the
// re-auth password checker. registerAuthRoutes calls it.
func InstallFounderOSAuthHooks(g *GoogleAuthHandler, pool *pgxpool.Pool) {
	installDesktopSessionIssuer(g)
	installPasswordChecker(pool)
}

// UseFakeGoogle points g's sign-in at a fake Google at base (its /auth,
// /token and /userinfo). For FounderOS's security tests only; it returns the
// function that puts the real endpoints back.
func (g *GoogleAuthHandler) UseFakeGoogle(base string) (restore func()) {
	prevEndpoint, prevInfo := g.oauthConfig.Endpoint, googleUserInfoURL
	g.oauthConfig.Endpoint = oauth2.Endpoint{AuthURL: base + "/auth", TokenURL: base + "/token"}
	googleUserInfoURL = base + "/userinfo"
	return func() {
		g.oauthConfig.Endpoint = prevEndpoint
		googleUserInfoURL = prevInfo
	}
}
