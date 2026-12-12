package world

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

var asOf = time.Date(2026, 11, 24, 15, 0, 0, 0, time.UTC)

// TestWorldDeterministic (W12-11): the same seed and date give the same world.
func TestWorldDeterministic(t *testing.T) {
	a, err := Generate(42, asOf)
	if err != nil {
		t.Fatal(err)
	}
	b, err := Generate(42, asOf.Add(3*time.Hour)) // same day
	if err != nil {
		t.Fatal(err)
	}
	ja, _ := json.Marshal(a)
	jb, _ := json.Marshal(b)
	if string(ja) != string(jb) {
		t.Fatal("the same seed and day gave two worlds")
	}
	c, _ := Generate(43, asOf)
	jc, _ := json.Marshal(c)
	if string(jc) == string(ja) {
		t.Fatal("a different seed gave the same world")
	}
}

// TestWorldStandardSize: the standard world's parts (W12 §3.7).
func TestWorldStandardSize(t *testing.T) {
	w, err := Generate(7, asOf)
	if err != nil {
		t.Fatal(err)
	}
	posted := 0
	for _, e := range w.Edits {
		if e.State == "posted" {
			posted++
			if _, ok := w.PostByKey(e.Post); !ok {
				t.Errorf("posted edit %s has no post", e.Key)
			}
		}
	}
	pending := 0
	for _, r := range w.Runs {
		if r.Pending {
			pending++
		}
	}
	checks := map[string][2]int{
		"agents": {len(w.Agents), 14}, "schedules": {len(w.Schedules), 6}, "tasks": {len(w.Tasks), 40},
		"clients": {len(w.Clients), 24}, "contacts": {len(w.Contacts), 31}, "leads": {len(w.Leads), 420},
		"deals": {len(w.Deals), 38}, "accounts": {len(w.Accounts), 3}, "posts": {len(w.Posts), 90},
		"creators": {len(w.Creators), 12}, "ideas": {len(w.Ideas), 30}, "styles": {len(w.Styles), 6},
		"assets": {len(w.Assets), 40}, "shoots": {len(w.Shoots), 12}, "edits": {len(w.Edits), 60},
		"posted": {posted, 45}, "computers": {len(w.Computers), 4}, "docs": {len(w.Docs), 140},
		"skills": {len(w.Skills), 36}, "runs": {len(w.Runs), 2500}, "pending": {pending, 3},
		"threads": {len(w.Threads), 9}, "approvals": {len(w.Today.Approvals), 3}, "revenue months": {len(w.Revenue), 12},
	}
	for k, v := range checks {
		if v[0] != v[1] {
			t.Errorf("%s: %d, want %d", k, v[0], v[1])
		}
	}
	for i := 1; i < len(w.Revenue); i++ {
		if w.Revenue[i].Total() < w.Revenue[i-1].Total()*8/10 { // a real month can dip, never crash
			t.Errorf("revenue dropped sharply in %s", w.Revenue[i].Month.Format("2006-01"))
		}
	}
	if w.Revenue[11].Total() <= w.Revenue[0].Total() {
		t.Error("revenue doesn't grow over the year")
	}
}

// TestWorldFictional (W12-11): no deny word, fiction-range phones, listed
// domains only.
func TestWorldFictional(t *testing.T) {
	for _, seed := range []int64{1, 2, 42, 9001} {
		w, err := Generate(seed, asOf)
		if err != nil {
			t.Fatalf("seed %d: %v", seed, err)
		}
		for _, s := range w.Strings() {
			if d, ok := ContainsDenyWord(s); ok {
				t.Errorf("seed %d: %q shows %q", seed, s, d)
			}
		}
	}
	// The check catches a slip.
	w, _ := Generate(1, asOf)
	w.Agents[0].Charter = "Run the sample report"
	if Check(w) == nil {
		t.Fatal("Check missed a deny word")
	}
}

// TestWorldAvoidsRealBrands (W12-11): Brody's brands and listed companies
// fail generation.
func TestWorldAvoidsRealBrands(t *testing.T) {
	for _, brand := range []string{"Merydian", "Exosoft", "AGI Academy", "The Syndicate", "FounderOS"} {
		w, _ := Generate(1, asOf)
		w.Clients[3].Name = brand + " Co"
		if err := Check(w); err == nil || !strings.Contains(err.Error(), "real brand") {
			t.Errorf("%s: %v", brand, err)
		}
	}
}

// TestWorldExternalLinksFictional (W12-11): every link and address is on the
// fictional list.
func TestWorldExternalLinksFictional(t *testing.T) {
	w, _ := Generate(42, asOf)
	allowed := map[string]bool{}
	for _, d := range Domains {
		allowed[d] = true
	}
	for _, l := range w.ExternalLinks() {
		host := l
		if i := strings.LastIndex(host, "@"); i >= 0 {
			host = host[i+1:]
		}
		host = strings.TrimPrefix(strings.TrimPrefix(host, "https://"), "http://")
		if i := strings.IndexByte(host, '/'); i >= 0 {
			host = host[:i]
		}
		if !allowed[host] {
			t.Errorf("%s is not on a listed fictional domain", l)
		}
	}
}
