import type { Computers, HomePayload, HomeSections, NeedsYou, SpendPeriod } from './api';

/**
 * Home's pure helpers: money and rate wording, the header (the same rules as
 * Go's StatusLine, so a partial refresh rebuilds it the same way), the
 * screen context for the chat dock (§3.5) and the layout tiers (§3.1).
 */

/** "$41.20". */
export function dollars(cents: number): string {
  const neg = cents < 0;
  const v = Math.round(Math.abs(cents));
  const s = `$${Math.floor(v / 100).toLocaleString('en-US')}.${String(v % 100).padStart(2, '0')}`;
  return neg ? `-${s}` : s;
}

/** "$1.10 an hour", or "Rate not given" when the provider gives none. */
export function rate(cents: number | null): string {
  return cents === null ? 'Rate not given' : `${dollars(cents)} an hour`;
}

export function plural(n: number, one: string, many: string): string {
  return n === 1 ? `1 ${one}` : `${n} ${many}`;
}

type Ready<T> = { state: string; data?: T };

function readyData<T>(s: Ready<T> | undefined): T | undefined {
  return s && s.state === 'ready' ? s.data : undefined;
}

/** The header clauses from ready sections only (a clause is dropped when its section isn't ready). */
export function statusLine(secs: HomeSections): string[] {
  const out: string[] = [];
  const needs = readyData<NeedsYou>(secs.needs_you);
  if (needs && needs.total > 0) out.push(needs.total === 1 ? '1 needs you' : `${needs.total} need you`);
  const comps = readyData<Computers>(secs.computers);
  if (comps && comps.rows.length > 0) out.push(`${plural(comps.rows.length, 'computer', 'computers')} running`);
  const spend = readyData<SpendPeriod>(secs.spend);
  if (spend && spend.known_cents !== null) out.push(`${dollars(spend.known_cents)} this month`);
  return out;
}

/** "Good morning, Brody" (or "Good morning" with no name). */
export function greeting(p: Pick<HomePayload, 'greeting'>): string {
  const g = `Good ${p.greeting.part_of_day}`;
  return p.greeting.name ? `${g}, ${p.greeting.name}` : g;
}

const MACHINE_KIND: Record<string, string> = {
  miosa_computer: 'Cloud computer',
  miosa_sandbox: 'Sandbox',
  own_machine: 'Your Mac',
};
export const machineKind = (k: string) => MACHINE_KIND[k] ?? 'Computer';

/** "2 h" since an ISO time. */
export function runningFor(iso: string, now = Date.now()): string {
  const m = Math.max(0, Math.floor((now - Date.parse(iso)) / 60000));
  if (m < 1) return 'just started';
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h} h` : `${Math.floor(h / 24)} d`;
}

// ---- screen context (§3.5) ----

export const SCREEN_CAP = 4000;

/**
 * The dock's summary of Home, from the same payload: "Needs you: 3 (Approve
 * render v2, ...). Done today: 4. Spend this month: $41.20 of $200.
 * Computers running: 2 at $1.10 an hour." Sections that aren't ready are
 * left out; at most 4,000 characters.
 */
export function screenSummary(p: HomePayload): string {
  const s = p.sections;
  const parts: string[] = [];
  if (p.sample) parts.push('Sample data, not this workspace.');
  const needs = readyData(s.needs_you);
  if (needs) {
    const titles = needs.rows.map((r) => r.title).filter(Boolean);
    parts.push(`Needs you: ${needs.total}${titles.length ? ` (${titles.join(', ')}${needs.total > titles.length ? ', ...' : ''})` : ''}.`);
  }
  const done = readyData(s.done_today);
  if (done) parts.push(`Done today: ${done.count}${done.failed ? `, ${done.failed} failed` : ''}.`);
  const spend = readyData(s.spend);
  if (spend) {
    const known = spend.known_cents === null ? 'not reported' : dollars(spend.known_cents);
    const cap = spend.budget ? ` of ${dollars(spend.budget.cap_cents)}` : '';
    const unpriced = spend.unpriced_events ? ` (${plural(spend.unpriced_events, 'event has', 'events have')} no price yet)` : '';
    parts.push(`Spend this month: ${known}${cap}${unpriced}.`);
  }
  const comps = readyData(s.computers);
  if (comps) {
    const per = comps.per_hour_cents === null ? '' : ` at ${dollars(comps.per_hour_cents)} an hour`;
    parts.push(`Computers running: ${comps.rows.length}${per}${comps.without_rate ? `, ${comps.without_rate} without a rate` : ''}.`);
  }
  const team = readyData(s.team);
  if (team) parts.push(`Team: ${plural(team.departments, 'department', 'departments')}, ${plural(team.agents, 'agent', 'agents')}, ${team.running} running.`);
  const outputs = readyData(s.outputs);
  if (outputs) parts.push(`Latest outputs: ${outputs.rows.map((o) => o.title).join(', ')}.`);
  const check = readyData(s.checklist);
  if (check) parts.push(`Setup: ${check.verified + check.marked} of ${check.total} steps.`);
  // W04: the business, from ready sections only.
  const rev = readyData(s.revenue);
  if (rev && rev.ytd_cents !== null) {
    const split = rev.by_source.filter((x) => x.cents !== null).map((x) => `${x.label} ${dollars(x.cents!)}`);
    parts.push(`Revenue this year: ${dollars(rev.ytd_cents)}${split.length ? ` (${split.join(', ')})` : ''}.`);
  }
  const inbound = readyData(s.inbound);
  if (inbound && inbound.today !== null) parts.push(`Inbound today: ${inbound.today}.`);
  const kpis = readyData(s.kpis);
  if (kpis) {
    const k: string[] = [];
    if (kpis.connections_live !== null && kpis.connections_total !== null) k.push(`${kpis.connections_live} of ${kpis.connections_total} connections live`);
    if (kpis.runs_7d !== null) k.push(`${kpis.runs_7d} runs in 7 days`);
    if (kpis.brain_pages !== null) k.push(`${kpis.brain_pages} brain pages`);
    if (k.length) parts.push(`${k.join(', ')}.`);
  }
  const live = readyData(s.agents_live);
  if (live) parts.push(`Agents live: ${live.live} of ${live.total}${live.rows.length ? ` (${live.rows.map((r) => r.name).join(', ')}${live.more ? ', ...' : ''})` : ''}.`);
  const runs = readyData(s.agents);
  if (runs && runs.rows.length) parts.push(`Recent runs: ${runs.rows.map((r) => `${r.name}: ${r.summary}`).join('; ')}.`);
  const brain = readyData(s.brain);
  if (brain && brain.fresh_pct !== null) parts.push(`Brain: ${brain.fresh_pct}% fresh${brain.pages !== null ? ` of ${brain.pages} pages` : ''}.`);
  const aud = readyData(s.audience);
  if (aud && aud.rows.length) parts.push(`Audience: ${aud.rows.map((r) => `${r.handle} ${r.followers === null ? 'not read' : r.followers.toLocaleString('en-US')}`).join(', ')}.`);
  const usage = readyData(s.usage);
  if (usage && usage.year.stats.last_year_tokens !== null)
    parts.push(`Claude Code and Codex burn, last year: ${usage.year.stats.last_year_tokens.toLocaleString('en-US')} tokens over ${usage.year.stats.active_days} active days.`);
  const text = parts.join(' ');
  return text.length <= SCREEN_CAP ? text : `${text.slice(0, SCREEN_CAP - 3)}...`;
}

// ---- layout (W04 §3.5, GladOS's grid) ----

export type Tier = 'wide' | 'medium' | 'narrow';

/**
 * The grid tier for the Home container's width. GladOS's three columns fill
 * a 1144 px content box at 1440, so wide starts at 1080 (W04 §3.5 says 1184,
 * which a 1144 box never reaches; BUILD-LOG notes the choice).
 */
export const WIDE_MIN = 1080;
export function tierFor(width: number): Tier {
  if (width >= WIDE_MIN) return 'wide';
  if (width >= 640) return 'medium';
  return 'narrow';
}

/** The three columns and their regions, top to bottom (W04 §3.5). */
export const COLUMNS = {
  left: ['home.checklist', 'home.agents', 'home.brain', 'home.audience'],
  main: ['home.heroes', 'home.kpis', 'home.command', 'home.needs-done', 'home.inbound', 'home.by-category', 'home.usage', 'home.team', 'home.outputs'],
  right: ['home.agents-live', 'home.spend', 'home.computers', 'home.quick-actions'],
} as const;

/** Wide: left | main | right. Medium: main, then left and right side by side. Narrow: main, left, right. */
export const ORDER: Record<Tier, readonly (keyof typeof COLUMNS)[]> = {
  wide: ['left', 'main', 'right'],
  medium: ['main', 'left', 'right'],
  narrow: ['main', 'left', 'right'],
};
