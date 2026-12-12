package agents

import (
	"context"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/llm"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// route is where a team message goes (§6.2).
type route struct {
	Agent  Agent
	Reason string
	Note   string // "No agent called @x; the Conductor picked y"
	Text   string // the message with a matched @token stripped
}

var mentionRe = regexp.MustCompile(`^@(\S+)\s*`)

// routerRosterCap is §11 Q2: 60 agents, prefiltered by keyword overlap above that.
const routerRosterCap = 60

// routeTeam picks the agent for a team-thread message. It never fails: a bad
// @name or a bad router pick falls through to keyword overlap and then to
// the Conductor itself.
func (s *Service) routeTeam(ctx context.Context, text string, agents []Agent, conductor Agent, screenTitle string) (out route) {
	out = route{Text: text}
	var unknown string
	if m := mentionRe.FindStringSubmatch(text); m != nil {
		token := strings.ToLower(strings.TrimRight(m[1], ".,:;!?"))
		for _, a := range agents {
			if token == strings.ToLower(a.ID.String()) || token == a.Slug || token == Slugify(a.Name) {
				out.Agent, out.Reason = a, ReasonMention
				out.Text = strings.TrimSpace(text[len(m[0]):])
				if out.Text == "" {
					out.Text = text
				}
				return out
			}
		}
		unknown = m[1]
	}
	routable := make([]Agent, 0, len(agents))
	for _, a := range agents {
		if a.State == StateActive && a.ID != conductor.ID {
			routable = append(routable, a)
		}
	}
	defer func() {
		if unknown != "" {
			out.Note = clip(fmt.Sprintf("No agent called @%s; the Conductor picked %s", unknown, out.Agent.Name), 300)
		}
	}()
	if len(routable) == 0 {
		out.Agent, out.Reason = conductor, ReasonFallback
		return out
	}
	if a, ok := s.routerPick(ctx, text, routable, conductor, screenTitle); ok {
		out.Agent, out.Reason = a, ReasonConductor
		return out
	}
	if a, ok := keywordPick(text, routable); ok {
		out.Agent, out.Reason = a, ReasonKeyword
		return out
	}
	out.Agent, out.Reason = conductor, ReasonFallback
	return out
}

var slugChars = regexp.MustCompile(`[^a-z0-9-]+`)

// routerPick asks the router model for one slug (5 s, metered).
func (s *Service) routerPick(ctx context.Context, text string, routable []Agent, conductor Agent, screenTitle string) (Agent, bool) {
	l := llm.From(s.d)
	if l == nil || l.ProviderFor(ctx) == "" {
		return Agent{}, false
	}
	roster := routable
	if len(roster) > routerRosterCap {
		roster = topByKeyword(text, roster, routerRosterCap)
	}
	var b strings.Builder
	b.WriteString("You route a team chat message to one agent. The roster:\n")
	for _, a := range roster {
		fmt.Fprintf(&b, "- %s: %s, %s, %s.\n", a.Slug, a.Name, a.Tier, clip(a.Role, 120))
	}
	if screenTitle != "" {
		fmt.Fprintf(&b, "The person is looking at: %s.\n", clip(screenTitle, 120))
	}
	b.WriteString("Reply with only the slug of the best agent.")
	timeout := s.RouterTimeout
	if timeout <= 0 {
		timeout = 5 * time.Second
	}
	rctx, cancel := context.WithTimeout(platform.AgentScope(ctx, conductor.ID.String()), timeout)
	defer cancel()
	id := conductor.ID
	res, err := l.Run(rctx, llm.Request{
		Role: llm.RoleRouter, System: b.String(), Messages: []llm.Message{llm.UserText(clip(text, 4000))},
		MaxSteps: 1, MaxTokens: 32, Source: llm.Source{Module: Module, AgentID: &id},
	})
	if err != nil {
		return Agent{}, false
	}
	fields := strings.Fields(strings.ToLower(res.Text))
	if len(fields) == 0 {
		return Agent{}, false
	}
	pick := slugChars.ReplaceAllString(fields[0], "")
	for _, a := range roster {
		if a.Slug == pick {
			return a, true
		}
	}
	return Agent{}, false
}

var stopwords = map[string]bool{
	"the": true, "and": true, "for": true, "you": true, "your": true, "with": true, "that": true, "this": true,
	"what": true, "who": true, "how": true, "why": true, "can": true, "are": true, "was": true, "were": true,
	"has": true, "have": true, "had": true, "not": true, "but": true, "all": true, "any": true, "our": true,
	"out": true, "get": true, "got": true, "let": true, "please": true, "about": true, "from": true, "into": true,
	"will": true, "would": true, "should": true, "could": true, "there": true, "their": true, "them": true,
	"they": true, "then": true, "than": true, "when": true, "where": true, "which": true, "while": true,
	"need": true, "want": true, "make": true, "help": true, "does": true, "did": true, "just": true, "some": true,
}

var wordRe = regexp.MustCompile(`[a-z0-9]+`)

func tokens(s string) map[string]bool {
	out := map[string]bool{}
	for _, w := range wordRe.FindAllString(strings.ToLower(s), -1) {
		if len(w) > 2 && !stopwords[w] {
			out[w] = true
		}
	}
	return out
}

func overlap(msg map[string]bool, a Agent) int {
	n := 0
	for w := range tokens(a.Name + " " + a.Role + " " + a.Charter + " " + a.Slug) {
		if msg[w] {
			n++
		}
	}
	return n
}

// keywordPick is §6.2 step 4: the highest overlap above 0, ties alphabetical.
func keywordPick(text string, routable []Agent) (Agent, bool) {
	msg := tokens(text)
	best, score := Agent{}, 0
	for _, a := range routable {
		n := overlap(msg, a)
		if n > score || (n == score && n > 0 && a.Slug < best.Slug) {
			best, score = a, n
		}
	}
	return best, score > 0
}

func topByKeyword(text string, agents []Agent, n int) []Agent {
	msg := tokens(text)
	cp := append([]Agent(nil), agents...)
	sort.SliceStable(cp, func(i, j int) bool {
		a, b := overlap(msg, cp[i]), overlap(msg, cp[j])
		if a != b {
			return a > b
		}
		return cp[i].Slug < cp[j].Slug
	})
	return cp[:n]
}

func agentByID(list []Agent, id uuid.UUID) (Agent, bool) {
	for _, a := range list {
		if a.ID == id {
			return a, true
		}
	}
	return Agent{}, false
}
