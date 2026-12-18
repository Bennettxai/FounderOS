import { stripVTControlCharacters } from 'node:util';
import { z } from 'zod';
import { WORKSPACE_ID_RE } from '../../shared/ids';
import { TERMINAL_PRESETS } from '../../shared/presets';
import type {
  ActionResult, LocalTerminalRef, LocalTerminalsResult, RemoteCreate, RemoteCreateResult, RemoteResult,
} from '../../shared/workspace-data';
import { checkRemote, fromParadev, runParadev, type ListDeps, type Tools } from './list';
import { readJson } from './paradev';

const id = z.string().regex(WORKSPACE_ID_RE);
const snapshot = z.object({
  workspaces: z.array(z.object({
    id,
    layoutError: z.unknown().optional(),
    terminals: z.array(z.object({
      id,
      title: z.string().nullish(),
      agent: z.object({ id: z.string(), state: z.string() }).nullish(),
    })),
  })),
});

async function readSnapshot(deps: ListDeps, tools: Tools, hostId?: string) {
  // Snapshot defaults to this machine. It takes no --local flag.
  const target = hostId === undefined ? [] : ['--host', hostId];
  const r = await runParadev(deps, tools, ['snapshot', ...target, '--json']);
  if (!r.ok) return r;
  const parsed = snapshot.safeParse(readJson(r.stdout));
  if (!parsed.success) return { ok: false as const, error: 'Could not read the terminal list from Paradev.' };
  return {
    ok: true as const,
    incomplete: parsed.data.workspaces.some(w => w.layoutError),
    complete: new Set(parsed.data.workspaces.filter(w => !w.layoutError).map(w => w.id)),
    terminals: parsed.data.workspaces.flatMap((w) => w.terminals.map((t) => ({
      workspaceId: w.id,
      terminalId: t.id,
      title: t.title?.trim() ?? '',
      agent: t.agent?.id ?? null,
      state: t.agent?.state ?? null,
    }))),
  };
}

export async function listTerminals(deps: ListDeps, tools: Tools): Promise<LocalTerminalsResult> {
  const result = await readSnapshot(deps, tools);
  if (result.ok && result.incomplete) return { ok: false, error: 'Paradev returned an incomplete local terminal list. Refresh the device.' };
  return result.ok ? { ok: true, terminals: result.terminals } : result;
}

export async function createRemote(deps: ListDeps, tools: Tools, input: RemoteCreate): Promise<RemoteCreateResult> {
  const { hostId, workspaceId } = input;
  const checked = await checkRemote(deps, tools, hostId);
  if (!checked.ok) return checked;
  const list = await fromParadev(deps, tools, hostId);
  if (!list.ok) return list;
  if (!list.projects.some(p => p.workspaces.some(w => w.id === workspaceId))) {
    return { ok: false, error: 'That workspace is unavailable on this device.' };
  }
  const preset = TERMINAL_PRESETS.find(p => p.id === input.preset);
  if (!preset) return { ok: false, error: 'Unknown terminal preset.' };
  const command = preset.command ? ['--command', preset.command] : [];
  const r = await runParadev(deps, tools, ['terminals', 'create', '--host', hostId, '--workspace', workspaceId, ...command, '--json']);
  if (!r.ok) return r;
  const receipt = z.object({ terminalId: id, status: z.literal('active') }).safeParse(readJson(r.stdout));
  return receipt.success
    ? { ok: true, terminalId: receipt.data.terminalId }
    : { ok: false, error: 'Paradev did not confirm this terminal was created. Refresh the session list.' };
}

export async function listSessions(deps: ListDeps, tools: Tools, hostId?: string, target?: string): Promise<RemoteResult> {
  if (hostId !== undefined) {
    const checked = await checkRemote(deps, tools, hostId);
    if (!checked.ok) return checked;
  }
  const [list, live] = await Promise.all([fromParadev(deps, tools, hostId), readSnapshot(deps, tools, hostId)]);
  if (!list.ok) return list;
  if (!live.ok) return live;
  const listed = new Set(list.projects.flatMap(p => p.workspaces.map(w => w.id)));
  // An incomplete snapshot must not remove saved canvas cards.
  if (hostId !== undefined || target) {
    const incomplete = target
      ? !live.complete.has(target)
      : [...listed].some(id => !live.complete.has(id)) ||
        live.terminals.some(t => !listed.has(t.workspaceId) && !list.archivedIds?.has(t.workspaceId));
    if (incomplete) return { ok: false, error: 'Paradev returned an incomplete terminal list. Refresh the device.' };
  }
  return { ok: true, projects: list.projects, terminals: live.terminals.filter(t => listed.has(t.workspaceId)) };
}

/** Both operations must target a current workspace on the named device and its exact live session. */
async function checkTerminal(deps: ListDeps, tools: Tools, ref: LocalTerminalRef, root: string) {
  const list = await listSessions(deps, tools, ref.hostId, ref.workspaceId);
  if (!list.ok) return list;
  const current = list.projects.some(p => p.workspaces.some(w =>
    w.id === ref.workspaceId && w.exists && (ref.hostId !== undefined || w.path === root)));
  if (!current || !tools.paradev) return { ok: false as const, error: 'This workspace has moved or is no longer available.' };
  if (!list.terminals.some((t) => t.workspaceId === ref.workspaceId && t.terminalId === ref.terminalId)) {
    return { ok: false as const, error: 'That terminal is no longer running in this workspace.' };
  }
  const target = ref.hostId === undefined ? ['--local'] : ['--host', ref.hostId];
  return {
    ok: true as const,
    file: tools.paradev,
    args: [...target, '--workspace', ref.workspaceId, '--terminal', ref.terminalId],
  };
}

export async function attachTerminal(deps: ListDeps, tools: Tools, ref: LocalTerminalRef, root: string) {
  const target = await checkTerminal(deps, tools, ref, root);
  if (!target.ok) return target;
  // Attach streams future output. An idle shell needs its current screen as well.
  const read = await runParadev(deps, tools, ['terminals', 'read', ...target.args, '--max-lines', '80', '--json']);
  const result = z.object({ terminalId: z.literal(ref.terminalId), text: z.string().max(65_536) })
    .safeParse(read.ok ? readJson(read.stdout) : null);
  const screen = result.success && stripVTControlCharacters(result.data.text)
    .replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, '').replace(/\n/g, '\r\n');
  const attach = { file: target.file, args: ['terminals', 'attach', ...target.args], ...(screen ? { screen } : {}) };
  return { ok: true as const, cwd: root, attach };
}

export async function closeTerminal(deps: ListDeps, tools: Tools, ref: LocalTerminalRef, root: string): Promise<ActionResult> {
  const target = await checkTerminal(deps, tools, ref, root);
  if (!target.ok) return target;
  const r = await runParadev(deps, tools, ['terminals', 'close', ...target.args, '--json']);
  if (!r.ok) return r;
  const receipt = z.object({ terminalId: z.literal(ref.terminalId), status: z.literal('disposed') });
  return receipt.safeParse(readJson(r.stdout)).success
    ? { ok: true }
    : { ok: false, error: 'Paradev did not confirm this terminal was closed. Refresh the session list.' };
}
