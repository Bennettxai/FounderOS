package studio

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// The store reads rows as JSON (to_jsonb of the select) into the Go shapes
// in types.go, so one query defines one API shape. Every call runs inside
// the caller's WithWorkspaceTx (RLS as fos_app).

// all runs q and decodes every row into T.
func all[T any](ctx context.Context, tx pgx.Tx, q string, args ...any) ([]T, error) {
	rows, err := tx.Query(ctx, `SELECT to_jsonb(x) FROM (`+q+`) x`, args...)
	if err != nil {
		return nil, fmt.Errorf("studio query: %w", err)
	}
	defer rows.Close()
	out := []T{}
	for rows.Next() {
		var raw []byte
		if err := rows.Scan(&raw); err != nil {
			return nil, err
		}
		var v T
		if err := json.Unmarshal(raw, &v); err != nil {
			return nil, fmt.Errorf("studio decode: %w", err)
		}
		out = append(out, v)
	}
	return out, rows.Err()
}

// one runs q and decodes its first row; no row is a 404.
func one[T any](ctx context.Context, tx pgx.Tx, q string, args ...any) (T, error) {
	var v T
	var raw []byte
	err := tx.QueryRow(ctx, `SELECT to_jsonb(x) FROM (`+q+`) x LIMIT 1`, args...).Scan(&raw)
	if errors.Is(err, pgx.ErrNoRows) {
		return v, platform.NotFound()
	}
	if err != nil {
		return v, fmt.Errorf("studio query: %w", err)
	}
	if err := json.Unmarshal(raw, &v); err != nil {
		return v, fmt.Errorf("studio decode: %w", err)
	}
	return v, nil
}

// maybe is one that returns ok=false instead of a 404.
func maybe[T any](ctx context.Context, tx pgx.Tx, q string, args ...any) (T, bool, error) {
	v, err := one[T](ctx, tx, q, args...)
	if err != nil {
		if pe := (*platform.Error)(nil); errors.As(err, &pe) && pe.Status == 404 {
			return v, false, nil
		}
		return v, false, err
	}
	return v, true, nil
}

// scalar reads one value.
func scalar[T any](ctx context.Context, tx pgx.Tx, q string, args ...any) (T, error) {
	var v T
	err := tx.QueryRow(ctx, q, args...).Scan(&v)
	if errors.Is(err, pgx.ErrNoRows) {
		return v, platform.NotFound()
	}
	return v, err
}

// exec runs a statement and returns the rows it touched.
func exec(ctx context.Context, tx pgx.Tx, q string, args ...any) (int64, error) {
	tag, err := tx.Exec(ctx, q, args...)
	if err != nil {
		return 0, mapPgErr(err)
	}
	return tag.RowsAffected(), nil
}

// mapPgErr turns constraint failures into 400/409 with a plain message.
func mapPgErr(err error) error {
	var pe *pgconn.PgError
	if !errors.As(err, &pe) {
		return err
	}
	switch pe.Code {
	case "23505":
		return &platform.Error{Status: 409, Code: "already_exists", Message: "That already exists (" + pe.ConstraintName + ").", Cause: err}
	case "23514", "22001", "22P02", "23502":
		return &platform.Error{Status: 400, Code: "invalid", Message: "A value is out of range: " + firstNonEmpty(pe.ConstraintName, pe.Message) + ".", Cause: err}
	case "23503":
		return &platform.Error{Status: 400, Code: "invalid_reference", Message: "A referenced row doesn't exist (" + pe.ConstraintName + ").", Cause: err}
	}
	return err
}

// isUnique reports a unique violation on constraint name (any when empty).
func isUnique(err error, name string) bool {
	var pe *pgconn.PgError
	return errors.As(err, &pe) && pe.Code == "23505" && (name == "" || pe.ConstraintName == name)
}
