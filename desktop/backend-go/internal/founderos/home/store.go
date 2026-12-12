package home

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// SQL for Home's one table (migration 202) and its reads of the platform
// activity log (§6.11: Home reads fos_activity). It always runs inside
// platform.WithWorkspaceTx, so RLS applies; prefs also carry the user
// condition, so a member reads only their own row.

func loadPrefs(ctx context.Context, tx pgx.Tx, userID string) (Prefs, error) {
	p := Prefs{HiddenCards: []string{}}
	err := tx.QueryRow(ctx, `SELECT hidden_cards, tour_done_at FROM fos_home_prefs WHERE user_id = $1`, userID).Scan(&p.HiddenCards, &p.TourDoneAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return Prefs{HiddenCards: []string{}}, nil
	}
	if p.HiddenCards == nil {
		p.HiddenCards = []string{}
	}
	return p, err
}

func savePrefs(ctx context.Context, tx pgx.Tx, ws any, userID string, hidden []string, tourDone *time.Time, setTour bool) (Prefs, error) {
	p := Prefs{}
	err := tx.QueryRow(ctx, `
		INSERT INTO fos_home_prefs (workspace_id, user_id, hidden_cards, tour_done_at, updated_at)
		VALUES ($1, $2, $3, $4, now())
		ON CONFLICT (workspace_id, user_id) DO UPDATE SET
			hidden_cards = EXCLUDED.hidden_cards,
			tour_done_at = CASE WHEN $5 THEN EXCLUDED.tour_done_at ELSE fos_home_prefs.tour_done_at END,
			updated_at = now()
		RETURNING hidden_cards, tour_done_at`, ws, userID, hidden, tourDone, setTour).Scan(&p.HiddenCards, &p.TourDoneAt)
	if p.HiddenCards == nil {
		p.HiddenCards = []string{}
	}
	return p, err
}

// activityRow is one fos_activity row Home reads.
type activityRow struct {
	ID          int64
	At          time.Time
	Type        string
	SubjectKind *string
	SubjectID   *string
	Summary     *string
	Data        json.RawMessage
}

// studioActivity reads Studio's render events (version.created, job.failed)
// newest first, at or after since (zero: any time), up to limit.
func studioActivity(ctx context.Context, tx pgx.Tx, types []string, since time.Time, limit int) ([]activityRow, error) {
	rows, err := tx.Query(ctx, `
		SELECT id, at, type, subject_kind, subject_id, summary, coalesce(data, '{}'::jsonb)
		FROM fos_activity
		WHERE topic = $1 AND type = ANY($2) AND at >= $3
		ORDER BY at DESC, id DESC LIMIT $4`, string(platform.TopicStudio), types, since, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []activityRow
	for rows.Next() {
		var a activityRow
		if err := rows.Scan(&a.ID, &a.At, &a.Type, &a.SubjectKind, &a.SubjectID, &a.Summary, &a.Data); err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

// countStudioActivity counts the same rows by type.
func countStudioActivity(ctx context.Context, tx pgx.Tx, types []string, since time.Time) (map[string]int, error) {
	rows, err := tx.Query(ctx, `
		SELECT type, count(*) FROM fos_activity WHERE topic = $1 AND type = ANY($2) AND at >= $3 GROUP BY type`,
		string(platform.TopicStudio), types, since)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]int{}
	for rows.Next() {
		var t string
		var n int
		if err := rows.Scan(&t, &n); err != nil {
			return nil, err
		}
		out[t] = n
	}
	return out, rows.Err()
}
