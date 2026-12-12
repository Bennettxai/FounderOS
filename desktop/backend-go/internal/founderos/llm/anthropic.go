package llm

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"

	"github.com/anthropics/anthropic-sdk-go/v2"
	"github.com/anthropics/anthropic-sdk-go/v2/option"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Anthropic is the Claude Messages API provider, through the official Go SDK
// with streaming, tool use, and image and PDF document blocks (base64).
type Anthropic struct {
	client anthropic.Client
}

// NewAnthropic builds the provider. baseURL is empty for the real API (tests
// point it at a local server); opts are extra SDK options.
func NewAnthropic(apiKey, baseURL string, hc *http.Client, opts ...option.RequestOption) *Anthropic {
	o := []option.RequestOption{option.WithAPIKey(apiKey)}
	if baseURL != "" {
		o = append(o, option.WithBaseURL(baseURL))
	}
	// A Claude error never carries the key it was sent (§6.8).
	o = append(o, option.WithHTTPClient(platform.OutboundWrap("llm", hc)))
	o = append(o, opts...)
	return &Anthropic{client: anthropic.NewClient(o...)}
}

// Name is "anthropic".
func (*Anthropic) Name() string { return "anthropic" }

// Live is true: Claude calls cost money.
func (*Anthropic) Live() bool { return true }

// Complete streams one Messages call and returns the accumulated message.
// Text deltas go to onText as they arrive. The returned Message keeps the
// SDK's exact assistant message as Native, so thinking blocks are passed back
// unchanged on the next turn of the tool loop.
func (a *Anthropic) Complete(ctx context.Context, t Turn, onText func(string)) (TurnResult, error) {
	params := anthropic.MessageNewParams{
		Model:     anthropic.Model(t.Model),
		MaxTokens: int64(t.MaxTokens),
		Messages:  toAnthropicMessages(t.Messages),
	}
	if t.System != "" {
		params.System = []anthropic.TextBlockParam{{Text: t.System}}
	}
	for _, spec := range t.Tools {
		tp := anthropic.ToolParam{
			Name:                spec.Name,
			InputSchema:         toInputSchema(spec.Schema),
			EagerInputStreaming: anthropic.Bool(true),
		}
		if spec.Description != "" {
			tp.Description = anthropic.String(spec.Description)
		}
		params.Tools = append(params.Tools, anthropic.ToolUnionParam{OfTool: &tp})
	}

	stream := a.client.Messages.NewStreaming(ctx, params)
	msg := anthropic.Message{}
	for stream.Next() {
		ev := stream.Current()
		if err := msg.Accumulate(ev); err != nil {
			return TurnResult{}, platform.UpstreamFailed("Claude", err)
		}
		if d, ok := ev.AsAny().(anthropic.ContentBlockDeltaEvent); ok {
			if td, ok := d.Delta.AsAny().(anthropic.TextDelta); ok && onText != nil {
				onText(td.Text)
			}
		}
	}
	if err := stream.Err(); err != nil {
		return TurnResult{}, anthropicError(err)
	}

	out := Message{Role: "assistant", Native: msg.ToParam()}
	for _, b := range msg.Content {
		switch v := b.AsAny().(type) {
		case anthropic.TextBlock:
			out.Content = append(out.Content, Block{Type: BlockText, Text: v.Text})
		case anthropic.ToolUseBlock:
			raw := json.RawMessage(v.JSON.Input.Raw())
			if len(raw) == 0 {
				raw = json.RawMessage(`{}`)
			}
			out.Content = append(out.Content, Block{Type: BlockToolUse, ToolUseID: v.ID, Name: v.Name, Input: raw})
		}
	}
	u := msg.Usage
	return TurnResult{
		Message: out,
		Stop:    normalizeAnthropicStop(string(msg.StopReason)),
		Usage: Usage{
			In:         u.InputTokens + u.CacheCreationInputTokens,
			Out:        u.OutputTokens,
			CacheRead:  u.CacheReadInputTokens,
			CacheWrite: u.CacheCreationInputTokens,
		},
		Ref:   msg.ID,
		Model: string(msg.Model),
	}, nil
}

func normalizeAnthropicStop(s string) string {
	switch s {
	case "end_turn", "stop_sequence", "pause_turn":
		return StopEndTurn
	case "tool_use":
		return StopToolUse
	case "max_tokens":
		return StopMaxTokens
	case "refusal":
		return StopRefusal
	}
	return s
}

func toInputSchema(schema map[string]any) anthropic.ToolInputSchemaParam {
	p := anthropic.ToolInputSchemaParam{Properties: map[string]any{}}
	if schema == nil {
		return p
	}
	extra := map[string]any{}
	for k, v := range schema {
		switch k {
		case "type":
		case "properties":
			p.Properties = v
		case "required":
			switch r := v.(type) {
			case []string:
				p.Required = r
			case []any:
				for _, x := range r {
					if s, ok := x.(string); ok {
						p.Required = append(p.Required, s)
					}
				}
			}
		default:
			extra[k] = v
		}
	}
	if len(extra) > 0 {
		p.ExtraFields = extra
	}
	return p
}

func toAnthropicMessages(msgs []Message) []anthropic.MessageParam {
	out := make([]anthropic.MessageParam, 0, len(msgs))
	for _, m := range msgs {
		if n, ok := m.Native.(anthropic.MessageParam); ok {
			out = append(out, n)
			continue
		}
		var blocks []anthropic.ContentBlockParamUnion
		for _, b := range m.Content {
			switch b.Type {
			case BlockText:
				if b.Text != "" {
					blocks = append(blocks, anthropic.NewTextBlock(b.Text))
				}
			case BlockToolUse:
				in := b.Input
				if len(in) == 0 {
					in = json.RawMessage(`{}`)
				}
				blocks = append(blocks, anthropic.NewToolUseBlock(b.ToolUseID, in, b.Name))
			case BlockToolResult:
				blocks = append(blocks, anthropic.NewToolResultBlock(b.ToolUseID, b.Text, b.IsError))
			case BlockImage:
				if m.Role == "user" && len(b.Data) > 0 {
					blocks = append(blocks, anthropic.NewImageBlockBase64(b.MediaType, base64.StdEncoding.EncodeToString(b.Data)))
				}
			case BlockDocument:
				if m.Role == "user" && len(b.Data) > 0 {
					doc := anthropic.NewDocumentBlock(anthropic.Base64PDFSourceParam{Data: base64.StdEncoding.EncodeToString(b.Data)})
					if b.Title != "" {
						doc.OfDocument.Title = anthropic.String(b.Title)
					}
					blocks = append(blocks, doc)
				}
			}
		}
		if m.Role == "assistant" {
			out = append(out, anthropic.NewAssistantMessage(blocks...))
		} else {
			out = append(out, anthropic.NewUserMessage(blocks...))
		}
	}
	return out
}

// anthropicError maps an SDK error onto the §6.3 statuses.
func anthropicError(err error) error {
	var ae *anthropic.Error
	if errors.As(err, &ae) {
		switch {
		case ae.StatusCode == http.StatusTooManyRequests:
			return platform.RateLimited("Claude is rate limiting this key; try again shortly.")
		case ae.StatusCode == http.StatusBadRequest:
			return &platform.Error{Status: 422, Code: "provider_refused", Message: fmt.Sprintf("Claude refused the request: %v", ae), Cause: err}
		default:
			return platform.UpstreamFailed("Claude", err)
		}
	}
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return err
	}
	return platform.UpstreamFailed("Claude", err)
}
