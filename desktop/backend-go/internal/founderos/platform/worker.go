package platform

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"sync"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

// Machine is a registered machine as the token lookup returns it. The
// registry itself is M06's (R1); platform only defines the contract.
type Machine struct {
	ID          uuid.UUID
	WorkspaceID uuid.UUID
	Name        string
	Kind        string // cloud, sandbox, own_machine
	Role        string // e.g. studio_worker
	Disabled    bool
}

// ErrMachineNotFound is returned for an unknown or revoked token.
var ErrMachineNotFound = errors.New("machine not found")

// MachineTokens resolves a machine token's SHA-256 to its machine. M06
// implements it on its registry table. The lookup happens before any
// workspace is known, so that implementation must not depend on
// app.workspace_id (for example a SECURITY DEFINER function returning only
// the matching row).
type MachineTokens interface {
	MachineByTokenHash(ctx context.Context, sum [32]byte) (Machine, error)
}

// MachineTokenLookup is the raw-token form of MachineTokens, which
// RequireWorker prefers when the registry provides it. M06's tokens name
// their workspace (fosw_<workspace>_<random>), so its lookup opens
// WithWorkspaceTx on that workspace and reads the hash under RLS: there is no
// cross-workspace query. It may return an *Error (401 token_revoked) to say
// why a token was refused.
type MachineTokenLookup interface {
	MachineByToken(ctx context.Context, token string) (Machine, error)
}

// HashMachineToken is the stored form of a machine token (§6.8).
func HashMachineToken(token string) [32]byte { return sha256.Sum256([]byte(token)) }

// NewMachineToken returns a random 32-byte token, shown once.
func NewMachineToken() (string, error) {
	var b [32]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	return "fosm_" + hex.EncodeToString(b[:]), nil
}

// RequireWorker authenticates /api/v1/fos-worker/** (§6.2): it reads the
// bearer machine token, looks up its SHA-256, and sets the same workspace,
// machine and role scope that WithWorkspaceTx uses.
func RequireWorker(d *Deps) gin.HandlerFunc {
	return func(c *gin.Context) {
		h := c.GetHeader("Authorization")
		tok, ok := strings.CutPrefix(h, "Bearer ")
		tok = strings.TrimSpace(tok)
		if !ok || tok == "" {
			Fail(c, Unauthorized("machine_token_required", "This route needs a machine token."))
			return
		}
		if d == nil || d.Machines == nil {
			Fail(c, NotConfigured("The machine registry", "/compute"))
			return
		}
		var m Machine
		var err error
		if l, ok := d.Machines.(MachineTokenLookup); ok {
			m, err = l.MachineByToken(c.Request.Context(), tok)
		} else {
			m, err = d.Machines.MachineByTokenHash(c.Request.Context(), HashMachineToken(tok))
		}
		if errors.Is(err, ErrMachineNotFound) {
			Fail(c, Unauthorized("machine_token_invalid", "That machine token isn't valid."))
			return
		}
		var pe *Error
		if errors.As(err, &pe) {
			Fail(c, pe)
			return
		}
		if err != nil {
			Fail(c, Internal(fmt.Errorf("machine lookup: %w", err)))
			return
		}
		if m.Disabled {
			Fail(c, Forbidden("machine_disabled", "This machine is turned off in FounderOS."))
			return
		}
		// W12-08: a machine token for a demo workspace never authenticates.
		// Its computers are all fakes, so no real machine may act in it; the
		// answer is the same as for an unknown token (no existence leak).
		if d.IsDemo(c.Request.Context(), m.WorkspaceID) {
			Fail(c, Unauthorized("machine_token_invalid", "That machine token isn't valid."))
			return
		}
		setScope(c, Scope{WorkspaceID: m.WorkspaceID, Actor: ActorMachine, MachineID: m.ID, MachineRole: m.Role})
		c.Next()
	}
}

// NarrowMachineRoles are machine roles that reach only the worker routes
// naming them in RouteOpt.MachineRoles. A worker route that takes any machine
// (no MachineRoles, such as Compute's heartbeat) still refuses them. CR11: a
// usage_reporter token pushes usage and nothing else.
var NarrowMachineRoles = map[string]bool{"usage_reporter": true}

// RequireMachineRole refuses machines whose role isn't listed. With no roles
// listed it takes any machine except a narrow one (NarrowMachineRoles).
func RequireMachineRole(roles ...string) gin.HandlerFunc {
	return func(c *gin.Context) {
		s := MustScope(c)
		if len(roles) == 0 && !NarrowMachineRoles[s.MachineRole] {
			c.Next()
			return
		}
		for _, r := range roles {
			if s.MachineRole == r {
				c.Next()
				return
			}
		}
		Fail(c, Forbidden("machine_role_required", "This machine's role can't use this route."))
	}
}

// FakeMachines is the in-memory MachineTokens test double (and the `worker`
// fake's registry until M06 lands).
type FakeMachines struct {
	mu     sync.RWMutex
	byHash map[[32]byte]Machine
}

// NewFakeMachines builds an empty registry.
func NewFakeMachines() *FakeMachines { return &FakeMachines{byHash: map[[32]byte]Machine{}} }

// Add registers m and returns its new token.
func (f *FakeMachines) Add(m Machine) string {
	tok, _ := NewMachineToken()
	if m.ID == uuid.Nil {
		m.ID = uuid.New()
	}
	f.mu.Lock()
	f.byHash[HashMachineToken(tok)] = m
	f.mu.Unlock()
	return tok
}

// MachineByTokenHash implements MachineTokens.
func (f *FakeMachines) MachineByTokenHash(_ context.Context, sum [32]byte) (Machine, error) {
	f.mu.RLock()
	defer f.mu.RUnlock()
	m, ok := f.byHash[sum]
	if !ok {
		return Machine{}, ErrMachineNotFound
	}
	return m, nil
}
