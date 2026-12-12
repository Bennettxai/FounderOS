package canvas

import (
	"context"
	"errors"
	"math"
	"sort"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Rect is a window rect in world units.
type Rect struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
	W float64 `json:"w"`
	H float64 `json:"h"`
}

func (a Rect) overlaps(b Rect) bool {
	return a.X < b.X+b.W && b.X < a.X+a.W && a.Y < b.Y+b.H && b.Y < a.Y+a.H
}

// Camera is a member's camera as the web engine keeps it
// (web/src/canvas/camera/store.ts) and stores it in K1 Viewport: a stage
// point is world*Zoom + (X, Y), in stage px.
type Camera struct {
	X    float64 `json:"x"`
	Y    float64 `json:"y"`
	Zoom float64 `json:"zoom"`
}

// Stage is the stage size in screen px.
type Stage struct {
	W float64 `json:"w"`
	H float64 `json:"h"`
}

// Placement constants (C §3.1, §3.4). The server never knows a member's
// screen, so PlaceNew assumes DefaultStage: a 1440x900 window less the 48 px
// top bar.
const (
	PlaceStep     = 24.0 // ring step and gap, world units
	SafeAreaPx    = 96.0 // the bottom safe area under the conductor bar, stage px
	placeMaxRings = 120
	worldLimit    = 1e6
	defaultStageW = 1440.0
	defaultStageH = 852.0
)

// DefaultStage is the stage PlaceNew assumes.
var DefaultStage = Stage{W: defaultStageW, H: defaultStageH}

// Place is free-slot placement (C §3.4), the exact mirror of
// web/src/canvas/arrange/place.ts (placeNew); web/tests/fixtures/canvas/
// place-cases.json holds both to the same answers (TestPlaceNewMatchesClient):
//
//  1. The search centre c is the world point under the stage point
//     (w/2, (h - 96)/2); world = (stage - camera) / zoom.
//  2. The safe area is the world rect under the stage's bottom 96 px.
//  3. Rings k = 0..120; ring k is every offset (i, j)*24 with
//     max(|i|, |j|) = k, tried in order of i*i + j*j, then j, then i.
//  4. The candidate's x is floor(c.x - w/2 + i*24 + 0.5), and y alike
//     (JavaScript's Math.round, not Go's math.Round).
//  5. The first candidate overlapping neither the safe area nor a visible
//     window wins; overlap is strict (touching edges don't overlap).
//  6. With no room in any ring it goes at ring 0, overlapping.
func Place(cam Camera, stage Stage, visible []Rect, size WH) Rect {
	zoom := cam.Zoom
	if !(zoom >= 0.1 && zoom <= 2) {
		zoom = 1
	}
	if stage.W <= 0 || stage.H <= 0 {
		stage = DefaultStage
	}
	cx := (stage.W/2 - cam.X) / zoom
	cy := ((stage.H-SafeAreaPx)/2 - cam.Y) / zoom
	safe := Rect{X: -cam.X / zoom, Y: (stage.H - SafeAreaPx - cam.Y) / zoom, W: stage.W / zoom, H: SafeAreaPx / zoom}
	round := func(v float64) float64 { return math.Floor(v + 0.5) }
	at := func(i, j int) Rect {
		return Rect{X: round(cx - size.W/2 + float64(i)*PlaceStep), Y: round(cy - size.H/2 + float64(j)*PlaceStep), W: size.W, H: size.H}
	}
	for k := 0; k <= placeMaxRings; k++ {
		for _, o := range ring(k) {
			r := at(o[0], o[1])
			if r.overlaps(safe) {
				continue
			}
			free := true
			for _, v := range visible {
				if r.overlaps(v) {
					free = false
					break
				}
			}
			if free {
				return r
			}
		}
	}
	return at(0, 0)
}

var ringCache = map[int][][2]int{}

// ring lists the offsets of square ring k in search order.
func ring(k int) [][2]int {
	if r, ok := ringCache[k]; ok {
		return r
	}
	var out [][2]int
	if k == 0 {
		out = [][2]int{{0, 0}}
	} else {
		for j := -k; j <= k; j++ {
			for i := -k; i <= k; i++ {
				if max(abs(i), abs(j)) == k {
					out = append(out, [2]int{i, j})
				}
			}
		}
		sort.Slice(out, func(a, b int) bool {
			da := out[a][0]*out[a][0] + out[a][1]*out[a][1]
			db := out[b][0]*out[b][0] + out[b][1]*out[b][1]
			if da != db {
				return da < db
			}
			if out[a][1] != out[b][1] {
				return out[a][1] < out[b][1]
			}
			return out[a][0] < out[b][0]
		})
	}
	ringCache[k] = out
	return out
}

func abs(v int) int {
	if v < 0 {
		return -v
	}
	return v
}

func clampRect(r Rect) Rect {
	r.X = clamp(r.X, -worldLimit, worldLimit-r.W)
	r.Y = clamp(r.Y, -worldLimit, worldLimit-r.H)
	return r
}

func init() {
	// Fill the ring cache once, so Place is safe for concurrent use.
	for k := 0; k <= placeMaxRings; k++ {
		ring(k)
	}
}

// PlaceNew is the free slot for a new window of kind in space, seen from the
// member's stored viewport (C §3.4; A's dispatch win.create calls it before
// canvassync.Commit, CR40). Without a stored viewport the camera is the
// origin at zoom 1. size overrides the kind's default when non-zero (a
// widget's own default). It reads inside the caller's workspace transaction.
func PlaceNew(ctx context.Context, tx pgx.Tx, space uuid.UUID, userID, kind string, size WH) (Rect, error) {
	def, lo, hi, ok := kindSize(kind)
	if !ok {
		return Rect{}, errors.New("canvas: unknown kind " + kind)
	}
	if size.W <= 0 || size.H <= 0 {
		size = def
	}
	size = clampSize(size, lo, hi)
	cam := Camera{Zoom: 1}
	err := tx.QueryRow(ctx, `SELECT x, y, zoom FROM fos_canvas_viewports WHERE space_id = $1 AND user_id = $2`, space, userID).
		Scan(&cam.X, &cam.Y, &cam.Zoom)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return Rect{}, err
	}
	rows, err := tx.Query(ctx, `SELECT x, y, w, h FROM fos_canvas_windows
		WHERE space_id = $1 AND deleted_at IS NULL AND state = 'normal'`, space)
	if err != nil {
		return Rect{}, err
	}
	defer rows.Close()
	var vis []Rect
	for rows.Next() {
		var r Rect
		if err := rows.Scan(&r.X, &r.Y, &r.W, &r.H); err != nil {
			return Rect{}, err
		}
		vis = append(vis, r)
	}
	if err := rows.Err(); err != nil {
		return Rect{}, err
	}
	return Place(cam, DefaultStage, vis, size), nil
}
