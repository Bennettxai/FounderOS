// Package brainevents is K6, the Brain's live events (spec/v3/CONTRACTS.md
// K6, spec/v3/workstreams/B-brain.md §12, §13, B-55 to B-63, B-72).
//
// Go is the only OptimalEngine caller, so every K6 event is emitted here, from
// real operations only:
//   - knowledge.read: the OE client decorator (Observe), after a successful
//     search, read or ask made under an actor (WithActor). System reads carry
//     no actor and emit nothing.
//   - knowledge.write: the decorator, after an ingest OE indexed (a signal
//     id came back) or a session commit OE took.
//   - ingest.started, .progress, .finished: the Brain's ingest pipeline
//     (StartIngest), one ingest_id per job, total the number of items in it.
//   - node.added, node.removed, graph.changed: the refresh diff (Refresh).
//
// knowledge.* coalesces per agent (and run and op) per 250 ms with count
// carrying how many merged; ingest.progress coalesces per ingest_id per
// 250 ms. Every emitted event goes to the workspace's SSE subscribers and to
// the event log (migration 332) that Replay reads. FOS_BRAIN_EVENTS=off turns
// all of it off: nothing is emitted, and the stream answers 503 unavailable.
package brainevents

import (
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"time"

	"github.com/google/uuid"
)

// The K6 event types.
const (
	KnowledgeRead  = "knowledge.read"
	KnowledgeWrite = "knowledge.write"
	IngestStarted  = "ingest.started"
	IngestProgress = "ingest.progress"
	IngestFinished = "ingest.finished"
	NodeAdded      = "node.added"
	NodeRemoved    = "node.removed"
	GraphChanged   = "graph.changed"
)

// Types is every K6 type, in the contract's order.
var Types = []string{KnowledgeRead, KnowledgeWrite, IngestStarted, IngestProgress, IngestFinished, NodeAdded, NodeRemoved, GraphChanged}

// The knowledge.read ops (CP-B-2) and knowledge.write kinds.
const (
	OpSearch = "search"
	OpRead   = "read"
	OpAsk    = "ask"

	WriteIngest        = "ingest"
	WriteSessionCommit = "session_commit"
)

// GraphChangedOver is CP-B-3's threshold: a diff that changes more than this
// many nodes is one graph.changed instead of single node.* events.
const GraphChangedOver = 50

// Target is what a knowledge.* event touched: a document's uri, or a graph
// node id (kp:<context>, kf:<folder>, or core). Exactly one is set.
type Target struct {
	URI  string `json:"uri,omitempty"`
	Node string `json:"node,omitempty"`
}

// Node is a node.* event's node: its graph id, kind and department (the
// department's id, or null when it maps to none).
type Node struct {
	ID         string  `json:"id"`
	Kind       string  `json:"kind"`
	Department *string `json:"department"`
}

// Event is one K6 event. Which fields are on the wire depends on Type
// (MarshalJSON writes exactly K6's shape for it).
type Event struct {
	Type    string
	At      time.Time
	AgentID *uuid.UUID
	RunID   *uuid.UUID

	// knowledge.*
	Target *Target
	Op     string // knowledge.read only; optional
	Count  int    // knowledge.*: how many coalesced into this one (>= 1)
	Kind   string // knowledge.write only

	// ingest.*
	IngestID uuid.UUID
	Source   string
	Done     int
	Total    int

	// node.*
	Node *Node

	// graph.changed
	Added, Removed int
}

func (e Event) fields() map[string]any {
	m := map[string]any{"type": e.Type, "at": e.At.UTC().Format(time.RFC3339Nano), "agent_id": nil, "run_id": nil}
	if e.AgentID != nil {
		m["agent_id"] = e.AgentID.String()
	}
	if e.RunID != nil {
		m["run_id"] = e.RunID.String()
	}
	switch e.Type {
	case KnowledgeRead, KnowledgeWrite:
		if e.Target != nil {
			m["target"] = e.Target
		}
		if e.Type == KnowledgeRead && e.Op != "" {
			m["op"] = e.Op
		}
		if e.Type == KnowledgeWrite {
			m["kind"] = e.Kind
		}
		if e.Count > 0 {
			// knowledge.write has no count in K6 v1; readers ignore unknown
			// fields, and a merged write is still honest about how many.
			m["count"] = e.Count
		}
	case IngestStarted, IngestProgress, IngestFinished:
		m["ingest_id"] = e.IngestID.String()
		m["source"] = e.Source
		m["done"] = e.Done
		m["total"] = e.Total
	case NodeAdded, NodeRemoved:
		m["node"] = e.Node
	case GraphChanged:
		m["added"] = e.Added
		m["removed"] = e.Removed
	}
	return m
}

// MarshalJSON writes K6's shape for e's type.
func (e Event) MarshalJSON() ([]byte, error) { return json.Marshal(e.fields()) }

var (
	uuidRe  = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)
	uuid7Re = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-7[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$`)
	isoRe   = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$`)
)

// ErrInvalid is wrapped by every Validate failure.
var ErrInvalid = errors.New("not a valid K6 event")

func bad(format string, args ...any) error {
	return fmt.Errorf("%w: %s", ErrInvalid, fmt.Sprintf(format, args...))
}

// Validate checks e against contracts/brain/events.json (the member shape).
// Emit runs it on every event before it goes out, so a malformed event is
// dropped and logged, never sent; its test runs it over the contract's
// fixtures, so the two can't drift.
func (e Event) Validate() error {
	b, err := e.MarshalJSON()
	if err != nil {
		return err
	}
	return ValidateJSON(b)
}

// ValidateJSON checks one event's JSON against K6 (the member shape: every
// event carries agent_id and run_id, null when none).
func ValidateJSON(raw []byte) error {
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		return bad("not a JSON object")
	}
	typ, _ := m["type"].(string)
	known := false
	for _, t := range Types {
		known = known || t == typ
	}
	if !known {
		return bad("type %q is not a K6 type", typ)
	}
	if err := checkTime(m["at"]); err != nil {
		return err
	}
	for _, k := range []string{"agent_id", "run_id"} {
		v, ok := m[k]
		if !ok {
			return bad("%s is missing (null when none)", k)
		}
		if v != nil {
			s, _ := v.(string)
			if !uuidRe.MatchString(s) {
				return bad("%s is not a uuid", k)
			}
		}
	}
	switch typ {
	case KnowledgeRead, KnowledgeWrite:
		if err := checkTarget(m["target"]); err != nil {
			return err
		}
		if c, ok := m["count"]; ok {
			if n, isInt := intOf(c); !isInt || n < 1 {
				return bad("count must be an integer of at least 1")
			}
		}
		if typ == KnowledgeRead {
			if op, ok := m["op"]; ok && op != OpSearch && op != OpRead && op != OpAsk {
				return bad("op must be search, read or ask")
			}
		} else if k := m["kind"]; k != WriteIngest && k != WriteSessionCommit {
			return bad("kind must be ingest or session_commit")
		}
	case IngestStarted, IngestProgress, IngestFinished:
		id, _ := m["ingest_id"].(string)
		if !uuid7Re.MatchString(id) {
			return bad("ingest_id must be a uuid v7")
		}
		src, _ := m["source"].(string)
		if len(src) < 1 || len([]rune(src)) > 512 {
			return bad("source must be 1 to 512 characters")
		}
		done, ok1 := intOf(m["done"])
		total, ok2 := intOf(m["total"])
		if !ok1 || !ok2 || done < 0 || total < 0 {
			return bad("done and total must be integers of at least 0")
		}
		if done > total {
			return bad("done passes total")
		}
	case NodeAdded, NodeRemoved:
		n, ok := m["node"].(map[string]any)
		if !ok {
			return bad("node must be {id, kind, department}")
		}
		id, _ := n["id"].(string)
		kind, _ := n["kind"].(string)
		if len(id) < 1 || len([]rune(id)) > 512 || len(kind) < 1 || len([]rune(kind)) > 64 {
			return bad("node id is 1 to 512 characters and kind 1 to 64")
		}
		dept, has := n["department"]
		if !has {
			return bad("node department is missing (null when none)")
		}
		if dept != nil {
			s, isStr := dept.(string)
			if !isStr || len([]rune(s)) > 200 {
				return bad("node department is a string of at most 200 characters, or null")
			}
		}
	case GraphChanged:
		a, ok1 := intOf(m["added"])
		r, ok2 := intOf(m["removed"])
		if !ok1 || !ok2 || a < 0 || r < 0 {
			return bad("added and removed must be integers of at least 0")
		}
	}
	return nil
}

func intOf(v any) (int, bool) {
	f, ok := v.(float64)
	if !ok || f != float64(int(f)) {
		return 0, false
	}
	return int(f), true
}

func checkTime(v any) error {
	switch t := v.(type) {
	case string:
		if isoRe.MatchString(t) {
			return nil
		}
	case float64:
		if t == float64(int64(t)) && t >= 0 {
			return nil
		}
	}
	return bad("at must be an RFC 3339 time or integer milliseconds")
}

func checkTarget(v any) error {
	t, ok := v.(map[string]any)
	if !ok {
		return bad("target must be {uri} or {node}")
	}
	if u, ok := t["uri"].(string); ok && len(u) >= 1 && len([]rune(u)) <= 2048 {
		return nil
	}
	if n, ok := t["node"].(string); ok && len(n) >= 1 && len([]rune(n)) <= 512 {
		return nil
	}
	return bad("target must be {uri} (1 to 2,048) or {node} (1 to 512)")
}
