//go:build !fos_hosted

package terminals

// Electron main's harness routes (S §3 H5 and H11, items S-H-07 and S-H-14,
// wired by the 2.2 P2 finisher). Local build only, like the bridge: the
// hosted build mounts none of them (harness_hosted.go).
//
//	GET  /api/v1/fos/local/harness/pins    this Mac's confirmed binaries, per preset
//	POST /api/v1/fos/local/harness/pins    confirm one (security.DecidePin, then ConfirmHarnessPin)
//	POST /api/v1/fos/local/harness/events  one launch or refusal (security.HarnessEvent)
//
// Each is a workspace route for a member, and each answers only in local
// operator mode with this workspace's own_machine row named (needLocal), so
// a page, a guest, a demo workspace or another Mac gets nothing. The pins are
// realpaths on this Mac: served only to its operator, like a project's path.
// An event carries the named, shape-checked fields of security.HarnessLaunch
// and nothing else (the body refuses unknown fields), so no prompt, env or
// argv can reach the security log.

import (
	"context"
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/security"
)

// HarnessLocalPrefix is where the harness routes live (under /api/v1/fos).
const HarnessLocalPrefix = "/local/harness"

func registerHarnessLocal(r *gin.RouterGroup, d *platform.Deps, h *handlers) {
	g := r.Group(HarnessLocalPrefix)
	route := func(method, path, perm string, class platform.ActionClass, fn gin.HandlerFunc) {
		d.Routes.Route(g, platform.R{Method: method, Path: path, Perm: perm, Module: Module, Min: platform.RoleMember, Class: class}, fn)
	}
	route(http.MethodGet, "/pins", "terminals.harness_pins.list", platform.ClassRead, h.listPins)
	route(http.MethodPost, "/pins", "terminals.harness_pins.confirm", platform.ClassWrite, h.confirmPin)
	route(http.MethodPost, "/events", "terminals.harness_events.create", platform.ClassWrite, h.harnessEvent)
}

// HarnessPinRow is one confirmed binary as GET /local/harness/pins serves it.
type HarnessPinRow struct {
	PresetID uuid.UUID `json:"preset_id"`
	SourceID *string   `json:"source_id"` // the seed id ("claude") for a built-in preset
	Command  string    `json:"command"`
	Realpath string    `json:"realpath"`
	SHA256   *string   `json:"sha256"`
}

// presetRowID finds a preset by its row id or, for a built-in one, its seed
// id. Another workspace's preset is not found (RLS).
func presetRowID(ctx context.Context, tx pgx.Tx, ref string) (uuid.UUID, error) {
	var id uuid.UUID
	var err error
	if u, perr := uuid.Parse(ref); perr == nil {
		err = tx.QueryRow(ctx, `SELECT id FROM fos_term_presets WHERE id = $1`, u).Scan(&id)
	} else {
		err = tx.QueryRow(ctx, `SELECT id FROM fos_term_presets WHERE source = 'seed' AND source_id = $1`, ref).Scan(&id)
	}
	if errors.Is(err, pgx.ErrNoRows) {
		return uuid.Nil, platform.NotFound()
	}
	return id, err
}

func (h *handlers) listPins(c *gin.Context) {
	cl, ok := h.caller(c)
	if !ok {
		return
	}
	if err := cl.needLocal(); err != nil {
		platform.Fail(c, err)
		return
	}
	out := []HarnessPinRow{}
	err := h.s.tx(c.Request.Context(), func(ctx context.Context, tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT id, source_id, command FROM fos_term_presets ORDER BY id`)
		if err != nil {
			return err
		}
		type pr struct {
			id      uuid.UUID
			source  *string
			command string
		}
		var presets []pr
		for rows.Next() {
			var p pr
			if err := rows.Scan(&p.id, &p.source, &p.command); err != nil {
				rows.Close()
				return err
			}
			presets = append(presets, p)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
		for _, p := range presets {
			pin, found, err := security.LookupHarnessPin(ctx, tx, cl.machine, p.id)
			if err != nil {
				return err
			}
			if !found {
				continue
			}
			row := HarnessPinRow{PresetID: p.id, SourceID: p.source, Command: p.command, Realpath: pin.Realpath}
			if pin.SHA256 != "" {
				s := pin.SHA256
				row.SHA256 = &s
			}
			out = append(out, row)
		}
		return nil
	})
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

type pinBody struct {
	PresetID *string `json:"preset_id"`
	Realpath *string `json:"realpath"`
	SHA256   *string `json:"sha256"`
}

func (h *handlers) confirmPin(c *gin.Context) {
	cl, ok := h.caller(c)
	if !ok {
		return
	}
	if err := cl.needLocal(); err != nil {
		platform.Fail(c, err)
		return
	}
	var b pinBody
	if err := bind(c, 4<<10, &b); err != nil {
		platform.Fail(c, err)
		return
	}
	if b.PresetID == nil || b.Realpath == nil {
		platform.Fail(c, invalid("preset_id and realpath are required."))
		return
	}
	sha := ""
	if b.SHA256 != nil {
		sha = *b.SHA256
	}
	// The same shape rules as the launch event: an absolute clean realpath,
	// a 64-hex sha256 or none.
	if _, err := security.HarnessEvent(security.HarnessLaunch{PresetID: *b.PresetID, BinaryRealpath: *b.Realpath, BinarySHA256: sha, Initiator: "owner"}); err != nil {
		platform.Fail(c, invalid("That isn't a preset id, an absolute realpath and a sha256."))
		return
	}
	decision := security.PinMatches
	err := h.s.tx(c.Request.Context(), func(ctx context.Context, tx pgx.Tx) error {
		if err := ensureSeeds(ctx, tx, cl.userID); err != nil {
			return err
		}
		preset, err := presetRowID(ctx, tx, *b.PresetID)
		if err != nil {
			return err
		}
		decision, err = security.DecidePin(ctx, tx, cl.machine, preset, *b.Realpath)
		if err != nil || decision == security.PinMatches {
			return err
		}
		return security.ConfirmHarnessPin(ctx, tx, cl.machine, preset, *b.Realpath, sha, cl.userID)
	})
	if err != nil {
		platform.Fail(c, err)
		return
	}
	if decision == security.PinNeedsConfirm {
		ev, err := security.HarnessEvent(security.HarnessLaunch{PresetID: *b.PresetID, BinaryRealpath: *b.Realpath, BinarySHA256: sha, Initiator: "owner"})
		if err == nil {
			ev.Action = security.ActHarnessPinConfirmed
			err = platform.RecordSecurityEvent(c.Request.Context(), h.s.d.DB, ev)
		}
		if err != nil {
			platform.Fail(c, err)
			return
		}
		c.JSON(http.StatusOK, gin.H{"decision": "confirmed"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"decision": string(decision)})
}

type harnessEventBody struct {
	Refused         bool    `json:"refused"`
	Reason          *string `json:"reason"`
	PresetID        *string `json:"preset_id"`
	BinaryRealpath  *string `json:"binary_realpath"`
	BinarySHA256    *string `json:"binary_sha256"`
	TermWorkspaceID *string `json:"term_workspace_id"`
	Initiator       *string `json:"initiator"`
	ApprovalID      *string `json:"approval_id"`
}

func str(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

func (h *handlers) harnessEvent(c *gin.Context) {
	cl, ok := h.caller(c)
	if !ok {
		return
	}
	if err := cl.needLocal(); err != nil {
		platform.Fail(c, err)
		return
	}
	var b harnessEventBody
	if err := bind(c, 4<<10, &b); err != nil {
		platform.Fail(c, err)
		return
	}
	ev, err := security.HarnessEvent(security.HarnessLaunch{
		Refused: b.Refused, Reason: str(b.Reason), PresetID: str(b.PresetID),
		BinaryRealpath: str(b.BinaryRealpath), BinarySHA256: str(b.BinarySHA256),
		TermWorkspaceID: str(b.TermWorkspaceID), Initiator: str(b.Initiator), ApprovalID: str(b.ApprovalID),
	})
	if err != nil {
		platform.Fail(c, invalid("A harness event names its preset, binary, workspace, initiator, approval and reason in their own shapes, and nothing else."))
		return
	}
	if err := platform.RecordSecurityEvent(c.Request.Context(), h.s.d.DB, ev); err != nil {
		platform.Fail(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}
