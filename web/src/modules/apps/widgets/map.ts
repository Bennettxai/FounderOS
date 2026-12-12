import type { HomeSections, Prefs, SectionName } from '@/modules/home/api';

/**
 * Home's sections on Work (P-apps.md §8, D49). Every SectionName maps to
 * exactly one place, so a section added to Home later can't vanish silently
 * (P-21): a canvas widget, C's Needs you tray, the agents window, the
 * conductor and drawer, or dropped with its reason.
 */
export type Disposition =
  | { to: 'widget'; key: `home.${string}`; title: string; default: { w: number; h: number } }
  | { to: 'tray'; reason: string }
  | { to: 'agents_window'; reason: string }
  | { to: 'conductor'; reason: string }
  | { to: 'dropped'; reason: string };

export const HOME_SECTION_MAP: Record<SectionName, Disposition> = {
  done_today: { to: 'widget', key: 'home.done_today', title: 'Done today', default: { w: 360, h: 320 } },
  spend: { to: 'widget', key: 'home.spend', title: 'Spend', default: { w: 360, h: 240 } },
  computers: { to: 'widget', key: 'home.computers', title: 'Computers running', default: { w: 360, h: 280 } },
  outputs: { to: 'widget', key: 'home.outputs', title: 'Latest outputs', default: { w: 480, h: 320 } },
  checklist: { to: 'widget', key: 'home.checklist', title: 'Set up your workspace', default: { w: 420, h: 360 } },
  revenue: { to: 'widget', key: 'home.revenue', title: 'Revenue', default: { w: 480, h: 200 } },
  kpis: { to: 'widget', key: 'home.kpis', title: 'KPIs', default: { w: 480, h: 160 } },
  inbound: { to: 'widget', key: 'home.inbound', title: 'Inbound', default: { w: 420, h: 280 } },
  by_category: { to: 'widget', key: 'home.by_category', title: 'Revenue by source', default: { w: 420, h: 300 } },
  brain: { to: 'widget', key: 'home.brain', title: 'Brain freshness', default: { w: 360, h: 220 } },
  audience: { to: 'widget', key: 'home.audience', title: 'Audience', default: { w: 360, h: 240 } },
  usage: { to: 'widget', key: 'home.usage', title: 'Claude Code and Codex usage', default: { w: 420, h: 160 } },
  needs_you: { to: 'tray', reason: "C's Needs you tray shows it on every view" },
  team: { to: 'agents_window', reason: 'The agents window (A, B) is the one agent map; two would disagree' },
  agents: { to: 'agents_window', reason: 'The agents window (A, B) is the one agent map; two would disagree' },
  agents_live: { to: 'agents_window', reason: 'The agents window (A, B) shows which agents are live' },
  quick_actions: { to: 'conductor', reason: 'The conductor bar and the Apps drawer do both jobs (Q-P-10)' },
};

/** Things on 2.1's Home that aren't sections, and where they went. */
export const HOME_NON_SECTIONS = {
  command_input: { to: 'conductor', reason: 'The conductor bar replaces the command input (Q-P-10)' },
  status_pills: { to: 'dropped', reason: "C's top bar and Work have no place for them in 2.2" },
  tour: { to: 'dropped', reason: "C's top bar and Work have no place for it in 2.2" },
} as const;

export type HomeWidget = Extract<Disposition, { to: 'widget' }> & { section: SectionName };

/**
 * The 12 widgets in Home's reading order: the main column (revenue, KPIs,
 * done today, inbound, revenue by source, usage, outputs), then the left
 * (checklist, brain, audience), then the right (spend, computers).
 */
export const HOME_ORDER: readonly SectionName[] = [
  'revenue',
  'kpis',
  'done_today',
  'inbound',
  'by_category',
  'usage',
  'outputs',
  'checklist',
  'brain',
  'audience',
  'spend',
  'computers',
];

export const HOME_WIDGETS: readonly HomeWidget[] = HOME_ORDER.map((section) => {
  const d = HOME_SECTION_MAP[section];
  if (d.to !== 'widget') throw new Error(`${section} is not a widget`);
  return { ...d, section };
});

/** The section a widget key reads: its id's suffix (`home.spend` reads `spend`). */
export function sectionOf(key: string): SectionName | null {
  const [mod, section] = key.split('.');
  if (mod !== 'home' || !section) return null;
  const d = HOME_SECTION_MAP[section as SectionName];
  return d && d.to === 'widget' ? (section as SectionName) : null;
}

/**
 * The first Work seed (P-20): the widgets for the sections this member saw
 * on Home (the server already leaves out what their role can't see), minus
 * the cards they hid (HomePrefs), in Home's order. `seen` is the sections
 * of the member's Home payload; null when unknown, which offers all 12.
 */
export function defaultHomeWidgets(prefs: Pick<Prefs, 'hidden_cards'> | null | undefined, seen: Partial<HomeSections> | readonly SectionName[] | null): HomeWidget[] {
  const hidden = new Set<string>(prefs?.hidden_cards ?? []);
  const has = (s: SectionName) => (seen === null ? true : Array.isArray(seen) ? seen.includes(s) : (seen as Partial<HomeSections>)[s] !== undefined);
  return HOME_WIDGETS.filter((w) => !hidden.has(w.section) && has(w.section));
}

/** The widgets C's Add menu offers a member: those whose section their Home payload carries. */
export function offeredWidgets(sections: Partial<HomeSections> | null): HomeWidget[] {
  return defaultHomeWidgets(null, sections);
}
