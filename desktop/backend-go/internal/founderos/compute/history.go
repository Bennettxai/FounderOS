package compute

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// History (the Activity tab, §3.2): status changes and actions, newest
// first. An action says who, when, the result and the provider's reason.

// HistoryActor is who ran an action.
type HistoryActor struct {
	Kind  string  `json:"kind"`
	ID    *string `json:"id"`
	Label string  `json:"label"`
}

// HistoryError is a failed action's reason, in the provider's words.
type HistoryError struct {
	Code    *string `json:"code"`
	Message string  `json:"message"`
}

// HistoryItem is a StatusChange (type status) or an Action (type action).
type HistoryItem struct {
	Type string    `json:"type"`
	ID   string    `json:"id"`
	At   time.Time `json:"at"`

	From           *Status `json:"from,omitempty"`
	To             *Status `json:"to,omitempty"`
	ToText         string  `json:"to_text,omitempty"`
	ProviderStatus *string `json:"provider_status,omitempty"`
	Reason         *string `json:"reason,omitempty"`
	Source         *string `json:"source,omitempty"`

	Action    *Action       `json:"action,omitempty"`
	Actor     *HistoryActor `json:"actor,omitempty"`
	State     *string       `json:"state,omitempty"`
	Error     *HistoryError `json:"error,omitempty"`
	Statement *string       `json:"statement,omitempty"`
}

// History is GET /computers/:id/history.
type History struct {
	Items      []HistoryItem `json:"items"`
	NextCursor *string       `json:"next_cursor"`
}

// History lists a machine's status changes and actions.
func (s *Service) History(ctx context.Context, id uuid.UUID, limit int, cursor string) (History, error) {
	if limit <= 0 {
		limit = platform.DefaultLimit
	}
	if limit > platform.MaxLimit {
		limit = platform.MaxLimit
	}
	out := History{Items: []HistoryItem{}}
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := getComputer(ctx, tx, id, false); err != nil {
			return err
		}
		args := []any{id, limit + 1}
		where := ""
		if cursor != "" {
			var cur struct {
				At time.Time `json:"t"`
				ID string    `json:"i"`
			}
			if err := platform.DecodeCursor(cursor, &cur); err != nil {
				return platform.BadRequest("invalid_cursor", "The cursor isn't valid.")
			}
			args = append(args, cur.At, cur.ID)
			where = `WHERE (at, ref) < ($3, $4)`
		}
		rows, err := tx.Query(ctx, `SELECT * FROM (
				SELECT 'status' AS type, 's' || id::text AS ref, at, from_status, to_status, provider_status, reason, source,
					NULL::text AS action, NULL::text AS actor_kind, NULL::text AS actor_id, NULL::text AS state,
					NULL::text AS error_code, NULL::text AS error_message, NULL::text AS statement
				FROM fos_computer_status_log WHERE computer_id = $1
				UNION ALL
				SELECT 'action', 'a' || id::text, coalesce(finished_at, sent_at, created_at), NULL, NULL, NULL, NULL, NULL,
					action, actor_kind, actor_id, state, error_code, error_message, confirmed_statement
				FROM fos_compute_actions WHERE computer_id = $1
			) h `+where+` ORDER BY at DESC, ref DESC LIMIT $2`, args...)
		if err != nil {
			return err
		}
		defer rows.Close()
		var users []string
		for rows.Next() {
			var it HistoryItem
			var ref string
			var from, to, action, actorKind, actorID, state, code, msg *string
			if err := rows.Scan(&it.Type, &ref, &it.At, &from, &to, &it.ProviderStatus, &it.Reason, &it.Source,
				&action, &actorKind, &actorID, &state, &code, &msg, &it.Statement); err != nil {
				return err
			}
			it.ID = ref
			if it.Reason != nil {
				v := Scrub(*it.Reason)
				it.Reason = &v
			}
			if it.Type == "status" {
				if from != nil {
					f := Status(*from)
					it.From = &f
				}
				if to != nil {
					t := Status(*to)
					it.To = &t
					it.ToText = StatusText(t, it.ProviderStatus)
				}
			} else {
				a := Action(*action)
				it.Action, it.State = &a, state
				it.Actor = &HistoryActor{Kind: *actorKind, ID: actorID, Label: actorLabel(*actorKind, actorID)}
				if actorKind != nil && *actorKind == "user" && actorID != nil {
					users = append(users, *actorID)
				}
				if msg != nil {
					it.Error = &HistoryError{Code: code, Message: Scrub(*msg)}
				}
			}
			out.Items = append(out.Items, it)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		rows.Close()
		if len(out.Items) > limit {
			last := out.Items[limit-1]
			c := platform.EncodeCursor(map[string]any{"t": last.At, "i": last.ID})
			out.NextCursor = &c
			out.Items = out.Items[:limit]
		}
		if len(users) == 0 {
			return nil
		}
		names := map[string]string{}
		urows, err := tx.Query(ctx, `SELECT id, coalesce(nullif(name, ''), email) FROM "user" WHERE id = ANY($1)`, users)
		if err != nil {
			return err
		}
		defer urows.Close()
		for urows.Next() {
			var uid string
			var n *string
			if err := urows.Scan(&uid, &n); err != nil {
				return err
			}
			if n != nil {
				names[uid] = *n
			}
		}
		for i := range out.Items {
			a := out.Items[i].Actor
			if a != nil && a.Kind == "user" && a.ID != nil {
				if n, ok := names[*a.ID]; ok {
					a.Label = n
				}
			}
		}
		return urows.Err()
	})
	return out, err
}

func actorLabel(kind string, id *string) string {
	switch kind {
	case "user":
		return "A person"
	case "agent":
		return "An agent"
	}
	if id != nil {
		return fmt.Sprintf("FounderOS (%s)", *id)
	}
	return "FounderOS"
}
