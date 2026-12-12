package skills

// The demo workspace's Skills (W12 §3.7): the world's 36 skills over 8
// domains, written the way an import writes them (insertNew: the skill, its
// first version, its files in storage and the activity row), live, dated
// across the business's two years, and linked to the agents that use them
// when those agents exist. Indexing goes to the demo scope's OptimalEngine,
// which is the fake.

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/demo/world"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

func demoRefuse(ctx context.Context, d *platform.Deps) error {
	if _, ok := platform.ScopeFrom(ctx); !ok || !d.InDemo(ctx) {
		return platform.Forbidden("demo_only", "This is written only into the demo workspace.")
	}
	return nil
}

// demoDoc is a skill's SKILL.md: the frontmatter the parser needs, then the
// world's body.
func demoDoc(sk world.Skill) string {
	return "---\nname: " + sk.Slug + "\ndescription: " + quote(sk.Description) + "\n---\n\n" + strings.TrimSpace(sk.Body) + "\n"
}

// DemoSeed writes the world's skills into ctx's demo workspace.
func DemoSeed(ctx context.Context, d *platform.Deps, w *world.World) error {
	if err := demoRefuse(ctx, d); err != nil {
		return err
	}
	s := From(d)
	if s == nil {
		return nil
	}
	sc, _ := platform.ScopeFrom(ctx)
	span := w.AsOf.Sub(w.Business.Founded)
	for i, sk := range w.Skills {
		place := Placement{Domain: sk.Domain, Group: sk.Group}
		dr, err := buildDraft(map[string][]byte{SkillFile: []byte(demoDoc(sk)), GroupFile: []byte(GroupLine(place))})
		if err != nil {
			return fmt.Errorf("skill %s: %w", sk.Slug, err)
		}
		x, err := s.insertNew(ctx, sk.Slug, dr, SourceImport, StatusLive, nil)
		if err != nil {
			return fmt.Errorf("skill %s: %w", sk.Slug, err)
		}
		// When the business wrote it: spread over its two years, oldest first.
		at := w.Business.Founded.Add(time.Duration(float64(span) * (0.05 + 0.9*float64(i)/float64(len(w.Skills)))))
		if err := d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			if _, err := tx.Exec(ctx, `UPDATE fos_skills SET created_at = $2, updated_at = $2 WHERE id = $1`, x.ID, at); err != nil {
				return err
			}
			// fos_skill_versions is append-only: the first version keeps
			// the time it was written; the skill's own date is the one the
			// list and the replay show.
			by := "demo.generate"
			for _, ag := range sk.Agents {
				id, err := findAgent(ctx, tx, ag)
				if err != nil {
					continue // the agents aren't written yet: no link
				}
				if _, err := insertLink(ctx, tx, sc.WorkspaceID, id, x.ID, nil, &by); err != nil {
					return err
				}
			}
			return nil
		}); err != nil {
			return fmt.Errorf("skill %s: %w", sk.Slug, err)
		}
	}
	return nil
}
