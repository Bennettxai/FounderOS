package agents

import (
	"context"
	"errors"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// The conductor bar's thread (2.2 A §3.1, A-01): one private conductor
// thread per user per space. It is an M05 direct thread with the Conductor
// whose context_key is "space:<space_id>", so M05's private-row policy keeps
// it to its owner and the team thread in /chat stays as it is. In P1 the
// bar opens it through POST /threads with that key, and the Conductor
// answers in it as in any direct chat (Ask only, A-01); GET /conductor and
// the modes are P3 (A-02, A-38).

// ConductorContextKeyPrefix starts every conductor thread's context_key.
const ConductorContextKeyPrefix = "space:"

// ConductorContextKey is the context_key of the conductor thread for a
// space. web/src/modules/agents/conductor/thread.ts builds the same string.
func ConductorContextKey(spaceID uuid.UUID) string {
	return ConductorContextKeyPrefix + spaceID.String()
}

// ConductorThread is the caller's conductor thread for a space, opened on
// first use. created reports whether this call made it.
func (s *Service) ConductorThread(ctx context.Context, spaceID uuid.UUID) (t Thread, created bool, err error) {
	if spaceID == uuid.Nil {
		return Thread{}, false, platform.BadRequest("invalid_space", "space_id must be a space's id.")
	}
	if err := s.EnsureBuiltins(ctx); err != nil {
		s.d.Log.Warn("agents: built-ins", "err", err)
	}
	var conductor uuid.UUID
	err = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		a, err := getAgentByBuiltin(ctx, tx, ConductorKey)
		if errors.Is(err, pgx.ErrNoRows) {
			return platform.Conflict("not_configured", "This workspace has no Conductor.")
		}
		if err != nil {
			return err
		}
		conductor = a.ID
		return nil
	})
	if err != nil {
		return Thread{}, false, err
	}
	key := ConductorContextKey(spaceID)
	return s.OpenDirect(ctx, conductor, &key)
}
