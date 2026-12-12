package funnel

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Every query runs inside platform.WithWorkspaceTx (RLS scopes it to the
// workspace); none names a workspace id it wasn't given by the scope.

// ---- settings ----

type settingsRow struct {
	order     []string
	fields    map[string][]LikelihoodField
	updatedBy *string
	updatedAt *time.Time
	found     bool
}

func loadSettings(ctx context.Context, tx pgx.Tx) (settingsRow, error) {
	var r settingsRow
	var raw []byte
	var at time.Time
	err := tx.QueryRow(ctx, `SELECT source_order, likelihood_fields, updated_by, updated_at FROM fos_funnel_settings`).
		Scan(&r.order, &raw, &r.updatedBy, &at)
	if errors.Is(err, pgx.ErrNoRows) {
		return settingsRow{order: []string{SourceAttio, SourceGHL, SourceBusinessCRM}, fields: map[string][]LikelihoodField{}}, nil
	}
	if err != nil {
		return r, err
	}
	r.found, r.updatedAt = true, &at
	r.fields = map[string][]LikelihoodField{}
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &r.fields)
	}
	return r, nil
}

func saveSettings(ctx context.Context, tx pgx.Tx, ws uuid.UUID, order []string, fields map[string][]LikelihoodField, by string) error {
	raw, err := json.Marshal(fields)
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `
		INSERT INTO fos_funnel_settings (workspace_id, source_order, likelihood_fields, updated_by, updated_at)
		VALUES ($1, $2, $3, $4, now())
		ON CONFLICT (workspace_id) DO UPDATE SET source_order = EXCLUDED.source_order,
			likelihood_fields = EXCLUDED.likelihood_fields, updated_by = EXCLUDED.updated_by, updated_at = now()`,
		ws, order, raw, nullIfEmpty(by))
	return err
}

type stageMapRow struct {
	source, external string
	stage            Stage
}

func loadStageMaps(ctx context.Context, tx pgx.Tx) ([]stageMapRow, error) {
	rows, err := tx.Query(ctx, `SELECT source, external_stage, stage FROM fos_funnel_stage_maps ORDER BY source, external_stage`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (stageMapRow, error) {
		var m stageMapRow
		err := r.Scan(&m.source, &m.external, &m.stage)
		return m, err
	})
}

func putStageMap(ctx context.Context, tx pgx.Tx, ws uuid.UUID, source, external string, stage Stage, by string) error {
	if stage == "" {
		_, err := tx.Exec(ctx, `DELETE FROM fos_funnel_stage_maps WHERE source = $1 AND external_stage = $2`, source, external)
		return err
	}
	_, err := tx.Exec(ctx, `
		INSERT INTO fos_funnel_stage_maps (workspace_id, source, external_stage, stage, updated_by, updated_at)
		VALUES ($1, $2, $3, $4, $5, now())
		ON CONFLICT (workspace_id, source, external_stage) DO UPDATE SET stage = EXCLUDED.stage,
			updated_by = EXCLUDED.updated_by, updated_at = now()`,
		ws, source, external, string(stage), nullIfEmpty(by))
	return err
}

// ---- lead magnets ----

const magnetCols = `id, name, offer, live_url, destination, campaign, status, went_live_at, notes, created_by, created_at, updated_at`

func scanMagnet(r pgx.Row) (LeadMagnet, error) {
	var m LeadMagnet
	err := r.Scan(&m.ID, &m.Name, &m.Offer, &m.LiveURL, &m.Destination, &m.Campaign, &m.Status, &m.WentLiveAt, &m.Notes,
		&m.CreatedBy, &m.CreatedAt, &m.UpdatedAt)
	return m, err
}

type magnetCursor struct {
	At time.Time `json:"t"`
	ID uuid.UUID `json:"i"`
}

func listMagnets(ctx context.Context, tx pgx.Tx, status string, limit int, after *magnetCursor) ([]LeadMagnet, error) {
	args := []any{nullIfEmpty(status), limit}
	q := `SELECT ` + magnetCols + ` FROM fos_lead_magnets WHERE ($1::text IS NULL OR status = $1)`
	if after != nil {
		q += ` AND (created_at, id) < ($3, $4)`
		args = append(args, after.At, after.ID)
	}
	q += ` ORDER BY created_at DESC, id DESC LIMIT $2`
	rows, err := tx.Query(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []LeadMagnet
	for rows.Next() {
		m, err := scanMagnet(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

func allMagnets(ctx context.Context, tx pgx.Tx) ([]LeadMagnet, error) {
	return listMagnets(ctx, tx, "", 10000, nil)
}

func getMagnet(ctx context.Context, tx pgx.Tx, id uuid.UUID, forUpdate bool) (LeadMagnet, error) {
	q := `SELECT ` + magnetCols + ` FROM fos_lead_magnets WHERE id = $1`
	if forUpdate {
		q += ` FOR UPDATE`
	}
	return scanMagnet(tx.QueryRow(ctx, q, id))
}

func insertMagnet(ctx context.Context, tx pgx.Tx, ws uuid.UUID, m LeadMagnet) (LeadMagnet, error) {
	return scanMagnet(tx.QueryRow(ctx, `
		INSERT INTO fos_lead_magnets (workspace_id, name, offer, live_url, destination, campaign, status, went_live_at, notes, created_by)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
		RETURNING `+magnetCols,
		ws, m.Name, m.Offer, m.LiveURL, m.Destination, m.Campaign, m.Status, m.WentLiveAt, m.Notes, m.CreatedBy))
}

func updateMagnet(ctx context.Context, tx pgx.Tx, m LeadMagnet) (LeadMagnet, error) {
	return scanMagnet(tx.QueryRow(ctx, `
		UPDATE fos_lead_magnets SET name = $2, offer = $3, live_url = $4, destination = $5, campaign = $6, status = $7,
			went_live_at = $8, notes = $9, updated_at = now()
		WHERE id = $1
		RETURNING `+magnetCols,
		m.ID, m.Name, m.Offer, m.LiveURL, m.Destination, m.Campaign, m.Status, m.WentLiveAt, m.Notes))
}

func deleteMagnet(ctx context.Context, tx pgx.Tx, id uuid.UUID) (bool, error) {
	tag, err := tx.Exec(ctx, `DELETE FROM fos_lead_magnets WHERE id = $1`, id)
	return tag.RowsAffected() > 0, err
}

// ---- daily ----

func upsertDaily(ctx context.Context, tx pgx.Tx, rows []dailyRow) error {
	b := &pgx.Batch{}
	for _, r := range rows {
		b.Queue(`
			INSERT INTO fos_funnel_daily (workspace_id, day, source, stage, lane, count, converted_value_cents)
			VALUES (nullif(current_setting('app.workspace_id', true), '')::uuid, $1, $2, $3, $4, $5, $6)
			ON CONFLICT (workspace_id, day, source, stage, lane) DO UPDATE SET count = EXCLUDED.count,
				converted_value_cents = EXCLUDED.converted_value_cents`,
			r.Day, r.Source, string(r.Stage), r.Lane, r.Count, r.ValueCents)
	}
	return tx.SendBatch(ctx, b).Close()
}

func loadDaily(ctx context.Context, tx pgx.Tx, since time.Time) ([]dailyRow, error) {
	rows, err := tx.Query(ctx, `SELECT to_char(day, 'YYYY-MM-DD'), source, stage, lane, count, converted_value_cents
		FROM fos_funnel_daily WHERE day >= $1 ORDER BY day`, since)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (dailyRow, error) {
		var d dailyRow
		err := r.Scan(&d.Day, &d.Source, &d.Stage, &d.Lane, &d.Count, &d.ValueCents)
		return d, err
	})
}

func nullIfEmpty(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}
