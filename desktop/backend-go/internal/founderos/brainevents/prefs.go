package brainevents

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// The Instrument's per-person settings (B-73, migration 331): Calm, Show
// all documents and the last level, per user per workspace. Each person
// reads and writes only their own row.

// The levels (B §5).
const (
	LevelDial       = "dial"
	LevelDepartment = "department"
	LevelDocuments  = "documents"
)

// InstrumentEnv is CR83's switch: the Instrument Brain and the creatures
// ship off until Brody approves the look-dev sheet; then the default flips.
const InstrumentEnv = "FOS_INSTRUMENT"

// InstrumentOn reports FOS_INSTRUMENT=on (anything else, unset included, is off).
func InstrumentOn() bool { return strings.EqualFold(strings.TrimSpace(os.Getenv(InstrumentEnv)), "on") }

// Prefs is GET and PUT /instrument/prefs. instrument says whether the
// Instrument is on for this server (FOS_INSTRUMENT, CR83); the web shows
// 2.1's Brain while it is off.
type Prefs struct {
	Calm        bool    `json:"calm"`
	ShowAllDocs bool    `json:"show_all_docs"`
	LastLevel   *string `json:"last_level"`
	Instrument  string  `json:"instrument"`
}

func instrumentState() string {
	if InstrumentOn() {
		return "on"
	}
	return "off"
}

// PrefsPatch is PUT's body: every field optional; last_level null clears it.
type PrefsPatch struct {
	Calm        *bool           `json:"calm"`
	ShowAllDocs *bool           `json:"show_all_docs"`
	LastLevel   json.RawMessage `json:"last_level"`
}

func registerPrefs(r *gin.RouterGroup, d *platform.Deps, s *Service) {
	type rt = platform.R
	g := r.Group("/instrument")
	for _, x := range []struct {
		r rt
		h gin.HandlerFunc
	}{
		{rt{Method: http.MethodGet, Path: "/prefs", Perm: "instrument.prefs.read", Min: platform.RoleMember, Class: platform.ClassRead}, s.getPrefs},
		{rt{Method: http.MethodPut, Path: "/prefs", Perm: "instrument.prefs.update", Min: platform.RoleMember, Class: platform.ClassWrite}, s.putPrefs},
	} {
		x.r.Module = Module
		d.Routes.Route(g, x.r, x.h)
	}
}

func userOf(ctx context.Context) (platform.Scope, error) {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return sc, platform.ErrNoScope
	}
	if sc.UserID == "" {
		return sc, platform.Forbidden("user_required", "Only a person has Instrument settings.")
	}
	return sc, nil
}

// GetPrefs is the caller's own row, or the defaults when there is none.
func (s *Service) GetPrefs(ctx context.Context) (Prefs, error) {
	sc, err := userOf(ctx)
	if err != nil {
		return Prefs{}, err
	}
	p := Prefs{Instrument: instrumentState()}
	err = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		err := tx.QueryRow(ctx, `SELECT calm, show_all_docs, last_level FROM fos_instrument_prefs WHERE workspace_id = $1 AND user_id = $2`,
			sc.WorkspaceID, sc.UserID).Scan(&p.Calm, &p.ShowAllDocs, &p.LastLevel)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		return err
	})
	return p, err
}

// PutPrefs merges patch into the caller's own row and returns it.
func (s *Service) PutPrefs(ctx context.Context, patch PrefsPatch) (Prefs, error) {
	sc, err := userOf(ctx)
	if err != nil {
		return Prefs{}, err
	}
	setLevel, level := false, (*string)(nil)
	if len(patch.LastLevel) > 0 {
		setLevel = true
		if string(patch.LastLevel) != "null" {
			var v string
			if json.Unmarshal(patch.LastLevel, &v) != nil || (v != LevelDial && v != LevelDepartment && v != LevelDocuments) {
				return Prefs{}, platform.BadRequest("invalid", "last_level is dial, department, documents or null.")
			}
			level = &v
		}
	}
	cur, err := s.GetPrefs(ctx)
	if err != nil {
		return Prefs{}, err
	}
	if patch.Calm != nil {
		cur.Calm = *patch.Calm
	}
	if patch.ShowAllDocs != nil {
		cur.ShowAllDocs = *patch.ShowAllDocs
	}
	if setLevel {
		cur.LastLevel = level
	}
	err = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `
			INSERT INTO fos_instrument_prefs (workspace_id, user_id, calm, show_all_docs, last_level, updated_at)
			VALUES ($1, $2, $3, $4, $5, $6)
			ON CONFLICT (workspace_id, user_id) DO UPDATE SET calm = EXCLUDED.calm, show_all_docs = EXCLUDED.show_all_docs,
				last_level = EXCLUDED.last_level, updated_at = EXCLUDED.updated_at`,
			sc.WorkspaceID, sc.UserID, cur.Calm, cur.ShowAllDocs, cur.LastLevel, s.now().UTC().Truncate(time.Microsecond))
		return err
	})
	return cur, err
}

func (s *Service) getPrefs(c *gin.Context) {
	p, err := s.GetPrefs(c.Request.Context())
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, p)
}

func (s *Service) putPrefs(c *gin.Context) {
	var patch PrefsPatch
	if err := json.NewDecoder(http.MaxBytesReader(c.Writer, c.Request.Body, 4<<10)).Decode(&patch); err != nil {
		platform.Fail(c, platform.BadRequest("invalid", "The body is {calm?, show_all_docs?, last_level?}."))
		return
	}
	p, err := s.PutPrefs(c.Request.Context(), patch)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, p)
}
