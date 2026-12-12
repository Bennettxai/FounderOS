package funnel

import (
	"context"
	"encoding/json"
	"strings"
	"sync"
	"time"

	"github.com/redis/go-redis/v9"
)

// The read cache (§4, M04-B09): raw provider pulls only, keyed by workspace,
// source, a hash of the credentials and the params. A pull at most 60 s old
// is reused; an older one (up to 10 min) is served while one refresh runs in
// the background; past that the read waits for a fresh pull. A failed pull
// is never stored. With Redis connected the pulls are shared across server
// processes. Sample data never goes through the cache.
const (
	CacheFresh = 60 * time.Second
	CacheStale = 10 * time.Minute
)

type cacheEntry struct {
	at         time.Time
	val        any
	refreshing bool
}

type flight struct {
	done chan struct{}
	val  any
	err  error
}

type readCache struct {
	mu      sync.Mutex
	entries map[string]*cacheEntry
	flights map[string]*flight
	now     func() time.Time
	rdb     *redis.Client
	bg      *sync.WaitGroup
	// Fetches counts real pulls (tests).
	fetches map[string]int
}

func newReadCache(now func() time.Time, rdb *redis.Client, bg *sync.WaitGroup) *readCache {
	return &readCache{entries: map[string]*cacheEntry{}, flights: map[string]*flight{}, now: now, rdb: rdb, bg: bg, fetches: map[string]int{}}
}

const redisPrefix = "fos:funnel:"

type redisEntry struct {
	At  time.Time       `json:"at"`
	Val json.RawMessage `json:"val"`
}

// cached returns key's value: from memory or Redis while fresh, stale while
// a background refresh runs, else a fresh fetch (one at a time per key).
func cached[T any](ctx context.Context, c *readCache, key string, fetch func(context.Context) (T, error)) (T, error) {
	now := c.now()
	c.mu.Lock()
	e := c.entries[key]
	c.mu.Unlock()
	if e == nil && c.rdb != nil {
		if v, at, ok := redisGet[T](ctx, c.rdb, key); ok {
			e = &cacheEntry{at: at, val: v}
			c.mu.Lock()
			if c.entries[key] == nil {
				c.entries[key] = e
			}
			c.mu.Unlock()
		}
	}
	if e != nil {
		age := now.Sub(e.at)
		if v, ok := e.val.(T); ok {
			if age < CacheFresh {
				return v, nil
			}
			if age < CacheStale {
				c.mu.Lock()
				start := !e.refreshing
				e.refreshing = true
				c.mu.Unlock()
				if start {
					c.bg.Add(1)
					go func() {
						defer c.bg.Done()
						bctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*ReadTimeout)
						defer cancel()
						_, _ = run(bctx, c, key, fetch)
						c.mu.Lock()
						e.refreshing = false
						c.mu.Unlock()
					}()
				}
				return v, nil
			}
		}
	}
	return run(ctx, c, key, fetch)
}

// run fetches key once at a time and stores a success.
func run[T any](ctx context.Context, c *readCache, key string, fetch func(context.Context) (T, error)) (T, error) {
	c.mu.Lock()
	if f, ok := c.flights[key]; ok {
		c.mu.Unlock()
		select {
		case <-f.done:
		case <-ctx.Done():
			var zero T
			return zero, ctx.Err()
		}
		if f.err != nil {
			var zero T
			return zero, f.err
		}
		return f.val.(T), nil
	}
	f := &flight{done: make(chan struct{})}
	c.flights[key] = f
	c.fetches[key]++
	c.mu.Unlock()

	v, err := fetch(ctx)
	f.val, f.err = v, err
	c.mu.Lock()
	delete(c.flights, key)
	if err == nil {
		c.entries[key] = &cacheEntry{at: c.now(), val: v}
	}
	c.mu.Unlock()
	close(f.done)
	if err == nil && c.rdb != nil {
		redisSet(ctx, c.rdb, key, v, c.now())
	}
	return v, err
}

// bust drops every entry of one workspace (POST /funnel/refresh).
func (c *readCache) bust(ctx context.Context, ws string) {
	prefix := ws + "|"
	c.mu.Lock()
	for k := range c.entries {
		if strings.HasPrefix(k, prefix) {
			delete(c.entries, k)
		}
	}
	c.mu.Unlock()
	if c.rdb == nil {
		return
	}
	iter := c.rdb.Scan(ctx, 0, redisPrefix+prefix+"*", 200).Iterator()
	var keys []string
	for iter.Next(ctx) {
		keys = append(keys, iter.Val())
	}
	if len(keys) > 0 {
		_ = c.rdb.Del(ctx, keys...).Err()
	}
}

// fetchCount is how many real pulls key has had (tests).
func (c *readCache) fetchCount(key string) int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.fetches[key]
}

func redisGet[T any](ctx context.Context, rdb *redis.Client, key string) (T, time.Time, bool) {
	var zero T
	b, err := rdb.Get(ctx, redisPrefix+key).Bytes()
	if err != nil {
		return zero, time.Time{}, false
	}
	var re redisEntry
	if json.Unmarshal(b, &re) != nil {
		return zero, time.Time{}, false
	}
	var v T
	if json.Unmarshal(re.Val, &v) != nil {
		return zero, time.Time{}, false
	}
	return v, re.At, true
}

func redisSet(ctx context.Context, rdb *redis.Client, key string, v any, at time.Time) {
	val, err := json.Marshal(v)
	if err != nil {
		return
	}
	b, err := json.Marshal(redisEntry{At: at, Val: val})
	if err != nil {
		return
	}
	_ = rdb.Set(context.WithoutCancel(ctx), redisPrefix+key, b, CacheStale).Err()
}
