package skills

import (
	"context"
	"fmt"
	"sort"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Runtime integration with M05 (§6.5): the skills index in an agent's
// system prompt, skills_load and skills_read_file. M05 calls these through
// agents.UseSkills (its SkillsBridge), so M05 never imports this package.

// PromptIndex lists the agent's linked, non-archived skills as
// "- <slug>: <description>", drafts marked, most-run first, capped at 50
// skills and 8,000 chars. Empty when the agent has none.
func (s *Service) PromptIndex(ctx context.Context, agentID uuid.UUID) (string, error) {
	var rows []agentSkillRow
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		rows, err = skillsOfAgent(ctx, tx, agentID, s.since30())
		return err
	})
	if err != nil || len(rows) == 0 {
		return "", err
	}
	sort.SliceStable(rows, func(i, j int) bool {
		if rows[i].runs != rows[j].runs {
			return rows[i].runs > rows[j].runs
		}
		return rows[i].Slug < rows[j].Slug
	})
	var b strings.Builder
	b.WriteString("Skills linked to you (load one with skills_load before relying on it; read its other files with skills_read_file):\n")
	n := 0
	for _, x := range rows {
		if n == PromptMaxSkills {
			break
		}
		desc := strings.Join(strings.Fields(x.Description), " ")
		line := "- " + x.Slug + ": " + desc
		if x.Status == StatusDraft {
			line += " (draft)"
		}
		line += "\n"
		if b.Len()+len(line) > PromptMaxChars {
			break
		}
		b.WriteString(line)
		n++
	}
	if n < len(rows) {
		fmt.Fprintf(&b, "(%d more linked skills not listed; find them with skills_list.)\n", len(rows)-n)
	}
	return b.String(), nil
}

// AgentSkills is Agent.skills: the agent's linked skills with pins.
func (s *Service) AgentSkills(ctx context.Context, agentID uuid.UUID) ([]any, error) {
	var rows []agentSkillRow
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		rows, err = skillsOfAgent(ctx, tx, agentID, s.since30())
		return err
	})
	if err != nil {
		return nil, err
	}
	out := make([]any, 0, len(rows))
	for _, x := range rows {
		var pin *string
		if x.pinned != nil {
			p := Short(*x.pinned)
			pin = &p
		}
		out = append(out, AgentSkill{Slug: x.Slug, Name: x.Name, Description: x.Description, Status: x.Status, Domain: x.Domain, Group: x.Group,
			Version: Short(x.CurrentSHA), PinnedSHA: pin})
	}
	return out, nil
}

// SkillCounts is linked skills per agent (AgentSummary.skills_count).
func (s *Service) SkillCounts(ctx context.Context) (map[uuid.UUID]int, error) {
	var out map[uuid.UUID]int
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		out, err = linkCounts(ctx, tx)
		return err
	})
	return out, err
}

// Loaded is what skills_load returns.
type Loaded struct {
	Slug      string   `json:"slug"`
	Name      string   `json:"name"`
	Status    string   `json:"status"`
	Version   string   `json:"version"`
	Pinned    bool     `json:"pinned"`
	Body      string   `json:"body"`
	Truncated bool     `json:"truncated"`
	Files     []string `json:"files"`
}

func notLinked(slug string) error {
	return platform.BadRequest("skill_not_linked", fmt.Sprintf("%s isn't linked to this agent.", slug))
}

// Load is skills_load: the pinned or current body (at most 40,000 chars),
// and one fos_skill_runs row per (run, skill).
func (s *Service) Load(ctx context.Context, agentID, runID uuid.UUID, user, slug string) (Loaded, error) {
	slug = strings.TrimSpace(slug)
	var out Loaded
	sc := scopeOf(ctx)
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		x, pinned, err := linkFor(ctx, tx, agentID, slug)
		if err != nil {
			if platform.AsError(err).Status == 404 {
				return notLinked(slug)
			}
			return err
		}
		if x.Status == StatusArchived {
			return platform.BadRequest("skill_archived", fmt.Sprintf("%s is archived.", slug))
		}
		sha := x.CurrentSHA
		if pinned != nil {
			sha = *pinned
		}
		v, err := getVersion(ctx, tx, x.ID, sha)
		if err != nil {
			return err
		}
		body, trunc := v.Body, false
		if r := []rune(body); len(r) > LoadMaxChars {
			body, trunc = string(r[:LoadMaxChars]), true
		}
		files := []string{}
		for _, f := range v.Files {
			if f.Path != SkillFile {
				files = append(files, f.Path)
			}
		}
		out = Loaded{Slug: x.Slug, Name: x.Name, Status: x.Status, Version: Short(v.SHA), Pinned: pinned != nil, Body: body, Truncated: trunc, Files: files}
		if runID == uuid.Nil {
			return nil
		}
		_, err = insertRun(ctx, tx, sc.WorkspaceID, x.ID, v.SHA, agentID, runID, user, s.now())
		return err
	})
	return out, err
}

// ReadFile is skills_read_file: a text file of the agent's version of the
// skill (at most 100 KB).
func (s *Service) ReadFile(ctx context.Context, agentID uuid.UUID, slug, p string) (map[string]any, error) {
	var x row
	var v versionRow
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var pinned *string
		var err error
		x, pinned, err = linkFor(ctx, tx, agentID, strings.TrimSpace(slug))
		if err != nil {
			if platform.AsError(err).Status == 404 {
				return notLinked(slug)
			}
			return err
		}
		sha := x.CurrentSHA
		if pinned != nil {
			sha = *pinned
		}
		v, err = getVersion(ctx, tx, x.ID, sha)
		return err
	})
	if err != nil {
		return nil, err
	}
	for _, f := range v.Files {
		if f.Path != p {
			continue
		}
		if f.Path == SkillFile {
			return map[string]any{"slug": x.Slug, "path": p, "content": v.Body}, nil
		}
		if f.Size > ReadFileMaxBytes {
			return nil, platform.BadRequest("file_too_large", fmt.Sprintf("%s is over 100 KB; agents read files up to 100 KB.", p))
		}
		b, err := s.readFile(ctx, f, ReadFileMaxBytes)
		if err != nil {
			return nil, err
		}
		if !isText(b) {
			return nil, platform.BadRequest("not_text", p+" isn't a text file.")
		}
		return map[string]any{"slug": x.Slug, "path": p, "content": string(b)}, nil
	}
	return nil, platform.BadRequest("unknown_file", fmt.Sprintf("%s has no file %s.", slug, p))
}
