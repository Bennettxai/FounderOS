package connections

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
)

// All SQL for the module. Every function runs inside platform.WithWorkspaceTx
// (as fos_app, with app.workspace_id set), so RLS binds each query.

type statusKey struct {
	slug, capability, subject string
}

func keyOf(r StatusRow) statusKey {
	k := statusKey{slug: r.Slug, capability: r.Capability}
	if r.SubjectUserID != nil {
		k.subject = *r.SubjectUserID
	}
	return k
}

const statusCols = `slug, capability, subject_user_id, ok, checked_at, ok_at, cred_fp, latency_ms, http_status,
	error_code, detail, degraded, warnings, meta, fake`

func scanStatus(row pgx.Row) (StatusRow, error) {
	var r StatusRow
	var warnings, meta []byte
	err := row.Scan(&r.Slug, &r.Capability, &r.SubjectUserID, &r.OK, &r.CheckedAt, &r.OKAt, &r.CredFP, &r.LatencyMS, &r.HTTPStatus,
		&r.ErrorCode, &r.Detail, &r.Degraded, &warnings, &meta, &r.Fake)
	if err != nil {
		return r, err
	}
	_ = json.Unmarshal(warnings, &r.Warnings)
	_ = json.Unmarshal(meta, &r.Meta)
	return r, nil
}

// loadStatus reads every status row of the workspace.
func loadStatus(ctx context.Context, tx pgx.Tx) (map[statusKey]StatusRow, error) {
	rows, err := tx.Query(ctx, `SELECT `+statusCols+` FROM fos_connection_status`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[statusKey]StatusRow{}
	for rows.Next() {
		r, err := scanStatus(rows)
		if err != nil {
			return nil, err
		}
		out[keyOf(r)] = r
	}
	return out, rows.Err()
}

// getStatus reads one subject's row (nil when none).
func getStatus(ctx context.Context, tx pgx.Tx, k statusKey) (*StatusRow, error) {
	r, err := scanStatus(tx.QueryRow(ctx, `SELECT `+statusCols+` FROM fos_connection_status
		WHERE slug = $1 AND capability = $2 AND coalesce(subject_user_id, '') = $3`, k.slug, k.capability, k.subject))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &r, nil
}

// putStatus upserts a subject's latest check. ok_at keeps the last success
// when this check failed.
func putStatus(ctx context.Context, tx pgx.Tx, r StatusRow) error {
	warnings, _ := json.Marshal(nonNilStrings(r.Warnings))
	meta, _ := json.Marshal(nonNilMap(r.Meta))
	_, err := tx.Exec(ctx, `
		INSERT INTO fos_connection_status (workspace_id, slug, capability, subject_user_id, ok, checked_at, ok_at, cred_fp,
			latency_ms, http_status, error_code, detail, degraded, warnings, meta, fake)
		VALUES (nullif(current_setting('app.workspace_id', true), '')::uuid, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
		ON CONFLICT (workspace_id, slug, capability, coalesce(subject_user_id, '')) DO UPDATE SET
			ok = EXCLUDED.ok, checked_at = EXCLUDED.checked_at,
			ok_at = CASE WHEN EXCLUDED.ok THEN EXCLUDED.ok_at ELSE fos_connection_status.ok_at END,
			cred_fp = EXCLUDED.cred_fp, latency_ms = EXCLUDED.latency_ms, http_status = EXCLUDED.http_status,
			error_code = EXCLUDED.error_code, detail = EXCLUDED.detail, degraded = EXCLUDED.degraded,
			warnings = EXCLUDED.warnings, meta = EXCLUDED.meta, fake = EXCLUDED.fake`,
		r.Slug, r.Capability, r.SubjectUserID, r.OK, r.CheckedAt, r.OKAt, r.CredFP,
		r.LatencyMS, r.HTTPStatus, r.ErrorCode, r.Detail, r.Degraded, warnings, meta, r.Fake)
	return err
}

func nonNilStrings(s []string) []string {
	if s == nil {
		return []string{}
	}
	return s
}

func nonNilMap(m map[string]any) map[string]any {
	if m == nil {
		return map[string]any{}
	}
	return m
}

// secretRow is one fos_workspace_secrets row, still sealed.
type secretRow struct {
	slug, name  string
	ciphertext  []byte
	nonce       []byte
	keyID       string // W01-SEC-11a
	aadVersion  int16
	last4       *string
	createdBy   *string
	updatedAt   time.Time
	verifiedAt  *time.Time
	verifyError *string
}

// loadSecrets reads every sealed secret of the workspace.
func loadSecrets(ctx context.Context, tx pgx.Tx) ([]secretRow, error) {
	rows, err := tx.Query(ctx, `SELECT slug, name, ciphertext, nonce, key_id, aad_version, last4, created_by, updated_at, verified_at, verify_error
		FROM fos_workspace_secrets`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []secretRow
	for rows.Next() {
		var r secretRow
		if err := rows.Scan(&r.slug, &r.name, &r.ciphertext, &r.nonce, &r.keyID, &r.aadVersion, &r.last4, &r.createdBy, &r.updatedAt, &r.verifiedAt, &r.verifyError); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// clearLast4 applies the last 4 rule at rest: a value under 12 characters
// keeps no last 4 at all.
func clearLast4(ctx context.Context, tx pgx.Tx, slug, name string) error {
	_, err := tx.Exec(ctx, `UPDATE fos_workspace_secrets SET last4 = NULL WHERE slug = $1 AND name = $2`, slug, name)
	return err
}

// markVerified records a check of a workspace-sourced key on its secret rows.
func markVerified(ctx context.Context, tx pgx.Tx, slug string, names []string, ok bool, detail string) error {
	if len(names) == 0 {
		return nil
	}
	var err error
	if ok {
		_, err = tx.Exec(ctx, `UPDATE fos_workspace_secrets SET verified_at = now(), verify_error = NULL WHERE slug = $1 AND name = ANY($2)`, slug, names)
	} else {
		_, err = tx.Exec(ctx, `UPDATE fos_workspace_secrets SET verify_error = $3 WHERE slug = $1 AND name = ANY($2)`, slug, names, detail)
	}
	return err
}

// configRow is one fos_connection_config row.
type configRow struct {
	slug, name, value string
	updatedBy         *string
	updatedAt         time.Time
}

func loadConfig(ctx context.Context, tx pgx.Tx) ([]configRow, error) {
	rows, err := tx.Query(ctx, `SELECT slug, name, value, updated_by, updated_at FROM fos_connection_config`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []configRow
	for rows.Next() {
		var r configRow
		if err := rows.Scan(&r.slug, &r.name, &r.value, &r.updatedBy, &r.updatedAt); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func putConfig(ctx context.Context, tx pgx.Tx, slug, name, value, by string) error {
	_, err := tx.Exec(ctx, `
		INSERT INTO fos_connection_config (workspace_id, slug, name, value, updated_by)
		VALUES (nullif(current_setting('app.workspace_id', true), '')::uuid, $1, $2, $3, nullif($4, ''))
		ON CONFLICT (workspace_id, slug, name) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by`,
		slug, name, value, by)
	return err
}

func deleteConfig(ctx context.Context, tx pgx.Tx, slug, name string) error {
	_, err := tx.Exec(ctx, `DELETE FROM fos_connection_config WHERE slug = $1 AND name = $2`, slug, name)
	return err
}

func deleteSecret(ctx context.Context, tx pgx.Tx, slug, name string) (bool, error) {
	tag, err := tx.Exec(ctx, `DELETE FROM fos_workspace_secrets WHERE slug = $1 AND name = $2`, slug, name)
	return tag.RowsAffected() > 0, err
}

// connectionMembers lists the workspace members connected to an upstream
// OAuth provider (a SECURITY DEFINER read of upstream's user_integrations).
func connectionMembers(ctx context.Context, tx pgx.Tx, provider string) ([]string, error) {
	rows, err := tx.Query(ctx, `SELECT fos_connection_members($1)`, provider)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

// userNames maps user ids to a display name (name, else email).
func userNames(ctx context.Context, tx pgx.Tx, ids []string) (map[string]string, error) {
	out := map[string]string{}
	if len(ids) == 0 {
		return out, nil
	}
	rows, err := tx.Query(ctx, `SELECT u.id, coalesce(nullif(u.name, ''), u.email) FROM "user" u
		JOIN workspace_members wm ON wm.user_id = u.id AND wm.workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid
		WHERE u.id = ANY($1)`, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id, name string
		if err := rows.Scan(&id, &name); err != nil {
			return nil, err
		}
		out[id] = name
	}
	return out, rows.Err()
}
