package canvassync

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math/rand/v2"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"
)

// streamGen makes random op batches for one space: mostly valid, some
// invalid (rejected whole), over windows of several kinds, groups and the
// space itself.
type streamGen struct {
	r       *rand.Rand
	live    []uuid.UUID
	deleted []uuid.UUID
	kinds   map[uuid.UUID]string
	groups  []uuid.UUID
}

var genKinds = []struct {
	kind, ref string
	w, h      float64
	props     func(r *rand.Rand) string
}{
	{"notes", `{"type":"notes_doc","id":"n"}`, 400, 300, func(r *rand.Rand) string {
		return fmt.Sprintf(`{"content_zoom":%v,"a":%d,"b":%s,"c":[1.5,2e3,%d],"d":{"z":true,"a":null}}`,
			[]float64{0.5, 1, 1.25, 2}[r.IntN(4)], r.Int64N(1<<53), jstr(randText(r, 12)), r.IntN(1000))
	}},
	{"browser_embed", `null`, 1024, 720, func(r *rand.Rand) string {
		return fmt.Sprintf(`{"url":"https://example.com/%d?q=<a>&b"}`, r.IntN(100))
	}},
	{"brain", `{"type":"brain","id":"b"}`, 600, 600, func(r *rand.Rand) string {
		return fmt.Sprintf(`{"level":%q}`, []string{"dial", "department", "documents"}[r.IntN(3)])
	}},
	{"video", `{"type":"media_edit","id":"m"}`, 640, 520, func(r *rand.Rand) string {
		return fmt.Sprintf(`{"version":%d,"view":"player"}`, 1+r.IntN(9))
	}},
	{"canvas_board", `{"type":"board","id":"c"}`, 800, 600, func(r *rand.Rand) string { return `{}` }},
}

func randText(r *rand.Rand, n int) string {
	alpha := []rune("abcXYZ09 é漢\u0001\u001f\u007f\u0085\t\n\"\\")
	out := make([]rune, r.IntN(n+1))
	for i := range out {
		out[i] = alpha[r.IntN(len(alpha))]
	}
	return string(out)
}

func jstr(s string) string {
	b, _ := json.Marshal(s)
	return string(b)
}

func randZ(r *rand.Rand) string {
	b := make([]byte, 1+r.IntN(8))
	for i := range b {
		b[i] = zDigits[r.IntN(len(zDigits))]
	}
	return string(b)
}

func pick(r *rand.Rand, ids []uuid.UUID) (uuid.UUID, bool) {
	if len(ids) == 0 {
		return uuid.Nil, false
	}
	return ids[r.IntN(len(ids))], true
}

func (g *streamGen) op(t *testing.T) Op {
	r := g.r
	switch n := r.IntN(100); {
	case n < 25 || len(g.live) == 0:
		k := genKinds[r.IntN(len(genKinds))]
		id := v7(t)
		g.kinds[id] = k.kind
		extra := ""
		if r.IntN(2) == 0 {
			extra += fmt.Sprintf(`,"z":%q`, randZ(r))
		}
		if r.IntN(3) == 0 {
			extra += fmt.Sprintf(`,"title":%s,"state":"minimized","locked":true`, jstr(randText(r, 30)))
		}
		if gid, ok := pick(r, g.groups); ok && r.IntN(3) == 0 {
			extra += fmt.Sprintf(`,"group_id":%q`, gid)
		}
		s := fmt.Sprintf(`{"id":%q,"kind":%q,"ref":%s,"rect":{"x":%v,"y":%v,"w":%v,"h":%v},"props":%s%s}`,
			id, k.kind, k.ref, r.NormFloat64()*3e5, r.Float64()*4e6-2e6, k.w, k.h, k.props(r), extra)
		g.live = append(g.live, id)
		return Op{K: KWinCreate, Window: raw(s)}
	case n < 60:
		id, _ := pick(r, g.live)
		p := map[string]any{}
		if r.IntN(2) == 0 {
			var w, h float64
			for _, k := range genKinds {
				if k.kind == g.kinds[id] {
					w, h = k.w, k.h
				}
			}
			p["rect"] = map[string]float64{"x": r.Float64()*1e3 - 500, "y": r.NormFloat64() * 2e6, "w": w + float64(r.IntN(50)), "h": h + float64(r.IntN(50))}
		}
		if r.IntN(3) == 0 {
			p["z"] = randZ(r)
		}
		if r.IntN(3) == 0 {
			p["state"] = []string{"normal", "minimized", "docked"}[r.IntN(3)]
		}
		if r.IntN(3) == 0 {
			p["title"] = randText(r, 40)
		}
		if r.IntN(4) == 0 {
			p["locked"] = r.IntN(2) == 0
		}
		if r.IntN(4) == 0 {
			if gid, ok := pick(r, g.groups); ok && r.IntN(2) == 0 {
				p["group_id"] = gid.String()
			} else {
				p["group_id"] = nil
			}
		}
		if r.IntN(4) == 0 {
			for _, k := range genKinds {
				if k.kind == g.kinds[id] {
					p["props"] = json.RawMessage(k.props(r))
				}
			}
		}
		if len(p) == 0 {
			p["title"] = randText(r, 5)
		}
		b, _ := json.Marshal(p)
		return Op{K: KWinSet, ID: id.String(), P: b}
	case n < 68:
		i := r.IntN(len(g.live))
		id := g.live[i]
		g.live = append(g.live[:i], g.live[i+1:]...)
		g.deleted = append(g.deleted, id)
		return DeleteWindow(id)
	case n < 74 && len(g.deleted) > 0:
		i := r.IntN(len(g.deleted))
		id := g.deleted[i]
		g.deleted = append(g.deleted[:i], g.deleted[i+1:]...)
		g.live = append(g.live, id)
		return RestoreWindow(id)
	case n < 80:
		id := v7(t)
		g.groups = append(g.groups, id)
		return CreateGroup(id, randText(r, 20), randZ(r))
	case n < 84 && len(g.groups) > 0:
		id, _ := pick(r, g.groups)
		return SetGroup(id, ptr(randText(r, 10)), ptr(randZ(r)))
	case n < 87 && len(g.groups) > 0:
		i := r.IntN(len(g.groups))
		id := g.groups[i]
		g.groups = append(g.groups[:i], g.groups[i+1:]...)
		return DeleteGroup(id)
	case n < 91:
		return SetSpace(ptr(fmt.Sprintf("Space %d", r.IntN(1000))), &SpaceSettings{Grid: ptr(8 + r.IntN(57)), Background: ptr("grid")})
	case n < 96:
		// Invalid: an unknown window, or a size off the kind's range.
		if r.IntN(2) == 0 {
			return DeleteWindow(v7(t))
		}
		id, _ := pick(r, g.live)
		return SetWindow(id, WindowPatch{Rect: &Rect{W: 1, H: 1}})
	default:
		id, _ := pick(r, g.live)
		return SetWindow(id, WindowPatch{Title: ptr(randText(r, 20))})
	}
}

// batch returns ops and a copy of the generator's model to restore if the
// batch is rejected.
func (g *streamGen) batch(t *testing.T) []Op {
	ops := make([]Op, 1+g.r.IntN(5))
	for i := range ops {
		ops[i] = g.op(t)
	}
	return ops
}

func (g *streamGen) snapshot() streamGen {
	return streamGen{r: g.r, live: append([]uuid.UUID(nil), g.live...), deleted: append([]uuid.UUID(nil), g.deleted...),
		kinds: g.kinds, groups: append([]uuid.UUID(nil), g.groups...)}
}

// M-05: the rows at seq S plus the journal from S to N, through Apply,
// equal the live rows at N as canonical JSON, over 1,000 seeded op streams.
func TestReplayByteIdentical(t *testing.T) {
	e := newEnv(t)
	streams := 1000
	if testing.Short() {
		streams = 100
	}
	const batches = 12
	var committedTotal, rejectedTotal int
	var mu sync.Mutex
	work := make(chan int)
	var wg sync.WaitGroup
	for w := 0; w < 8; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for seed := range work {
				c, rj := replayStream(t, e, uint64(seed), batches)
				mu.Lock()
				committedTotal += c
				rejectedTotal += rj
				mu.Unlock()
			}
		}()
	}
	for s := 0; s < streams && !t.Failed(); s++ {
		work <- s
	}
	close(work)
	wg.Wait()
	t.Logf("%d streams: %d batches committed, %d rejected; %d bytes of canonical rows compared", streams, committedTotal, rejectedTotal, comparedBytes.Load())
	if committedTotal == 0 || rejectedTotal == 0 {
		t.Fatal("the generator should make both committed and rejected batches")
	}
}

var comparedBytes atomic.Int64

func replayStream(t *testing.T, e *env, seed uint64, batches int) (committed, rejected int) {
	space := e.space(t)
	g := &streamGen{r: rand.New(rand.NewPCG(seed, 0x5eed)), kinds: map[uuid.UUID]string{}}
	cut := g.r.IntN(batches + 1)
	var snap *Rows
	for b := 0; b <= batches; b++ {
		if b == cut {
			var err error
			if snap, err = LoadSpace(e.ctx, e.app, space); err != nil {
				t.Errorf("seed %d: load at cut: %v", seed, err)
				return
			}
		}
		if b == batches {
			break
		}
		before := g.snapshot()
		actor := e.member()
		if g.r.IntN(5) == 0 {
			actor = Actor{Kind: ActorSystem, ID: "dispatch", Origin: &Origin{DispatchID: v7(t), AgentID: uuid.New()}}
		}
		_, err := Commit(e.ctx, e.app, space, actor, v7(t), 0, g.batch(t))
		if err != nil {
			if _, ok := err.(*Reject); !ok {
				t.Errorf("seed %d batch %d: %v", seed, b, err)
				return
			}
			*g = before
			rejected++
			continue
		}
		committed++
	}
	live, err := LoadSpace(e.ctx, e.app, space)
	if err != nil {
		t.Errorf("seed %d: load live: %v", seed, err)
		return
	}
	entries, gone, err := Journal(e.ctx, e.app, space, snap.Space.Seq, 1000)
	if err != nil || gone {
		t.Errorf("seed %d: journal: %v gone %v", seed, err, gone)
		return
	}
	if want := int(live.Space.Seq - snap.Space.Seq); len(entries) != want {
		t.Errorf("seed %d: %d entries from %d to %d", seed, len(entries), snap.Space.Seq, live.Space.Seq)
		return
	}
	for _, en := range entries {
		// Journal entries round-trip through JSON, as a client would get them.
		b, _ := json.Marshal(en)
		var back Entry
		if err := json.Unmarshal(b, &back); err != nil {
			t.Errorf("seed %d: entry json: %v", seed, err)
			return
		}
		if err := Apply(snap, back); err != nil {
			t.Errorf("seed %d: replay seq %d: %v", seed, en.Seq, err)
			return
		}
	}
	got, err1 := snap.Canonical()
	want, err2 := live.Canonical()
	if err1 != nil || err2 != nil {
		t.Errorf("seed %d: canonical: %v %v", seed, err1, err2)
		return
	}
	comparedBytes.Add(int64(len(want)))
	if !bytes.Equal(got, want) {
		t.Errorf("seed %d (cut at batch %d): replay differs\nreplayed: %.2000s\nlive:     %.2000s", seed, cut, got, want)
	}
	return committed, rejected
}
