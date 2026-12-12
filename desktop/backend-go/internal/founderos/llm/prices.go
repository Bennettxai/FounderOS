package llm

import (
	"math"
	"strings"
	"sync"
)

// Price is USD per million tokens. The table below is configuration: edit it
// when a price changes. A model missing from it meters with cost_cents null
// ("Price not set", M11 §6.2); a cost is never guessed.
type Price struct {
	InputPerM      float64 // uncached input
	OutputPerM     float64
	CacheReadPerM  float64
	CacheWritePerM float64 // 5-minute cache writes
	// Prompts above LongInputOver input tokens bill at the Long rates
	// (0 means no long-context tier).
	LongInputOver  int64
	LongInputPerM  float64
	LongOutputPerM float64
}

// prices, from Anthropic's first-party rates as listed in the Claude API
// reference on 2026-11-22 (input and output; Opus 5.5 and Sonnet 5.5 cache
// reads as listed). Cache writes are 1.25x input and Haiku 5.5's cache read
// 0.1x input, the documented multipliers; the per-model figures for those
// two were not listed, so they are derived, not quoted.
var prices = map[string]Price{
	"claude-opus-5-5":   {InputPerM: 4.00, OutputPerM: 20.00, CacheReadPerM: 0.20, CacheWritePerM: 5.00},
	"claude-sonnet-5-5": {InputPerM: 2.00, OutputPerM: 10.00, CacheReadPerM: 0.10, CacheWritePerM: 2.50},
	"claude-haiku-5-5": {InputPerM: 0.10, OutputPerM: 0.50, CacheReadPerM: 0.01, CacheWritePerM: 0.125,
		LongInputOver: 100_000, LongInputPerM: 0.50, LongOutputPerM: 2.50},
}

var pricesMu sync.RWMutex

// PriceFor returns the price of a model. Gateway-style names
// ("anthropic/claude-sonnet-5-5") resolve to the bare model.
func PriceFor(model string) (Price, bool) {
	pricesMu.RLock()
	defer pricesMu.RUnlock()
	if p, ok := prices[model]; ok {
		return p, true
	}
	if i := strings.LastIndex(model, "/"); i >= 0 {
		p, ok := prices[model[i+1:]]
		return p, ok
	}
	return Price{}, false
}

// SetPrice adds or replaces a model's price (tests, and a future settings hook).
func SetPrice(model string, p Price) {
	pricesMu.Lock()
	prices[model] = p
	pricesMu.Unlock()
}

// CostCents prices a usage in cents (4 decimals). ok is false when the model
// has no price.
func CostCents(model string, u Usage) (float64, bool) {
	p, ok := PriceFor(model)
	if !ok {
		return 0, false
	}
	in, out := p.InputPerM, p.OutputPerM
	if p.LongInputOver > 0 && u.In+u.CacheRead > p.LongInputOver {
		in, out = p.LongInputPerM, p.LongOutputPerM
	}
	uncached := u.In - u.CacheWrite
	if uncached < 0 {
		uncached = 0
	}
	usd := (float64(uncached)*in + float64(u.CacheWrite)*p.CacheWritePerM +
		float64(u.CacheRead)*p.CacheReadPerM + float64(u.Out)*out) / 1e6
	return math.Round(usd*100*10000) / 10000, true
}
