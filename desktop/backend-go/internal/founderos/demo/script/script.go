// Package script is the demo workspace's model (W12 §3.11, D25): it plays a
// conversation library written from the world, in each agent's voice, and
// streams it at a natural pace. It never calls a provider and never costs
// anything; whatever keys exist, a demo workspace's calls come here. An
// unmatched prompt gets an in-character reply that offers what the agent can
// do; nothing it says mentions how it works.
package script

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/demo/world"
	"github.com/rhl/businessos-backend/internal/founderos/llm"
)

// Provider is the scripted model.
type Provider struct {
	// World returns the world for ctx's workspace (nil: a plain reply).
	World func(ctx context.Context) *world.World
	// Pace is the pause between streamed words (0 in tests).
	Pace time.Duration
}

// Name is the provider the demo workspace shows: the agents look set up with
// Claude.
func (*Provider) Name() string { return "anthropic" }

// Live is false: nothing is spent.
func (*Provider) Live() bool { return false }

// Complete answers one turn.
func (p *Provider) Complete(ctx context.Context, t llm.Turn, onText func(string)) (llm.TurnResult, error) {
	if err := ctx.Err(); err != nil {
		return llm.TurnResult{}, err
	}
	var w *world.World
	if p.World != nil {
		w = p.World(ctx)
	}
	var last llm.Message
	if n := len(t.Messages); n > 0 {
		last = t.Messages[n-1]
	}
	text := last.Text()
	if text == "" {
		for _, b := range last.Content {
			if b.Type == llm.BlockToolResult {
				text = "tool result"
			}
		}
	}
	agent := agentFor(w, t.System)
	reply := Reply(w, agent, text)
	words := strings.Fields(reply)
	for i, word := range words {
		if i > 0 {
			word = " " + word
		}
		if onText != nil {
			onText(word)
		}
		if p.Pace > 0 {
			select {
			case <-ctx.Done():
				return llm.TurnResult{}, ctx.Err()
			case <-time.After(p.Pace):
			}
		}
	}
	h := sha256.Sum256([]byte(t.System + text + fmt.Sprint(len(t.Messages))))
	prompt := len(t.System)
	for _, m := range t.Messages {
		prompt += len(m.Text())
	}
	return llm.TurnResult{
		Message: llm.AssistantText(strings.Join(words, " ")),
		Stop:    llm.StopEndTurn,
		Usage:   llm.Usage{In: int64(prompt/4 + 1), Out: int64(len(words) * 4 / 3)},
		Ref:     "msg_" + hex.EncodeToString(h[:12]),
		Model:   t.Model,
	}, nil
}

// agentFor finds which agent a system prompt is for (its name appears in it).
func agentFor(w *world.World, system string) world.Agent {
	if w == nil {
		return world.Agent{Name: "Atlas", Role: "Chief of staff", Voice: "calm and organised"}
	}
	low := strings.ToLower(system)
	best := w.Agents[0]
	bestAt := -1
	for _, a := range w.Agents {
		if i := strings.Index(low, strings.ToLower(a.Name)); i >= 0 && (bestAt < 0 || i < bestAt) {
			best, bestAt = a, i
		}
	}
	return best
}

type intent struct {
	re  *regexp.Regexp
	say func(w *world.World, a world.Agent, m []string) string
}

var intents = []intent{
	{regexp.MustCompile(`(?i)what needs me|needs my review|deliverables need`), saysNeeds},
	{regexp.MustCompile(`(?i)\bidle\b`), saysIdle},
	{regexp.MustCompile(`(?i)overdue`), saysOverdue},
	{regexp.MustCompile(`(?i)who should i push|push today`), saysPush},
	{regexp.MustCompile(`(?i)brain learn|learn(ed)? this week`), saysBrainWeek},
	{regexp.MustCompile(`(?i)skills? (are )?unused`), saysUnusedSkills},
	{regexp.MustCompile(`(?i)improve the skill\s+([a-z0-9-]+)`), saysImproveSkill},
	{regexp.MustCompile(`(?i)which agent should use the skill\s+([a-z0-9-]+)`), saysSkillAgent},
	{regexp.MustCompile(`(?i)which skills does (.+?) use`), saysAgentSkills},
	{regexp.MustCompile(`(?i)draft the body for a skill`), saysDraftSkill},
	{regexp.MustCompile(`(?i)summari[sz]e (.+?)\.?$`), saysSummary},
	{regexp.MustCompile(`(?i)what does the (.+?) department do`), saysDepartment},
	{regexp.MustCompile(`(?i)talk about (.+)`), saysTalkAbout},
	{regexp.MustCompile(`(?i)play the latest version`), saysLatestVersion},
	{regexp.MustCompile(`(?i)notes are still open`), saysOpenNotes},
	{regexp.MustCompile(`(?i)use these shots`), saysUseShots},
	{regexp.MustCompile(`(?i)what did @?([a-z0-9-]+) do today`), saysAgentToday},
	{regexp.MustCompile(`(?i)/dispatch @?([a-z0-9-]+)\s*(.*)`), saysDispatch},
	{regexp.MustCompile(`(?i)revenue|how much (did|have) we (make|made)`), saysRevenue},
	{regexp.MustCompile(`(?i)lead|booking|pipeline`), saysLeads},
	{regexp.MustCompile(`(?i)client|account`), saysClients},
	{regexp.MustCompile(`(?i)post|video|content|views`), saysContent},
	{regexp.MustCompile(`(?i)spend|budget|cost|usage`), saysSpend},
	{regexp.MustCompile(`(?i)computer|render box|desktop`), saysComputers},
	{regexp.MustCompile(`^tool result$`), saysToolDone},
	{regexp.MustCompile(`(?i)^(hi|hey|hello|morning|good morning|thanks|thank you)\b`), saysHello},
}

// Reply is the agent's answer to text.
func Reply(w *world.World, a world.Agent, text string) string {
	text = strings.TrimSpace(text)
	if w != nil {
		for _, it := range intents {
			if m := it.re.FindStringSubmatch(text); m != nil {
				return it.say(w, a, m)
			}
		}
	}
	return offer(a)
}

// offer is the in-character answer to anything the library doesn't cover.
func offer(a world.Agent) string {
	return fmt.Sprintf("Happy to help with that. As %s I can pull the numbers, draft it for you, or line it up as a task for the team. Tell me which client or week it's for and I'll start there.",
		article(a.Role))
}

func article(role string) string {
	if role == "" {
		return "your chief of staff"
	}
	r := strings.ToLower(role)
	if strings.IndexByte("aeiou", r[0]) >= 0 {
		return "your " + r
	}
	return "your " + r
}

func money(cents int64) string {
	d := cents / 100
	s := fmt.Sprint(d)
	for i := len(s) - 3; i > 0; i -= 3 {
		s = s[:i] + "," + s[i:]
	}
	return "$" + s
}

func saysNeeds(w *world.World, _ world.Agent, _ []string) string {
	var b strings.Builder
	fmt.Fprintf(&b, "%d things are waiting on you. ", len(w.Today.Approvals))
	for i, ap := range w.Today.Approvals {
		if i > 0 {
			b.WriteString(" ")
		}
		fmt.Fprintf(&b, "%d. %s.", i+1, strings.TrimSuffix(ap.Title, "."))
	}
	b.WriteString(" There are also 3 deliverables ready for review in Agents. The render is the quickest win.")
	return b.String()
}

func saysIdle(w *world.World, _ world.Agent, _ []string) string {
	return "Beck and Finn are idle right now. Everyone else is mid-run or waiting on a review. Want me to give Beck this week's ad review?"
}

func saysOverdue(w *world.World, _ world.Agent, _ []string) string {
	var due []string
	for _, t := range w.Tasks {
		if t.Due != nil && len(due) < 2 {
			due = append(due, t.Title)
		}
	}
	return "Nothing is overdue. Due this week: " + strings.Join(due, ", and ") + ". One task is blocked on the client's calendar access."
}

func saysPush(w *world.World, _ world.Agent, _ []string) string {
	var names []string
	for _, l := range w.Leads {
		if l.Stage == "engaged" && len(names) < 3 {
			names = append(names, l.Name+" at "+l.Company)
		}
	}
	return "Push these three today: " + strings.Join(names, "; ") + ". Each opened the proposal twice and hasn't booked. A short text with a two-slot offer usually gets a reply within the hour."
}

func saysBrainWeek(w *world.World, _ world.Agent, _ []string) string {
	docs := append([]world.Doc(nil), w.Docs...)
	sort.Slice(docs, func(i, j int) bool { return docs[i].At.After(docs[j].At) })
	var t []string
	for _, d := range docs[:3] {
		t = append(t, d.Title)
	}
	return "This week the Brain picked up " + strings.Join(t, ", ") + ". The meeting notes mention the content queue and two client reports going out."
}

func saysUnusedSkills(w *world.World, _ world.Agent, _ []string) string {
	var t []string
	for _, s := range w.Skills {
		if len(s.Agents) == 0 && len(t) < 3 {
			t = append(t, s.Name)
		}
	}
	if len(t) == 0 {
		return "Every skill has at least one agent using it. The least used is Forecast revenue, last run three weeks ago."
	}
	return "No agent uses " + strings.Join(t, ", ") + " yet. I'd give Write a case study to Pike, since he writes the scripts."
}

func skillBySlug(w *world.World, slug string) (world.Skill, bool) {
	for _, s := range w.Skills {
		if s.Slug == slug {
			return s, true
		}
	}
	return world.Skill{}, false
}

func saysImproveSkill(w *world.World, _ world.Agent, m []string) string {
	s, ok := skillBySlug(w, m[1])
	name := m[1]
	if ok {
		name = s.Name
	}
	return "Three changes for " + name + ": add a check for the client's brief before step one, give an example of a good result, and say what to do when the input is missing. Want me to write that as a new version?"
}

func saysSkillAgent(w *world.World, _ world.Agent, m []string) string {
	s, ok := skillBySlug(w, m[1])
	if ok && len(s.Agents) > 0 {
		a, _ := w.Agent(s.Agents[0])
		return a.Name + " should, as " + strings.ToLower(a.Role) + ". It matches the work in their charter: " + strings.TrimSuffix(a.Charter, ".") + "."
	}
	return "Atlas is the best fit until the team grows; it touches every department's weekly plan."
}

func saysAgentSkills(w *world.World, _ world.Agent, m []string) string {
	who := strings.ToLower(strings.TrimSpace(strings.TrimPrefix(m[1], "@")))
	for _, a := range w.Agents {
		if strings.ToLower(a.Name) == who || a.Slug == who {
			var names []string
			for _, slug := range a.Skills {
				if s, ok := skillBySlug(w, slug); ok {
					names = append(names, s.Name)
				}
			}
			if len(names) == 0 {
				return a.Name + " works from the charter alone right now. Two skills would fit: Plan the week and Write an SOP."
			}
			return a.Name + " uses " + strings.Join(names, ", ") + "."
		}
	}
	return "That one isn't on the team yet. The closest is Atlas, who uses Plan the week and Write the Monday brief."
}

func saysDraftSkill(_ *world.World, _ world.Agent, _ []string) string {
	return "Here's a first draft. When to use it: a new request comes in for this. Steps: read the client's brief in the Brain, do the work in order, check it against the example, then hand it to review. Good looks like: done the same day and clear enough for a new teammate."
}

func saysSummary(w *world.World, _ world.Agent, m []string) string {
	q := strings.ToLower(strings.TrimSpace(m[1]))
	for _, d := range w.Docs {
		if strings.Contains(strings.ToLower(d.Title), q) || strings.Contains(q, strings.ToLower(d.Title)) {
			first := strings.SplitN(d.Text, "\n", 2)[0]
			return d.Title + " in short: " + strings.TrimSuffix(first, ".") + ". It's owned by " + d.Department + " and was last updated " + d.At.Format("January 2") + "."
		}
	}
	return "In short: who owns it, the steps in order, and the standard it's held to. The key point is to check the client's brief before starting."
}

func saysDepartment(w *world.World, _ world.Agent, m []string) string {
	name := strings.TrimSpace(m[1])
	var people []string
	for _, a := range w.Agents {
		if strings.EqualFold(a.Department, name) || strings.EqualFold(a.Department, strings.ToLower(name)) {
			people = append(people, a.Name+" ("+strings.ToLower(a.Role)+")")
		}
	}
	if len(people) == 0 {
		return name + " is part of how Pinecrest runs day to day. Ask me about a specific client or week and I'll get specific."
	}
	return name + " is " + strings.Join(people, ", ") + ". Their SOPs live in the Brain, and they report into Atlas every Monday."
}

func saysTalkAbout(_ *world.World, _ world.Agent, m []string) string {
	return strings.TrimSpace(m[1]) + " is in good shape. The hook lands in the first two seconds, captions are one line, and it ends on the booking number. I'd tighten the middle by about three seconds."
}

func saysLatestVersion(_ *world.World, _ world.Agent, _ []string) string {
	return "Playing the latest version now. Changes from the last one: a faster open, the client's quote moved up, and the music ducked under the voice."
}

func saysOpenNotes(_ *world.World, _ world.Agent, _ []string) string {
	return "Two notes are open: tighten the first two seconds, and keep captions to one line. The rest were done in the last version."
}

func saysUseShots(_ *world.World, _ world.Agent, _ []string) string {
	return "Good picks. I'll start an edit in the Clean explainer style with these shots and send it to review when the first cut is ready."
}

func saysAgentToday(w *world.World, _ world.Agent, m []string) string {
	a, ok := w.Agent(strings.ToLower(m[1]))
	if !ok {
		return "No runs from them today. The team's busiest today is Wren, with two caption passes."
	}
	n := 0
	for i := len(w.Runs) - 1; i >= 0 && n < 50; i-- {
		if w.Runs[i].Agent == a.Key {
			return fmt.Sprintf("%s ran the %s today and it finished in under four minutes. Nothing failed.", a.Name, strings.ToLower(w.Runs[i].Title))
		}
		n++
	}
	return a.Name + " hasn't run yet today. Their next schedule is this afternoon."
}

func saysDispatch(w *world.World, _ world.Agent, m []string) string {
	a, ok := w.Agent(strings.ToLower(m[1]))
	name := m[1]
	if ok {
		name = a.Name
	}
	return "Sent to " + name + ". You'll see it in their queue, and I'll post here when it's done."
}

func saysRevenue(w *world.World, _ world.Agent, _ []string) string {
	last := w.Revenue[len(w.Revenue)-1]
	prev := w.Revenue[len(w.Revenue)-2]
	return fmt.Sprintf("Revenue this month is %s so far, against %s last month. Organic brought %s, ads %s and referrals %s.",
		money(last.Total()), money(prev.Total()), money(last.OrganicCents), money(last.AdsCents), money(last.CRMCents))
}

func saysLeads(w *world.World, _ world.Agent, _ []string) string {
	n, booked := 0, 0
	cut := w.AsOf.AddDate(0, 0, -30)
	for _, l := range w.Leads {
		if l.At.After(cut) {
			n++
			if l.Stage == "booked" || l.Stage == "won" {
				booked++
			}
		}
	}
	return fmt.Sprintf("%d new leads in the last 30 days and %d booked. Instagram is the strongest source; the bakery video alone brought four.", n, booked)
}

func saysClients(w *world.World, _ world.Agent, _ []string) string {
	active := 0
	for _, c := range w.Clients {
		if c.Stage == "active" {
			active++
		}
	}
	return fmt.Sprintf("%d clients are active, %d in total. The two to watch are the newest onboarding and the one that's paused. Reports go out on Tuesday.", active, len(w.Clients))
}

func saysContent(w *world.World, _ world.Agent, _ []string) string {
	var best world.Post
	for _, p := range w.Posts[len(w.Posts)-12:] {
		if p.Views > best.Views {
			best = p
		}
	}
	return fmt.Sprintf("The strongest recent post is \"%s\" with %d views and %d bookings. Three more edits are in the queue and two are waiting for your review.", best.Title, best.Views, best.Bookings)
}

func saysSpend(w *world.World, _ world.Agent, _ []string) string {
	var month float64
	cut := w.AsOf.AddDate(0, -1, 0)
	for _, e := range w.Ledger {
		if e.At.After(cut) {
			month += e.CostCents
		}
	}
	return fmt.Sprintf("Spend over the last 30 days is %s, inside the %s workspace budget. Models are most of it; the Render box is the rest.", money(int64(month)), money(w.Budgets[0].LimitCents))
}

func saysComputers(w *world.World, _ world.Agent, _ []string) string {
	var on []string
	for _, c := range w.Computers {
		if c.Status == "running" {
			on = append(on, c.Name)
		}
	}
	return strings.Join(on, " and ") + " are running. The Ops desktop is off until someone needs it, and the research sandbox is paused."
}

func saysToolDone(_ *world.World, _ world.Agent, _ []string) string {
	return "Done. I've noted it in the activity log."
}

func saysHello(_ *world.World, a world.Agent, _ []string) string {
	return "Morning. " + a.Name + " here. The queue is clear and three approvals are waiting in Home. What do you want to start with?"
}

// Library is every fixed reply the script can say for w (tests).
func Library(w *world.World) []string {
	var out []string
	a := w.Agents[0]
	for _, it := range intents {
		out = append(out, it.say(w, a, []string{"", "atlas", ""}))
	}
	return append(out, offer(a))
}
