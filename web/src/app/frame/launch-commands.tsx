import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { registerCommand } from '@/lib/commands';
import { inElectron, openDesktop, useLocalOperator } from '@/lib/launch';
import { isLauncherOn, useModuleStates } from '@/lib/modules';
import { useSession } from '@/lib/session';
import { computersQuery, type Computer } from '@/modules/compute/api';
import { membersQuery } from '@/modules/settings/api';
import { NAV_LAUNCHERS } from '../nav';
import { useLaunch } from './launchers';

const RANK: Record<string, number> = { member: 1, manager: 2, admin: 3, owner: 4 };

/** Cloud computers and sandboxes that are running: the ones a terminal or the editor can open on. */
export function ideTargets(items: readonly Computer[]): Computer[] {
  return items.filter((c) => c.kind !== 'own_machine' && c.status === 'running');
}

/**
 * The command palette's W13 entries (§4.5): Open Desktop; Open Desktop:
 * Terminal (Electron only); Open Canopy; This Mac: Terminal (operator only);
 * and, while the palette is open, per running computer "Terminal on <name>"
 * and "Edit files on <name>" (manager and up). Each switched-off launcher
 * drops its entries.
 */
export function LaunchCommands({ paletteOpen }: { paletteOpen: boolean }) {
  const launch = useLaunch();
  const modules = useModuleStates();
  const op = useLocalOperator();
  const electron = inElectron();
  const on = (id: 'desktop' | 'canopy') => isLauncherOn(modules.data, NAV_LAUNCHERS.find((l) => l.id === id)!);
  const desktopOn = on('desktop');
  const canopyOn = on('canopy');

  React.useEffect(() => {
    const off: (() => void)[] = [];
    if (desktopOn) {
      off.push(registerCommand({ id: 'w13.desktop', label: 'Open Desktop', keywords: ['businessos', 'window', 'desktop'], group: 'Desktop', run: () => void launch('desktop') }));
      if (electron) off.push(registerCommand({ id: 'w13.desktop.terminal', label: 'Open Desktop: Terminal', keywords: ['shell', 'desktop terminal'], group: 'Desktop', run: () => void openDesktop('terminal') }));
      // This Mac belongs with the desktop switch: both are this Mac's own host surfaces.
      if (op.operator) off.push(registerCommand({ id: 'w13.thismac.terminal', label: 'This Mac: Terminal', keywords: ['local shell', 'this mac', 'terminal'], group: 'Compute', run: (go) => go('/compute/this-mac?tab=terminal') }));
    }
    if (canopyOn) off.push(registerCommand({ id: 'w13.canopy', label: 'Open Canopy', keywords: ['coding agents', 'sessions', 'worktrees'], group: 'Canopy', run: () => void launch('canopy') }));
    return () => off.forEach((f) => f());
  }, [desktopOn, canopyOn, electron, op.operator, launch]);

  return paletteOpen ? <ComputerCommands /> : null;
}

/** Per running computer: Terminal and Editor, for managers and up. */
function ComputerCommands() {
  const me = useSession().data?.user.id;
  const members = useQuery(membersQuery);
  const role = members.data?.find((m) => m.user_id === me)?.role;
  const manager = (RANK[role ?? ''] ?? 0) >= RANK.manager;
  const list = useQuery({ ...computersQuery(), enabled: manager });
  const targets = React.useMemo(() => (manager ? ideTargets(list.data?.items ?? []) : []), [manager, list.data]);
  React.useEffect(() => {
    const off: (() => void)[] = [];
    for (const c of targets) {
      off.push(registerCommand({ id: `w13.term.${c.id}`, label: `Terminal on ${c.name}`, keywords: ['shell', 'terminal', c.name], group: 'Compute', run: (go) => go(`/compute/${encodeURIComponent(c.id)}?tab=terminal`) }));
      off.push(registerCommand({ id: `w13.edit.${c.id}`, label: `Edit files on ${c.name}`, keywords: ['editor', 'files', c.name], group: 'Compute', run: (go) => go(`/compute/${encodeURIComponent(c.id)}?tab=editor`) }));
    }
    return () => off.forEach((f) => f());
  }, [targets]);
  return null;
}
