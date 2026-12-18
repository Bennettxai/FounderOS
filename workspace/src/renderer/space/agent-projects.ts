import type { BuildSession } from './sessions';

type Project = { name: string; sessions: BuildSession[]; running: number; needsInput: number };
type Source = { sessions: BuildSession[]; error: string | null };

export function projectTask(title: string) {
  const task = title.replace(/^\[\s*[!.]\s*\]\s*Action Required\s*\|\s*(?=\S)/i, '');
  return { task, attention: task !== title };
}

export function agentSources(local: Source, remote: Source | null) {
  const sources = remote ? [local, remote] : [local];
  const current = sources.filter(s => !s.error);
  const issue = local.error ? 'This Mac · ' + local.error : remote?.error ? 'Remote · ' + remote.error : null;
  return {
    sessions: (current.length ? current : sources).flatMap(s => s.sessions),
    error: current.length ? null : local.error,
    warning: current.length ? issue : null,
  };
}

function identified(session: BuildSession) {
  const id = session.agent?.trim().toLowerCase();
  return !!id && id !== 'shell' && id !== 'unknown';
}

// A local preset can return to a shell and still be marked live.
export function isRunningSession(session: BuildSession): boolean {
  const state = session.state.trim().toLowerCase();
  return identified(session) && (state === 'working' || state === 'running') && !projectTask(session.title).attention;
}

export function agentProjects(sessions: readonly BuildSession[]) {
  const projects = new Map<string, Project>();
  const live: BuildSession[] = [];
  let running = 0, idle = 0, needsInput = 0;
  const ordered = sessions.filter(identified).flatMap(s => {
    const state = s.state.trim().toLowerCase() || 'unknown';
    if (['exited', 'ended', 'stopped', 'disconnected', 'closed', 'terminated'].includes(state)) return [];
    const attention = projectTask(s.title).attention;
    const busy = isRunningSession(s);
    const rank = attention ? -1 : busy ? 0 : state === 'idle' ? 3 : state === 'live' || state === 'unknown' ? 2 : 1;
    return [{ session: { ...s, state: attention ? 'waiting' : state }, attention, busy, rank }];
  }).sort((a,b) => a.rank - b.rank);
  for (const { session: s, attention, busy } of ordered) {
    const name = s.project.trim() || s.workspace.trim() || 'Unassigned';
    const project: Project = projects.get(name) ?? { name, sessions: [], running: 0, needsInput: 0 };
    project.sessions.push(s);
    if (attention || busy) live.push(s);
    if (attention) { project.needsInput++; needsInput++; }
    if (busy) { project.running++; running++; }
    if (s.state === 'idle') idle++;
    projects.set(name, project);
  }
  const ranked = [...projects.values()].sort((a, b) => b.needsInput - a.needsInput || b.running - a.running);
  return { projects: ranked, running, idle, needsInput, live };
}
