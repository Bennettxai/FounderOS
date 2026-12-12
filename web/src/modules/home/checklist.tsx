import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { SetupChecklist, type SetupStep } from '@/components/first-run';
import { SampleBadge } from '@/components/ui/sample-badge';
import { toast } from '@/components/ui/toast';
import { setupHrefFor } from '@/modules/connections/public';
import { markStep, refreshSections, type HomePayload } from './api';
import { statusLine } from './model';
import { SectionCard, useHome } from './section-card';

/**
 * Checklist (§3.2): the first-run block's setup checklist, "6 of 11 steps",
 * the next open steps (required first) with their Set up link or a Mark
 * button, and Open Setup. Not shown once complete (the server omits it).
 */
export function ChecklistCard({ section }: { section: HomePayload['sections']['checklist'] | undefined }) {
  const qc = useQueryClient();
  const { sample } = useHome();
  const [marking, setMarking] = React.useState<string | null>(null);
  const d = section?.data;
  if (!section || section.state !== 'ready' || !d) {
    return <SectionCard name="checklist" title="Set up your workspace" section={section} />;
  }
  const mark = async (id: string) => {
    if (marking) return;
    setMarking(id);
    try {
      await markStep(id);
      await refreshSections(qc, false, ['checklist'], statusLine);
    } catch (err) {
      toast({ title: 'Could not mark the step', description: err instanceof Error ? err.message : String(err), tone: 'err' });
    } finally {
      setMarking(null);
    }
  };
  const steps: SetupStep[] = d.steps.map((s) => ({
    id: s.id,
    title: s.title,
    description: s.detail,
    done: s.status !== 'open',
    required: s.required,
    setupHref: s.setup && !sample ? setupHrefFor(s.setup.slug, { returnTo: '/' }) : undefined,
    onMark: s.kind === 'manual' && s.status === 'open' && !sample ? () => void mark(s.id) : undefined,
  }));
  return (
    <div data-section="checklist" data-state="ready" className="fos-home-card flex min-w-0 flex-col gap-2">
      {sample ? <SampleBadge className="w-fit" /> : null}
      <SetupChecklist steps={steps} openHref={d.setup_href} title="Set up your workspace" />
    </div>
  );
}
