package canvas

import (
	"encoding/json"
	"math"
	"sort"

	"github.com/google/uuid"
)

// ApplyLayoutOps turns a saved layout into win.set ops (C §3.11, K1
// Layout): windows the layout names take its rect, state and z; windows
// it doesn't name that are on the plane (normal, not locked) are packed in
// columns to the right of the layout's bounding box, in reading order, 24
// units apart; named windows that no longer exist are skipped; nothing is
// ever closed. Locked windows never move. Pure and deterministic.
func ApplyLayoutOps(l Layout, live []Window) []json.RawMessage {
	byID := make(map[uuid.UUID]Window, len(live))
	for _, w := range live {
		byID[w.ID] = w
	}
	named := map[uuid.UUID]bool{}
	var ops []json.RawMessage
	bbox := Rect{}
	have := false
	for _, lw := range l.Windows {
		w, ok := byID[lw.WindowID]
		if !ok {
			continue
		}
		named[w.ID] = true
		if w.Locked {
			continue
		}
		bbox, have = grow(bbox, have, lw.Rect)
		p := map[string]any{}
		if w.Rect != lw.Rect {
			p["rect"] = lw.Rect
		}
		if w.State != lw.State {
			p["state"] = lw.State
		}
		if w.Z != lw.Z {
			p["z"] = lw.Z
		}
		if len(p) > 0 {
			ops = append(ops, setOp(w.ID, p))
		}
	}
	var rest []Window
	for _, w := range live {
		if !named[w.ID] && !w.Locked && w.State == "normal" {
			rest = append(rest, w)
		}
	}
	sort.SliceStable(rest, func(i, j int) bool {
		if rest[i].Rect.Y != rest[j].Rect.Y {
			return rest[i].Rect.Y < rest[j].Rect.Y
		}
		if rest[i].Rect.X != rest[j].Rect.X {
			return rest[i].Rect.X < rest[j].Rect.X
		}
		return rest[i].ID.String() < rest[j].ID.String()
	})
	if len(rest) > 0 {
		if !have {
			bbox = Rect{}
		}
		colH := math.Max(bbox.H, 1000)
		x, y := bbox.X+bbox.W+PlaceStep, bbox.Y
		colW := 0.0
		for _, w := range rest {
			if y > bbox.Y && y+w.Rect.H > bbox.Y+colH {
				x += colW + PlaceStep
				y, colW = bbox.Y, 0
			}
			r := clampRect(Rect{X: x, Y: y, W: w.Rect.W, H: w.Rect.H})
			if r != w.Rect {
				ops = append(ops, setOp(w.ID, map[string]any{"rect": r}))
			}
			y += w.Rect.H + PlaceStep
			colW = math.Max(colW, w.Rect.W)
		}
	}
	return ops
}

func grow(b Rect, have bool, r Rect) (Rect, bool) {
	if !have {
		return r, true
	}
	x0, y0 := math.Min(b.X, r.X), math.Min(b.Y, r.Y)
	x1, y1 := math.Max(b.X+b.W, r.X+r.W), math.Max(b.Y+b.H, r.Y+r.H)
	return Rect{X: x0, Y: y0, W: x1 - x0, H: y1 - y0}, true
}

func setOp(id uuid.UUID, p map[string]any) json.RawMessage {
	b, _ := json.Marshal(map[string]any{"k": "win.set", "id": id, "p": p})
	return b
}
