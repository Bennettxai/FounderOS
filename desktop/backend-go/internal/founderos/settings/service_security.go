package settings

import (
	"context"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"golang.org/x/crypto/bcrypt"
)

// PasswordCost is bcrypt's cost for new hashes (M12 Q7, SECURITY.md).
const PasswordCost = 12

// ListSessions is GET /settings/security/sessions: the caller's own sessions,
// never a token. tokens are the request's session cookies, to mark "This device".
func (s *Service) ListSessions(ctx context.Context, tokens []string) ([]Session, error) {
	var out []Session
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		current, err := mySessionForTokens(ctx, tx, tokens)
		if err != nil {
			return err
		}
		rows, err := mySessions(ctx, tx)
		if err != nil {
			return err
		}
		for _, r := range rows {
			ua := ""
			if r.UserAgent != nil {
				ua = *r.UserAgent
			}
			device, browser := parseUserAgent(ua)
			v := Session{ID: r.ID, Current: r.ID == current, Device: device, Browser: browser, IP: r.IP}
			if r.CreatedAt != nil {
				v.CreatedAt = *r.CreatedAt
			}
			v.LastActiveAt = v.CreatedAt
			if r.LastActive != nil {
				v.LastActiveAt = *r.LastActive
			}
			if r.ExpiresAt != nil {
				v.ExpiresAt = *r.ExpiresAt
			}
			out = append(out, v)
		}
		return nil
	})
	return out, err
}

// RevokeSession is DELETE /settings/security/sessions/:id: one of the
// caller's own sessions, never the current one.
func (s *Service) RevokeSession(ctx context.Context, id string, tokens []string) error {
	sc := scope(ctx)
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		current, err := mySessionForTokens(ctx, tx, tokens)
		if err != nil {
			return err
		}
		if id == current {
			return platform.Conflict("current_session", "This is the session you're using. Sign out instead.")
		}
		n, err := revokeMySessions(ctx, tx, &id, nil)
		if err != nil {
			return err
		}
		if n == 0 {
			return platform.NotFound()
		}
		return s.activity(ctx, tx, "session_revoked", "user", sc.UserID, "A signed-in session was revoked", nil)
	})
	if err != nil {
		return err
	}
	s.dropCachedSessions(ctx, sc.UserID)
	return nil
}

// RevokeOtherSessions is POST /settings/security/sessions/revoke-others.
func (s *Service) RevokeOtherSessions(ctx context.Context, tokens []string) (int, error) {
	sc := scope(ctx)
	var n int
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		current, err := mySessionForTokens(ctx, tx, tokens)
		if err != nil {
			return err
		}
		if current == "" {
			return platform.Unauthorized("unauthenticated", "Sign in to continue.")
		}
		n, err = revokeMySessions(ctx, tx, nil, &current)
		if err != nil || n == 0 {
			return err
		}
		return s.activity(ctx, tx, "session_revoked", "user", sc.UserID, "Other signed-in sessions were revoked", map[string]int{"revoked": n})
	})
	if err != nil {
		return 0, err
	}
	s.dropCachedSessions(ctx, sc.UserID)
	return n, nil
}

// SignOutEverywhere is POST /settings/security/sign-out-everywhere: the
// effect of upstream POST /api/auth/logout-all (every session of the user is
// deleted and the session cache dropped); the handler clears the cookie.
func (s *Service) SignOutEverywhere(ctx context.Context) error {
	sc := scope(ctx)
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if err := s.activity(ctx, tx, "signed_out_everywhere", "user", sc.UserID, "Signed out everywhere", nil); err != nil {
			return err
		}
		_, err := revokeMySessions(ctx, tx, nil, nil)
		return err
	})
	if err != nil {
		return err
	}
	s.dropCachedSessions(ctx, sc.UserID)
	return nil
}

// ChangePassword is POST /settings/security/password: 12 to 128 characters,
// bcrypt cost 12, then every other session is revoked. Five tries per 15
// minutes per user.
func (s *Service) ChangePassword(ctx context.Context, current, next string, tokens []string) error {
	sc := scope(ctx)
	if !s.pwLimit.allow(sc.UserID, s.now()) {
		return platform.RateLimited("Too many password attempts. Try again in 15 minutes.")
	}
	if n := utf8.RuneCountInString(next); n < 12 || n > 128 {
		return platform.BadRequest("invalid_password", "The new password must be 12 to 128 characters.")
	}
	if len(next) > 72 {
		// bcrypt reads only 72 bytes; refuse rather than silently truncate.
		return platform.BadRequest("invalid_password", "The new password can be at most 72 bytes (about 72 plain characters).")
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(next), PasswordCost)
	if err != nil {
		return platform.Internal(err)
	}
	err = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		has, cur, err := myPassword(ctx, tx)
		if err != nil {
			return err
		}
		if !has || cur == nil || *cur == "" {
			return platform.Conflict("google_only", "This account signs in with Google. Use Forgot password to set one.")
		}
		if bcrypt.CompareHashAndPassword([]byte(*cur), []byte(current)) != nil {
			return platform.Unauthorized("wrong_password", "The current password is wrong.")
		}
		if _, err := setMyPassword(ctx, tx, string(hash)); err != nil {
			return err
		}
		keep, err := mySessionForTokens(ctx, tx, tokens)
		if err != nil {
			return err
		}
		var keepPtr *string
		if keep != "" {
			keepPtr = &keep
		}
		if _, err := revokeMySessions(ctx, tx, nil, keepPtr); err != nil {
			return err
		}
		return s.activity(ctx, tx, "password_changed", "user", sc.UserID, "Password changed; other sessions signed out", nil)
	})
	if err != nil {
		return err
	}
	s.dropCachedSessions(ctx, sc.UserID)
	return nil
}

func (s *Service) dropCachedSessions(ctx context.Context, userID string) {
	s.mu.RLock()
	c := s.sessCache
	s.mu.RUnlock()
	if c == nil {
		return
	}
	if err := c.InvalidateUserSessions(context.WithoutCancel(ctx), userID); err != nil {
		s.d.Log.Warn("settings: session cache not cleared", "err", err)
	}
}

// parseUserAgent names the device and browser in plain words.
func parseUserAgent(ua string) (device, browser string) {
	l := strings.ToLower(ua)
	switch {
	case ua == "":
		device = "Unknown device"
	case strings.Contains(l, "iphone"):
		device = "iPhone"
	case strings.Contains(l, "ipad"):
		device = "iPad"
	case strings.Contains(l, "android"):
		device = "Android"
	case strings.Contains(l, "mac os x") || strings.Contains(l, "macintosh"):
		device = "Mac"
	case strings.Contains(l, "windows"):
		device = "Windows"
	case strings.Contains(l, "linux"):
		device = "Linux"
	default:
		device = "Unknown device"
	}
	switch {
	case ua == "":
		browser = "Unknown browser"
	case strings.Contains(l, "founderos") || strings.Contains(l, "electron"):
		browser = "FounderOS app"
	case strings.Contains(l, "edg/"):
		browser = "Edge"
	case strings.Contains(l, "firefox/"):
		browser = "Firefox"
	case strings.Contains(l, "chrome/") || strings.Contains(l, "crios/"):
		browser = "Chrome"
	case strings.Contains(l, "safari/"):
		browser = "Safari"
	case strings.Contains(l, "curl/"):
		browser = "curl"
	default:
		browser = "Unknown browser"
	}
	return device, browser
}

// attemptLimiter allows n attempts per window per key.
type attemptLimiter struct {
	mu     sync.Mutex
	n      int
	window time.Duration
	hits   map[string][]time.Time
}

func newAttemptLimiter(n int, window time.Duration) *attemptLimiter {
	return &attemptLimiter{n: n, window: window, hits: map[string][]time.Time{}}
}

func (l *attemptLimiter) allow(key string, now time.Time) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	kept := l.hits[key][:0]
	for _, t := range l.hits[key] {
		if now.Sub(t) < l.window {
			kept = append(kept, t)
		}
	}
	if len(kept) >= l.n {
		l.hits[key] = kept
		return false
	}
	l.hits[key] = append(kept, now)
	return true
}
