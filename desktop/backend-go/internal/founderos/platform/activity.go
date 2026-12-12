package platform

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"strconv"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Entry is one activity row (§6.11). Actor defaults to the context scope.
type Entry struct {
	Topic       Topic
	Type        string // e.g. "approval.approved"
	SubjectKind string
	SubjectID   string
	Summary     string // one plain sentence, at most 500 chars
	Data        any
	ActorKind   ActorKind
	ActorID     string
}

var typePattern = regexp.MustCompile(`^[a-z][a-z0-9_.]{0,63}$`)

// Activity writes the append-only log and emits the matching event.
type Activity struct {
	events *Hub
}

// NewActivity builds the writer on hub.
func NewActivity(h *Hub) *Activity { return &Activity{events: h} }

// Write inserts e inside tx (which must come from WithWorkspaceTx) and
// publishes the event after the transaction commits.
func (a *Activity) Write(ctx context.Context, tx pgx.Tx, e Entry) (Event, error) {
	s, ok := ScopeFrom(ctx)
	if !ok {
		return Event{}, ErrNoScope
	}
	if !e.Topic.Valid() {
		return Event{}, fmt.Errorf("activity: unknown topic %q", e.Topic)
	}
	if !typePattern.MatchString(e.Type) {
		return Event{}, fmt.Errorf("activity: bad type %q", e.Type)
	}
	if len(e.Summary) > 500 {
		e.Summary = e.Summary[:497] + "..."
	}
	if e.ActorKind == "" {
		e.ActorKind, e.ActorID = s.ActorRef()
	}
	data := []byte("{}")
	if e.Data != nil {
		b, err := json.Marshal(e.Data)
		if err != nil {
			return Event{}, fmt.Errorf("activity data: %w", err)
		}
		data = b
	}
	row, err := insertActivity(ctx, tx, s.WorkspaceID, e, data)
	if err != nil {
		return Event{}, err
	}
	ev := row.event()
	if a != nil && a.events != nil {
		hub := a.events
		AfterCommit(ctx, func() { hub.Publish(context.WithoutCancel(ctx), ev) })
	}
	return ev, nil
}

// Record writes one entry in its own workspace transaction.
func (a *Activity) Record(ctx context.Context, db Beginner, e Entry) (Event, error) {
	var ev Event
	err := WithWorkspaceTx(ctx, db, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		ev, err = a.Write(ctx, tx, e)
		return err
	})
	return ev, err
}

// ActivityRow is a stored activity entry.
type ActivityRow struct {
	ID          int64           `json:"id"`
	At          time.Time       `json:"at"`
	ActorKind   ActorKind       `json:"actor_kind"`
	ActorID     *string         `json:"actor_id"`
	Topic       Topic           `json:"topic"`
	Type        string          `json:"type"`
	SubjectKind *string         `json:"subject_kind"`
	SubjectID   *string         `json:"subject_id"`
	Summary     string          `json:"summary"`
	Data        json.RawMessage `json:"data"`
	workspace   uuid.UUID
}

func (r ActivityRow) event() Event {
	return Event{
		ID:          strconv.FormatInt(r.ID, 10),
		Topic:       r.Topic,
		Type:        r.Type,
		SubjectID:   r.SubjectID,
		At:          r.At,
		Data:        r.Data,
		WorkspaceID: r.workspace,
	}
}
