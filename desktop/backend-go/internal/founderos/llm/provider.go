package llm

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"sync"

	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// ToolSpec is a tool as a provider sees it.
type ToolSpec struct {
	Name        string
	Description string
	Schema      map[string]any
}

// Turn is one model call.
type Turn struct {
	Model     string
	System    string
	Messages  []Message
	Tools     []ToolSpec
	MaxTokens int
}

// TurnResult is one model call's answer.
type TurnResult struct {
	Message Message
	Stop    string
	Usage   Usage
	Ref     string // the provider's message id
	Model   string // the model that answered
}

// Provider is one model backend.
type Provider interface {
	// Name is anthropic, openai_compat or stub.
	Name() string
	// Live reports whether calls cost real money (the install guard applies).
	Live() bool
	// Complete makes one streaming call; onText gets each text delta.
	Complete(ctx context.Context, t Turn, onText func(string)) (TurnResult, error)
}

// ---- stub ----

// Stub is the deterministic provider every test uses.
//
//   - A user turn containing [[tool:NAME]] or [[tool:NAME {"json":"args"}]]
//     makes it call tool NAME with those arguments (stop tool_use).
//   - After tool results it answers "stub: NAME returned RESULT" for each.
//   - [[error]] makes the call fail (a 502), [[max_tokens]] stops at max_tokens.
//   - A turn offering a tool with a registered stub answer (RegisterStubAnswer)
//     calls it with that answer's arguments: structured output under the stub.
//   - Otherwise it answers "stub reply: <the user's text>".
//   - A user turn with images or PDFs adds "[media: N images, M documents]"
//     to the reply, so tests see what reached the model.
//
// Text streams word by word. Usage is deterministic: input tokens are the
// prompt's characters / 4 (rounded up) plus each image's and PDF's token
// ceiling (media.go), output tokens the reply's words. It costs nothing, so
// it meters with cost_cents 0.
type Stub struct{}

// Name is "stub".
func (Stub) Name() string { return "stub" }

// Live is false: the stub never costs money.
func (Stub) Live() bool { return false }

var stubAnswers sync.Map // tool name -> func(Turn) json.RawMessage

// RegisterStubAnswer gives the stub a deterministic structured answer for a
// tool a caller uses as its output (Studio's tagging): when a turn offers
// that tool and its user turn carries no [[tool:...]] trigger, the stub calls
// it with fn(turn) as the arguments. Real providers are unaffected.
func RegisterStubAnswer(tool string, fn func(Turn) json.RawMessage) { stubAnswers.Store(tool, fn) }

func stubAnswer(t Turn, seed string) (Block, bool) {
	for _, ts := range t.Tools {
		if v, ok := stubAnswers.Load(ts.Name); ok {
			in := v.(func(Turn) json.RawMessage)(t)
			if !json.Valid(in) {
				in = json.RawMessage(`{}`)
			}
			return Block{Type: BlockToolUse, ToolUseID: stubID("toolu", seed, 0), Name: ts.Name, Input: in}, true
		}
	}
	return Block{}, false
}

var stubTrigger = regexp.MustCompile(`\[\[tool:([A-Za-z0-9_.\-]+)(?:\s+(\{.*?\}))?\]\]`)

// Complete answers deterministically.
func (Stub) Complete(ctx context.Context, t Turn, onText func(string)) (TurnResult, error) {
	if err := ctx.Err(); err != nil {
		return TurnResult{}, err
	}
	var last Message
	if n := len(t.Messages); n > 0 {
		last = t.Messages[n-1]
	}
	prompt := t.System
	var media int64
	for _, m := range t.Messages {
		for _, b := range m.Content {
			prompt += b.Text + string(b.Input)
			media += mediaTokens(b)
		}
	}
	echo := ""
	if imgs, docs := mediaCounts(last); imgs+docs > 0 {
		echo = fmt.Sprintf(" [media: %s, %s]", plural(imgs, "image"), plural(docs, "document"))
	}
	userText := last.Text()
	res := TurnResult{Model: t.Model, Stop: StopEndTurn}
	var reply string
	var calls []Block

	switch {
	case strings.Contains(userText, "[[error]]"):
		return TurnResult{}, platform.UpstreamFailed("The model (stub)", fmt.Errorf("stub error trigger"))
	case hasToolResults(last):
		names := toolNames(t.Messages)
		var parts []string
		for _, b := range last.Content {
			if b.Type == BlockToolResult {
				parts = append(parts, fmt.Sprintf("stub: %s returned %s", names[b.ToolUseID], b.Text))
				// A tool result carrying a trigger chains another call, so
				// tests can drive the loop to max_steps.
				for i, m := range stubTrigger.FindAllStringSubmatch(b.Text, -1) {
					calls = append(calls, stubCall(m, b.Text+fmt.Sprint(len(t.Messages)), i))
				}
			}
		}
		reply = strings.Join(parts, "\n")
		if len(calls) > 0 {
			res.Stop = StopToolUse
		}
	case stubTrigger.MatchString(userText):
		for i, m := range stubTrigger.FindAllStringSubmatch(userText, -1) {
			calls = append(calls, stubCall(m, userText, i))
		}
		reply = "Calling " + calls[0].Name + "." + echo
		res.Stop = StopToolUse
	default:
		if call, ok := stubAnswer(t, userText); ok {
			calls = append(calls, call)
			reply = "Calling " + call.Name + "." + echo
			res.Stop = StopToolUse
		} else {
			reply = "stub reply: " + strings.TrimSpace(userText) + echo
		}
	}
	if strings.Contains(userText, "[[max_tokens]]") {
		res.Stop = StopMaxTokens
		calls = nil
	}

	words := strings.Fields(reply)
	for i, w := range words {
		if i > 0 {
			w = " " + w
		}
		if onText != nil {
			onText(w)
		}
	}
	content := []Block{{Type: BlockText, Text: strings.Join(words, " ")}}
	content = append(content, calls...)
	res.Message = Message{Role: "assistant", Content: content}
	res.Usage = Usage{In: int64((len(prompt)+3)/4) + media, Out: int64(len(words) + 8*len(calls))}
	res.Ref = stubID("msg_stub", prompt, len(t.Messages))
	return res, nil
}

func stubCall(m []string, seed string, i int) Block {
	input := json.RawMessage(`{}`)
	if m[2] != "" && json.Valid([]byte(m[2])) {
		input = json.RawMessage(m[2])
	}
	return Block{Type: BlockToolUse, ToolUseID: stubID("toolu", seed, i), Name: m[1], Input: input}
}

func hasToolResults(m Message) bool {
	for _, b := range m.Content {
		if b.Type == BlockToolResult {
			return true
		}
	}
	return false
}

func toolNames(msgs []Message) map[string]string {
	out := map[string]string{}
	for _, m := range msgs {
		for _, b := range m.Content {
			if b.Type == BlockToolUse {
				out[b.ToolUseID] = b.Name
			}
		}
	}
	return out
}

func stubID(prefix, seed string, n int) string {
	h := sha256.Sum256([]byte(fmt.Sprintf("%s|%d", seed, n)))
	return prefix + "_" + hex.EncodeToString(h[:6])
}

func plural(n int, word string) string {
	if n == 1 {
		return "1 " + word
	}
	return fmt.Sprintf("%d %ss", n, word)
}
