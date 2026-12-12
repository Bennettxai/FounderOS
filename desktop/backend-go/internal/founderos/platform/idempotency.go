package platform

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net/http"
	"regexp"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
)

// IdempotencyHeader is the §6.3 header.
const IdempotencyHeader = "Idempotency-Key"

// IdempotencyTTL is how long a stored result replays (§6.3: 24 h).
const IdempotencyTTL = 24 * time.Hour

const maxStoredBody = 1 << 20

var idemKeyPattern = regexp.MustCompile(`^[\x21-\x7e]{1,255}$`)

// Idempotent replays the stored result for a repeated Idempotency-Key on the
// same route in the same workspace (§6.3). Every create and every money
// action declares it (RouteOpt.Idempotent). Without the header it does
// nothing. A key reused with a different body is a 409; a key whose first
// request is still running is a 409. 5xx and 429 results aren't stored, so a
// retry can run again.
func Idempotent(d *Deps) gin.HandlerFunc {
	return func(c *gin.Context) {
		key := c.GetHeader(IdempotencyHeader)
		if key == "" {
			c.Next()
			return
		}
		if !idemKeyPattern.MatchString(key) {
			Fail(c, BadRequest("invalid_idempotency_key", "Idempotency-Key must be 1 to 255 visible ASCII characters."))
			return
		}
		s, ok := ScopeFrom(c.Request.Context())
		if !ok {
			Fail(c, Internal(ErrNoScope))
			return
		}
		body, err := io.ReadAll(c.Request.Body)
		if err != nil {
			Fail(c, BadRequest("unreadable_body", "The request body couldn't be read."))
			return
		}
		c.Request.Body = io.NopCloser(bytes.NewReader(body))
		sum := sha256.Sum256(body)
		hash := hex.EncodeToString(sum[:])
		route := c.Request.Method + " " + c.Request.URL.Path
		ctx := c.Request.Context()

		var claimed bool
		var rec idemRecord
		err = WithWorkspaceTx(ctx, d.DB, func(ctx context.Context, tx pgx.Tx) error {
			var err error
			claimed, rec, err = claimIdempotency(ctx, tx, s.WorkspaceID, key, route, hash, IdempotencyTTL)
			return err
		})
		if err != nil {
			Fail(c, Internal(err))
			return
		}
		if !claimed {
			switch {
			case rec.requestHash != hash:
				Fail(c, Conflict("idempotency_key_reused", "This Idempotency-Key was already used for a different request."))
			case rec.status == 0:
				Fail(c, Conflict("idempotency_in_progress", "The first request with this Idempotency-Key is still running."))
			default:
				ct := rec.contentType
				if ct == "" {
					ct = "application/json; charset=utf-8"
				}
				c.Header("Idempotent-Replayed", "true")
				c.Data(rec.status, ct, rec.body)
				c.Abort()
			}
			return
		}

		w := &captureWriter{ResponseWriter: c.Writer}
		c.Writer = w
		c.Next()

		status := w.Status()
		keep := status < 500 && status != http.StatusTooManyRequests && !w.overflow
		err = WithWorkspaceTx(context.WithoutCancel(ctx), d.DB, func(ctx context.Context, tx pgx.Tx) error {
			if keep {
				return saveIdempotency(ctx, tx, key, route, status, w.Header().Get("Content-Type"), w.buf.Bytes())
			}
			return dropIdempotency(ctx, tx, key, route)
		})
		if err != nil {
			d.Log.Error("fos idempotency: store result", "err", err, "route", route)
		}
	}
}

type captureWriter struct {
	gin.ResponseWriter
	buf      bytes.Buffer
	overflow bool
}

func (w *captureWriter) Write(b []byte) (int, error) {
	if !w.overflow {
		if w.buf.Len()+len(b) > maxStoredBody {
			w.overflow = true
			w.buf.Reset()
		} else {
			w.buf.Write(b)
		}
	}
	return w.ResponseWriter.Write(b)
}

func (w *captureWriter) WriteString(s string) (int, error) { return w.Write([]byte(s)) }
