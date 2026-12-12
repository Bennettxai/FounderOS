package llm

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// OpenAICompat is any OpenAI-compatible chat completions gateway (Vercel AI
// Gateway, MIOSA completions, OpenRouter): POST <base>/chat/completions with
// stream=true and usage in the last chunk. Images go as image_url parts with
// data URLs; PDFs aren't sent (gateways differ on documents), and the model
// gets a line saying so.
type OpenAICompat struct {
	baseURL string
	key     string
	hc      *http.Client
}

// NewOpenAICompat builds the provider. baseURL ends before /chat/completions
// (for example https://ai-gateway.vercel.sh/v1).
func NewOpenAICompat(baseURL, key string, hc *http.Client) *OpenAICompat {
	if hc == nil {
		hc = platform.OutboundClient("llm", 10*time.Minute)
	}
	// Guarded, and a gateway error never carries the key it was sent (§6.8).
	return &OpenAICompat{baseURL: strings.TrimRight(baseURL, "/"), key: key, hc: platform.OutboundWrap("llm", hc)}
}

// Name is "openai_compat".
func (*OpenAICompat) Name() string { return "openai_compat" }

// Live is true: gateway calls cost money.
func (*OpenAICompat) Live() bool { return true }

type oaMessage struct {
	Role       string       `json:"role"`
	Content    any          `json:"content"` // *string, or []oaPart for a user turn with images
	ToolCalls  []oaToolCall `json:"tool_calls,omitempty"`
	ToolCallID string       `json:"tool_call_id,omitempty"`
}

// oaPart is one part of a multi-part user message: text, or an image as a
// data URL.
type oaPart struct {
	Type     string      `json:"type"` // text | image_url
	Text     string      `json:"text,omitempty"`
	ImageURL *oaImageURL `json:"image_url,omitempty"`
}

type oaImageURL struct {
	URL string `json:"url"`
}

type oaToolCall struct {
	Index    *int   `json:"index,omitempty"`
	ID       string `json:"id,omitempty"`
	Type     string `json:"type,omitempty"`
	Function struct {
		Name      string `json:"name,omitempty"`
		Arguments string `json:"arguments"`
	} `json:"function"`
}

type oaTool struct {
	Type     string `json:"type"`
	Function struct {
		Name        string         `json:"name"`
		Description string         `json:"description,omitempty"`
		Parameters  map[string]any `json:"parameters"`
	} `json:"function"`
}

type oaRequest struct {
	Model         string      `json:"model"`
	Messages      []oaMessage `json:"messages"`
	Tools         []oaTool    `json:"tools,omitempty"`
	MaxTokens     int         `json:"max_tokens,omitempty"`
	Stream        bool        `json:"stream"`
	StreamOptions struct {
		IncludeUsage bool `json:"include_usage"`
	} `json:"stream_options"`
}

type oaChunk struct {
	ID      string `json:"id"`
	Model   string `json:"model"`
	Choices []struct {
		Delta struct {
			Content   *string      `json:"content"`
			ToolCalls []oaToolCall `json:"tool_calls"`
		} `json:"delta"`
		FinishReason *string `json:"finish_reason"`
	} `json:"choices"`
	Usage *struct {
		PromptTokens        int64 `json:"prompt_tokens"`
		CompletionTokens    int64 `json:"completion_tokens"`
		PromptTokensDetails *struct {
			CachedTokens int64 `json:"cached_tokens"`
		} `json:"prompt_tokens_details"`
	} `json:"usage"`
	Error *struct {
		Message string `json:"message"`
	} `json:"error"`
}

func strp(s string) *string { return &s }

func toOpenAIMessages(system string, msgs []Message) []oaMessage {
	var out []oaMessage
	if system != "" {
		out = append(out, oaMessage{Role: "system", Content: strp(system)})
	}
	for _, m := range msgs {
		if m.Role == "assistant" {
			om := oaMessage{Role: "assistant"}
			if t := m.Text(); t != "" {
				om.Content = strp(t)
			}
			for _, c := range m.ToolCalls() {
				tc := oaToolCall{ID: c.ToolUseID, Type: "function"}
				tc.Function.Name = c.Name
				tc.Function.Arguments = string(c.Input)
				om.ToolCalls = append(om.ToolCalls, tc)
			}
			out = append(out, om)
			continue
		}
		var text []string
		var parts []oaPart
		images := false
		for _, b := range m.Content {
			switch b.Type {
			case BlockToolResult:
				content := b.Text
				if b.IsError {
					content = "Error: " + content
				}
				out = append(out, oaMessage{Role: "tool", ToolCallID: b.ToolUseID, Content: strp(content)})
			case BlockText:
				text = append(text, b.Text)
				parts = append(parts, oaPart{Type: "text", Text: b.Text})
			case BlockImage:
				if len(b.Data) == 0 {
					continue
				}
				url := "data:" + b.MediaType + ";base64," + base64.StdEncoding.EncodeToString(b.Data)
				parts = append(parts, oaPart{Type: "image_url", ImageURL: &oaImageURL{URL: url}})
				images = true
			case BlockDocument:
				// Chat completions has no portable document part, so the
				// model is told plainly instead of getting nothing.
				note := notSent(b.label() + " is a PDF, and the openai_compat model gateway can't take PDF documents (the anthropic provider reads them).").Text
				text = append(text, note)
				parts = append(parts, oaPart{Type: "text", Text: note})
			}
		}
		switch {
		case images:
			out = append(out, oaMessage{Role: "user", Content: parts})
		case len(text) > 0:
			out = append(out, oaMessage{Role: "user", Content: strp(strings.Join(text, "\n"))})
		}
	}
	return out
}

// Complete streams one chat completion.
func (o *OpenAICompat) Complete(ctx context.Context, t Turn, onText func(string)) (TurnResult, error) {
	req := oaRequest{Model: t.Model, Messages: toOpenAIMessages(t.System, t.Messages), MaxTokens: t.MaxTokens, Stream: true}
	req.StreamOptions.IncludeUsage = true
	for _, spec := range t.Tools {
		var tl oaTool
		tl.Type = "function"
		tl.Function.Name, tl.Function.Description = spec.Name, spec.Description
		tl.Function.Parameters = spec.Schema
		if tl.Function.Parameters == nil {
			tl.Function.Parameters = map[string]any{"type": "object", "properties": map[string]any{}}
		}
		req.Tools = append(req.Tools, tl)
	}
	body, err := json.Marshal(req)
	if err != nil {
		return TurnResult{}, err
	}
	hr, err := http.NewRequestWithContext(ctx, http.MethodPost, o.baseURL+"/chat/completions", bytes.NewReader(body))
	if err != nil {
		return TurnResult{}, err
	}
	hr.Header.Set("Authorization", "Bearer "+o.key)
	hr.Header.Set("Content-Type", "application/json")
	hr.Header.Set("Accept", "text/event-stream")
	resp, err := o.hc.Do(hr)
	if err != nil {
		return TurnResult{}, platform.UpstreamFailed("The model gateway", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		msg := fmt.Errorf("HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(b)))
		switch {
		case resp.StatusCode == http.StatusTooManyRequests:
			return TurnResult{}, platform.RateLimited("The model gateway is rate limiting this key; try again shortly.")
		case resp.StatusCode == http.StatusBadRequest:
			return TurnResult{}, &platform.Error{Status: 422, Code: "provider_refused", Message: "The model gateway refused the request: " + msg.Error(), Cause: msg}
		default:
			return TurnResult{}, platform.UpstreamFailed("The model gateway", msg)
		}
	}

	res := TurnResult{Model: t.Model, Stop: StopEndTurn}
	var text strings.Builder
	calls := map[int]*oaToolCall{}
	finish := ""
	sc := bufio.NewScanner(resp.Body)
	sc.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if data == "[DONE]" {
			break
		}
		var ch oaChunk
		if err := json.Unmarshal([]byte(data), &ch); err != nil {
			return TurnResult{}, platform.UpstreamFailed("The model gateway", fmt.Errorf("bad stream chunk: %w", err))
		}
		if ch.Error != nil {
			return TurnResult{}, platform.UpstreamFailed("The model gateway", fmt.Errorf("%s", ch.Error.Message))
		}
		if ch.ID != "" {
			res.Ref = ch.ID
		}
		if ch.Model != "" {
			res.Model = ch.Model
		}
		for _, c := range ch.Choices {
			if c.Delta.Content != nil && *c.Delta.Content != "" {
				text.WriteString(*c.Delta.Content)
				if onText != nil {
					onText(*c.Delta.Content)
				}
			}
			for _, tc := range c.Delta.ToolCalls {
				i := 0
				if tc.Index != nil {
					i = *tc.Index
				}
				cur, ok := calls[i]
				if !ok {
					cur = &oaToolCall{}
					calls[i] = cur
				}
				if tc.ID != "" {
					cur.ID = tc.ID
				}
				if tc.Function.Name != "" {
					cur.Function.Name = tc.Function.Name
				}
				cur.Function.Arguments += tc.Function.Arguments
			}
			if c.FinishReason != nil {
				finish = *c.FinishReason
			}
		}
		if ch.Usage != nil {
			cached := int64(0)
			if ch.Usage.PromptTokensDetails != nil {
				cached = ch.Usage.PromptTokensDetails.CachedTokens
			}
			res.Usage = Usage{In: ch.Usage.PromptTokens - cached, Out: ch.Usage.CompletionTokens, CacheRead: cached}
		}
	}
	if err := sc.Err(); err != nil {
		return TurnResult{}, platform.UpstreamFailed("The model gateway", err)
	}

	msg := Message{Role: "assistant"}
	if text.Len() > 0 {
		msg.Content = append(msg.Content, Block{Type: BlockText, Text: text.String()})
	}
	idx := make([]int, 0, len(calls))
	for i := range calls {
		idx = append(idx, i)
	}
	sort.Ints(idx)
	for _, i := range idx {
		c := calls[i]
		args := json.RawMessage(c.Function.Arguments)
		if len(args) == 0 {
			args = json.RawMessage(`{}`)
		}
		msg.Content = append(msg.Content, Block{Type: BlockToolUse, ToolUseID: c.ID, Name: c.Function.Name, Input: args})
	}
	res.Message = msg
	switch finish {
	case "tool_calls", "function_call":
		res.Stop = StopToolUse
	case "length":
		res.Stop = StopMaxTokens
	case "content_filter":
		res.Stop = StopRefusal
	default:
		if len(calls) > 0 {
			res.Stop = StopToolUse
		}
	}
	return res, nil
}
