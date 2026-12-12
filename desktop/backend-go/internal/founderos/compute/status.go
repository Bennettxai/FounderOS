package compute

import (
	"fmt"
	"math"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/miosa"
)

// MapProvider turns a MIOSA status into a FounderOS status word (§4.1).
// Any value not in the table is StatusUnknown ("Reported as <raw>").
func MapProvider(kind Kind, raw string) Status {
	r := strings.ToLower(strings.TrimSpace(raw))
	if kind == KindSandbox {
		switch r {
		case "provisioning", "creating":
			return StatusMaking
		case "running", "active":
			return StatusRunning
		case "paused":
			return StatusAsleep
		case "stopped":
			return StatusStopped
		case "error", "failed":
			return StatusError
		case "destroyed", "deleted":
			return StatusGone
		}
		return StatusUnknown
	}
	switch r {
	case "provisioning", "creating":
		return StatusMaking
	case "starting":
		return StatusStarting
	case "active", "running":
		return StatusRunning
	case "stopping":
		return StatusStopping
	case "paused":
		return StatusAsleep
	case "stopped":
		return StatusStopped
	case "error", "failed":
		return StatusError
	case "destroyed", "deleted":
		return StatusGone
	}
	return StatusUnknown
}

// StatusText is the UI word for a status.
func StatusText(s Status, raw *string) string {
	switch s {
	case StatusMaking:
		return "Making"
	case StatusStarting:
		return "Starting"
	case StatusRunning:
		return "Running"
	case StatusStopping:
		return "Stopping"
	case StatusAsleep:
		return "Asleep"
	case StatusStopped:
		return "Stopped"
	case StatusWaiting:
		return "Waiting for first heartbeat"
	case StatusOffline:
		return "Offline"
	case StatusError:
		return "Error"
	case StatusGone:
		return "Gone"
	}
	if raw != nil && *raw != "" {
		return "Reported as " + *raw
	}
	return "Reported as unknown"
}

// Scrub is miosa.ScrubVendor: provider words shown in the UI say
// "FounderOS Compute", never the vendor name (X02).
func Scrub(s string) string { return miosa.ScrubVendor(s) }

// CentsPerCredit is MIOSA_CENTS_PER_CREDIT (default 1, GladOS 2026-10-25).
func CentsPerCredit() float64 {
	if v, err := strconv.ParseFloat(strings.TrimSpace(os.Getenv("MIOSA_CENTS_PER_CREDIT")), 64); err == nil && v > 0 {
		return v
	}
	return 1
}

// RateText is the honest rate line: "8 credits/h (about $0.08/h)", "under
// $0.01/h", or "Rate not given" (GladOS fmtRate parity).
func RateText(cents *float64) string {
	if cents == nil {
		return "Rate not given"
	}
	credits := *cents / CentsPerCredit()
	if *cents < 1 {
		return "under $0.01/h"
	}
	return fmt.Sprintf("%s credits/h (about $%.2f/h)", trimNum(credits), *cents/100)
}

func trimNum(v float64) string {
	if v == math.Trunc(v) {
		return strconv.FormatFloat(v, 'f', 0, 64)
	}
	return strconv.FormatFloat(v, 'f', 2, 64)
}

// MacRateText is a Mac's rate line.
const MacRateText = "Your Mac, no FounderOS charge"

func reason(s string) *string { return &s }

// actionsAllowed is the §3.1 row menu with the server's reasons.
func actionsAllowed(c *Computer, configured bool) []ActionAllowed {
	out := make([]ActionAllowed, 0, len(APIActions)+2)
	for _, a := range append(append([]Action{ActOpen}, APIActions...), ActDelete) {
		r := refusal(c, a, configured)
		out = append(out, ActionAllowed{Action: a, Allowed: r == nil, Reason: reasonText(r)})
	}
	return out
}

func reasonText(r *refused) *string {
	if r == nil {
		return nil
	}
	return reason(r.msg)
}

// refused is why an action can't run: its §5.1 code and the sentence.
type refused struct {
	code string
	msg  string
}

// refusal says why action a can't run on c now, or nil.
func refusal(c *Computer, a Action, configured bool) *refused {
	if c.Status == StatusGone || c.DeletedAt != nil {
		if c.SupersededBy != nil && c.DeletedAt == nil {
			return &refused{"state_conflict", "It was replaced by a new copy."}
		}
		return &refused{"state_conflict", "It was deleted."}
	}
	if a == ActDelete {
		return deleteRefusal(c, configured)
	}
	if c.SupersededBy != nil {
		return &refused{"state_conflict", "It's the old copy a resize left behind. Delete it when you no longer need it."}
	}
	if a == ActResize {
		return resizeRefusal(c, configured)
	}
	if c.Kind == KindMac {
		if a == ActOpen {
			return &refused{"wrong_kind", "FounderOS can't show a Mac's screen yet."}
		}
		return &refused{"wrong_kind", "Macs take work by pulling it, so FounderOS doesn't start or stop one."}
	}
	if !configured {
		return &refused{"not_configured", "FounderOS Compute isn't set up."}
	}
	if c.Status.Transitional() {
		return &refused{"state_conflict", fmt.Sprintf("It's %s; wait for it to finish.", strings.ToLower(StatusText(c.Status, nil)))}
	}
	st := c.Status
	if c.Kind == KindSandbox {
		switch a {
		case ActOpen:
			return &refused{"wrong_kind", "Cloud sandboxes have no desktop."}
		case ActStart:
			return &refused{"wrong_kind", "Cloud sandboxes resume instead of starting."}
		case ActRestart:
			return &refused{"wrong_kind", "Cloud sandboxes can't restart. Pause and resume instead."}
		case ActStop:
			if st == StatusStopped {
				return &refused{"state_conflict", "It's already stopped."}
			}
			if st != StatusRunning && st != StatusAsleep && st != StatusError {
				return &refused{"state_conflict", "Only a running or asleep sandbox can stop."}
			}
		case ActPause:
			if st == StatusAsleep {
				return &refused{"state_conflict", "It's already asleep."}
			}
			if st != StatusRunning {
				return &refused{"not_live", "Only a running sandbox can pause."}
			}
		case ActResume:
			if st == StatusRunning {
				return &refused{"state_conflict", "It's already running."}
			}
			if st != StatusAsleep && st != StatusStopped {
				return &refused{"state_conflict", "Only an asleep or stopped sandbox can resume."}
			}
		case ActExtend:
			if st != StatusRunning && st != StatusAsleep {
				return &refused{"not_live", "Only a running or asleep sandbox can be extended."}
			}
		}
		return nil
	}
	// Cloud computers.
	switch a {
	case ActOpen:
		if st != StatusRunning {
			return &refused{"not_live", fmt.Sprintf("This computer is %s. Start it to see its desktop here.", strings.ToLower(StatusText(st, c.ProviderStatus)))}
		}
	case ActStart:
		if st == StatusRunning {
			return &refused{"state_conflict", "It's already running."}
		}
		if st != StatusStopped && st != StatusError && st != StatusAsleep {
			return &refused{"state_conflict", "Only a stopped computer can start."}
		}
	case ActStop:
		if st == StatusStopped {
			return &refused{"state_conflict", "It's already stopped."}
		}
		if st != StatusRunning && st != StatusError {
			return &refused{"state_conflict", "Only a running computer can stop."}
		}
		if c.AlwaysOn {
			return nil // allowed; the statement says what goes offline
		}
	case ActRestart:
		if st != StatusRunning {
			return &refused{"not_live", "Only a running computer can restart."}
		}
	case ActPause:
		return &refused{"state_conflict", "FounderOS Compute can't pause a computer. Stop keeps its disk."}
	case ActResume:
		return &refused{"wrong_kind", "Computers start instead of resuming."}
	case ActExtend:
		return &refused{"wrong_kind", "Only cloud sandboxes have a time to live."}
	}
	return nil
}

// workerOnline is a live token with a beat within the online window.
func workerOnline(c *Computer, now time.Time) bool {
	return c.LastSeenAt != nil && now.Sub(*c.LastSeenAt) <= OnlineWindow
}

// ago says how long ago t was, in the GladOS style ("2 h", "4 min", "12 s").
func ago(now, t time.Time) string {
	d := now.Sub(t)
	switch {
	case d < time.Minute:
		return fmt.Sprintf("%d s", int(d.Seconds()))
	case d < time.Hour:
		return fmt.Sprintf("%d min", int(d.Minutes()))
	case d < 48*time.Hour:
		return fmt.Sprintf("%d h", int(d.Hours()))
	}
	return fmt.Sprintf("%d days", int(d.Hours()/24))
}

// ActionsAllowed is the row menu for c (exported for tests and M01).
func ActionsAllowed(c *Computer, configured bool) []ActionAllowed {
	return actionsAllowed(c, configured)
}

// deleteRefusal says why c can't be deleted now (§3.7 delete).
func deleteRefusal(c *Computer, configured bool) *refused {
	if c.Kind.Cloud() && !configured {
		return &refused{"not_configured", "FounderOS Compute isn't set up."}
	}
	if c.Status.Transitional() {
		return &refused{"state_conflict", fmt.Sprintf("It's %s; wait for it to finish.", strings.ToLower(StatusText(c.Status, nil)))}
	}
	return nil
}

// resizeRefusal says why c can't change size now.
func resizeRefusal(c *Computer, configured bool) *refused {
	if c.Kind == KindMac {
		return &refused{"wrong_kind", "A Mac's size is its own hardware."}
	}
	if !configured {
		return &refused{"not_configured", "FounderOS Compute isn't set up."}
	}
	if c.Status.Transitional() {
		return &refused{"state_conflict", fmt.Sprintf("It's %s; wait for it to finish.", strings.ToLower(StatusText(c.Status, nil)))}
	}
	if c.Status == StatusError || c.Status == StatusUnknown {
		return &refused{"state_conflict", "It isn't in a state FounderOS can resize. Start or stop it first."}
	}
	return nil
}
