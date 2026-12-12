package terminals

import (
	"context"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/security"
)

// caller is who is asking: the member, whether the request is in local
// operator mode (W13 §4.2, 2.1 CR4) and, if so, which own_machine row
// Electron main named.
type caller struct {
	userID   string
	role     platform.Role
	demo     bool
	operator bool
	machine  uuid.UUID // set only when operator and the row is this workspace's own_machine
}

// onMachine reports whether the caller is the operator on machine m: the
// one case where a path is served.
func (c caller) onMachine(m uuid.UUID) bool {
	return c.operator && c.machine != uuid.Nil && c.machine == m
}

// operatorAllows is local operator mode for a request: the server can have
// it (loopback bind, not production, a secret), the caller is the install
// operator, and the request carries the per-launch secret. Tests replace it.
var operatorAllows = func(ctx context.Context, userID, header string) bool {
	return security.CurrentOperator().Allows(ctx, userID, header)
}

func (s *Service) callerOf(c *gin.Context) (caller, error) {
	sc := platform.MustScope(c)
	cl := caller{userID: sc.UserID, role: sc.Role, demo: sc.Demo}
	// A demo workspace never gets this Mac (W12-29): no operator mode there.
	if sc.Actor != platform.ActorUser || sc.Demo {
		return cl, nil
	}
	ctx := c.Request.Context()
	if !operatorAllows(ctx, sc.UserID, c.GetHeader(security.OperatorHeader)) {
		return cl, nil
	}
	cl.operator = true
	raw := strings.TrimSpace(c.GetHeader(MachineHeader))
	if raw == "" {
		return cl, nil
	}
	id, err := uuid.Parse(raw)
	if err != nil {
		return cl, nil
	}
	err = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		ok, err := ownMachine(ctx, tx, id)
		if ok {
			cl.machine = id
		}
		return err
	})
	return cl, err
}

var (
	errOperator = platform.Forbidden("operator_required",
		"Terminals on this Mac open only for the install operator, in the FounderOS app on this Mac.")
	errMachine = platform.Forbidden("machine_required",
		"This Mac isn't registered yet. Open Terminals in the FounderOS app on this Mac to set it up.")
	errDemo = platform.Forbidden("demo_workspace",
		"This workspace's terminal is a scripted one; nothing runs on this Mac here.")
)

// needLocal is the gate on every write that touches this Mac: operator mode
// and a registered machine.
func (c caller) needLocal() error {
	switch {
	case c.demo:
		return errDemo
	case !c.operator:
		return errOperator
	case c.machine == uuid.Nil:
		return errMachine
	}
	return nil
}
