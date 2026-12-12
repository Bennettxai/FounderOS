'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { ArrowRight, Circle, Compass } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import { Spotlight, type SpotlightStep } from '@/components/ui/spotlight';

/**
 * First-run block (SPEC §15.2.7): the setup checklist (Check draw), cards for
 * what isn't connected yet (each with its Set up link), and a Spotlight tour
 * of the shell. A tour step whose target is missing is skipped with a warning.
 */
export type SetupStep = {
  id: string;
  title: string;
  description?: string;
  done: boolean;
  required?: boolean;
  /** Where to set it up; shown as the step's Set up link. */
  setupHref?: string;
  /** Manual steps: the reader marks them done. */
  onMark?: () => void;
};

export type SetupChecklistProps = {
  steps: readonly SetupStep[];
  /** How many open steps to show (default 3, required first). */
  limit?: number;
  openHref?: string;
  title?: string;
  className?: string;
};

function CheckDraw() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className="size-4 flex-none text-g-ok">
      <circle cx="8" cy="8" r="7" fill="none" stroke="currentColor" strokeOpacity=".35" strokeWidth="1.5" />
      <path d="M4.8 8.3 7 10.5 11.2 5.8" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" pathLength={1} className="glass-draw [--dur-draw:300ms]" />
    </svg>
  );
}

export function SetupChecklist({ steps, limit = 3, openHref, title = 'Set up your workspace', className }: SetupChecklistProps) {
  const done = steps.filter((s) => s.done).length;
  if (steps.length && done === steps.length) return null; // not shown once complete
  const open = [...steps.filter((s) => !s.done && s.required), ...steps.filter((s) => !s.done && !s.required)].slice(0, limit);
  const recent = steps.filter((s) => s.done).slice(-2);
  return (
    <Card data-slot="setup-checklist" className={cn('flex flex-col gap-4', className)}>
      <CardHeader className="p-0">
        <CardTitle>{title}</CardTitle>
        <CardDescription>
          {done} of {steps.length} steps
        </CardDescription>
      </CardHeader>
      <Progress value={done} max={steps.length || 1} label={`${done} of ${steps.length} setup steps done`} />
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {recent.map((s) => (
          <li key={s.id} className="flex items-center gap-2.5 rounded-input px-1 py-1.5 text-[13px] text-g-muted">
            <CheckDraw />
            <span className="line-through decoration-g-line">
              <span className="sr-only">Done: </span>
              {s.title}
            </span>
          </li>
        ))}
        {open.map((s) => (
          <li key={s.id} className="flex items-center gap-2.5 rounded-input px-1 py-1.5 text-[13px]">
            <Circle aria-hidden className="size-4 flex-none text-g-dim" />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="flex items-center gap-2 text-g-ink">
                {s.title}
                {s.required ? <Badge size="sm">Required</Badge> : null}
              </span>
              {s.description ? <span className="text-faint text-g-muted">{s.description}</span> : null}
            </span>
            {s.setupHref ? (
              <Button size="sm" render={<a href={s.setupHref} />} nativeButton={false}>
                Set up <span className="sr-only">{s.title}</span>
              </Button>
            ) : s.onMark ? (
              <Button size="sm" variant="ghost" onClick={s.onMark}>
                Mark done <span className="sr-only">{s.title}</span>
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {openHref ? (
        <a href={openHref} className="inline-flex w-fit items-center gap-1 rounded-pill text-cap text-g-accent-ink no-underline outline-none hover:underline focus-visible:glass-focus">
          Open Setup <ArrowRight aria-hidden className="size-3.5" />
        </a>
      ) : null}
    </Card>
  );
}

export type UnconfiguredCardProps = { title: string; description: string; setupHref: string; setupLabel?: string; icon?: React.ReactNode; className?: string };

/** A card for something not connected yet: Not configured badge plus its Set up link (house rule). */
export function UnconfiguredCard({ title, description, setupHref, setupLabel = 'Set up', icon, className }: UnconfiguredCardProps) {
  return (
    <Card data-slot="unconfigured-card" className={cn('flex flex-col gap-3', className)}>
      <div className="flex items-center gap-2.5">
        {icon ? <span className="glass-well flex size-8 items-center justify-center rounded-[10px] text-g-muted [&_svg]:size-4">{icon}</span> : null}
        <span className="flex-1 text-body text-g-ink">{title}</span>
        <Badge variant="outline" size="sm">
          Not configured
        </Badge>
      </div>
      <CardContent className="p-0 text-[13px] text-g-muted">{description}</CardContent>
      <Button size="sm" className="w-fit" render={<a href={setupHref} />} nativeButton={false}>
        {setupLabel} <span className="sr-only">{title}</span>
      </Button>
    </Card>
  );
}

export type FirstRunProps = {
  steps: readonly SetupStep[];
  unconfigured?: readonly UnconfiguredCardProps[];
  tour?: readonly SpotlightStep[];
  openHref?: string;
  /** Called once the tour is finished (store it so it doesn't repeat). */
  onTourComplete?: () => void;
  className?: string;
};

export function FirstRun({ steps, unconfigured = [], tour, openHref, onTourComplete, className }: FirstRunProps) {
  const [touring, setTouring] = React.useState(false);
  return (
    <div data-slot="first-run" className={cn('flex flex-col gap-4', className)}>
      {tour?.length ? (
        <div className="flex justify-end">
          <Button size="sm" variant="ghost" onClick={() => setTouring(true)}>
            <Compass /> Take the tour
          </Button>
        </div>
      ) : null}
      <SetupChecklist steps={steps} openHref={openHref} />
      {unconfigured.length ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {unconfigured.map((u) => (
            <UnconfiguredCard key={u.title} {...u} />
          ))}
        </div>
      ) : null}
      {tour?.length ? <Spotlight steps={tour} open={touring} onOpenChange={setTouring} onComplete={onTourComplete} /> : null}
    </div>
  );
}
