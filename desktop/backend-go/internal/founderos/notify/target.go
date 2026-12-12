package notify

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/rhl/businessos-backend/internal/database/sqlc"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// GET /api/v1/fos/notifications/:id/target (W14-24). The service worker
// opens /n/<id> on a push tap, because upstream's push payload names "/"
// for every FounderOS notification; that page calls this, which answers the
// notification's own link and marks it read.

// Register mounts the notifier's route.
func Register(r *gin.RouterGroup, d *platform.Deps) {
	s := From(d)
	if s == nil {
		return
	}
	d.Routes.Route(r, platform.R{Method: http.MethodGet, Path: "/notifications/:id/target", Perm: "phone.notification_target.read",
		Module: "phone", Min: platform.RoleMember, Class: platform.ClassRead}, s.handleTarget)
}

// SafeHref returns href when it is a same-origin path (one leading slash,
// never two, no backslash, no control characters), else "/".
func SafeHref(href string) string {
	h := strings.TrimSpace(href)
	if !strings.HasPrefix(h, "/") || strings.HasPrefix(h, "//") || strings.ContainsAny(h, "\\\r\n\t\x00") {
		return "/"
	}
	return h
}

// Target reads the caller's own notification, marks it read and returns
// where it goes. Anyone else's, or an unknown id, is not found.
func (s *Service) Target(c *gin.Context, id uuid.UUID) (string, error) {
	sc, ok := platform.ScopeFrom(c.Request.Context())
	if !ok || sc.UserID == "" {
		return "", platform.NotFound()
	}
	p := s.pool()
	if p == nil {
		return "", platform.NotConfigured("The database", "")
	}
	q := sqlc.New(p)
	n, err := q.GetNotification(c.Request.Context(), sqlc.GetNotificationParams{ID: pgtype.UUID{Bytes: id, Valid: true}, UserID: sc.UserID})
	if errors.Is(err, pgx.ErrNoRows) {
		return "", platform.NotFound()
	}
	if err != nil {
		return "", err
	}
	var meta struct {
		Href string `json:"href"`
	}
	_ = json.Unmarshal(n.Metadata, &meta)
	if n.IsRead == nil || !*n.IsRead {
		if _, err := q.MarkNotificationAsRead(c.Request.Context(), sqlc.MarkNotificationAsReadParams{ID: pgtype.UUID{Bytes: id, Valid: true}, UserID: sc.UserID}); err != nil {
			return "", err
		}
	}
	return SafeHref(meta.Href), nil
}

func (s *Service) handleTarget(c *gin.Context) {
	id, err := uuid.Parse(c.Param("id"))
	if err != nil {
		// An id that can't exist is the same answer as anyone else's: not found.
		platform.Fail(c, platform.NotFound())
		return
	}
	href, err := s.Target(c, id)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"href": href})
}
