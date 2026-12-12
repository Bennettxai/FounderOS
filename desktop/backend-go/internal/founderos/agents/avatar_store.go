package agents

import (
	"context"
	"errors"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// fos_agent_avatars SQL (migration 235). Every function takes the tx that
// platform.WithWorkspaceTx opened, so RLS applies as fos_app.

// storedAvatar is one fos_agent_avatars row: someone's choice.
type storedAvatar struct {
	character, palette string
	accessory          *string
	version            int
}

func (r storedAvatar) avatar() AgentAvatar {
	return AgentAvatar{Character: r.character, Palette: r.palette, Accessory: r.accessory, Chosen: true, CatalogVersion: r.version}
}

// getAvatarRow is the agent's stored choice, or nil when nobody chose.
func getAvatarRow(ctx context.Context, tx pgx.Tx, agentID uuid.UUID) (*storedAvatar, error) {
	var r storedAvatar
	err := tx.QueryRow(ctx, `SELECT "character", palette, accessory, catalog_version FROM fos_agent_avatars WHERE agent_id = $1`, agentID).
		Scan(&r.character, &r.palette, &r.accessory, &r.version)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &r, nil
}

// avatarRows is every stored choice in the workspace, by agent.
func avatarRows(ctx context.Context, tx pgx.Tx) (map[uuid.UUID]storedAvatar, error) {
	rows, err := tx.Query(ctx, `SELECT agent_id, "character", palette, accessory, catalog_version FROM fos_agent_avatars`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[uuid.UUID]storedAvatar{}
	for rows.Next() {
		var id uuid.UUID
		var r storedAvatar
		if err := rows.Scan(&id, &r.character, &r.palette, &r.accessory, &r.version); err != nil {
			return nil, err
		}
		out[id] = r
	}
	return out, rows.Err()
}

// upsertAvatarRow stores a choice (one row per agent).
func upsertAvatarRow(ctx context.Context, tx pgx.Tx, ws, agentID uuid.UUID, in AvatarInput, version int, by string) (storedAvatar, error) {
	var r storedAvatar
	err := tx.QueryRow(ctx, `
		INSERT INTO fos_agent_avatars (workspace_id, agent_id, "character", palette, accessory, catalog_version, chosen_by)
		VALUES ($1, $2, $3, $4, $5, $6, $7)
		ON CONFLICT (agent_id) DO UPDATE SET "character" = EXCLUDED."character", palette = EXCLUDED.palette,
			accessory = EXCLUDED.accessory, catalog_version = EXCLUDED.catalog_version,
			chosen_by = EXCLUDED.chosen_by, chosen_at = now()
		RETURNING "character", palette, accessory, catalog_version`,
		ws, agentID, in.Character, in.Palette, in.Accessory, version, by).
		Scan(&r.character, &r.palette, &r.accessory, &r.version)
	return r, err
}

// deleteAvatarRow removes the agent's choice, if any.
func deleteAvatarRow(ctx context.Context, tx pgx.Tx, agentID uuid.UUID) error {
	_, err := tx.Exec(ctx, `DELETE FROM fos_agent_avatars WHERE agent_id = $1`, agentID)
	return err
}

// avatarFor is what a is drawn with: its stored row, else its default.
func avatarFor(a Agent, row *storedAvatar) AgentAvatar {
	if row != nil {
		return row.avatar()
	}
	key := ""
	if a.BuiltinKey != nil {
		key = *a.BuiltinKey
	}
	return DefaultAvatar(a.ID.String(), key)
}

// withAvatar fills a.Avatar (the agent read path: GET, PATCH, create).
func withAvatar(ctx context.Context, tx pgx.Tx, a *Agent) error {
	row, err := getAvatarRow(ctx, tx, a.ID)
	if err != nil {
		return err
	}
	a.Avatar = avatarFor(*a, row)
	return nil
}

// withAvatars fills Avatar on every agent in list (the roster and Works with).
func withAvatars(ctx context.Context, tx pgx.Tx, list []Agent) error {
	rows, err := avatarRows(ctx, tx)
	if err != nil {
		return err
	}
	for i := range list {
		var row *storedAvatar
		if r, ok := rows[list[i].ID]; ok {
			row = &r
		}
		list[i].Avatar = avatarFor(list[i], row)
	}
	return nil
}
