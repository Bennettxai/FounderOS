import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { PillNav } from '@/components/ui/pill-nav';
import { Muted } from '@/components/ui/typography';
import { useScreenContext } from '@/modules/agents/public';
import { importsQuery, type ImportRun } from '../api';
import { atLeast, useStudioRole } from '../states';
import { AssetsTab, RulesTab, SkillsTab, StylesTab } from './tabs';

export const LIBRARY_TABS = ['styles', 'skills', 'assets', 'rules'] as const;
export type LibTab = (typeof LIBRARY_TABS)[number];
const LABEL: Record<LibTab, string> = { styles: 'Styles', skills: 'Skills', assets: 'Assets', rules: 'Rules' };

/**
 * The Library as a page (W09-27, Q-W09-3): Styles · Skills · Assets · Rules
 * as a pill group, as in GladOS, with every 2.0 action kept. Admins see the
 * GladOS import that filled it (W09-50).
 */
export function LibraryPage({ tab, onTab }: { tab?: string; onTab: (t: LibTab) => void }) {
  const t: LibTab = (LIBRARY_TABS as readonly string[]).includes(tab ?? '') ? (tab as LibTab) : 'styles';
  const { role } = useStudioRole();
  useScreenContext({ title: `Studio library: ${LABEL[t]}` });
  return (
    <div className="flex flex-col gap-4" data-testid="library-page" data-tab={t}>
      <div className="flex flex-wrap items-center gap-3">
        <div className="w-fit" data-layout="studio-library.subtabs" data-region="studio.library.subtabs">
          <PillNav items={LIBRARY_TABS.map((id) => ({ id, label: <span data-testid={`library-tab-${id}`}>{LABEL[id]}</span> }))} activeId={t} onSelect={(id) => onTab(id as LibTab)} label="Library" />
        </div>
        {atLeast(role, 'admin') ? <ImportedFrom /> : null}
      </div>
      {t === 'styles' ? <StylesTab /> : t === 'skills' ? <SkillsTab /> : t === 'assets' ? <AssetsTab /> : <RulesTab />}
    </div>
  );
}

function countsLine(r: ImportRun): string {
  const c = (r.counts ?? {}) as Record<string, { new?: number; update?: number; same?: number }>;
  const parts = ['styles', 'assets', 'rules', 'ideas', 'skills'].filter((k) => c[k]).map((k) => `${(c[k]!.new ?? 0) + (c[k]!.update ?? 0) + (c[k]!.same ?? 0)} ${k}`);
  return parts.join(', ');
}

/** "From GladOS, imported {date}" with the run's counts and its report (admins). */
function ImportedFrom() {
  const q = useQuery(importsQuery);
  const run = q.data?.items.find((r) => r.mode === 'apply');
  if (!run) return null;
  const when = (run.finished_at ?? run.started_at).slice(0, 10);
  return (
    <Popover>
      <PopoverTrigger render={<Button size="sm" variant="ghost" className="ms-auto" data-testid="library-imported" />}>
        <Badge size="xs" variant="outline">
          From GladOS
        </Badge>
        imported {when}
      </PopoverTrigger>
      <PopoverContent className="flex w-80 flex-col gap-2" data-testid="library-import-report">
        <span className="text-[13px] text-g-ink">The GladOS import on {when}</span>
        <Muted>{countsLine(run) || 'No counts recorded.'}</Muted>
        <Muted>The full report is in the run (GET /api/v1/fos/studio/imports/{run.id}) and beside the snapshot on the Mac that ran it.</Muted>
      </PopoverContent>
    </Popover>
  );
}
