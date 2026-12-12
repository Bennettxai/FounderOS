package studio

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Handlers are thin: parse, call the service, write the answer.

const maxBody = 4 << 20

// body decodes the JSON body into T; an empty body is T's zero value.
func body[T any](c *gin.Context) (T, bool) {
	var v T
	if c.Request.Body == nil {
		return v, true
	}
	b, err := io.ReadAll(io.LimitReader(c.Request.Body, maxBody))
	if err != nil {
		platform.Fail(c, platform.BadRequest("invalid_body", "The request body couldn't be read."))
		return v, false
	}
	if len(bytes.TrimSpace(b)) == 0 {
		return v, true
	}
	if err := json.Unmarshal(b, &v); err != nil {
		platform.Fail(c, platform.BadRequest("invalid_json", "The body isn't valid JSON for this route: "+err.Error()))
		return v, false
	}
	return v, true
}

// pid parses a uuid path param (anything else is a 404).
func pid(c *gin.Context, name string) (uuid.UUID, bool) {
	id, err := uuid.Parse(c.Param(name))
	if err != nil {
		platform.Fail(c, platform.NotFound())
		return uuid.Nil, false
	}
	return id, true
}

// out writes v with status, or the error.
func out(c *gin.Context, status int, v any, err error) {
	if err != nil {
		platform.Fail(c, err)
		return
	}
	if status == http.StatusNoContent {
		c.Status(status)
		return
	}
	if a, ok := v.(accepted); ok {
		c.JSON(http.StatusAccepted, a.v)
		return
	}
	c.JSON(status, v)
}

// accepted makes out answer 202 with v (an approval instead of the result).
type accepted struct{ v any }

func ctxOf(c *gin.Context) context.Context { return c.Request.Context() }

func act(c *gin.Context) actor { return actorFrom(ctxOf(c)) }

func qint(c *gin.Context, name string, def, max int) int {
	v, err := strconv.Atoi(c.Query(name))
	if err != nil || v <= 0 {
		return def
	}
	if max > 0 && v > max {
		return max
	}
	return v
}

func qbool(c *gin.Context, name string) *bool {
	switch strings.ToLower(c.Query(name)) {
	case "1", "true", "yes":
		return ptr(true)
	case "0", "false", "no":
		return ptr(false)
	}
	return nil
}

func quuid(c *gin.Context, name string) (*uuid.UUID, bool) {
	v := strings.TrimSpace(c.Query(name))
	if v == "" {
		return nil, true
	}
	id, err := uuid.Parse(v)
	if err != nil {
		platform.Fail(c, platform.BadRequest("invalid_"+name, name+" isn't an id."))
		return nil, false
	}
	return &id, true
}

// hasRows answers 404 before the handler when a path param's row isn't
// visible in the caller's workspace (so another workspace's id is a 404
// whatever the body says).
func (s *Service) hasRows(params map[string]string) gin.HandlerFunc {
	return func(c *gin.Context) {
		for p, table := range params {
			col := "id"
			switch table {
			case "fos_studio_skills":
				col = "slug"
			case "fos_studio_threads":
				col = "thread_id"
			}
			raw := c.Param(p)
			var arg any = raw
			if col != "slug" {
				id, err := uuid.Parse(raw)
				if err != nil {
					platform.Fail(c, platform.NotFound())
					c.Abort()
					return
				}
				arg = id
			}
			var found bool
			err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
				return tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM `+pgx.Identifier{table}.Sanitize()+` WHERE `+col+` = $1)`, arg).Scan(&found)
			})
			if err != nil {
				platform.Fail(c, err)
				c.Abort()
				return
			}
			if !found {
				platform.Fail(c, platform.NotFound())
				c.Abort()
				return
			}
		}
		c.Next()
	}
}

type workerKey struct{}

// requireProfile is the Studio check behind RequireWorker (§5.1): the
// machine needs an enabled fos_studio_workers profile (404 otherwise).
func (s *Service) requireProfile(c *gin.Context) {
	sc := platform.MustScope(c)
	var w Worker
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		var err error
		w, err = s.workerByComputer(ctx, tx, sc.MachineID)
		return err
	})
	if err != nil || !w.Enabled {
		platform.Fail(c, &platform.Error{Status: 404, Code: "not_a_studio_worker", Message: "This machine has no Studio profile. Register it in Studio."})
		c.Abort()
		return
	}
	c.Request = c.Request.WithContext(context.WithValue(ctxOf(c), workerKey{}, w))
	c.Next()
}

// workerOf is the calling worker's profile (worker routes).
func workerOf(c *gin.Context) Worker {
	w, _ := ctxOf(c).Value(workerKey{}).(Worker)
	return w
}
