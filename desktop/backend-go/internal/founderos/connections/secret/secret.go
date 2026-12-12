// Package secret holds a credential value that can't leak by accident
// (spec/modules/M10-connections.md §5.2). Printing, formatting, JSON, text
// marshalling and slog all show "[redacted]"; only Reveal returns the plain
// text, and only service clients call it.
package secret

import (
	"fmt"
	"log/slog"
)

// Redacted is what every printing path shows.
const Redacted = "[redacted]"

// Value is a secret. The zero value is empty.
type Value struct{ v string }

// New wraps s.
func New(s string) Value { return Value{v: s} }

// Reveal returns the plain text. Only service clients call it.
func (v Value) Reveal() string { return v.v }

// Empty reports whether there is no value.
func (v Value) Empty() bool { return v.v == "" }

// Len is the value's length (the last 4 rule needs it; the value stays hidden).
func (v Value) Len() int { return len(v.v) }

// String is "[redacted]" (or "" when empty, so an empty value reads as absent).
func (v Value) String() string {
	if v.v == "" {
		return ""
	}
	return Redacted
}

// GoString keeps %#v from printing the field.
func (v Value) GoString() string { return "secret.Value(" + Redacted + ")" }

// Format covers every fmt verb, including %v, %+v, %q and %x.
func (v Value) Format(f fmt.State, verb rune) {
	switch verb {
	case 'v':
		if f.Flag('#') {
			_, _ = f.Write([]byte(v.GoString()))
			return
		}
	}
	_, _ = f.Write([]byte(Redacted))
}

// MarshalJSON writes "[redacted]".
func (v Value) MarshalJSON() ([]byte, error) { return []byte(`"` + Redacted + `"`), nil }

// MarshalText writes "[redacted]".
func (v Value) MarshalText() ([]byte, error) { return []byte(Redacted), nil }

// LogValue keeps slog from printing it.
func (v Value) LogValue() slog.Value { return slog.StringValue(Redacted) }

var (
	_ fmt.Stringer   = Value{}
	_ fmt.GoStringer = Value{}
	_ fmt.Formatter  = Value{}
	_ slog.LogValuer = Value{}
)
