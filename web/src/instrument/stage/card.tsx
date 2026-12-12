/**
 * The skill card (spec/v3/workstreams/B-brain.md §7.7, B-34): kit Card,
 * Badge and Button, from the left edge at 360 px (a bottom Sheet below 1,000
 * px of stage width). Its run history is the skill's real runs
 * (`GET /skills/{slug}/runs`, fos_skill_runs): the count, the last run and
 * the last five, each with its outcome. Start hands off to chat; A owns the
 * chat, B only hands off.
 */
import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Sheet, SheetBody, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { runsQuery } from '@/modules/skills/api';
import type { Department, FxSkill, Model } from '../model';

const ago = (iso: string | null | undefined, now: number): string => {
  if (!iso) return 'never';
  const d = Math.floor((now - Date.parse(iso)) / 86_400_000);
  return d <= 0 ? 'today' : `${d} day${d === 1 ? '' : 's'} ago`;
};

/** A skill node's slug: `skill:<slug>`. */
export const skillSlug = (id: string) => id.replace(/^skill:/, '');

export type SkillCardProps = {
  skill: FxSkill;
  dept: Department;
  model: Model;
  /** Below 1,000 px of stage width: a bottom sheet. */
  sheet: boolean;
  onStart?: (skill: FxSkill) => void;
  editHref?: string;
  onClose: () => void;
};

export function SkillCard({ skill, dept, model, sheet, onStart, editHref, onClose }: SkillCardProps) {
  const runs = useQuery({ ...runsQuery(skillSlug(skill.id)), retry: false });
  // Ages read against when the card opened (a render reads no clock).
  const [now] = React.useState(() => Date.now());
  const owner = dept.agents.find((a) => a.id === skill.agent_id);
  const total = runs.data?.stats.total ?? null;
  const last = runs.data?.stats.last_at ?? null;
  const items = (runs.data?.items ?? []).slice(0, 5);
  const body = (
    <div className="flex flex-col gap-4" data-testid="instrument-card-body">
      <div className="in-card-crumb">
        {dept.name} › {skill.group}
      </div>
      <div className="flex flex-col gap-1">
        <div className="text-xl" data-testid="instrument-card-name">
          {skill.name}
        </div>
        <div className="text-sm text-[var(--g-muted)]">{owner ? `${owner.name} runs this for ${dept.name}.` : `A ${dept.name} skill.`}</div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Badge size="sm">Reads your brain</Badge>
        {total !== null && total > 0 ? <Badge size="sm">You've run this</Badge> : null}
      </div>
      <div className="in-card-runs" data-testid="instrument-card-runs">
        {runs.isLoading ? 'Reading runs' : runs.isError ? 'Runs could not load.' : total ? `Run ${total} time${total === 1 ? '' : 's'} by your team · last run ${ago(last, now)}` : 'Not run yet'}
      </div>
      {items.length ? (
        <ul className="flex flex-col gap-2" data-testid="instrument-card-history">
          {items.map((r) => (
            <li key={r.run_id} className="in-card-run">
              <span className="in-run-mark" data-ok={r.ok === null ? undefined : String(r.ok)} aria-label={r.ok === null ? 'Running' : r.ok ? 'Finished' : 'Failed'} />
              <span>{r.agent.name}</span>
              <span>{ago(r.at, now)}</span>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex items-center justify-between">
        {editHref ? (
          <Button variant="link" size="sm" render={<a href={editHref} />}>
            Edit skill
          </Button>
        ) : (
          <span />
        )}
      </div>
      <Button className="w-full" data-testid="instrument-card-start" onClick={() => onStart?.(skill)} disabled={!onStart || skill.state === 'disabled'}>
        Start
      </Button>
    </div>
  );
  void model;
  if (sheet)
    return (
      <Sheet open onOpenChange={(o) => !o && onClose()}>
        <SheetContent side="bottom" data-testid="instrument-card" data-in-dom="">
          <SheetTitle className="sr-only">{skill.name}</SheetTitle>
          <SheetBody>{body}</SheetBody>
        </SheetContent>
      </Sheet>
    );
  return (
    <div className="in-card" data-testid="instrument-card" data-in-dom="" role="dialog" aria-label={skill.name}>
      <Card padding="lg">{body}</Card>
    </div>
  );
}
