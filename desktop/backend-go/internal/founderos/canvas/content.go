package canvas

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Content for notes and canvas_board windows (C §3.9, C-44, C-46). A window
// reaches its document through ref (notes_doc, board); content lives here,
// never in props. Every block and item is last writer wins in server order:
// each write bumps its version, and there is no merge.

// NoteDoc is a notes document.
type NoteDoc struct {
	ID        uuid.UUID `json:"id"`
	Title     string    `json:"title"`
	CreatedAt time.Time `json:"created_at"`
}

// Block is one block of a notes document.
type Block struct {
	ID        uuid.UUID `json:"id"`
	DocID     uuid.UUID `json:"doc_id"`
	Ord       string    `json:"ord"`
	Kind      string    `json:"kind"`
	Text      string    `json:"text"`
	Checked   bool      `json:"checked"`
	Version   int64     `json:"version"`
	UpdatedBy string    `json:"updated_by"`
	UpdatedAt time.Time `json:"updated_at"`
}

// BlockInput is the body of PUT /canvas/notes/{id}/blocks/{block_id}.
type BlockInput struct {
	Ord     string `json:"ord"`
	Kind    string `json:"kind"`
	Text    string `json:"text"`
	Checked bool   `json:"checked"`
}

var blockKinds = map[string]bool{"p": true, "h1": true, "h2": true, "todo": true, "bullet": true, "code": true}

func (in BlockInput) validate() error {
	if !blockKinds[in.Kind] {
		return errInvalid("kind must be one of p, h1, h2, todo, bullet or code.")
	}
	if err := validOrd(in.Ord); err != nil {
		return err
	}
	if utf8.RuneCountInString(in.Text) > 8000 {
		return errInvalid("A block holds at most 8,000 characters.")
	}
	return nil
}

// validOrd checks a fractional index: 1 to 64 base-62 characters.
func validOrd(s string) error {
	if len(s) < 1 || len(s) > 64 {
		return errInvalid("ord must be 1 to 64 characters.")
	}
	for _, r := range s {
		if !(r >= '0' && r <= '9' || r >= 'A' && r <= 'Z' || r >= 'a' && r <= 'z') {
			return errInvalid("ord uses the characters 0-9, A-Z and a-z only.")
		}
	}
	return nil
}

func cleanTitle(s string) (string, error) {
	s = strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return -1
		}
		return r
	}, strings.TrimSpace(s))
	if utf8.RuneCountInString(s) > 200 {
		return "", errInvalid("A title holds at most 200 characters.")
	}
	return s, nil
}

func createNote(ctx context.Context, tx pgx.Tx, ws uuid.UUID, user, title string) (NoteDoc, error) {
	id, err := uuid.NewV7()
	if err != nil {
		return NoteDoc{}, err
	}
	var d NoteDoc
	err = tx.QueryRow(ctx, `INSERT INTO fos_canvas_notes (id, workspace_id, title, created_by) VALUES ($1, $2, $3, $4)
		RETURNING id, title, created_at`, id, ws, title, user).Scan(&d.ID, &d.Title, &d.CreatedAt)
	d.CreatedAt = d.CreatedAt.UTC()
	return d, err
}

func loadNote(ctx context.Context, tx pgx.Tx, id uuid.UUID) (NoteDoc, []Block, error) {
	var d NoteDoc
	err := tx.QueryRow(ctx, `SELECT id, title, created_at FROM fos_canvas_notes WHERE id = $1`, id).Scan(&d.ID, &d.Title, &d.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return NoteDoc{}, nil, errNotFound()
	}
	if err != nil {
		return NoteDoc{}, nil, err
	}
	d.CreatedAt = d.CreatedAt.UTC()
	rows, err := tx.Query(ctx, `SELECT id, doc_id, ord, kind, text, checked, version, updated_by, updated_at
		FROM fos_canvas_note_blocks WHERE doc_id = $1 AND deleted_at IS NULL ORDER BY ord, id`, id)
	if err != nil {
		return NoteDoc{}, nil, err
	}
	defer rows.Close()
	blocks := []Block{}
	for rows.Next() {
		var b Block
		if err := rows.Scan(&b.ID, &b.DocID, &b.Ord, &b.Kind, &b.Text, &b.Checked, &b.Version, &b.UpdatedBy, &b.UpdatedAt); err != nil {
			return NoteDoc{}, nil, err
		}
		b.UpdatedAt = b.UpdatedAt.UTC()
		blocks = append(blocks, b)
	}
	return d, blocks, rows.Err()
}

// putBlock writes one block, last writer wins. A new block counts against
// MaxNoteBlocks; the document row is locked so two first writes can't both
// take the last slot.
func putBlock(ctx context.Context, tx pgx.Tx, ws, doc, id uuid.UUID, user string, in BlockInput) (Block, error) {
	var locked uuid.UUID
	if err := tx.QueryRow(ctx, `SELECT id FROM fos_canvas_notes WHERE id = $1 FOR UPDATE`, doc).Scan(&locked); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Block{}, errNotFound()
		}
		return Block{}, err
	}
	var owner uuid.UUID
	err := tx.QueryRow(ctx, `SELECT doc_id FROM fos_canvas_note_blocks WHERE id = $1`, id).Scan(&owner)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		var n int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM fos_canvas_note_blocks WHERE doc_id = $1 AND deleted_at IS NULL`, doc).Scan(&n); err != nil {
			return Block{}, err
		}
		if n >= MaxNoteBlocks {
			return Block{}, errConflict("block_cap", "A note holds at most 2,000 blocks.")
		}
	case err != nil:
		return Block{}, err
	case owner != doc:
		return Block{}, errNotFound()
	}
	var b Block
	err = tx.QueryRow(ctx, `INSERT INTO fos_canvas_note_blocks (id, workspace_id, doc_id, ord, kind, text, checked, version, updated_by, updated_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, 1, $8, now())
		ON CONFLICT (id) DO UPDATE SET ord = EXCLUDED.ord, kind = EXCLUDED.kind, text = EXCLUDED.text,
			checked = EXCLUDED.checked, version = fos_canvas_note_blocks.version + 1,
			updated_by = EXCLUDED.updated_by, updated_at = now(), deleted_at = NULL
		RETURNING id, doc_id, ord, kind, text, checked, version, updated_by, updated_at`,
		id, ws, doc, in.Ord, in.Kind, in.Text, in.Checked, user).
		Scan(&b.ID, &b.DocID, &b.Ord, &b.Kind, &b.Text, &b.Checked, &b.Version, &b.UpdatedBy, &b.UpdatedAt)
	b.UpdatedAt = b.UpdatedAt.UTC()
	return b, err
}

func deleteBlock(ctx context.Context, tx pgx.Tx, doc, id uuid.UUID, user string) error {
	tag, err := tx.Exec(ctx, `UPDATE fos_canvas_note_blocks SET deleted_at = now(), version = version + 1, updated_by = $3, updated_at = now()
		WHERE id = $1 AND doc_id = $2 AND deleted_at IS NULL`, id, doc, user)
	if err == nil && tag.RowsAffected() == 0 {
		return errNotFound()
	}
	return err
}

// ---- boards ----

// Board is a canvas_board document.
type Board struct {
	ID        uuid.UUID `json:"id"`
	Title     string    `json:"title"`
	CreatedAt time.Time `json:"created_at"`
}

// Item is one stroke, sticky note or text on a board.
type Item struct {
	ID        uuid.UUID       `json:"id"`
	BoardID   uuid.UUID       `json:"board_id"`
	Kind      string          `json:"kind"`
	Data      json.RawMessage `json:"data"`
	Z         string          `json:"z"`
	Version   int64           `json:"version"`
	UpdatedBy string          `json:"updated_by"`
	UpdatedAt time.Time       `json:"updated_at"`
}

// ItemInput is the body of POST and PUT on board items.
type ItemInput struct {
	ID   *uuid.UUID      `json:"id,omitempty"`
	Kind string          `json:"kind"`
	Data json.RawMessage `json:"data"`
	Z    string          `json:"z"`
}

const maxItemBytes = 16 << 10

// validate checks the item's shape (C §3.9): a stroke is
// {points: [[x, y], ...] (1 to 2,000), width?, tone?}; a sticky
// {x, y, w, h, text ≤ 2,000, tone?}; a text {x, y, text ≤ 2,000, size?}.
// Every number is finite and within ±1,000,000.
func (in ItemInput) validate() error {
	if len(in.Data) == 0 || len(in.Data) > maxItemBytes {
		return errInvalid("data is required and holds at most 16 KB.")
	}
	if err := validOrd(in.Z); err != nil {
		return errInvalid("z must be 1 to 64 characters of 0-9, A-Z and a-z.")
	}
	var m map[string]json.RawMessage
	if err := json.Unmarshal(in.Data, &m); err != nil {
		return errInvalid("data must be a JSON object.")
	}
	num := func(key string, required bool) error {
		raw, ok := m[key]
		if !ok {
			if required {
				return errInvalid("data." + key + " is required.")
			}
			return nil
		}
		var f float64
		if err := json.Unmarshal(raw, &f); err != nil || math.IsNaN(f) || math.IsInf(f, 0) || math.Abs(f) > 1e6 {
			return errInvalid("data." + key + " must be a finite number within 1,000,000.")
		}
		return nil
	}
	text := func(required bool) error {
		raw, ok := m["text"]
		if !ok {
			if required {
				return errInvalid("data.text is required.")
			}
			return nil
		}
		var s string
		if err := json.Unmarshal(raw, &s); err != nil || utf8.RuneCountInString(s) > 2000 {
			return errInvalid("data.text is a string of at most 2,000 characters.")
		}
		return nil
	}
	switch in.Kind {
	case "stroke":
		var pts [][]float64
		if err := json.Unmarshal(m["points"], &pts); err != nil || len(pts) == 0 {
			return errInvalid("A stroke needs data.points, a list of [x, y] pairs.")
		}
		if len(pts) > MaxStrokePoints {
			return errInvalid("A stroke holds at most 2,000 points.")
		}
		for _, p := range pts {
			if len(p) != 2 || math.Abs(p[0]) > 1e6 || math.Abs(p[1]) > 1e6 {
				return errInvalid("Each stroke point is [x, y] within 1,000,000.")
			}
		}
		return num("width", false)
	case "sticky":
		for _, k := range []string{"x", "y", "w", "h"} {
			if err := num(k, true); err != nil {
				return err
			}
		}
		return text(false)
	case "text":
		for _, k := range []string{"x", "y"} {
			if err := num(k, true); err != nil {
				return err
			}
		}
		if err := num("size", false); err != nil {
			return err
		}
		return text(true)
	}
	return errInvalid("kind must be stroke, sticky or text.")
}

func createBoard(ctx context.Context, tx pgx.Tx, ws uuid.UUID, user, title string) (Board, error) {
	id, err := uuid.NewV7()
	if err != nil {
		return Board{}, err
	}
	var b Board
	err = tx.QueryRow(ctx, `INSERT INTO fos_canvas_boards (id, workspace_id, title, created_by) VALUES ($1, $2, $3, $4)
		RETURNING id, title, created_at`, id, ws, title, user).Scan(&b.ID, &b.Title, &b.CreatedAt)
	b.CreatedAt = b.CreatedAt.UTC()
	return b, err
}

const itemCols = `id, board_id, kind, data, z, version, updated_by, updated_at`

func scanItem(row pgx.Row) (Item, error) {
	var it Item
	var data []byte
	if err := row.Scan(&it.ID, &it.BoardID, &it.Kind, &data, &it.Z, &it.Version, &it.UpdatedBy, &it.UpdatedAt); err != nil {
		return Item{}, err
	}
	it.Data = json.RawMessage(data)
	it.UpdatedAt = it.UpdatedAt.UTC()
	return it, nil
}

func loadBoard(ctx context.Context, tx pgx.Tx, id uuid.UUID) (Board, []Item, error) {
	var b Board
	err := tx.QueryRow(ctx, `SELECT id, title, created_at FROM fos_canvas_boards WHERE id = $1`, id).Scan(&b.ID, &b.Title, &b.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return Board{}, nil, errNotFound()
	}
	if err != nil {
		return Board{}, nil, err
	}
	b.CreatedAt = b.CreatedAt.UTC()
	rows, err := tx.Query(ctx, `SELECT `+itemCols+` FROM fos_canvas_board_items WHERE board_id = $1 AND deleted_at IS NULL ORDER BY z, id`, id)
	if err != nil {
		return Board{}, nil, err
	}
	defer rows.Close()
	items := []Item{}
	for rows.Next() {
		it, err := scanItem(rows)
		if err != nil {
			return Board{}, nil, err
		}
		items = append(items, it)
	}
	return b, items, rows.Err()
}

// putItem writes one item, last writer wins; a new item counts against
// MaxBoardItems under a lock on the board row.
func putItem(ctx context.Context, tx pgx.Tx, ws, board, id uuid.UUID, user string, in ItemInput) (Item, bool, error) {
	var locked uuid.UUID
	if err := tx.QueryRow(ctx, `SELECT id FROM fos_canvas_boards WHERE id = $1 FOR UPDATE`, board).Scan(&locked); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Item{}, false, errNotFound()
		}
		return Item{}, false, err
	}
	var owner uuid.UUID
	var kind string
	created := false
	err := tx.QueryRow(ctx, `SELECT board_id, kind FROM fos_canvas_board_items WHERE id = $1`, id).Scan(&owner, &kind)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		var n int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM fos_canvas_board_items WHERE board_id = $1 AND deleted_at IS NULL`, board).Scan(&n); err != nil {
			return Item{}, false, err
		}
		if n >= MaxBoardItems {
			return Item{}, false, errConflict("item_cap", "A board holds at most 2,000 items.")
		}
		created = true
	case err != nil:
		return Item{}, false, err
	case owner != board:
		return Item{}, false, errNotFound()
	case kind != in.Kind:
		return Item{}, false, errInvalid("An item's kind can't change.")
	}
	it, err := scanItem(tx.QueryRow(ctx, `INSERT INTO fos_canvas_board_items (id, workspace_id, board_id, kind, data, z, version, updated_by, updated_at)
		VALUES ($1, $2, $3, $4, $5, $6, 1, $7, now())
		ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, z = EXCLUDED.z,
			version = fos_canvas_board_items.version + 1, updated_by = EXCLUDED.updated_by, updated_at = now(), deleted_at = NULL
		RETURNING `+itemCols, id, ws, board, in.Kind, []byte(in.Data), in.Z, user))
	return it, created, err
}

func deleteItem(ctx context.Context, tx pgx.Tx, board, id uuid.UUID, user string) error {
	tag, err := tx.Exec(ctx, `UPDATE fos_canvas_board_items SET deleted_at = now(), version = version + 1, updated_by = $3, updated_at = now()
		WHERE id = $1 AND board_id = $2 AND deleted_at IS NULL`, id, board, user)
	if err == nil && tag.RowsAffected() == 0 {
		return errNotFound()
	}
	return err
}
