package terminals

// Agent presets as data (T-30, T §3.9, K10 Preset, migration 324). Members
// read them; the local operator writes them. There is no env field: a body
// carrying one is refused (unknown fields), and the table has no column for
// it. Every argument goes through RejectArg (S's one bypass-flag list,
// security.IsBypassFlag) before a row is written: 422 bypass_flag.
//
// The 19 built-in seeds are presets.seed.json, the same file as
// desktop/src/main/terminals/presets.seed.json (TestSeedMatchesDesktop
// keeps them equal). They are written on the first list in a workspace, so
// a fresh install stays blank until Terminals is opened.

import (
	"context"
	_ "embed"
	"encoding/json"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

//go:embed presets.seed.json
var seedJSON []byte

// SeedPreset is one built-in preset as presets.seed.json holds it.
type SeedPreset struct {
	ID               string   `json:"id"`
	Label            string   `json:"label"`
	Command          string   `json:"command"`
	Args             []string `json:"args"`
	PromptTransport  string   `json:"prompt_transport"`
	PromptArgs       []string `json:"prompt_args,omitempty"`
	SessionIDArgs    []string `json:"session_id_args,omitempty"`
	ResumeArgs       []string `json:"resume_args,omitempty"`
	ForkArgs         []string `json:"fork_args,omitempty"`
	ResumeLatestArgs []string `json:"resume_latest_args,omitempty"`
}

// Seeds are the built-in presets.
func Seeds() []SeedPreset {
	var doc struct {
		Presets []SeedPreset `json:"presets"`
	}
	if err := json.Unmarshal(seedJSON, &doc); err != nil {
		panic("terminals: presets.seed.json: " + err.Error())
	}
	return doc.Presets
}

// Preset is a fos_term_presets row as the routes serve it (K10 Preset plus
// enabled, builtin and source_id).
type Preset struct {
	ID              uuid.UUID `json:"id"`
	Source          string    `json:"source"`
	SourceID        *string   `json:"source_id"`
	Label           string    `json:"label"`
	Command         string    `json:"command"`
	Args            []string  `json:"args"`
	PromptTransport string    `json:"prompt_transport"`
	PromptArgs      []string  `json:"prompt_args,omitempty"`
	ResumeArgs      []string  `json:"resume_args,omitempty"`
	ForkArgs        []string  `json:"fork_args,omitempty"`
	SessionIDArgs   []string  `json:"session_id_args,omitempty"`
	Enabled         bool      `json:"enabled"`
	Builtin         bool      `json:"builtin"`
}

const presetCols = `id, source, source_id, label, command, args, prompt_transport, prompt_args, resume_args, fork_args, session_id_args, enabled, builtin`

func scanPreset(row pgx.Row) (Preset, error) {
	var p Preset
	var args, pa, ra, fa, sa []byte
	if err := row.Scan(&p.ID, &p.Source, &p.SourceID, &p.Label, &p.Command, &args, &p.PromptTransport, &pa, &ra, &fa, &sa, &p.Enabled, &p.Builtin); err != nil {
		return p, err
	}
	for _, x := range []struct {
		raw []byte
		to  *[]string
	}{{args, &p.Args}, {pa, &p.PromptArgs}, {ra, &p.ResumeArgs}, {fa, &p.ForkArgs}, {sa, &p.SessionIDArgs}} {
		if len(x.raw) > 0 {
			_ = json.Unmarshal(x.raw, x.to)
		}
	}
	if p.Args == nil {
		p.Args = []string{}
	}
	return p, nil
}

// presetArgsRefused reports a field holding an argument on S's list.
func presetArgsRefused(command string, lists ...[]string) bool {
	if RejectArg(command) {
		return true
	}
	for _, l := range lists {
		for _, a := range l {
			if RejectArg(a) {
				return true
			}
		}
	}
	return false
}

var errBypass = &platform.Error{Status: http.StatusUnprocessableEntity, Code: "invalid", Reason: "bypass_flag",
	Message: "This preset loosens the harness's own permission checks, so FounderOS won't keep it."}

func jsonArg(l []string) any {
	if l == nil {
		return nil
	}
	b, _ := json.Marshal(l)
	return b
}

// ensureSeeds writes the 19 built-in presets into the current workspace
// once (the seed's unique index makes a second writer a no-op).
func ensureSeeds(ctx context.Context, tx pgx.Tx, userID string) error {
	var n int
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM fos_term_presets WHERE source = 'seed'`).Scan(&n); err != nil {
		return err
	}
	if n > 0 {
		return nil
	}
	for _, s := range Seeds() {
		if presetArgsRefused(s.Command, s.Args, s.PromptArgs, s.ResumeArgs, s.ForkArgs, s.SessionIDArgs) {
			continue // never seeded with a loosening argument
		}
		if _, err := tx.Exec(ctx, `INSERT INTO fos_term_presets (id, workspace_id, source, source_id, label, command, args, prompt_transport, prompt_args, resume_args, fork_args, session_id_args, builtin, created_by)
			VALUES ($1, current_setting('app.workspace_id')::uuid, 'seed', $2, $3, $4, $5, $6, $7, $8, $9, $10, true, $11)
			ON CONFLICT DO NOTHING`,
			newID(), s.ID, s.Label, s.Command, jsonArg(append([]string{}, s.Args...)), s.PromptTransport,
			jsonArg(s.PromptArgs), jsonArg(s.ResumeArgs), jsonArg(s.ForkArgs), jsonArg(s.SessionIDArgs), userID); err != nil {
			return err
		}
	}
	return nil
}

func (h *handlers) listPresets(c *gin.Context) {
	cl, ok := h.caller(c)
	if !ok {
		return
	}
	out := []Preset{}
	err := h.s.tx(c.Request.Context(), func(ctx context.Context, tx pgx.Tx) error {
		if !cl.demo {
			if err := ensureSeeds(ctx, tx, cl.userID); err != nil {
				return err
			}
		}
		rows, err := tx.Query(ctx, `SELECT `+presetCols+` FROM fos_term_presets ORDER BY builtin DESC, lower(label), id`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			p, err := scanPreset(rows)
			if err != nil {
				return err
			}
			out = append(out, p)
		}
		return rows.Err()
	})
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

type presetBody struct {
	Label           *string  `json:"label"`
	Command         *string  `json:"command"`
	Args            []string `json:"args"`
	PromptTransport *string  `json:"prompt_transport"`
	PromptArgs      []string `json:"prompt_args"`
	ResumeArgs      []string `json:"resume_args"`
	ForkArgs        []string `json:"fork_args"`
	SessionIDArgs   []string `json:"session_id_args"`
	Enabled         *bool    `json:"enabled"`
}

func argsOK(l []string, max int) bool {
	if len(l) > max {
		return false
	}
	for _, a := range l {
		if len(a) > 512 || strings.ContainsRune(a, 0) {
			return false
		}
	}
	return true
}

func (b presetBody) check(create bool) error {
	if create && (b.Label == nil || b.Command == nil) {
		return invalid("A preset has a label and a command.")
	}
	if b.Label != nil && !plainText(*b.Label, 80) {
		return invalid("A label is plain text, 1 to 80 characters.")
	}
	if b.Command != nil {
		cmd := *b.Command
		if cmd == "" || len(cmd) > 256 || strings.ContainsAny(cmd, " \t\n;&|`$<>(){}*?!\"'\\\x00") {
			return invalid("A command is a program name or an absolute path, nothing else.")
		}
	}
	if b.PromptTransport != nil && *b.PromptTransport != "argument" && *b.PromptTransport != "stdin" {
		return invalid("The prompt transport is argument or stdin.")
	}
	if !argsOK(b.Args, 32) || !argsOK(b.PromptArgs, 16) || !argsOK(b.ResumeArgs, 16) || !argsOK(b.ForkArgs, 16) || !argsOK(b.SessionIDArgs, 16) {
		return invalid("Arguments are at most 32 (16 for the others) strings of at most 512 characters.")
	}
	cmd := ""
	if b.Command != nil {
		cmd = *b.Command
	}
	if presetArgsRefused(cmd, b.Args, b.PromptArgs, b.ResumeArgs, b.ForkArgs, b.SessionIDArgs) {
		return errBypass
	}
	return nil
}

// needOperator is the gate on preset writes: local operator mode, never a
// demo workspace. Presets aren't tied to a machine.
func (c caller) needOperator() error {
	switch {
	case c.demo:
		return errDemo
	case !c.operator:
		return errOperator
	}
	return nil
}

func (h *handlers) createPreset(c *gin.Context) {
	cl, ok := h.caller(c)
	if !ok {
		return
	}
	if err := cl.needOperator(); err != nil {
		platform.Fail(c, err)
		return
	}
	var b presetBody
	if err := bind(c, 16<<10, &b); err != nil {
		platform.Fail(c, err)
		return
	}
	if err := b.check(true); err != nil {
		platform.Fail(c, err)
		return
	}
	transport := "argument"
	if b.PromptTransport != nil {
		transport = *b.PromptTransport
	}
	args := b.Args
	if args == nil {
		args = []string{}
	}
	var p Preset
	err := h.s.tx(c.Request.Context(), func(ctx context.Context, tx pgx.Tx) error {
		var err error
		p, err = scanPreset(tx.QueryRow(ctx, `INSERT INTO fos_term_presets (id, workspace_id, source, label, command, args, prompt_transport, prompt_args, resume_args, fork_args, session_id_args, created_by)
			VALUES ($1, current_setting('app.workspace_id')::uuid, 'manual', $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING `+presetCols,
			newID(), strings.TrimSpace(*b.Label), *b.Command, jsonArg(args), transport, jsonArg(b.PromptArgs), jsonArg(b.ResumeArgs), jsonArg(b.ForkArgs), jsonArg(b.SessionIDArgs), cl.userID))
		return err
	})
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusCreated, p)
}

func (h *handlers) patchPreset(c *gin.Context) {
	cl, ok := h.caller(c)
	if !ok {
		return
	}
	id, err := idParam(c)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	// The body's problems answer only after the preset is found (another
	// workspace's id is 404 whatever the body) and the caller is the operator.
	var b presetBody
	bodyErr := bind(c, 16<<10, &b)
	if bodyErr == nil {
		bodyErr = b.check(false)
	}
	var p Preset
	err = h.s.tx(c.Request.Context(), func(ctx context.Context, tx pgx.Tx) error {
		cur, err := scanPreset(tx.QueryRow(ctx, `SELECT `+presetCols+` FROM fos_term_presets WHERE id = $1 FOR UPDATE`, id))
		if err == pgx.ErrNoRows {
			return platform.NotFound()
		}
		if err != nil {
			return err
		}
		// Another workspace's preset is 404 above; this one needs the operator.
		if err := cl.needOperator(); err != nil {
			return err
		}
		if bodyErr != nil {
			return bodyErr
		}
		// A built-in preset can be switched off or on, not rewritten.
		if cur.Builtin && (b.Label != nil || b.Command != nil || b.Args != nil || b.PromptTransport != nil || b.PromptArgs != nil || b.ResumeArgs != nil || b.ForkArgs != nil || b.SessionIDArgs != nil) {
			return invalid("A built-in preset can only be switched on or off.")
		}
		set := func(col string, v any) error {
			_, err := tx.Exec(ctx, `UPDATE fos_term_presets SET `+col+` = $2 WHERE id = $1`, id, v)
			return err
		}
		for _, u := range []struct {
			col string
			on  bool
			v   any
		}{
			{"label", b.Label != nil, func() any {
				if b.Label != nil {
					return strings.TrimSpace(*b.Label)
				}
				return nil
			}()},
			{"command", b.Command != nil, b.Command},
			{"args", b.Args != nil, jsonArg(b.Args)},
			{"prompt_transport", b.PromptTransport != nil, b.PromptTransport},
			{"prompt_args", b.PromptArgs != nil, jsonArg(b.PromptArgs)},
			{"resume_args", b.ResumeArgs != nil, jsonArg(b.ResumeArgs)},
			{"fork_args", b.ForkArgs != nil, jsonArg(b.ForkArgs)},
			{"session_id_args", b.SessionIDArgs != nil, jsonArg(b.SessionIDArgs)},
			{"enabled", b.Enabled != nil, b.Enabled},
		} {
			if u.on {
				if err := set(u.col, u.v); err != nil {
					return err
				}
			}
		}
		p, err = scanPreset(tx.QueryRow(ctx, `SELECT `+presetCols+` FROM fos_term_presets WHERE id = $1`, id))
		return err
	})
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, p)
}

func (h *handlers) deletePreset(c *gin.Context) {
	cl, ok := h.caller(c)
	if !ok {
		return
	}
	id, err := idParam(c)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	err = h.s.tx(c.Request.Context(), func(ctx context.Context, tx pgx.Tx) error {
		var builtin bool
		if err := tx.QueryRow(ctx, `SELECT builtin FROM fos_term_presets WHERE id = $1`, id).Scan(&builtin); err == pgx.ErrNoRows {
			return platform.NotFound()
		} else if err != nil {
			return err
		}
		if err := cl.needOperator(); err != nil {
			return err
		}
		if builtin {
			return invalid("A built-in preset can be switched off, not deleted.")
		}
		_, err := tx.Exec(ctx, `DELETE FROM fos_term_presets WHERE id = $1`, id)
		return err
	})
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}
