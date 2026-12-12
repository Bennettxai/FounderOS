// Package llm is the FounderOS model layer (SPEC §6.9, D11). One Run call
// drives a tool loop capped by max_steps, streams to a callback, meters every
// model call into fos_usage_events and runs the spend gate before each call.
//
// Providers: anthropic (Messages API through the official Go SDK, streaming,
// tool use), openai_compat (any OpenAI-compatible gateway: Vercel AI
// Gateway, MIOSA completions, OpenRouter) and stub (deterministic; every test
// uses it). FOS_FAKES=llm selects the stub. User turns may carry images and
// PDFs (media.go), from bytes or a storage key.
//
// Use it from a module:
//
//	res, err := llm.From(d).Run(ctx, llm.Request{
//		Role:     llm.RoleAgent,
//		System:   "...",
//		Messages: []llm.Message{llm.UserText("...")},
//		Tools:    []llm.Tool{{Name: "search", Schema: ..., Class: platform.ClassRead, Run: fn}},
//		Source:   llm.Source{Module: "agents", AgentID: &agentID},
//		OnEvent:  func(e llm.Event) { ... },
//	})
//
// ctx must carry a workspace scope (a request behind RequireWorkspace, an
// AgentScope or a JobScope): metering and the spend gate are per workspace.
package llm

import (
	"context"
	"encoding/json"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Role picks a model by job (§6.9 table).
type Role string

const (
	RoleAgent  Role = "agent"  // claude-sonnet-5-5
	RoleRouter Role = "router" // claude-haiku-5-5
	RoleDeep   Role = "deep"   // claude-opus-5-5
	RoleCheap  Role = "cheap"  // claude-haiku-5-5
)

// BlockType is a content block kind.
type BlockType string

const (
	BlockText       BlockType = "text"
	BlockToolUse    BlockType = "tool_use"
	BlockToolResult BlockType = "tool_result"
	BlockImage      BlockType = "image"    // user turns only (media.go)
	BlockDocument   BlockType = "document" // a PDF; user turns only (media.go)
)

// Block is one provider-neutral content block.
type Block struct {
	Type      BlockType       `json:"type"`
	Text      string          `json:"text,omitempty"`        // text; tool_result content
	ToolUseID string          `json:"tool_use_id,omitempty"` // tool_use id, or the call a tool_result answers
	Name      string          `json:"name,omitempty"`        // tool_use
	Input     json.RawMessage `json:"input,omitempty"`       // tool_use arguments (JSON object)
	IsError   bool            `json:"is_error,omitempty"`    // tool_result

	// Image and document blocks (media.go): the bytes, or a storage key Run
	// reads them from. MediaType is sniffed from the bytes when they load.
	MediaType  string `json:"media_type,omitempty"`
	StorageKey string `json:"storage_key,omitempty"`
	Title      string `json:"title,omitempty"` // the file's name, for the model and for notes
	Data       []byte `json:"-"`

	w, h, pages int // set by CheckMedia: image size in px, PDF page estimate
}

// Message is one turn. Native holds the provider's exact message when the
// provider produced it (for example Claude's thinking blocks), so the same
// provider can replay it unchanged; other providers use Content.
type Message struct {
	Role    string  `json:"role"` // user | assistant
	Content []Block `json:"content"`
	Native  any     `json:"-"`
}

// Text joins the message's text blocks.
func (m Message) Text() string {
	s := ""
	for _, b := range m.Content {
		if b.Type == BlockText {
			s += b.Text
		}
	}
	return s
}

// ToolCalls returns the message's tool_use blocks.
func (m Message) ToolCalls() []Block {
	var out []Block
	for _, b := range m.Content {
		if b.Type == BlockToolUse {
			out = append(out, b)
		}
	}
	return out
}

// UserText is a user turn with one text block.
func UserText(s string) Message {
	return Message{Role: "user", Content: []Block{{Type: BlockText, Text: s}}}
}

// AssistantText is an assistant turn with one text block.
func AssistantText(s string) Message {
	return Message{Role: "assistant", Content: []Block{{Type: BlockText, Text: s}}}
}

// ToolFunc runs a tool. A returned error becomes an is_error tool_result
// with the error text, and the loop continues.
type ToolFunc func(ctx context.Context, input json.RawMessage) (string, error)

// Tool is a tool the model may call. Class is its §6.10 action class.
type Tool struct {
	Name        string
	Description string
	Schema      map[string]any // JSON Schema of the input object ({"type":"object","properties":...})
	Class       platform.ActionClass
	Run         ToolFunc
}

// ToolGate decides whether a tool call may run now (M05 plugs approvals in
// here: write, spend, send and destroy go through §6.10). When allow is
// false, result is sent back as the tool_result (for example "Waiting for
// approval apr_..."), marked as an error so the model doesn't treat it as done.
type ToolGate func(ctx context.Context, call Block, tool Tool) (allow bool, result string, err error)

// Source attributes usage rows and spend scopes.
type Source struct {
	Module     string
	AgentID    *uuid.UUID
	ComputerID *uuid.UUID
	UserID     string // defaults to the session user
	JobID      string
}

// Request is one Run.
type Request struct {
	Role      Role   // picks the model; default agent
	Model     string // overrides Role
	System    string
	Messages  []Message
	Tools     []Tool
	MaxSteps  int // model calls in the tool loop; default 8
	MaxTokens int // per model call; default 16000
	Source    Source
	OnEvent   func(Event) // streaming callback; called on the Run goroutine
	Gate      ToolGate
	Confirmed bool // the spend confirm (412) was already accepted
}

// EventType is a streaming event kind.
type EventType string

const (
	EventText       EventType = "text"        // a text delta
	EventToolCall   EventType = "tool_call"   // the model asked for a tool
	EventToolResult EventType = "tool_result" // a tool finished
	EventStep       EventType = "step"        // one model call finished (usage, cost)
	EventDone       EventType = "done"        // the run finished
)

// Event is one streaming callback.
type Event struct {
	Type      EventType `json:"type"`
	Step      int       `json:"step"`
	Text      string    `json:"text,omitempty"`
	Block     *Block    `json:"block,omitempty"`
	Usage     *Usage    `json:"usage,omitempty"`
	CostCents *float64  `json:"cost_cents,omitempty"`
	Model     string    `json:"model,omitempty"`
	Stop      string    `json:"stop,omitempty"`
}

// Usage is token counts. In counts uncached input including cache writes.
type Usage struct {
	In         int64 `json:"in"`
	Out        int64 `json:"out"`
	CacheRead  int64 `json:"cache_read"`
	CacheWrite int64 `json:"cache_write"` // part of In; priced at the write rate
}

func (u *Usage) add(o Usage) {
	u.In += o.In
	u.Out += o.Out
	u.CacheRead += o.CacheRead
	u.CacheWrite += o.CacheWrite
}

// Stop reasons (normalized across providers).
const (
	StopEndTurn   = "end_turn"
	StopToolUse   = "tool_use"
	StopMaxTokens = "max_tokens"
	StopRefusal   = "refusal"
	StopMaxSteps  = "max_steps" // the loop hit MaxSteps with tool calls pending
)

// Result is what Run returns. Messages are the turns Run added (assistant
// turns and tool-result user turns), in order, ready to append to a thread.
type Result struct {
	Messages      []Message   `json:"messages"`
	Text          string      `json:"text"` // the final assistant text
	Steps         int         `json:"steps"`
	Stop          string      `json:"stop"`
	Usage         Usage       `json:"usage"`
	CostCents     *float64    `json:"cost_cents"` // null when any step's price is unknown
	Provider      string      `json:"provider"`
	Model         string      `json:"model"`
	UsageEventIDs []uuid.UUID `json:"usage_event_ids"`
}
