import * as React from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { FolderInput, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Page, PageBody, PageHeader } from '@/components/ui/page';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { atLeast, useRole } from '@/modules/agents/role';
import { roleReason } from './states';

export type SkillsView = 'tree' | 'list';

/** Manager and up create, edit, link and import (§5.1). */
export function useCanManage(): { can: boolean; known: boolean; admin: boolean } {
  const { role } = useRole();
  return { can: atLeast(role, 'manager'), known: role !== null, admin: atLeast(role, 'admin') };
}

/** Import and New skill (New skill rightmost, W07 §6), with the role reason when the viewer can't (§3.4). */
export function SkillsActions() {
  const { can, known } = useCanManage();
  const reason = known ? roleReason(can, 'manager') : undefined;
  return (
    <>
      <Button size="sm" variant="outline" render={can ? <Link to="/skills/import" /> : undefined} disabled={!can} disabledReason={reason} data-testid="skills-import" data-fos-write>
        <FolderInput />
        Import
      </Button>
      <Button size="sm" variant="primary" render={can ? <Link to="/skills/new" /> : undefined} disabled={!can} disabledReason={reason} data-testid="skills-new" data-fos-write>
        <Plus />
        New skill
      </Button>
    </>
  );
}

/** The Skills page frame (§3): the header with the Tree / List switch (toggle-group). */
export function SkillsPage({ view, children, fill = false, caption, layout }: { view: SkillsView; children: React.ReactNode; fill?: boolean; caption?: React.ReactNode; layout?: string }) {
  const navigate = useNavigate();
  return (
    <Page data-module="skills" data-skills-view={view}>
      <PageHeader
        title="Skills"
        caption={caption ?? 'Every skill your agents can load, where it sits, who uses it and what it builds on.'}
        data-layout={layout}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <ToggleGroup
              value={[view]}
              onValueChange={(v) => {
                const next = v[0];
                if (next === 'list') void navigate({ to: '/skills', search: { view: 'list' } });
                else if (next === 'tree') void navigate({ to: '/skills', search: {} });
              }}
              aria-label="Skills views"
            >
              <ToggleGroupItem value="tree" data-testid="skills-view-tree">
                Tree
              </ToggleGroupItem>
              <ToggleGroupItem value="list" data-testid="skills-view-list">
                List
              </ToggleGroupItem>
            </ToggleGroup>
            <SkillsActions />
          </div>
        }
      />
      <PageBody className={fill ? 'min-h-0' : undefined}>{children}</PageBody>
    </Page>
  );
}
