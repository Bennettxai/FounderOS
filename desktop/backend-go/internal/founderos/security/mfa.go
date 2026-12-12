package security

// MFA (W01-SEC-06b, master D26): a TOTP factor (RFC 6238: SHA-1, 30 second
// steps, 6 digits, one step of clock skew either way) plus ten one-time
// recovery codes. Required for a workspace's owner and admins (RequireWorkspace
// answers 403 mfa_required until they enrol), offered to everyone.
//
// Sign-in with a verified factor returns a challenge instead of a session:
// upstream's SignIn, its Google callback and the desktop exchange all call
// BeforeSession, and POST /api/v1/fos/auth/mfa/verify trades the challenge
// and a code for the session. A challenge is 256 random bits stored as
// sha256 (fos_auth_challenges, purpose mfa), lives five minutes and burns on
// its fifth wrong code.
//
// The secret is sealed with TOKEN_ENCRYPTION_KEY (upstream's AES-256-GCM
// helper) and bound to its user: the sealed text starts with the user id, so
// a row copied to another user doesn't open. A time step works once
// (last_used_step), so a code seen over a shoulder can't be replayed.
//
// Everything here goes through the SECURITY DEFINER functions of migration
// 226 on FounderOS's pool; no app role can read the tables.

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1" //nolint:gosec // RFC 6238 TOTP is HMAC-SHA-1 in every authenticator app
	"crypto/subtle"
	"encoding/base32"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"hash"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	upsec "github.com/rhl/businessos-backend/internal/security"
)

// TOTP parameters.
const (
	TOTPPeriod = 30
	TOTPDigits = 6
	totpSkew   = 1
	// RecoveryCodeCount is how many recovery codes a user holds.
	RecoveryCodeCount = 10
	// ChallengeTTL is how long a sign-in challenge lives.
	ChallengeTTL = 5 * time.Minute
	// Issuer is the name authenticator apps show.
	Issuer = "FounderOS"
)

// Errors. Every refused code is ErrBadCode, so a response can't say which
// part was wrong.
var (
	ErrMFANotConfigured  = errors.New("mfa: TOKEN_ENCRYPTION_KEY isn't set, so a factor can't be stored")
	ErrMFAAlreadyEnabled = errors.New("mfa: a verified factor already exists")
	ErrMFANotEnrolled    = errors.New("mfa: no verified factor")
	ErrBadCode           = errors.New("mfa: code refused")
	ErrChallengeRefused  = errors.New("mfa: challenge refused")
)

// MFA is the installed MFA service.
type MFA struct {
	DB  *pgxpool.Pool          // FounderOS's pool (fos_app may call the definer functions)
	Enc *upsec.TokenEncryption // nil: not configured
	Now func() time.Time

	cache sync.Map // uid -> time.Time (enrolled, checked at)
}

var mfa atomic.Pointer[MFA]

// InstallMFA makes m the MFA service upstream and FounderOS call.
func InstallMFA(m *MFA) {
	if m != nil && m.Now == nil {
		m.Now = time.Now
	}
	mfa.Store(m)
}

// CurrentMFA is the installed service, or nil before FounderOS boots.
func CurrentMFA() *MFA { return mfa.Load() }

// NewMFA builds the service on db with TOKEN_ENCRYPTION_KEY (empty or invalid:
// enrolment answers not configured; requirement checks still run).
func NewMFA(db *pgxpool.Pool, tokenEncryptionKey string) *MFA {
	m := &MFA{DB: db, Now: time.Now}
	if strings.TrimSpace(tokenEncryptionKey) != "" {
		if enc, err := upsec.NewTokenEncryption(tokenEncryptionKey); err == nil {
			m.Enc = enc
		}
	}
	return m
}

// ---- TOTP (RFC 6238 over RFC 4226) ----

// HOTP is RFC 4226's code for counter with hash h and digits digits.
func HOTP(h func() hash.Hash, secret []byte, counter uint64, digits int) string {
	var msg [8]byte
	binary.BigEndian.PutUint64(msg[:], counter)
	mac := hmac.New(h, secret)
	mac.Write(msg[:])
	sum := mac.Sum(nil)
	off := sum[len(sum)-1] & 0x0f
	bin := (uint32(sum[off])&0x7f)<<24 | uint32(sum[off+1])<<16 | uint32(sum[off+2])<<8 | uint32(sum[off+3])
	mod := uint32(1)
	for i := 0; i < digits; i++ {
		mod *= 10
	}
	return fmt.Sprintf("%0*d", digits, bin%mod)
}

// TOTPStep is the time step of t.
func TOTPStep(t time.Time) int64 { return t.Unix() / TOTPPeriod }

// TOTP is the 6-digit SHA-1 code for t.
func TOTP(secret []byte, t time.Time) string {
	return HOTP(sha1.New, secret, uint64(TOTPStep(t)), TOTPDigits)
}

// matchTOTP finds the step (within the skew) whose code is code, or 0.
func matchTOTP(secret []byte, code string, now time.Time) int64 {
	if len(code) != TOTPDigits {
		return 0
	}
	cur := TOTPStep(now)
	var found int64
	for d := -totpSkew; d <= totpSkew; d++ {
		s := cur + int64(d)
		if subtle.ConstantTimeCompare([]byte(HOTP(sha1.New, secret, uint64(s), TOTPDigits)), []byte(code)) == 1 && found == 0 {
			found = s
		}
	}
	return found
}

var b32 = base32.StdEncoding.WithPadding(base32.NoPadding)

// NewTOTPSecret is 20 random bytes (RFC 4226's recommended 160 bits).
func NewTOTPSecret() ([]byte, error) {
	s := make([]byte, 20)
	_, err := rand.Read(s)
	return s, err
}

// OTPAuthURI is the otpauth:// URI an authenticator app reads (as a QR code
// or pasted), for account at Issuer.
func OTPAuthURI(secret []byte, account string) string {
	label := url.PathEscape(Issuer + ":" + account)
	q := url.Values{"secret": {b32.EncodeToString(secret)}, "issuer": {Issuer}, "algorithm": {"SHA1"},
		"digits": {fmt.Sprint(TOTPDigits)}, "period": {fmt.Sprint(TOTPPeriod)}}
	return "otpauth://totp/" + label + "?" + q.Encode()
}

// ---- sealing ----

func (m *MFA) seal(uid string, secret []byte) ([]byte, error) {
	if m.Enc == nil {
		return nil, ErrMFANotConfigured
	}
	return m.Enc.EncryptBytes(uid + "\x00" + b32.EncodeToString(secret))
}

func (m *MFA) open(uid string, sealed []byte) ([]byte, error) {
	if m.Enc == nil {
		return nil, ErrMFANotConfigured
	}
	plain, err := m.Enc.DecryptBytes(sealed)
	if err != nil {
		return nil, fmt.Errorf("mfa: open secret: %w", err)
	}
	prefix := uid + "\x00"
	if !strings.HasPrefix(plain, prefix) {
		return nil, errors.New("mfa: the sealed secret belongs to another user")
	}
	return b32.DecodeString(strings.TrimPrefix(plain, prefix))
}

// ---- status ----

// Status is a user's MFA state.
type Status struct {
	Enrolled   bool       `json:"enrolled"`
	Pending    bool       `json:"pending"`
	VerifiedAt *time.Time `json:"verified_at"`
	CodesLeft  int        `json:"recovery_codes_left"`
}

// Status reads uid's state.
func (m *MFA) Status(ctx context.Context, uid string) (Status, error) {
	var s Status
	if m == nil || m.DB == nil {
		return s, errors.New("mfa: FounderOS isn't booted")
	}
	err := m.DB.QueryRow(ctx, `SELECT enrolled, pending, verified_at, codes_left FROM fos_mfa_status($1)`, uid).
		Scan(&s.Enrolled, &s.Pending, &s.VerifiedAt, &s.CodesLeft)
	if err != nil {
		return s, fmt.Errorf("mfa status: %w", err)
	}
	return s, nil
}

const enrolledCacheTTL = 30 * time.Second

// Enrolled reports whether uid has a verified factor. A yes is cached for 30
// seconds per process (RequireWorkspace asks on every admin request); a no
// is never cached. A read error counts as not enrolled, which fails closed.
func (m *MFA) Enrolled(ctx context.Context, uid string) bool {
	if m == nil || uid == "" {
		return false
	}
	now := m.Now()
	if v, ok := m.cache.Load(uid); ok {
		if at, _ := v.(time.Time); now.Sub(at) < enrolledCacheTTL {
			return true
		}
	}
	s, err := m.Status(ctx, uid)
	if err != nil || !s.Enrolled {
		m.cache.Delete(uid)
		return false
	}
	m.cache.Store(uid, now)
	return true
}

func (m *MFA) forget(uid string) { m.cache.Delete(uid) }

// ---- enrolment ----

// Begin stores a new pending secret for uid and returns its otpauth URI and
// the base32 secret (shown once, for typing into an app). Refused while a
// verified factor exists.
func (m *MFA) Begin(ctx context.Context, uid, account string) (uri, secretB32 string, err error) {
	if m.Enc == nil {
		return "", "", ErrMFANotConfigured
	}
	secret, err := NewTOTPSecret()
	if err != nil {
		return "", "", err
	}
	sealed, err := m.seal(uid, secret)
	if err != nil {
		return "", "", err
	}
	var ok bool
	if err := m.DB.QueryRow(ctx, `SELECT fos_mfa_begin($1, $2)`, uid, sealed).Scan(&ok); err != nil {
		return "", "", fmt.Errorf("mfa begin: %w", err)
	}
	if !ok {
		return "", "", ErrMFAAlreadyEnabled
	}
	return OTPAuthURI(secret, account), b32.EncodeToString(secret), nil
}

// Confirm checks the first code against the pending secret, marks the factor
// verified and returns the ten recovery codes (shown once).
func (m *MFA) Confirm(ctx context.Context, uid, code string) ([]string, error) {
	sealed, verified, last, err := m.secret(ctx, uid)
	if err != nil {
		return nil, err
	}
	if verified {
		return nil, ErrMFAAlreadyEnabled
	}
	secret, err := m.open(uid, sealed)
	if err != nil {
		return nil, err
	}
	step := matchTOTP(secret, normaliseCode(code), m.Now())
	if step == 0 || step <= last {
		return nil, ErrBadCode
	}
	var ok bool
	if err := m.DB.QueryRow(ctx, `SELECT fos_mfa_use_step($1, $2, true)`, uid, step).Scan(&ok); err != nil {
		return nil, fmt.Errorf("mfa confirm: %w", err)
	}
	if !ok {
		return nil, ErrBadCode
	}
	m.forget(uid)
	return m.replaceCodes(ctx, uid)
}

// NewRecoveryCodes replaces uid's recovery codes with ten new ones.
func (m *MFA) NewRecoveryCodes(ctx context.Context, uid string) ([]string, error) {
	return m.replaceCodes(ctx, uid)
}

func (m *MFA) replaceCodes(ctx context.Context, uid string) ([]string, error) {
	codes := make([]string, RecoveryCodeCount)
	hashes := make([][]byte, RecoveryCodeCount)
	for i := range codes {
		c, err := newRecoveryCode()
		if err != nil {
			return nil, err
		}
		codes[i] = c
		hashes[i] = sum(normaliseRecovery(c))
	}
	var ok bool
	if err := m.DB.QueryRow(ctx, `SELECT fos_mfa_codes_replace($1, $2)`, uid, hashes).Scan(&ok); err != nil {
		return nil, fmt.Errorf("mfa recovery codes: %w", err)
	}
	if !ok {
		return nil, ErrMFANotEnrolled
	}
	return codes, nil
}

// Remove deletes uid's factor and recovery codes.
func (m *MFA) Remove(ctx context.Context, uid string) (bool, error) {
	var had bool
	if err := m.DB.QueryRow(ctx, `SELECT fos_mfa_remove($1)`, uid).Scan(&had); err != nil {
		return false, fmt.Errorf("mfa remove: %w", err)
	}
	m.forget(uid)
	return had, nil
}

func (m *MFA) secret(ctx context.Context, uid string) (sealed []byte, verified bool, last int64, err error) {
	err = m.DB.QueryRow(ctx, `SELECT secret_sealed, verified, last_used_step FROM fos_mfa_secret($1)`, uid).Scan(&sealed, &verified, &last)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, false, 0, ErrMFANotEnrolled
		}
		return nil, false, 0, fmt.Errorf("mfa secret: %w", err)
	}
	return sealed, verified, last, nil
}

// Method is how a code was proved.
type Method string

const (
	MethodTOTP     Method = "totp"
	MethodRecovery Method = "recovery_code"
)

// Verify checks code for uid's verified factor: a 6-digit TOTP code (each
// step once) or an unused recovery code (once). ErrBadCode otherwise.
func (m *MFA) Verify(ctx context.Context, uid, code string) (Method, error) {
	c := normaliseCode(code)
	if len(c) == TOTPDigits && isDigits(c) {
		sealed, verified, last, err := m.secret(ctx, uid)
		if errors.Is(err, ErrMFANotEnrolled) || (err == nil && !verified) {
			return "", ErrBadCode
		}
		if err != nil {
			return "", err
		}
		secret, err := m.open(uid, sealed)
		if err != nil {
			return "", err
		}
		step := matchTOTP(secret, c, m.Now())
		if step == 0 || step <= last {
			return "", ErrBadCode
		}
		var ok bool
		if err := m.DB.QueryRow(ctx, `SELECT fos_mfa_use_step($1, $2, false)`, uid, step).Scan(&ok); err != nil {
			return "", fmt.Errorf("mfa verify: %w", err)
		}
		if !ok {
			return "", ErrBadCode
		}
		return MethodTOTP, nil
	}
	r := normaliseRecovery(code)
	if len(r) != recoveryLen {
		return "", ErrBadCode
	}
	var ok bool
	if err := m.DB.QueryRow(ctx, `SELECT fos_mfa_code_use($1, $2)`, uid, sum(r)).Scan(&ok); err != nil {
		return "", fmt.Errorf("mfa recovery: %w", err)
	}
	if !ok {
		return "", ErrBadCode
	}
	return MethodRecovery, nil
}

// ---- recovery codes ----

const (
	recoveryAlphabet = "abcdefghjkmnpqrstuvwxyz23456789" // no 0/o, 1/l/i
	recoveryLen      = 10
)

func newRecoveryCode() (string, error) {
	b := make([]byte, recoveryLen)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	out := make([]byte, 0, recoveryLen+1)
	for i, x := range b {
		if i == 5 {
			out = append(out, '-')
		}
		out = append(out, recoveryAlphabet[int(x)%len(recoveryAlphabet)])
	}
	return string(out), nil
}

// normaliseRecovery lowercases and drops spaces and dashes.
func normaliseRecovery(c string) string {
	c = strings.ToLower(strings.TrimSpace(c))
	return strings.NewReplacer("-", "", " ", "").Replace(c)
}

// normaliseCode drops spaces (apps show "123 456").
func normaliseCode(c string) string {
	return strings.ReplaceAll(strings.TrimSpace(c), " ", "")
}

func isDigits(s string) bool {
	for _, r := range s {
		if r < '0' || r > '9' {
			return false
		}
	}
	return s != ""
}

// ---- sign-in challenges ----

// BeforeSession is the one hook every sign-in calls before it issues a
// session (upstream's SignIn and Google callback, the desktop exchange). It
// returns "" to go ahead, or a challenge the client must complete at
// POST /api/v1/fos/auth/mfa/verify. With MFA not installed it returns "": a
// user can only have a factor if the service that stores them is running.
func BeforeSession(ctx context.Context, uid string) (string, error) {
	m := CurrentMFA()
	if m == nil || m.DB == nil {
		return "", nil
	}
	s, err := m.Status(ctx, uid)
	if err != nil {
		return "", err
	}
	if !s.Enrolled {
		return "", nil
	}
	return m.IssueChallenge(ctx, uid)
}

// IssueChallenge stores a new challenge for uid and returns it.
func (m *MFA) IssueChallenge(ctx context.Context, uid string) (string, error) {
	var raw [32]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", err
	}
	ch := base64.RawURLEncoding.EncodeToString(raw[:])
	if _, err := m.DB.Exec(ctx, `SELECT fos_auth_mfa_issue($1, $2, $3)`, uid, sum(ch), int(ChallengeTTL/time.Second)); err != nil {
		return "", fmt.Errorf("mfa challenge: %w", err)
	}
	return ch, nil
}

// ChallengeUser is the user a live challenge is for, or ErrChallengeRefused.
func (m *MFA) ChallengeUser(ctx context.Context, challenge string) (string, error) {
	if !codePattern.MatchString(challenge) {
		return "", ErrChallengeRefused
	}
	var uid *string
	if err := m.DB.QueryRow(ctx, `SELECT fos_auth_mfa_peek($1)`, sum(challenge)).Scan(&uid); err != nil {
		return "", fmt.Errorf("mfa challenge: %w", err)
	}
	if uid == nil || *uid == "" {
		return "", ErrChallengeRefused
	}
	return *uid, nil
}

// CompleteChallenge checks code for the challenge's user and burns the
// challenge on success (first caller only). A wrong code counts against the
// challenge. It returns the user and how the code was proved.
func (m *MFA) CompleteChallenge(ctx context.Context, challenge, code string) (string, Method, error) {
	uid, err := m.ChallengeUser(ctx, challenge)
	if err != nil {
		return "", "", err
	}
	method, verr := m.Verify(ctx, uid, code)
	ok := verr == nil
	var won bool
	if err := m.DB.QueryRow(ctx, `SELECT fos_auth_mfa_finish($1, $2)`, sum(challenge), ok).Scan(&won); err != nil {
		return uid, "", fmt.Errorf("mfa challenge: %w", err)
	}
	if verr != nil {
		if errors.Is(verr, ErrBadCode) {
			return uid, "", ErrBadCode
		}
		return uid, "", verr
	}
	if !won {
		return uid, "", ErrChallengeRefused
	}
	return uid, method, nil
}

// HashSHA256 is sha256 of s (exported for tests that look rows up).
func HashSHA256(s string) []byte { return sum(s) }
