package canvas

import (
	_ "embed"

	"github.com/rhl/businessos-backend/internal/founderos/canvassync"
)

// kindsJSON is contracts/canvas/kinds.json (K2) as GET /canvas/kinds serves
// it, byte for byte. Every rule the server applies (sizes, ref types,
// reserved kinds, props schemas) comes from M's canvassync.DefaultKinds(),
// the one registry Go validates with; this copy exists only to serve the
// file, because canvassync doesn't export its embedded bytes yet.
// TestKindsInSync holds it equal to the contract.
//
//go:embed kinds.json
var kindsJSON []byte

// WH is a width and height in world units.
type WH struct {
	W float64 `json:"w"`
	H float64 `json:"h"`
}

// KindsJSON is the registry file as served.
func KindsJSON() []byte { return kindsJSON }

// kindSize is a kind's default, min and max from M's registry.
func kindSize(kind string) (def, lo, hi WH, ok bool) {
	k, ok := canvassync.DefaultKinds().Lookup(kind)
	if !ok {
		return WH{}, WH{}, WH{}, false
	}
	return WH{W: k.Default.W, H: k.Default.H}, WH{W: k.Min.W, H: k.Min.H}, WH{W: k.Max.W, H: k.Max.H}, true
}

// clampSize keeps s inside lo and hi.
func clampSize(s, lo, hi WH) WH {
	return WH{W: clamp(s.W, lo.W, hi.W), H: clamp(s.H, lo.H, hi.H)}
}

func clamp(v, lo, hi float64) float64 {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}
