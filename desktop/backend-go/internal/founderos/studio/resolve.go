package studio

import (
	"regexp"
	"sort"
	"strconv"
	"strings"

	"github.com/google/uuid"
)

// The §7.2 resolution, done by the server, never by the model alone:
//  1. an explicit ref (chip, @-mention, an id in the args) wins;
//  2. then the pinned subject;
//  3. then search: one clear winner (top score at least 1.5 x the next);
//  4. more than one plausible match: a read returns the best plus "also
//     matched N" with a picker; a write never acts and returns a pick card.

// Candidate is one search match for a reference.
type Candidate struct {
	ID    string  `json:"id"`
	Name  string  `json:"name"`
	Score float64 `json:"score"`
}

// ResolveIn is one resolution question.
type ResolveIn struct {
	Arg        string      // the tool's edit argument as the model sent it
	Explicit   []Ref       // refs on the message (chips, mentions)
	Subject    *Ref        // the pinned subject
	Candidates []Candidate // search matches for Arg, any order
	Write      bool
}

// ResolveOut is the answer: one edit, a pick, or none.
type ResolveOut struct {
	Kind    string      `json:"kind"` // one | pick | none
	ID      string      `json:"id,omitempty"`
	Version *int        `json:"version,omitempty"`
	Via     string      `json:"via,omitempty"` // explicit | subject | search
	Also    int         `json:"also,omitempty"`
	Picks   []Candidate `json:"picks,omitempty"`
}

var versionWord = regexp.MustCompile(`(?i)\bv(?:ersion)?\s*(\d{1,4})\b`)

// pronouns are the words that mean "the pinned subject".
var pronouns = map[string]bool{"": true, "this": true, "it": true, "that": true, "this one": true, "that one": true, "the video": true,
	"this video": true, "the edit": true, "this edit": true, "the reel": true, "this reel": true, "the hook": true, "the cut": true, "subject": true,
	"current": true, "the current one": true, "same": true, "the same one": true}

var refStop = map[string]bool{"the": true, "one": true, "video": true, "reel": true, "edit": true, "cut": true, "a": true, "an": true, "my": true, "of": true}

// RefWords strips filler from a name reference ("the Austin one" -> austin).
func RefWords(arg string) string {
	arg = versionWord.ReplaceAllString(arg, "")
	var keep []string
	for _, w := range strings.Fields(strings.ToLower(arg)) {
		w = strings.Trim(w, ".,!?\"'")
		if w != "" && !refStop[w] {
			keep = append(keep, w)
		}
	}
	return strings.Join(keep, " ")
}

// Resolve answers one resolution question (pure: TestResolverTable).
func Resolve(in ResolveIn) ResolveOut {
	var version *int
	if m := versionWord.FindStringSubmatch(in.Arg); m != nil {
		v, _ := strconv.Atoi(m[1])
		version = &v
	}
	arg := strings.TrimSpace(in.Arg)
	if id, err := uuid.Parse(arg); err == nil {
		return ResolveOut{Kind: "one", ID: id.String(), Version: version, Via: "explicit"}
	}
	edits := []Ref{}
	for _, r := range in.Explicit {
		if r.Kind == "edit" {
			edits = append(edits, r)
		}
	}
	bare := strings.ToLower(strings.TrimSpace(versionWord.ReplaceAllString(arg, "")))
	if len(edits) == 1 && (pronouns[bare] || RefWords(arg) == "") {
		v := version
		if v == nil {
			v = edits[0].Version
		}
		return ResolveOut{Kind: "one", ID: edits[0].ID, Version: v, Via: "explicit"}
	}
	if len(edits) > 1 && (pronouns[bare] || RefWords(arg) == "") {
		picks := []Candidate{}
		for _, r := range edits {
			picks = append(picks, Candidate{ID: r.ID, Score: 1})
		}
		if len(picks) > 6 {
			picks = picks[:6]
		}
		return ResolveOut{Kind: "pick", Picks: picks}
	}
	if pronouns[bare] || RefWords(arg) == "" {
		if in.Subject != nil {
			v := version
			if v == nil {
				v = in.Subject.Version
			}
			return ResolveOut{Kind: "one", ID: in.Subject.ID, Version: v, Via: "subject"}
		}
		return ResolveOut{Kind: "none"}
	}
	c := append([]Candidate{}, in.Candidates...)
	sort.SliceStable(c, func(i, j int) bool { return c[i].Score > c[j].Score })
	kept := []Candidate{}
	for _, x := range c {
		if x.Score > 0 {
			kept = append(kept, x)
		}
	}
	switch {
	case len(kept) == 0:
		return ResolveOut{Kind: "none"}
	case len(kept) == 1 || kept[0].Score >= 1.5*kept[1].Score:
		return ResolveOut{Kind: "one", ID: kept[0].ID, Version: version, Via: "search", Also: 0}
	}
	picks := kept
	if len(picks) > 6 {
		picks = picks[:6]
	}
	if in.Write {
		return ResolveOut{Kind: "pick", Picks: picks}
	}
	return ResolveOut{Kind: "one", ID: kept[0].ID, Version: version, Via: "search", Also: len(kept) - 1, Picks: picks}
}

// ScoreName scores a candidate name against a reference's words: every
// word present counts 1, plus trigram similarity for near misses.
func ScoreName(name, arg string) float64 {
	words := strings.Fields(RefWords(arg))
	if len(words) == 0 {
		return 0
	}
	lname := strings.ToLower(name)
	hit := 0
	for _, w := range words {
		if strings.Contains(lname, w) {
			hit++
		}
	}
	sim := trigram(name, RefWords(arg))
	if hit == 0 && sim < 0.3 {
		return 0
	}
	score := float64(hit)/float64(len(words)) + sim
	phrase := strings.ToLower(strings.TrimSpace(versionWord.ReplaceAllString(arg, "")))
	phrase = strings.TrimSpace(strings.TrimSuffix(strings.TrimPrefix(phrase, "the "), " one"))
	if len(strings.Fields(phrase)) > 1 && strings.Contains(lname, phrase) {
		score++ // the whole phrase is in the name ("the Austin reel")
	}
	return score
}
