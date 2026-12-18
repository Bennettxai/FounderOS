import { presetLabel } from '../../shared/presets';
import type { DeviceHost, LocalTerminal, LocalTerminalRef } from '../../shared/workspace-data';
import { workspaceLabel } from '../format';
import type { PaneSignals } from '../terminal/pane-signals';
import type { StoredTerminal } from '../terminal/workspace-stores';
import type { Workspace } from '../terminal/workspaces';

export const SESSION_DRAG = 'application/x-founderos-session';

export type BuildSession = StoredTerminal & {
  title: string;
  device?: string;
  project: string;
  workspace: string;
  agent: string | null;
  state: string;
  attach?: LocalTerminalRef;
};

export const sessionLocation = (s: BuildSession) => {
  const folder = s.project && s.project !== s.workspace ? `${s.project} / ${s.workspace}` : s.workspace;
  return s.device ? `${s.device} · ${folder}` : folder;
};
export const sessionLabel = (s: BuildSession) => `${s.title} · ${sessionLocation(s)}`;

/** Only poll the lightweight terminal snapshot. Projects keep their normal refresh clock. */
export function watchSessions(read: () => Promise<void>, visible: () => boolean) {
  let pending = false;
  const tick = () => {
    if (pending || !visible()) return;
    pending = true;
    void read().finally(() => { pending = false; });
  };
  tick();
  const timer = setInterval(tick, 5000);
  return () => clearInterval(timer);
}

export function externalPaneId({ hostId, workspaceId, terminalId }: LocalTerminalRef) {
  return ['paradev', hostId, workspaceId, terminalId].filter(Boolean).join('/');
}

/** A terminal ID is meaningful only in its own workspace and under its own owner. */
export function sessionsFor(
  workspaces: Workspace[], panes: StoredTerminal[], external: LocalTerminal[], signals: PaneSignals,
  device?: Pick<DeviceHost, 'name' | 'id'>,
): BuildSession[] {
  const rows = new Map(workspaces.map(w => [w.id, w]));
  const sessions: BuildSession[] = panes.map(pane => {
    const signal = signals.get(pane.paneId);
    const ws = rows.get(pane.workspaceId);
    return {
      ...pane,
      project: ws?.type === 'builtin' ? '' : ws?.projectName ?? '',
      workspace: workspaceLabel(ws?.name ?? pane.workspaceId),
      title: pane.title || signal.title || presetLabel(pane.preset),
      agent: pane.preset === 'shell' ? null : pane.preset,
      state: signal.ended ? 'ended' : 'live',
    };
  });
  for (const { workspaceId, terminalId, title, agent, state } of external) {
    const ws = rows.get(workspaceId);
    if (ws?.listedBy !== 'paradev' || ws.unlisted || ws.exists === false) continue;
    const attach = { workspaceId, terminalId, ...(device && { hostId: device.id }) };
    const paneId = externalPaneId(attach);
    sessions.push({
      paneId, workspaceId, project: ws.projectName, workspace: workspaceLabel(ws.name), preset: 'shell', cwd: ws.cwd,
      attach, device: device?.name, agent, title: title.trim() || agent || 'Shell',
      state: signals.get(paneId).ended ? 'disconnected' : state || 'live',
    });
  }
  const counts = new Map<string, number>();
  for (const session of sessions) {
    const key = session.workspaceId + '/' + session.title;
    const n = (counts.get(key) ?? 0) + 1;
    counts.set(key, n);
    if (n > 1) session.title += ` (${n})`;
  }
  return sessions;
}

export const MAX_PINNED = 3;
export function togglePinned(ids: string[], id: string): string[] {
  if (ids.includes(id)) return ids.filter(x => x !== id);
  return ids.length < MAX_PINNED ? [...ids, id] : ids;
}

export function nextPane(ids: string[], current: string | null, direction: 1 | -1, tabs?: { ids: string[] }[]): string | null {
  if (tabs?.length) {
    const order = ids.flatMap(id => tabs.find(g => g.ids.includes(id))?.ids ?? [id]);
    ids = [...new Set(order)].filter(id => ids.includes(id));
  }
  const at = current ? ids.indexOf(current) : -1;
  if (at < 0) return (direction === 1 ? ids[0] : ids.at(-1)) ?? null;
  return ids[(at + direction + ids.length) % ids.length]!;
}
