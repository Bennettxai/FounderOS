package middleware

// FounderOS W01-SEC-06a: limits on sign-in and the other credential checks
// (MFA codes, re-auth). It replaces upstream's 5-failure email lockout, which
// let anyone lock anyone else out by typing a wrong password five times.
//
// Failures are counted on four keys. A key past its free count makes the
// next try from that key wait base·2^(n-free), up to the key's cap, counted
// from its last failure; the caller answers 429 with Retry-After. Nothing is
// ever locked: every wait ends, and a refused try isn't checked at all, so it
// doesn't count as another failure.
//
//	pair     account + client IP   free 5,   cap 15 min, kept 1 h  (one source guessing one account)
//	ip       client IP             free 20,  cap 15 min, kept 1 h  (one source spraying accounts)
//	account  account, any IP       free 50,  cap 30 s,   kept 15 min (many sources on one account)
//	global   the whole install     free 500 a minute, cap 5 s
//
// A count is kept for its window after the key's last failure, and the
// window is longer than the cap, so a source at the cap stays there.
//
// The account key's cap is short on purpose: it is the only key a stranger
// can push for someone else's account, so the most a distributed attacker can
// do to its owner is a 30 second wait. A success clears the pair key.
//
// With REDIS_URL set, the counts live in Redis, so every server instance
// sees the same failures (keys under fos:authlim:, expiring with their
// window). Without it they are per process.

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"log/slog"
	"math"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/redis/go-redis/v9"
)

// AuthLimitRule is one key's policy.
type AuthLimitRule struct {
	Free   int           // failures allowed before any wait
	Base   time.Duration // the first wait
	Cap    time.Duration // the longest wait
	Window time.Duration // the count is forgotten this long after the last failure
}

// AuthLimitPolicy is the four rules.
type AuthLimitPolicy struct {
	Pair, IP, Account, Global AuthLimitRule
}

// DefaultAuthLimitPolicy is the policy above.
var DefaultAuthLimitPolicy = AuthLimitPolicy{
	Pair:    AuthLimitRule{Free: 5, Base: time.Second, Cap: 15 * time.Minute, Window: time.Hour},
	IP:      AuthLimitRule{Free: 20, Base: time.Second, Cap: 15 * time.Minute, Window: time.Hour},
	Account: AuthLimitRule{Free: 50, Base: time.Second, Cap: 30 * time.Second, Window: 15 * time.Minute},
	Global:  AuthLimitRule{Free: 500, Base: time.Second, Cap: 5 * time.Second, Window: time.Minute},
}

// wait is how long a key with n failures, the last at last, still waits.
func (r AuthLimitRule) wait(n int64, last, now time.Time) time.Duration {
	if n <= int64(r.Free) || last.IsZero() {
		return 0
	}
	exp := float64(n - int64(r.Free) - 1)
	d := time.Duration(float64(r.Base) * math.Pow(2, math.Min(exp, 40)))
	if d > r.Cap || d <= 0 {
		d = r.Cap
	}
	if left := last.Add(d).Sub(now); left > 0 {
		return left
	}
	return 0
}

// authCount is one key's state.
type authCount struct {
	N    int64
	Last time.Time
}

// authStore keeps the counts.
type authStore interface {
	get(ctx context.Context, keys []string) ([]authCount, error)
	fail(ctx context.Context, key string, window time.Duration, at time.Time) error
	clear(ctx context.Context, key string) error
}

// AuthLimiter counts credential failures. Its zero value isn't usable; build
// it with NewAuthLimiter.
type AuthLimiter struct {
	store  authStore
	policy AuthLimitPolicy
	now    func() time.Time
	shared bool
}

// NewAuthLimiter builds a limiter on rdb (shared across instances), or per
// process when rdb is nil.
func NewAuthLimiter(rdb *redis.Client, policy AuthLimitPolicy) *AuthLimiter {
	l := &AuthLimiter{policy: policy, now: time.Now}
	if rdb != nil {
		l.store, l.shared = &redisAuthStore{rdb: rdb}, true
	} else {
		l.store = &memAuthStore{m: map[string]authCount{}}
	}
	return l
}

// AuthLimiterFromEnv is the server's limiter: Redis when REDIS_URL is set
// and the client is up, per process otherwise.
func AuthLimiterFromEnv(rdb *redis.Client) *AuthLimiter {
	if strings.TrimSpace(os.Getenv("REDIS_URL")) == "" {
		rdb = nil
	}
	l := NewAuthLimiter(rdb, DefaultAuthLimitPolicy)
	slog.Info("auth limiter", "shared", l.shared)
	return l
}

// SetClock replaces the limiter's clock (tests).
func (l *AuthLimiter) SetClock(now func() time.Time) { l.now = now }

// Shared reports whether the counts live in Redis.
func (l *AuthLimiter) Shared() bool { return l.shared }

func accountKey(account string) string {
	sum := sha256.Sum256([]byte(strings.ToLower(strings.TrimSpace(account))))
	return hex.EncodeToString(sum[:12])
}

func (l *AuthLimiter) keys(ip, account string, now time.Time) (pair, ipk, acct, global string) {
	a := accountKey(account)
	return "pair:" + a + ":" + ip, "ip:" + ip, "acct:" + a, "global:" + strconv.FormatInt(now.Unix()/60, 10)
}

// Check returns how long this try must wait (0: go ahead). A store error
// fails open on that try (the bcrypt check still runs) and logs a warning.
func (l *AuthLimiter) Check(ctx context.Context, ip, account string) time.Duration {
	if l == nil {
		return 0
	}
	now := l.now()
	pair, ipk, acct, global := l.keys(ip, account, now)
	got, err := l.store.get(ctx, []string{pair, ipk, acct, global})
	if err != nil {
		slog.Warn("auth limiter: read failed", "err", err)
		return 0
	}
	w := l.policy.Pair.wait(got[0].N, got[0].Last, now)
	w = max(w, l.policy.IP.wait(got[1].N, got[1].Last, now))
	w = max(w, l.policy.Account.wait(got[2].N, got[2].Last, now))
	w = max(w, l.policy.Global.wait(got[3].N, got[3].Last, now))
	return w
}

// Fail records one failed check.
func (l *AuthLimiter) Fail(ctx context.Context, ip, account string) {
	if l == nil {
		return
	}
	now := l.now()
	pair, ipk, acct, global := l.keys(ip, account, now)
	for _, k := range []struct {
		key string
		w   time.Duration
	}{{pair, l.policy.Pair.Window}, {ipk, l.policy.IP.Window}, {acct, l.policy.Account.Window}, {global, l.policy.Global.Window}} {
		if err := l.store.fail(ctx, k.key, k.w, now); err != nil {
			slog.Warn("auth limiter: write failed", "err", err)
		}
	}
}

// Succeed clears the pair key after a good check. The IP, account and global
// counts stay until they expire, so a success doesn't reset a spray.
func (l *AuthLimiter) Succeed(ctx context.Context, ip, account string) {
	if l == nil {
		return
	}
	pair, _, _, _ := l.keys(ip, account, l.now())
	if err := l.store.clear(ctx, pair); err != nil {
		slog.Warn("auth limiter: clear failed", "err", err)
	}
}

// RetryAfterSeconds is the Retry-After value for a wait (at least 1).
func RetryAfterSeconds(w time.Duration) int {
	return max(1, int(math.Ceil(w.Seconds())))
}

// AbortTooManyAttempts answers 429 with Retry-After and one generic body.
func AbortTooManyAttempts(c *gin.Context, w time.Duration) {
	s := RetryAfterSeconds(w)
	c.Header("Retry-After", strconv.Itoa(s))
	c.AbortWithStatusJSON(http.StatusTooManyRequests, gin.H{
		"error":       fmt.Sprintf("Too many attempts. Try again in %d seconds.", s),
		"code":        "too_many_attempts",
		"retry_after": s,
	})
}

// ---- stores ----

type memAuthStore struct {
	mu sync.Mutex
	m  map[string]authCount
	ex map[string]time.Time
}

func (s *memAuthStore) get(_ context.Context, keys []string) ([]authCount, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]authCount, len(keys))
	for i, k := range keys {
		out[i] = s.m[k]
	}
	return out, nil
}

func (s *memAuthStore) fail(_ context.Context, key string, window time.Duration, at time.Time) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.ex == nil {
		s.ex = map[string]time.Time{}
	}
	if e, ok := s.ex[key]; ok && !at.Before(e) {
		delete(s.m, key)
	}
	c := s.m[key]
	c.N++
	c.Last = at
	s.m[key] = c
	s.ex[key] = at.Add(window)
	if len(s.m) > 100_000 {
		for k, e := range s.ex {
			if at.After(e) {
				delete(s.m, k)
				delete(s.ex, k)
			}
		}
	}
	return nil
}

func (s *memAuthStore) clear(_ context.Context, key string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.m, key)
	delete(s.ex, key)
	return nil
}

type redisAuthStore struct{ rdb *redis.Client }

const authLimitPrefix = "fos:authlim:"

func (s *redisAuthStore) get(ctx context.Context, keys []string) ([]authCount, error) {
	pipe := s.rdb.Pipeline()
	cmds := make([]*redis.SliceCmd, len(keys))
	for i, k := range keys {
		cmds[i] = pipe.HMGet(ctx, authLimitPrefix+k, "n", "last")
	}
	if _, err := pipe.Exec(ctx); err != nil && err != redis.Nil {
		return nil, err
	}
	out := make([]authCount, len(keys))
	for i, c := range cmds {
		v, err := c.Result()
		if err != nil || len(v) != 2 {
			continue
		}
		n, _ := strconv.ParseInt(fmt.Sprint(v[0]), 10, 64)
		ms, _ := strconv.ParseInt(fmt.Sprint(v[1]), 10, 64)
		out[i].N = n
		if ms > 0 {
			out[i].Last = time.UnixMilli(ms)
		}
	}
	return out, nil
}

func (s *redisAuthStore) fail(ctx context.Context, key string, window time.Duration, at time.Time) error {
	k := authLimitPrefix + key
	pipe := s.rdb.TxPipeline()
	pipe.HIncrBy(ctx, k, "n", 1)
	pipe.HSet(ctx, k, "last", at.UnixMilli())
	pipe.PExpire(ctx, k, window)
	_, err := pipe.Exec(ctx)
	return err
}

func (s *redisAuthStore) clear(ctx context.Context, key string) error {
	return s.rdb.Del(ctx, authLimitPrefix+key).Err()
}
