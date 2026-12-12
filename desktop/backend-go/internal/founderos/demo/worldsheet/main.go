// Command worldsheet writes the demo world's review sheet (W12 §3.7, W12-11):
// the business, its names, domains, handles and headline numbers, for Brody
// to check before filming. scripts/fos/demo/world-sheet.mjs runs it into
// research/v2/demo/WORLD.md.
package main

import (
	"flag"
	"fmt"
	"os"
	"sort"
	"strings"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/demo/world"
)

func main() {
	seed := flag.Int64("seed", 4242, "the world's seed (FOS_DEMO_SEED)")
	date := flag.String("date", time.Now().UTC().Format("2006-01-02"), "the world's as-of date")
	flag.Parse()
	at, err := time.Parse("2006-01-02", *date)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(2)
	}
	w, err := world.Generate(*seed, at)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	b := &strings.Builder{}
	p := func(f string, a ...any) { fmt.Fprintf(b, f+"\n", a...) }
	money := func(c int64) string {
		s := fmt.Sprint(c / 100)
		for i := len(s) - 3; i > 0; i -= 3 {
			s = s[:i] + "," + s[i:]
		}
		return "$" + s
	}
	p("# The demo world: %s", w.Business.Name)
	p("")
	p("Written by `node scripts/fos/demo/world-sheet.mjs` (seed %d, as of %s, world version %d). For review before filming (W12 §3.7, §9 Q3). Everything here is fictional; check that no name or domain belongs to someone you know.", w.Seed, w.AsOf.Format("2006-01-02"), world.Version)
	p("")
	p("## The business")
	p("")
	p("- **%s**: %s.", w.Business.Name, w.Business.Tagline)
	p("- %s", w.Business.Description)
	p("- Website %s, email %s, phone %s, time zone %s.", w.Business.Website, w.Business.Email, w.Business.Phone, w.Business.Timezone)
	p("- Offers: %s.", strings.Join(w.Business.Offers, "; "))
	p("")
	p("## Headline numbers")
	p("")
	last, first := w.Revenue[len(w.Revenue)-1], w.Revenue[0]
	p("| | |")
	p("|---|---|")
	p("| Revenue this month | %s (organic %s, ads %s, referrals %s) |", money(last.Total()), money(last.OrganicCents), money(last.AdsCents), money(last.CRMCents))
	p("| Revenue 12 months ago | %s |", money(first.Total()))
	p("| Revenue over 12 months | %s |", money(w.RevenueBetween(first.Month, last.Month.AddDate(0, 1, 0))))
	p("| Clients, contacts | %d, %d |", len(w.Clients), len(w.Contacts))
	p("| Leads (12 months), won deals | %d, %d |", len(w.Leads), len(w.Deals))
	p("| Owned posts, edits (posted) | %d, %d (45) |", len(w.Posts), len(w.Edits))
	p("| Agent runs, Brain documents, skills | %d, %d, %d |", len(w.Runs), len(w.Docs), len(w.Skills))
	for _, a := range w.Accounts {
		p("| %s %s followers | %d |", a.Platform, a.Handle, a.Followers[len(a.Followers)-1].Count)
	}
	p("")
	p("## Agents")
	p("")
	p("| Name | Role | Department | Avatar |")
	p("|---|---|---|---|")
	for _, a := range w.Agents {
		p("| %s | %s | %s | %s, %s, %s |", a.Name, a.Role, a.Department, a.Character, a.Palette, a.Accessory)
	}
	p("")
	p("## Clients and their domains")
	p("")
	p("| Client | Industry | City | Domain |")
	p("|---|---|---|---|")
	for _, c := range w.Clients {
		p("| %s | %s | %s | %s |", c.Name, c.Industry, c.City, c.Domain)
	}
	p("")
	p("## Contacts")
	p("")
	for _, c := range w.Contacts {
		p("- %s %s, %s, %s, %s", c.First, c.Last, c.Title, c.Email, c.Phone)
	}
	p("")
	p("## Social handles and tracked creators")
	p("")
	for _, a := range w.Accounts {
		p("- Owned: %s %s (%s)", a.Platform, a.Handle, a.Label)
	}
	for _, c := range w.Creators {
		p("- Tracked: %s %s (%s, %s)", c.Platform, c.Handle, c.Name, c.Niche)
	}
	p("")
	p("## Connected accounts as shown")
	p("")
	keys := make([]string, 0, len(w.Connections))
	for k := range w.Connections {
		if k != "_default" {
			keys = append(keys, k)
		}
	}
	sort.Strings(keys)
	for _, k := range keys {
		p("- %s: %s", k, w.Connections[k])
	}
	fmt.Print(b.String())
}
