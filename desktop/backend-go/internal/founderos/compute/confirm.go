package compute

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
)

// confirmSigner mints and checks the §5.1 confirm tokens: HMAC-SHA256 over
// workspace, computer, action, params hash, estimate and rate, valid 10 min.
// A changed rate, estimate or param needs a new 412, so a confirmation binds
// to the exact cost the person saw.
type confirmSigner struct{ key []byte }

func newConfirmSigner(secret string) confirmSigner {
	if secret == "" {
		// No SECRET_KEY (a dev install): a per-process key still binds tokens.
		b := make([]byte, 32)
		_, _ = rand.Read(b)
		return confirmSigner{key: b}
	}
	return confirmSigner{key: []byte("fos-compute-confirm:" + secret)}
}

type confirmSubject struct {
	Workspace uuid.UUID
	Computer  string // a computer id, or "new" on create
	Action    Action
	Params    any
	Estimate  *float64
	Rate      *float64
}

func (s confirmSubject) message(exp int64) []byte {
	p, _ := json.Marshal(s.Params)
	ph := sha256.Sum256(p)
	f := func(v *float64) string {
		if v == nil {
			return "null"
		}
		return strconv.FormatFloat(*v, 'f', 4, 64)
	}
	return []byte(strings.Join([]string{
		s.Workspace.String(), s.Computer, string(s.Action), base64.RawURLEncoding.EncodeToString(ph[:]),
		f(s.Estimate), f(s.Rate), strconv.FormatInt(exp, 10),
	}, "|"))
}

func (c confirmSigner) mint(s confirmSubject, now time.Time) (string, time.Time) {
	exp := now.Add(confirmValidFor).Truncate(time.Second)
	var eb [8]byte
	binary.BigEndian.PutUint64(eb[:], uint64(exp.Unix()))
	m := hmac.New(sha256.New, c.key)
	m.Write(s.message(exp.Unix()))
	return base64.RawURLEncoding.EncodeToString(eb[:]) + "." + base64.RawURLEncoding.EncodeToString(m.Sum(nil)), exp
}

func (c confirmSigner) valid(token string, s confirmSubject, now time.Time) bool {
	head, sig, ok := strings.Cut(token, ".")
	if !ok {
		return false
	}
	eb, err := base64.RawURLEncoding.DecodeString(head)
	if err != nil || len(eb) != 8 {
		return false
	}
	exp := int64(binary.BigEndian.Uint64(eb))
	if now.Unix() > exp {
		return false
	}
	got, err := base64.RawURLEncoding.DecodeString(sig)
	if err != nil {
		return false
	}
	m := hmac.New(sha256.New, c.key)
	m.Write(s.message(exp))
	return hmac.Equal(got, m.Sum(nil))
}

// statement builds the §3.7 title and lines for an action (ported words,
// GladOS controls.ts).
func statement(c *Computer, a Action, p ActionParams, rateCents *float64) (title string, lines []string, label string, danger bool) {
	rateLine := "FounderOS bills it by the hour while it runs; it hasn't reported this one's rate."
	if rateCents != nil {
		rateLine = fmt.Sprintf("Billed at %s while it runs.", RateText(rateCents))
	}
	switch a {
	case ActStart, ActWake:
		return "Start " + c.Name + "?", []string{rateLine}, "Start", false
	case ActRestart:
		return "Restart " + c.Name + "?", []string{"Anything running on it is interrupted. It keeps billing while it runs."}, "Restart", false
	case ActStop:
		l := "It keeps its disk. Running processes and memory are lost. Billing stops until it's started again."
		if c.AlwaysOn {
			l += " Anything it serves goes offline."
		}
		return "Stop " + c.Name + "?", []string{l}, "Stop", false
	case ActPause, ActSleep:
		l := "It keeps its disk and memory and can be resumed."
		if c.PausedCents != nil {
			l += fmt.Sprintf(" While asleep it bills %s.", RateText(c.PausedCents))
		} else {
			l += " Paused sandboxes bill a small storage rate."
		}
		return "Pause " + c.Name + "?", []string{l}, "Pause", false
	case ActResume:
		return "Resume " + c.Name + "?", []string{rateLine}, "Resume", false
	case ActExtend, ActKeepalive:
		return "Extend " + c.Name + "?", []string{fmt.Sprintf("Its time to live is reset to %s from now.", ttlWords(p.TTLSec)), rateLine}, "Extend", false
	case ActDelete:
		return "Delete " + c.Name + "?", []string{"It's deleted with its disk. This can't be undone."}, "Delete", true
	}
	return string(a) + " " + c.Name + "?", []string{rateLine}, "Confirm", false
}

func ttlWords(sec int) string {
	switch sec {
	case 3600:
		return "1 hour"
	case 86400:
		return "1 day"
	}
	if sec%3600 == 0 {
		return fmt.Sprintf("%d hours", sec/3600)
	}
	return fmt.Sprintf("%d minutes", sec/60)
}
