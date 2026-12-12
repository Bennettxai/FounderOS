package middleware

// FounderOS W01-SEC-06a: the auth limiter. Two instances on one Redis share
// their counts; per process without Redis; progressive waits with a cap, and
// no account can be locked out by someone else.

import (
	"context"
	"testing"
	"time"

	"github.com/alicebob/miniredis/v2"
	"github.com/redis/go-redis/v9"
)

type fakeClock struct{ t time.Time }

func (f *fakeClock) now() time.Time      { return f.t }
func (f *fakeClock) add(d time.Duration) { f.t = f.t.Add(d) }
func newFakeClock() *fakeClock           { return &fakeClock{t: time.Unix(1_800_000_000, 0)} }
func (f *fakeClock) wait(l *AuthLimiter, ip, acct string) time.Duration {
	return l.Check(context.Background(), ip, acct)
}

func TestAuthLimiterSharedAcrossInstances(t *testing.T) {
	mr := miniredis.RunT(t)
	clock := newFakeClock()
	mk := func() *AuthLimiter {
		rdb := redis.NewClient(&redis.Options{Addr: mr.Addr()})
		t.Cleanup(func() { _ = rdb.Close() })
		l := NewAuthLimiter(rdb, DefaultAuthLimitPolicy)
		l.SetClock(clock.now)
		if !l.Shared() {
			t.Fatal("a limiter on Redis must report shared counts")
		}
		return l
	}
	a, b := mk(), mk()
	ctx := context.Background()
	const ip, acct = "198.51.100.7", "Owner@Example.com"

	// Five failures through A are free; the sixth makes the next try wait,
	// and instance B sees it.
	for i := 0; i < 5; i++ {
		a.Fail(ctx, ip, acct)
	}
	if w := clock.wait(b, ip, acct); w != 0 {
		t.Fatalf("after 5 failures (free): B waits %v", w)
	}
	a.Fail(ctx, ip, "owner@example.com ") // same account, other spelling
	if w := clock.wait(b, ip, acct); w != time.Second {
		t.Fatalf("after 6 failures: B waits %v, want 1s", w)
	}
	// B's failures count on A too: 7 and 8 double the wait.
	b.Fail(ctx, ip, acct)
	b.Fail(ctx, ip, acct)
	if w := clock.wait(a, ip, acct); w != 4*time.Second {
		t.Fatalf("after 8 failures: A waits %v, want 4s", w)
	}
	// The keys live in Redis under the limiter's prefix and expire.
	keys := mr.Keys()
	if len(keys) == 0 {
		t.Fatal("no limiter keys in Redis")
	}
	for _, k := range keys {
		if len(k) < len(authLimitPrefix) || k[:len(authLimitPrefix)] != authLimitPrefix {
			t.Errorf("key %q outside %s", k, authLimitPrefix)
		}
		if mr.TTL(k) <= 0 {
			t.Errorf("key %q has no expiry", k)
		}
		if contains(k, "owner@example.com") || contains(k, "Owner@Example.com") {
			t.Errorf("key %q carries the email", k)
		}
	}
	// A success through B clears the pair, for A as well.
	b.Succeed(ctx, ip, acct)
	if w := clock.wait(a, ip, acct); w != 0 {
		t.Fatalf("after a success: A still waits %v", w)
	}

	// Without Redis the counts are per process: two limiters don't share.
	p, q := NewAuthLimiter(nil, DefaultAuthLimitPolicy), NewAuthLimiter(nil, DefaultAuthLimitPolicy)
	p.SetClock(clock.now)
	q.SetClock(clock.now)
	if p.Shared() {
		t.Fatal("a limiter without Redis must not report shared counts")
	}
	for i := 0; i < 8; i++ {
		p.Fail(ctx, ip, acct)
	}
	if clock.wait(p, ip, acct) == 0 || clock.wait(q, ip, acct) != 0 {
		t.Fatalf("per-process limiters: p waits %v, q waits %v", clock.wait(p, ip, acct), clock.wait(q, ip, acct))
	}
	// REDIS_URL unset means per process even with a client.
	t.Setenv("REDIS_URL", "")
	rdb := redis.NewClient(&redis.Options{Addr: mr.Addr()})
	defer rdb.Close()
	if AuthLimiterFromEnv(rdb).Shared() {
		t.Fatal("REDIS_URL unset: the limiter must be per process")
	}
	t.Setenv("REDIS_URL", "redis://"+mr.Addr())
	if !AuthLimiterFromEnv(rdb).Shared() {
		t.Fatal("REDIS_URL set: the limiter must use Redis")
	}
}

func TestNoHardLockoutByEmail(t *testing.T) {
	clock := newFakeClock()
	l := NewAuthLimiter(nil, DefaultAuthLimitPolicy)
	l.SetClock(clock.now)
	ctx := context.Background()
	const victim, attacker, owner = "victim@example.com", "203.0.113.66", "192.0.2.10"

	// Upstream locked an email for 15 minutes after 5 failures from anywhere.
	// Now 5 failures from the attacker cost the owner nothing.
	for i := 0; i < 5; i++ {
		l.Fail(ctx, attacker, victim)
	}
	if w := clock.wait(l, owner, victim); w != 0 {
		t.Fatalf("the owner, from their own address, waits %v after a stranger's 5 failures", w)
	}

	// The attacker keeps going, trying only when its wait is over (a refused
	// try isn't checked, so it isn't a failure). Its waits grow and cap.
	var last time.Duration
	tries := 5
	for clock.t.Before(time.Unix(1_800_000_000, 0).Add(2 * time.Hour)) {
		w := clock.wait(l, attacker, victim)
		if w > 0 {
			if w < last && last < DefaultAuthLimitPolicy.Pair.Cap {
				t.Fatalf("the attacker's wait shrank from %v to %v", last, w)
			}
			last = w
			clock.add(w)
			continue
		}
		l.Fail(ctx, attacker, victim)
		tries++
	}
	if last != DefaultAuthLimitPolicy.Pair.Cap {
		t.Fatalf("the attacker's wait never reached the cap: %v", last)
	}
	// Two hours of guessing from one address is a handful of tries, not
	// thousands (6 free-ish, then 1s, 2s, 4s ... up to 15 minutes).
	if tries > 30 {
		t.Fatalf("one address got %d tries in two hours", tries)
	}
	// And the owner still signs in at once.
	if w := clock.wait(l, owner, victim); w != 0 {
		t.Fatalf("the owner waits %v after two hours of a stranger's guessing", w)
	}

	// Many addresses on one account: the account key starts to slow everyone
	// on it, but never past 30 seconds, and the wait always ends.
	for i := 0; i < 200; i++ {
		ip := "203.0.113." + itoa(i%250)
		if clock.wait(l, ip, victim) == 0 {
			l.Fail(ctx, ip, victim)
		}
	}
	w := clock.wait(l, owner, victim)
	if w == 0 || w > DefaultAuthLimitPolicy.Account.Cap {
		t.Fatalf("after a distributed spray the owner waits %v, want (0, %v]", w, DefaultAuthLimitPolicy.Account.Cap)
	}
	clock.add(w)
	if w := clock.wait(l, owner, victim); w != 0 {
		t.Fatalf("the owner's wait didn't end: %v", w)
	}
	// After the window the counts are forgotten.
	clock.add(61 * time.Minute)
	if w := clock.wait(l, attacker, victim); w != 0 {
		t.Fatalf("after the window the attacker still waits %v", w)
	}

	// The 429 carries Retry-After in whole seconds, at least 1.
	if RetryAfterSeconds(1500*time.Millisecond) != 2 || RetryAfterSeconds(time.Millisecond) != 1 {
		t.Fatal("Retry-After rounds up to whole seconds")
	}
}

func contains(s, sub string) bool {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return true
		}
	}
	return false
}

func itoa(i int) string {
	if i == 0 {
		return "0"
	}
	var b []byte
	for i > 0 {
		b = append([]byte{byte('0' + i%10)}, b...)
		i /= 10
	}
	return string(b)
}
