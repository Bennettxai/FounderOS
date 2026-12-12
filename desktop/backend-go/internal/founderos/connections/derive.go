package connections

import (
	"crypto/hmac"
	"crypto/sha256"
	"fmt"
	"sort"
	"strings"
	"time"
)

// Freshness (§11 Q7): a success keeps an entry Live for 15 minutes; a read
// rechecks after 60 s; the background job rechecks after 10 minutes.
const (
	LiveFor       = 15 * time.Minute
	RecheckOnRead = 60 * time.Second
	RecheckJob    = 10 * time.Minute
)

// StatusRow is one fos_connection_status row (the latest check of a subject).
type StatusRow struct {
	Slug          string
	Capability    string
	SubjectUserID *string
	OK            bool
	CheckedAt     time.Time
	OKAt          *time.Time
	CredFP        []byte
	LatencyMS     *int
	HTTPStatus    *int
	ErrorCode     *string
	Detail        *string
	Degraded      bool
	Warnings      []string
	Meta          map[string]any
	Fake          bool
}

// DeriveInput is everything derive looks at.
type DeriveInput struct {
	Catalogue  bool       // a catalogue-only entry
	HasCred    bool       // a credential exists in an allowed source
	FP         []byte     // its fingerprint now
	Check      *StatusRow // the latest check, if any
	FakeActive bool       // FOS_FAKES covers the entry
	Forced     bool       // FOS_TEST_FORCE_CONNECTIONS=not_set_up
	Now        time.Time
	// NoCheck means the entry has no free check (Zernio, Trakyo, Fathom):
	// it reads Key saved with this detail.
	NoCheck string
}

// Derived is derive's answer.
type Derived struct {
	State  State
	Usable bool
	Fake   bool
	Detail string
}

// derive is the one state function (§5.1). In order:
//  1. no credential, or a catalogue-only entry: not_set_up;
//  2. the latest check failed against the current credential: error;
//  3. the latest check passed against the current credential under 15
//     minutes ago, and no fake is active: live;
//  4. anything else: key_saved.
//
// A fake caps the state at key_saved and never invents a credential.
// usable = fake or live or key_saved. The force flag reads not_set_up and
// unusable everywhere.
func derive(in DeriveInput) (out Derived) {
	if in.Forced {
		return Derived{State: StateNotSetUp, Fake: in.FakeActive, Detail: "Forced to Not set up (FOS_TEST_FORCE_CONNECTIONS)."}
	}
	out = Derived{Fake: in.FakeActive}
	defer func() { out.Usable = out.Fake || out.State == StateLive || out.State == StateKeySaved }()
	if in.Catalogue {
		out.State, out.Detail = StateNotSetUp, "No connector in FounderOS yet."
		return out
	}
	if !in.HasCred {
		out.State, out.Detail = StateNotSetUp, "Not set up."
		if in.FakeActive {
			out.Detail = "Not set up. A fake is answering in its place."
		}
		return out
	}
	c := in.Check
	match := c != nil && len(c.CredFP) > 0 && hmac.Equal(c.CredFP, in.FP)
	switch {
	case match && !c.OK:
		out.State = StateError
		out.Detail = "The last check failed."
		if c.Detail != nil && *c.Detail != "" {
			out.Detail = *c.Detail
		}
		return out
	case match && c.OK && c.OKAt != nil && in.Now.Sub(*c.OKAt) < LiveFor && !in.FakeActive && !c.Fake:
		out.State = StateLive
		out.Detail = "Checked " + ago(in.Now, c.CheckedAt) + "."
		if c.Degraded {
			out.Detail = "Live with warnings. " + strings.Join(c.Warnings, " ")
		}
		return out
	}
	out.State = StateKeySaved
	switch {
	case in.FakeActive:
		out.Detail = "A fake is answering; the real service isn't called."
	case in.NoCheck != "":
		out.Detail = in.NoCheck
	case c == nil || !match:
		out.Detail = "Not checked yet."
	default:
		out.Detail = "Not checked since " + c.CheckedAt.UTC().Format("15:04") + " UTC."
	}
	return out
}

func ago(now, at time.Time) string {
	d := now.Sub(at)
	switch {
	case d < time.Minute:
		return "just now"
	case d < time.Hour:
		m := int(d / time.Minute)
		if m == 1 {
			return "1 min ago"
		}
		return fmt.Sprintf("%d min ago", m)
	default:
		return "at " + at.UTC().Format("15:04") + " UTC"
	}
}

// credFP is the first 16 bytes of HMAC-SHA256(TOKEN_ENCRYPTION_KEY, the
// credential), over the values in name order. The fingerprint tells derive
// whether a stored check was made against the credential in use now.
func credFP(key []byte, values map[string]string) []byte {
	if len(values) == 0 {
		return nil
	}
	names := make([]string, 0, len(values))
	for k := range values {
		names = append(names, k)
	}
	sort.Strings(names)
	m := hmac.New(sha256.New, key)
	for _, n := range names {
		m.Write([]byte(n))
		m.Write([]byte{0})
		m.Write([]byte(values[n]))
		m.Write([]byte{0})
	}
	return m.Sum(nil)[:16]
}
