package contentlab

import (
	"context"
	"errors"
	"net/http"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Audience is the owned accounts' audience read for Home (W10-29, W04's ask):
// followers, a 30-day series and the change, from the fork's creator
// snapshots. It runs as workspace ws (a job scope when ctx carries none).
// Without the service it answers the not_configured error (IsNotConfigured).
// W04's adapter is contentlab/home_source_w04.go.
func (s *Service) Audience(ctx context.Context, ws uuid.UUID) (Audience, error) {
	if sc, ok := platform.ScopeFrom(ctx); !ok || sc.WorkspaceID != ws {
		ctx = platform.JobScope(ctx, ws, "contentlab.audience")
	}
	var out Audience
	if err := s.json(ctx, http.MethodGet, "/internal/v1/audience", nil, nil, &out); err != nil {
		return Audience{}, err
	}
	if out.Rows == nil {
		out.Rows = []AudienceRow{}
	}
	return out, nil
}

// IsNotConfigured says an error is the Lab's not_configured answer (no service, or its link isn't ready).
func IsNotConfigured(err error) bool {
	var pe *platform.Error
	return errors.As(err, &pe) && pe.Code == "not_configured"
}
