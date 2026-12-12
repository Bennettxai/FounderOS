package connections

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"net/url"
	"regexp"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/integrations"
)

// DesktopOrigin is the packaged app's origin (X05: app://localhost).
const DesktopOrigin = "app://localhost"

// DeepLinkScheme is the packaged app's deep link (§3.3).
const DeepLinkScheme = "founderos"

// OAuthStart is POST /connections/:slug/oauth/start: the provider's consent
// URL, with upstream's state carrying the user and the one redirect target
// §3.3 allows for this caller. Tokens are saved per user by upstream's
// callback.
func (s *Service) OAuthStart(ctx context.Context, slug, returnTo, origin string) (string, error) {
	e, ok := Resolve(slug)
	if !ok || e.Kind != KindOAuth {
		return "", platform.NotFound()
	}
	user := scope(ctx).UserID
	if user == "" {
		return "", platform.Unauthorized("no_session", "Sign in to connect "+e.Name+".")
	}
	if s.inDemo(ctx) {
		// The demo workspace connects without leaving FounderOS: no
		// provider sign-in page, no token (W12 §3.4).
		if err := s.demoConnect(ctx, e); err != nil {
			return "", err
		}
		return s.RedirectTarget(e.Slug, origin, returnTo)
	}
	p, ok := s.provider(e.Provider)
	if !ok || (e.OAuthApp != "" && s.getenv(e.OAuthApp) == "") {
		return "", platform.Conflict("no_oauth_app", "This install has no "+oauthAppName(e)+" OAuth app. Set "+e.OAuthApp+" in the install's .env.")
	}
	target, err := s.RedirectTarget(e.Slug, origin, returnTo)
	if err != nil {
		return "", err
	}
	authURL := p.GetAuthURL(integrations.GenerateUserStateWithRedirect(user, target))
	if authURL == "" {
		return "", platform.Conflict("no_oauth_flow", e.Name+" signs in with an API key, which Connections doesn't take yet.")
	}
	return authURL, nil
}

// SafeReturn keeps a return path only when it starts with "/" and not "//"
// (§3.3); anything else is dropped.
func SafeReturn(p string) string {
	if !strings.HasPrefix(p, "/") || strings.HasPrefix(p, "//") || strings.ContainsAny(p, "\\\r\n#") || len(p) > 512 {
		return ""
	}
	return p
}

// RedirectTarget is where upstream's callback sends the browser back to:
// the packaged app's founderos:// deep link (handed off by the oauth/done
// route, since upstream's callback allows only http origins and its own
// scheme), or the dev web app's /connections#<slug>.
func (s *Service) RedirectTarget(slug, origin, returnTo string) (string, error) {
	e, ok := Resolve(slug)
	if !ok {
		return "", platform.NotFound()
	}
	if strings.TrimRight(origin, "/") == DesktopOrigin {
		base := strings.TrimRight(s.getenv("BASE_URL"), "/")
		if base == "" {
			base = "http://localhost:8001"
		}
		return base + donePath + s.doneToken(e.Slug), nil
	}
	u := "http://localhost:" + strconv.Itoa(s.d.Config.WebPort) + "/connections"
	if r := SafeReturn(returnTo); r != "" {
		u += "?return=" + url.QueryEscape(r)
	}
	return u + "#" + e.Slug, nil
}

// donePath is the signed hand-off route's prefix.
const donePath = platform.PrefixSession + "/connections/oauth/done/"

var devTarget = regexp.MustCompile(`^http://(localhost|127\.0\.0\.1):([0-9]{2,5})/connections(\?return=[^#]*)?#([a-z][a-z0-9]{1,31})$`)
var deepTarget = regexp.MustCompile(`^founderos://connections/([a-z][a-z0-9]{1,31})$`)

// AllowedRedirect reports whether target is one §3.3 allows: the deep link
// to a known OAuth entry, or the dev web app on FOS_WEB_PORT with a safe
// return path. The callback refuses every other target.
func (s *Service) AllowedRedirect(target string) bool {
	if i := strings.Index(target, donePath); i > 0 {
		base := strings.TrimRight(s.getenv("BASE_URL"), "/")
		if base == "" {
			base = "http://localhost:8001"
		}
		if target[:i] != base {
			return false
		}
		_, ok := s.DoneTarget(target[i+len(donePath):])
		return ok
	}
	if m := deepTarget.FindStringSubmatch(target); m != nil {
		e, ok := Resolve(m[1])
		return ok && e.Slug == m[1] && e.Kind == KindOAuth
	}
	m := devTarget.FindStringSubmatch(target)
	if m == nil || m[2] != strconv.Itoa(s.d.Config.WebPort) {
		return false
	}
	if e, ok := Resolve(m[4]); !ok || e.Slug != m[4] || e.Kind != KindOAuth {
		return false
	}
	if m[3] != "" {
		r, err := url.QueryUnescape(strings.TrimPrefix(m[3], "?return="))
		if err != nil || SafeReturn(r) == "" {
			return false
		}
	}
	return true
}

// doneToken signs a slug for the oauth/done hand-off (a signed route: the
// system browser has no workspace header).
func (s *Service) doneToken(slug string) string {
	m := hmac.New(sha256.New, []byte(s.d.Config.SecretKey))
	m.Write([]byte("fos-connections-oauth-done|" + slug))
	return slug + "." + base64.RawURLEncoding.EncodeToString(m.Sum(nil)[:16])
}

// DoneTarget verifies a hand-off token and returns the deep link.
func (s *Service) DoneTarget(token string) (string, bool) {
	slug, _, ok := strings.Cut(token, ".")
	if !ok || s.d.Config.SecretKey == "" {
		return "", false
	}
	e, found := Resolve(slug)
	if !found || e.Slug != slug || e.Kind != KindOAuth {
		return "", false
	}
	if !hmac.Equal([]byte(s.doneToken(slug)), []byte(token)) {
		return "", false
	}
	return DeepLinkScheme + "://connections/" + slug, true
}

// OAuthDisconnect is DELETE /connections/:slug/oauth: the caller's own
// tokens only, after the 412 round trip.
func (s *Service) OAuthDisconnect(ctx context.Context, slug string, confirm bool) error {
	e, ok := Resolve(slug)
	if !ok || e.Kind != KindOAuth {
		return platform.NotFound()
	}
	user := scope(ctx).UserID
	if s.inDemo(ctx) {
		if !confirm {
			return platform.ConfirmRequired(lossOf(e) + " Disconnect?").WithDetail(map[string]string{"loss": lossOf(e), "slug": e.Slug})
		}
		return s.d.DemoStatePut(ctx, demoFake, e.Slug, "")
	}
	p, ok := s.provider(e.Provider)
	if !ok || user == "" {
		return platform.NotFound()
	}
	st, err := p.GetConnectionStatus(ctx, user)
	if err != nil {
		return platform.UpstreamFailed(e.Name, err)
	}
	if st == nil || !st.Connected {
		return platform.NotFound()
	}
	if !confirm {
		return platform.ConfirmRequired(lossOf(e) + " Disconnect?").WithDetail(map[string]string{"loss": lossOf(e), "slug": e.Slug})
	}
	if err := p.Disconnect(ctx, user); err != nil {
		return platform.UpstreamFailed(e.Name, err)
	}
	return s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		_, err := s.d.Activity.Write(ctx, tx, platform.Entry{
			Topic: platform.TopicConnections, Type: "connections.oauth_disconnected", SubjectKind: "connection", SubjectID: e.Slug,
			Summary: e.Name + " disconnected.", Data: map[string]string{"slug": e.Slug},
		})
		return err
	})
}
