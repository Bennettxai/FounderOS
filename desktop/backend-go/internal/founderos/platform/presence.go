package platform

import (
	"context"
	"sync"

	"github.com/google/uuid"
)

// Thread presence (W14-27): who has a thread's stream open in this process,
// so the notifier skips a chat reply notice for someone watching the reply
// arrive. The agents stream handler marks it; nothing is stored.

var viewers = struct {
	sync.Mutex
	m map[uuid.UUID]map[string]int
}{m: map[uuid.UUID]map[string]int{}}

// ViewThread marks ctx's user as viewing thread until the returned func is
// called. A scope with no user marks nothing.
func ViewThread(ctx context.Context, thread uuid.UUID) func() {
	s, ok := ScopeFrom(ctx)
	if !ok || s.UserID == "" || thread == uuid.Nil {
		return func() {}
	}
	user := s.UserID
	viewers.Lock()
	if viewers.m[thread] == nil {
		viewers.m[thread] = map[string]int{}
	}
	viewers.m[thread][user]++
	viewers.Unlock()
	var once sync.Once
	return func() {
		once.Do(func() {
			viewers.Lock()
			defer viewers.Unlock()
			if viewers.m[thread][user]--; viewers.m[thread][user] <= 0 {
				delete(viewers.m[thread], user)
			}
			if len(viewers.m[thread]) == 0 {
				delete(viewers.m, thread)
			}
		})
	}
}

// ViewingThread reports whether user has thread's stream open here.
func ViewingThread(thread uuid.UUID, user string) bool {
	viewers.Lock()
	defer viewers.Unlock()
	return viewers.m[thread][user] > 0
}
