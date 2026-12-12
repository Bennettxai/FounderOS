import * as React from 'react';
import { Card } from '@/components/ui/card';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { Muted } from '@/components/ui/typography';
import type { GraphNode } from '@/graph/types';
import { SkillsActions } from '../frame';
import { str } from '../model';

/**
 * The grid under the tree (W07 §6): group heads "Domain · N", then cards
 * (the name and a two line description), at most 5 across with a 12 px gap.
 * Five across at 1440 as GladOS has them: FounderOS's content box there is
 * 1,128 px (GladOS's 1,144), so the pitch is 224 px (cards at least 212
 * wide), `clamp(floor((contentW + 12) / 224), 1, 5)` columns. A card opens
 * the reader (`?skill=`). The first group's cards are the layout record's
 * `skills.grid`.
 */
export const SkillsGrid = React.memo(function SkillsGrid({
  groups,
  onOpen,
  empty,
}: {
  groups: { domain: string; count: number; skills: GraphNode[] }[];
  onOpen: (slug: string, el: HTMLElement) => void;
  empty: 'none' | 'no-skills' | 'no-match';
}) {
  if (empty === 'no-skills') {
    return (
      <div data-layout="skills.grid-empty" data-testid="skills-grid" data-empty="">
        <Card className="w-full">
          <Empty data-testid="skills-empty">
            <EmptyHeader>
              <EmptyTitle>No skills yet</EmptyTitle>
              <EmptyDescription>Describe a new skill and FounderOS proposes where it belongs, or import a folder of SKILL.md files.</EmptyDescription>
            </EmptyHeader>
            <EmptyContent className="flex flex-row flex-wrap justify-center gap-2">
              <SkillsActions />
            </EmptyContent>
          </Empty>
        </Card>
      </div>
    );
  }
  return (
    <div data-testid="skills-grid" className="sk-grid-area flex flex-col gap-6">
      {empty === 'no-match' ? <Muted data-testid="skills-grid-none">No skills match.</Muted> : null}
      {groups.map((g, gi) => (
        <section key={g.domain} className="flex flex-col gap-3" data-testid="skills-grid-group" data-domain={g.domain}>
          <h3 className="m-0 text-body font-medium text-g-ink" data-testid="skills-grid-head">
            {g.domain} · {g.count}
          </h3>
          <div className="sk-grid" data-layout={gi === 0 ? 'skills.grid' : undefined}>
            {g.skills.map((n) => {
              const slug = str(n.data.slug) || n.label;
              return (
                <Card
                  key={slug}
                  as="button"
                  interactive
                  padding="sm"
                  className="sk-grid-card"
                  onClick={(e: React.MouseEvent<HTMLElement>) => onOpen(slug, e.currentTarget)}
                  data-testid="skills-grid-card"
                  data-slug={slug}
                  data-status={n.status}
                >
                  <span className="sk-grid-name">{n.label}</span>
                  <span className="sk-grid-desc">{str(n.data.description) || 'No description yet.'}</span>
                </Card>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
});
