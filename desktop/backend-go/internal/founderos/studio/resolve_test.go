package studio_test

import (
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/studio"
)

var resolverEdits = map[string]string{
	"a": "Austin reel", "b": "Austin night walk", "c": "Bali retreat recap", "d": "Studio desk tour", "e": "Launch teaser", "f": "Coffee shop vlog",
}

const aUUID = "00000000-0000-4000-8000-00000000000a"

func resolverIDs(k string) string {
	if k == "uuid" {
		return aUUID
	}
	return k
}

// M02-T02: the §7.2 resolution on about 50 asks: this, v3, the Austin one,
// ambiguous names, chips, subjects and nothing at all.
func TestResolverTable(t *testing.T) {
	type row struct {
		arg      string
		subject  string // edit key or ""
		subjV    int
		explicit []string
		write    bool
		kind     string // one, pick, none
		want     string // edit key for one
		version  int
		picks    int
	}
	rows := []row{
		{arg: "this", subject: "a", kind: "one", want: "a"},
		{arg: "it", subject: "b", kind: "one", want: "b"},
		{arg: "", subject: "c", kind: "one", want: "c"},
		{arg: "that one", subject: "d", kind: "one", want: "d"},
		{arg: "the video", subject: "e", kind: "one", want: "e"},
		{arg: "the hook", subject: "a", kind: "one", want: "a"},
		{arg: "the reel", subject: "f", kind: "one", want: "f"},
		{arg: "v3", subject: "a", kind: "one", want: "a", version: 3},
		{arg: "this v2", subject: "a", kind: "one", want: "a", version: 2},
		{arg: "version 4", subject: "b", kind: "one", want: "b", version: 4},
		{arg: "", subject: "a", subjV: 5, kind: "one", want: "a", version: 5},
		{arg: "v1", subject: "a", subjV: 5, kind: "one", want: "a", version: 1},
		{arg: "", kind: "none"},
		{arg: "this", kind: "none"},
		{arg: "it", write: true, kind: "none"},
		{arg: "uuid", subject: "b", kind: "one", want: "uuid"},
		{arg: "", subject: "a", explicit: []string{"e"}, kind: "one", want: "e"},
		{arg: "this", subject: "a", explicit: []string{"c"}, kind: "one", want: "c"},
		{arg: "", explicit: []string{"c", "d"}, kind: "pick", picks: 2},
		{arg: "", explicit: []string{"c", "d"}, write: true, kind: "pick", picks: 2},
		{arg: "the Bali one", kind: "one", want: "c"},
		{arg: "bali", kind: "one", want: "c"},
		{arg: "Bali retreat", kind: "one", want: "c"},
		{arg: "BALI!", kind: "one", want: "c"},
		{arg: "the bali recap", write: true, kind: "one", want: "c"},
		{arg: "studio", kind: "one", want: "d"},
		{arg: "the studio tour", kind: "one", want: "d"},
		{arg: "desk tour", write: true, kind: "one", want: "d"},
		{arg: "launch", kind: "one", want: "e"},
		{arg: "the teaser", kind: "one", want: "e"},
		{arg: "coffee", kind: "one", want: "f"},
		{arg: "the coffee vlog", kind: "one", want: "f"},
		{arg: "coffee shop", write: true, kind: "one", want: "f"},
		{arg: "austin", kind: "one", want: "a"},
		{arg: "austin", write: true, kind: "pick", picks: 2},
		{arg: "the Austin one", write: true, kind: "pick", picks: 2},
		{arg: "the Austin one", kind: "one", want: "a"},
		{arg: "austin night", kind: "one", want: "b"},
		{arg: "austin night", write: true, kind: "one", want: "b"},
		{arg: "night walk", kind: "one", want: "b"},
		{arg: "the night walk video", write: true, kind: "one", want: "b"},
		{arg: "austin reel", kind: "one", want: "a"},
		{arg: "austin reel", write: true, kind: "one", want: "a"},
		{arg: "Austin reel v2", kind: "one", want: "a", version: 2},
		{arg: "the austin reel v3", write: true, kind: "one", want: "a", version: 3},
		{arg: "nonexistent", kind: "none"},
		{arg: "zzz", write: true, kind: "none"},
		{arg: "the tokyo one", kind: "none"},
		{arg: "the tokyo one", subject: "a", kind: "none"},
		{arg: "walk", kind: "one", want: "b"},
	}
	if len(rows) < 50 {
		t.Fatalf("%d rows", len(rows))
	}
	for i, r := range rows {
		in := studio.ResolveIn{Arg: r.arg, Write: r.write}
		if r.arg == "uuid" {
			in.Arg = aUUID
		}
		if r.subject != "" {
			in.Subject = &studio.Ref{Kind: "edit", ID: r.subject}
			if r.subjV > 0 {
				v := r.subjV
				in.Subject.Version = &v
			}
		}
		for _, x := range r.explicit {
			in.Explicit = append(in.Explicit, studio.Ref{Kind: "edit", ID: x})
		}
		for id, name := range resolverEdits {
			if sc := studio.ScoreName(name, in.Arg); sc > 0 {
				in.Candidates = append(in.Candidates, studio.Candidate{ID: id, Name: name, Score: sc})
			}
		}
		got := studio.Resolve(in)
		ok := got.Kind == r.kind
		if ok && r.kind == "one" {
			ok = got.ID == resolverIDs(r.want) && (r.version == 0 && got.Version == nil || got.Version != nil && *got.Version == r.version)
		}
		if ok && r.kind == "pick" {
			ok = len(got.Picks) == r.picks
		}
		if !ok {
			t.Errorf("row %d %q (subject %q, write %v): got %+v", i, r.arg, r.subject, r.write, got)
		}
	}
}
