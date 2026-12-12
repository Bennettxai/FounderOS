import { domainOf, domainTabs, groupNameOf, uniqueSkills } from '@/graph/layout/skills-group';
import type { GraphNode, GraphPayload } from '@/graph/types';

/**
 * The Skills page's model of one `view=skills` payload (W07 §4, §6): the
 * subline's counts, the grid's groups, the hover chip's words and the screen
 * context the chat dock sends (SPEC §7.5).
 */
export const str = (v: unknown): string => (typeof v === 'string' ? v : '');
export const arr = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

export const STATUS_LABEL: Record<string, string> = { live: 'Live', draft: 'Draft', archived: 'Archived', idle: 'Idle', running: 'Running', paused: 'Paused', error: 'Error' };

export type StatusFilter = 'all' | 'live' | 'draft';
export type GridFilter = { query: string; domain: string | null; status: StatusFilter; unused: boolean };

export type TreeStats = { skills: number; domains: number; unused: number; drafts: number; indexed: number; oeNone: boolean };

/** The subline's numbers: each skill once. Indexed counts skills the brain has indexed. */
export function treeStats(p: Pick<GraphPayload, 'nodes' | 'meta'>): TreeStats {
  const skills = uniqueSkills(p);
  const domains = new Set(skills.map(domainOf)).size;
  const unused = skills.filter((n) => Number(n.data.agents_count ?? 0) === 0).length;
  const drafts = skills.filter((n) => n.status === 'draft').length;
  const indexed = skills.filter((n) => n.data.oe_state === 'indexed').length;
  const oeNone = p.meta?.oe?.state === 'none' || (skills.length > 0 && skills.every((n) => n.data.oe_state === 'not_configured'));
  return { skills: skills.length, domains, unused, drafts, indexed, oeNone };
}

export function matches(n: GraphNode, f: GridFilter): boolean {
  if (f.domain && domainOf(n) !== f.domain) return false;
  if (f.status !== 'all' && n.status !== f.status) return false;
  if (f.unused && Number(n.data.agents_count ?? 0) !== 0) return false;
  const q = f.query.trim().toLowerCase();
  if (!q) return true;
  return `${n.label} ${str(n.data.slug)} ${str(n.data.description)} ${domainOf(n)} ${groupNameOf(n)}`.toLowerCase().includes(q);
}

/** The grid (§6): one group per domain in the tabs' order ("Domain · N"), skills by name. */
export function gridGroups(p: Pick<GraphPayload, 'nodes'>, f: GridFilter): { domain: string; count: number; skills: GraphNode[] }[] {
  const by = new Map<string, GraphNode[]>();
  for (const n of uniqueSkills(p)) {
    if (!matches(n, f)) continue;
    const d = domainOf(n);
    by.set(d, [...(by.get(d) ?? []), n]);
  }
  return domainTabs(p)
    .filter((t) => by.has(t.name))
    .map((t) => ({ domain: t.name, count: by.get(t.name)!.length, skills: by.get(t.name)!.sort((a, b) => a.label.localeCompare(b.label, 'en')) }));
}

/** Tab counts under the search and filters (the tabs filter live with the grid). */
export function tabCounts(p: Pick<GraphPayload, 'nodes'>, f: GridFilter): { all: number; by: Map<string, number> } {
  const by = new Map<string, number>();
  let all = 0;
  for (const n of uniqueSkills(p)) {
    if (!matches(n, { ...f, domain: null })) continue;
    all++;
    by.set(domainOf(n), (by.get(domainOf(n)) ?? 0) + 1);
  }
  return { all, by };
}

/** "3 Mar 2026", or "about 3 Mar 2026" when the date came from an import's file times. */
export function firstSeen(n: GraphNode | undefined): string {
  const at = str(n?.data.appeared_at);
  if (!at) return '';
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return '';
  const s = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  return n?.data.approx === true ? `about ${s}` : s;
}

/** The newest skill (by when it appeared), for the orb's caption. */
export function newestSkill(p: Pick<GraphPayload, 'nodes'>): GraphNode | null {
  let best: GraphNode | null = null;
  for (const n of uniqueSkills(p)) {
    const t = str(n.data.appeared_at);
    if (t && (!best || t > str(best.data.appeared_at))) best = n;
  }
  return best;
}

/** Owners of a skill: the agents that use it, by name. */
export function ownerNames(p: Pick<GraphPayload, 'nodes'>, n: GraphNode | undefined): string[] {
  if (!n) return [];
  const slug = str(n.data.slug);
  const byId = new Map(p.nodes.filter((x) => x.kind === 'agent').map((x) => [x.id, x.label]));
  const out = new Set<string>();
  for (const x of p.nodes) if (x.kind === 'skill' && str(x.data.slug) === slug) for (const a of arr(x.data.used_by)) if (byId.has(a)) out.add(byId.get(a)!);
  return [...out].sort((a, b) => a.localeCompare(b, 'en'));
}

export type ContextInput = {
  payload: Pick<GraphPayload, 'nodes' | 'meta'>;
  focusedDomain: string | null;
  focusedGroups: string[];
  replay: { playing: boolean; date: string } | null;
  reader: GraphNode | null;
};

/** The screen context (W07-20): selected_ids is the open skill, else the focused domain. */
export function treeContext(c: ContextInput): { summary: string; selectedIds: string[] } {
  const s = treeStats(c.payload);
  const lines = [`Skills tree: ${s.skills} skills in ${s.domains} domains, ${s.unused} unused, ${s.drafts} drafts.`];
  if (c.focusedDomain) lines.push(`Focused domain ${c.focusedDomain}; its groups: ${c.focusedGroups.join(', ') || 'none'}.`);
  if (c.replay) lines.push(c.replay.playing ? `The "Watch it grow" replay is playing, at ${c.replay.date}.` : `The "Watch it grow" replay is paused at ${c.replay.date}.`);
  const r = c.reader;
  if (r) {
    lines.push(
      `Open skill ${str(r.data.slug)} (${domainOf(r)} / ${groupNameOf(r)}): ${str(r.data.description)} Status ${STATUS_LABEL[r.status] ?? r.status}, version ${str(r.data.version) || 'not reported'}, runs in 30 days ${typeof r.data.runs_30d === 'number' ? r.data.runs_30d : 'not reported'}, builds on ${arr(r.data.builds_on).join(', ') || 'nothing'}.`,
    );
  }
  const selectedIds = r ? [str(r.data.skill_id) || str(r.data.slug)] : c.focusedDomain ? [c.focusedDomain] : [];
  return { summary: lines.join('\n'), selectedIds };
}
