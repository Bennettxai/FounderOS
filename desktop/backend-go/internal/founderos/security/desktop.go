package security

// Desktop sign-in codes (W01-SEC-05g, server half; research 06 F-10).
//
// The packaged app starts Google sign-in in the system browser with its own
// random `state` and a PKCE S256 challenge:
//
//	GET /api/v1/auth/google?redirect=founderos://auth/callback
//	    &desktop_state=<state>&code_challenge=<S256>&code_challenge_method=S256
//
// Upstream's callback then never puts a session in the URL. It issues a
// one-time code bound to that challenge (60 s, stored as sha256, migration
// 225) and sends the browser to founderos://auth/callback?code=&state=. The
// app checks the state is one it issued, and its main process posts
// {code, code_verifier} to POST /api/v1/fos/auth/desktop/exchange, which
// burns the code and sets the session cookie in the app's own cookie jar.

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"regexp"
	"sync/atomic"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5/pgxpool"
)

// DesktopCodeTTL is how long a desktop sign-in code lives.
const DesktopCodeTTL = 60 * time.Second

// DesktopCallback is the only deep link a desktop sign-in returns to.
const DesktopCallback = "founderos://auth/callback"

// ErrDesktopCodeRefused is every refused exchange: unknown, used, expired, or
// a verifier that doesn't match the challenge. One error, so the route can't
// be used to tell them apart.
var ErrDesktopCodeRefused = errors.New("desktop sign-in code refused")

var (
	// A PKCE S256 challenge: base64url of 32 bytes, no padding (RFC 7636).
	s256Pattern = regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`)
	// A PKCE verifier (RFC 7636 §4.1) and the app's state (its own base64url).
	verifierPattern = regexp.MustCompile(`^[A-Za-z0-9._~-]{43,128}$`)
	statePattern    = regexp.MustCompile(`^[A-Za-z0-9._~-]{16,256}$`)
	codePattern     = regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`)
)

// ValidDesktopStart reports whether a sign-in start carries what a desktop
// code needs: the app's state and an S256 challenge.
func ValidDesktopStart(state, challenge, method string) bool {
	return method == "S256" && s256Pattern.MatchString(challenge) && statePattern.MatchString(state)
}

// S256 is the PKCE challenge of a verifier.
func S256(verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func sum(s string) []byte {
	h := sha256.Sum256([]byte(s))
	return h[:]
}

// IssueDesktopCode makes a one-time code for userID bound to the app's
// challenge and state, on the installed FounderOS pool. Only its sha256 is
// stored.
func IssueDesktopCode(ctx context.Context, userID, challenge, state string) (string, error) {
	g := CurrentGate()
	if g == nil || g.DB == nil {
		return "", errors.New("desktop sign-in: FounderOS isn't booted")
	}
	return issueDesktopCode(ctx, g.DB, userID, challenge, state, DesktopCodeTTL)
}

func issueDesktopCode(ctx context.Context, db *pgxpool.Pool, userID, challenge, state string, ttl time.Duration) (string, error) {
	if userID == "" || !ValidDesktopStart(state, challenge, "S256") {
		return "", errors.New("desktop sign-in: no valid state and S256 challenge")
	}
	var raw [32]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", err
	}
	code := base64.RawURLEncoding.EncodeToString(raw[:])
	if _, err := db.Exec(ctx, `SELECT fos_auth_desktop_issue($1, $2, $3, $4, $5)`,
		userID, sum(code), challenge, sum(state), int(ttl/time.Second)); err != nil {
		return "", fmt.Errorf("desktop sign-in: issue code: %w", err)
	}
	return code, nil
}

// WellFormedExchange reports whether a code and verifier have the shapes a
// desktop exchange needs (before anything is looked up).
func WellFormedExchange(code, verifier string) bool {
	return codePattern.MatchString(code) && verifierPattern.MatchString(verifier)
}

// ExchangeDesktopCode burns code and returns its user when verifier matches
// the challenge it was issued for; ErrDesktopCodeRefused otherwise.
func ExchangeDesktopCode(ctx context.Context, db *pgxpool.Pool, code, verifier string) (string, error) {
	if db == nil || !codePattern.MatchString(code) || !verifierPattern.MatchString(verifier) {
		return "", ErrDesktopCodeRefused
	}
	var uid *string
	if err := db.QueryRow(ctx, `SELECT fos_auth_desktop_exchange($1, $2)`, sum(code), S256(verifier)).Scan(&uid); err != nil {
		return "", fmt.Errorf("desktop sign-in: exchange: %w", err)
	}
	if uid == nil || *uid == "" {
		return "", ErrDesktopCodeRefused
	}
	return *uid, nil
}

// SessionIssuer creates an upstream session for userID and sets its cookie on
// the response. Upstream's auth handlers install it (they own the session
// table and the cookie's flags), so the exchange makes the same session a
// sign-in does.
type SessionIssuer func(c *gin.Context, userID string) error

var sessionIssuer atomic.Pointer[SessionIssuer]

// InstallSessionIssuer sets the issuer the desktop exchange uses.
func InstallSessionIssuer(f SessionIssuer) { sessionIssuer.Store(&f) }

// CurrentSessionIssuer is the installed issuer, or nil.
func CurrentSessionIssuer() SessionIssuer {
	if f := sessionIssuer.Load(); f != nil {
		return *f
	}
	return nil
}
