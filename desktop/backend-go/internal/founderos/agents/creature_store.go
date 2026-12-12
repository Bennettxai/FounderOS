package agents

import (
	"context"
	"errors"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// fos_agent_creatures SQL (migration 330). Every function takes the tx that
// platform.WithWorkspaceTx opened, so RLS applies as fos_app.

// creatureSubject is what the family rule needs about an agent.
type creatureSubject struct {
	id          uuid.UUID
	name        string
	builtinKey  string
	slot        int
	colourToken string
}

// getCreatureSubject reads the agent, its department's dial slot (its index
// in the workspace by position, then id) and colour token. Another
// workspace's agent is pgx.ErrNoRows (RLS).
func getCreatureSubject(ctx context.Context, tx pgx.Tx, agentID uuid.UUID) (creatureSubject, error) {
	var s creatureSubject
	var key, tok *string
	var slot *int
	err := tx.QueryRow(ctx, `
		SELECT a.id, a.name, a.builtin_key, d.colour_token,
		       CASE WHEN d.id IS NULL THEN NULL ELSE
		         (SELECT count(*)::int FROM fos_departments d2
		           WHERE d2.workspace_id = d.workspace_id AND (d2.position, d2.id) < (d.position, d.id)) END
		FROM fos_agents a
		LEFT JOIN fos_departments d ON d.id = a.department_id
		WHERE a.id = $1`, agentID).Scan(&s.id, &s.name, &key, &tok, &slot)
	if err != nil {
		return s, err
	}
	s.slot = -1
	if slot != nil {
		s.slot = *slot
	}
	if key != nil {
		s.builtinKey = *key
	}
	if tok != nil {
		s.colourToken = *tok
	}
	return s, nil
}

// getCreatureRow is the agent's stored creature, or nil.
func getCreatureRow(ctx context.Context, tx pgx.Tx, agentID uuid.UUID) (*creatureRow, error) {
	var r creatureRow
	var sw *int16
	err := tx.QueryRow(ctx, `SELECT seed, swatch, migrated_from FROM fos_agent_creatures WHERE agent_id = $1`, agentID).Scan(&r.seed, &sw, &r.migratedFrom)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if sw != nil {
		v := int(*sw)
		r.swatch = &v
	}
	return &r, nil
}

// upsertCreatureRow stores a picked swatch; a pick replaces any carried-over
// 2.1 choice (migrated_from goes), so the source becomes "chosen".
func upsertCreatureRow(ctx context.Context, tx pgx.Tx, ws, agentID uuid.UUID, seed uint32, swatch int, by string) error {
	_, err := tx.Exec(ctx, `
		INSERT INTO fos_agent_creatures (workspace_id, agent_id, seed, swatch, migrated_from, chosen_by)
		VALUES ($1, $2, $3, $4, NULL, $5)
		ON CONFLICT (agent_id) DO UPDATE SET seed = EXCLUDED.seed, swatch = EXCLUDED.swatch,
			migrated_from = NULL, chosen_by = EXCLUDED.chosen_by, chosen_at = now()`,
		ws, agentID, int64(seed), int16(swatch), by)
	return err
}

// deleteCreatureRow goes back to the default.
func deleteCreatureRow(ctx context.Context, tx pgx.Tx, agentID uuid.UUID) error {
	_, err := tx.Exec(ctx, `DELETE FROM fos_agent_creatures WHERE agent_id = $1`, agentID)
	return err
}

// unseededCarryOvers are the carried-over rows whose seed is still 0.
func unseededCarryOvers(ctx context.Context, tx pgx.Tx) ([]uuid.UUID, error) {
	rows, err := tx.Query(ctx, `SELECT agent_id FROM fos_agent_creatures WHERE migrated_from LIKE 'avatar:%' AND seed = 0`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []uuid.UUID
	for rows.Next() {
		var id uuid.UUID
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

// setCarryOverSeed sets one carried-over row's seed, only while it is still 0.
func setCarryOverSeed(ctx context.Context, tx pgx.Tx, agentID uuid.UUID, seed uint32) (bool, error) {
	tag, err := tx.Exec(ctx, `UPDATE fos_agent_creatures SET seed = $2 WHERE agent_id = $1 AND seed = 0 AND migrated_from LIKE 'avatar:%'`, agentID, int64(seed))
	return tag.RowsAffected() == 1, err
}
