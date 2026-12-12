/**
 * Studio's pure rules for the screens (spec/modules/M02-studio.md §3.3,
 * §3.10, §6.2, §6.3): wording, clocks, refs, cost lines and states. No React
 * here, so every rule is unit tested (model.test.ts).
 */
import type { Ref, Run, Worker } from './api';

export type Tone = 'neutral' | 'accent' | 'ok' | 'warn' | 'err';

/** "m:ss", hours only when needed (§3.11). Null or negative reads 0:00. */
export function clock(ms: number | null | undefined): string {
  const s = Math.max(0, Math.floor((ms ?? 0) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** A duration in seconds as "m:ss" (or null when unknown: never 0). */
export function duration(seconds: number | null | undefined): string | null {
  return seconds == null || !Number.isFinite(seconds) ? null : clock(seconds * 1000);
}

/** The five display stages in the chat spec's order (§6.2), keyed by the server's display_stage. */
export const STAGES = [
  { key: 'raw', label: 'Raw', tone: 'neutral' },
  { key: 'in_progress', label: 'In progress', tone: 'accent' },
  { key: 'review', label: 'Review', tone: 'warn' },
  { key: 'finished', label: 'Finished', tone: 'ok' },
  { key: 'posted', label: 'Posted', tone: 'ok' },
] as const satisfies readonly { key: string; label: string; tone: Tone }[];

const STORED_TO_DISPLAY: Record<string, string> = { in_edit: 'in_progress', review: 'review', approved: 'finished', posted: 'posted' };

/** The display stage for an edit: the server's display_stage, else derived from the stored stage. */
export function displayStage(e: { display_stage?: string | null; stage?: string | null; open_jobs?: number }): (typeof STAGES)[number] {
  const key = e.display_stage || (e.open_jobs && e.stage !== 'approved' && e.stage !== 'posted' ? 'in_progress' : STORED_TO_DISPLAY[e.stage ?? ''] ?? 'raw');
  return STAGES.find((s) => s.key === key) ?? STAGES.find((s) => s.key === STORED_TO_DISPLAY[key]) ?? STAGES[0];
}

export const NOTE_STATUS: Record<string, { label: string; tone: Tone }> = {
  open: { label: 'Open', tone: 'accent' },
  sent: { label: 'Sent', tone: 'neutral' },
  fixing: { label: 'Fixing', tone: 'warn' },
  fixed: { label: 'Fixed', tone: 'ok' },
  cant_do: { label: "Can't do", tone: 'err' },
  resolved: { label: 'Resolved', tone: 'ok' },
};

/** "Open" in the chat means open, sent, fixing or can't do (§6.3). */
export function isOpenNote(status: string): boolean {
  return status === 'open' || status === 'sent' || status === 'fixing' || status === 'cant_do';
}

/** Notes in time order, general (at_ms null) first, then open ones first within a time (§3.11). */
export function sortNotes<T extends { at_ms: number | null; status: string; created_at: string }>(notes: T[]): T[] {
  return [...notes].sort((a, b) => {
    if ((a.at_ms == null) !== (b.at_ms == null)) return a.at_ms == null ? -1 : 1;
    const t = (a.at_ms ?? 0) - (b.at_ms ?? 0);
    if (t) return t;
    return a.created_at.localeCompare(b.created_at);
  });
}

// ---- refs ----

export const REF_KINDS = ['shoot', 'clip', 'edit', 'note', 'request', 'run', 'rule', 'style', 'skill', 'asset', 'shot', 'photo', 'person'] as const;

/** `<kind>:<id>` as screen context and ?about= carry it. */
export function refKey(r: Pick<Ref, 'kind' | 'id'>): string {
  return `${r.kind}:${r.id}`;
}

/** Parse `<kind>:<id>`; null when malformed or of an unknown kind. */
export function parseRef(s: string | null | undefined): Ref | null {
  if (!s) return null;
  const i = s.indexOf(':');
  if (i <= 0) return null;
  const kind = s.slice(0, i);
  const id = s.slice(i + 1);
  if (!(REF_KINDS as readonly string[]).includes(kind) || !/^[\w.-]{1,80}$/.test(id)) return null;
  return { kind, id };
}

export type RefSegment = { kind: 'text'; text: string } | { kind: 'ref'; label: string; ref: Ref };

/**
 * Inline refs are markdown links with the fos-ref: scheme (§3.10):
 * `[Austin reel v3 · 0:14](fos-ref:edit/<id>?v=3&t=14000)`. Malformed ones stay
 * plain text.
 */
export function splitRefs(text: string): RefSegment[] {
  const out: RefSegment[] = [];
  const re = /\[([^\]\n]{1,160})\]\(fos-ref:([a-z]+)\/([\w.-]{1,80})(?:\?([^)\s]*))?\)/g;
  let at = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const kind = m[2]!;
    if (!(REF_KINDS as readonly string[]).includes(kind)) continue;
    if (m.index > at) out.push({ kind: 'text', text: text.slice(at, m.index) });
    const q = new URLSearchParams(m[4] ?? '');
    const v = q.get('v');
    const t = q.get('t');
    const ref: Ref = { kind, id: m[3]! };
    if (v && /^\d+$/.test(v)) ref.version = Number(v);
    if (t && /^\d+$/.test(t)) ref.at_ms = Number(t);
    out.push({ kind: 'ref', label: m[1]!, ref });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ kind: 'text', text: text.slice(at) });
  return out;
}

/** The markdown a mention chip inserts into a message. */
export function refLink(label: string, ref: Ref): string {
  const q = [ref.version != null ? `v=${ref.version}` : '', ref.at_ms != null ? `t=${ref.at_ms}` : ''].filter(Boolean).join('&');
  return `[${label.replace(/[[\]]/g, '')}](fos-ref:${ref.kind}/${ref.id}${q ? `?${q}` : ''})`;
}

// ---- money and machines ----

/** "$1.20/h"; null when the rate is unknown (never $0). */
export function perHour(cents: number | null | undefined): string | null {
  if (cents == null || !Number.isFinite(cents)) return null;
  return `$${(cents / 100).toFixed(2)}/h`;
}

/** The Begin edit and request bar cost line (§3.9). */
export function costLine(w: Pick<Worker, 'name' | 'kind' | 'cents_per_hour' | 'state'> | null | undefined, estimateCents?: number | null): string {
  if (!w) return 'Runs on the first free machine that can take it.';
  if (w.kind === 'mac') return `Runs on ${w.name}. No compute cost.`;
  const rate = perHour(w.cents_per_hour);
  if (!rate) return `${w.name} hasn't reported its rate. It bills by the hour while it runs.`;
  const est = estimateCents != null ? ` (est. $${(estimateCents / 100).toFixed(2)})` : '';
  return w.state === 'asleep' || w.state === 'stopped' ? `Wakes ${w.name}: about ${rate} while it runs${est}` : `Runs on ${w.name}: about ${rate} while it runs${est}`;
}

/** A relative age: "just now", "4 min", "2 h", "3 days". */
export function age(iso: string | null | undefined, now = Date.now()): string | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)} h`;
  const d = Math.floor(s / 86400);
  return `${d} ${d === 1 ? 'day' : 'days'}`;
}

/** The worker state pill (§6.5), with its age when offline. */
export function workerState(w: Pick<Worker, 'state' | 'last_seen_at' | 'fake' | 'behind'>, now = Date.now()): { label: string; tone: Tone; live?: boolean } {
  switch (w.state) {
    case 'offline': {
      const a = age(w.last_seen_at, now);
      return { label: a && a !== 'just now' ? `Offline ${a}` : 'Offline', tone: 'warn' };
    }
    case 'starting':
      return { label: 'Starting', tone: 'accent', live: true };
    case 'idle':
      return { label: 'Idle', tone: 'ok' };
    case 'busy':
      return { label: 'Busy', tone: 'accent', live: true };
    case 'stopping':
      return { label: 'Stopping', tone: 'neutral' };
    case 'asleep':
      return { label: 'Asleep', tone: 'neutral' };
    case 'stopped':
      return { label: 'Stopped', tone: 'neutral' };
    case 'failed':
      return { label: 'Failed', tone: 'err' };
    default:
      return { label: w.state, tone: 'neutral' };
  }
}

/** "Fake worker" when the bundle version starts fake- (§3.3 fakes). */
export function isFakeWorker(w: Pick<Worker, 'fake' | 'bundle_version'>): boolean {
  return w.fake || (w.bundle_version ?? '').startsWith('fake-');
}

/**
 * The running line (§3.3): phase name, `done / total unit · pct · ~eta`; the
 * eta only once the server sends it (after 10 s of samples); with no unit,
 * the step only.
 */
export function runLine(r: Pick<Run, 'phase' | 'phase_index' | 'phase_count' | 'unit' | 'done' | 'total' | 'pct' | 'eta_s'>): string {
  const step = `${r.phase} · step ${r.phase_index} of ${r.phase_count}`;
  if (!r.unit || r.done == null) return step;
  const unit = r.unit === 'percent' ? '%' : ` ${r.unit}`;
  const numbers = r.total != null ? `${fmtNum(r.done)} / ${fmtNum(r.total)}${unit}` : `${fmtNum(r.done)}${unit}`;
  const pct = r.pct != null ? ` · ${Math.round(r.pct * 100)}%` : '';
  const eta = r.eta_s != null ? ` · ~${eta_(r.eta_s)}` : '';
  return `${r.phase} · ${numbers}${pct}${eta}`;
}

function fmtNum(n: number): string {
  return Number.isInteger(n) ? n.toLocaleString('en-US') : n.toFixed(1);
}

function eta_(s: number): string {
  if (s < 60) return `${Math.max(1, Math.round(s))} s`;
  if (s < 3600) return `${Math.round(s / 60)} min`;
  return `${(s / 3600).toFixed(1)} h`;
}

/** "Undo · m:ss left" while undo_until is in the future, else null. */
export function undoLeft(until: string | null | undefined, now = Date.now()): string | null {
  if (!until) return null;
  const left = Date.parse(until) - now;
  if (!Number.isFinite(left) || left <= 0) return null;
  return `Undo · ${clock(left)} left`;
}

// ---- the brief ----

export const BRIEF_LINES: Record<string, string> = {
  questions: 'Questions',
  review: 'Review',
  failed: 'Failed',
  rendering: 'Rendering',
  due: 'Due',
  empty_slots: 'Empty slots',
  unassigned: 'Unassigned footage',
};
export const BRIEF_ORDER = ['questions', 'review', 'failed', 'rendering', 'due', 'empty_slots', 'unassigned'];

/** The brief's lines in §3.7 order, zero lines dropped. */
export function briefLines<T extends { key: string; count: number }>(lines: T[]): T[] {
  return lines.filter((l) => l.count > 0).sort((a, b) => BRIEF_ORDER.indexOf(a.key) - BRIEF_ORDER.indexOf(b.key));
}

// ---- calendar and posting ----

export const PLATFORMS = ['instagram', 'facebook', 'tiktok', 'youtube', 'linkedin', 'x'] as const;
export const PLATFORM_LABEL: Record<string, string> = { instagram: 'Instagram', facebook: 'Facebook', tiktok: 'TikTok', youtube: 'YouTube', linkedin: 'LinkedIn', x: 'X' };
/** Platform dots and pillar colours are chart tokens, never raw colours (§9 lint). */
export const PLATFORM_COLOR: Record<string, string> = {
  instagram: 'var(--chart-1)',
  facebook: 'var(--chart-2)',
  tiktok: 'var(--chart-3)',
  youtube: 'var(--chart-4)',
  linkedin: 'var(--chart-5)',
  x: 'var(--g-muted)',
};
export function tokenColor(token: string | null | undefined): string {
  return token && /^chart-[1-5]$/.test(token) ? `var(--${token})` : 'var(--g-dim)';
}

/** YYYY-MM for a date. */
export function monthKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
export function monthDate(key: string | undefined, fallback = new Date()): Date {
  const m = key && /^(\d{4})-(\d{2})$/.exec(key);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, 1) : new Date(fallback.getFullYear(), fallback.getMonth(), 1);
}

/** The 409s a calendar drop can answer, as the toast says them (§3.14). */
export function entryRefusal(code: string | undefined, message: string): string {
  if (code === 'slot_full') return 'That day already has 2 posts';
  if (code === 'already_placed') return 'Already on the calendar';
  if (code?.startsWith('platform_not_connected')) {
    const p = code.split(':')[1]?.trim();
    return `${PLATFORM_LABEL[p ?? ''] ?? 'That platform'} has no Zernio account`;
  }
  return message;
}

/** The post-run steps in order with their wording (§3.15). */
export const POST_STEPS: Record<string, string> = { review: 'Your review', upload: 'Uploading', post: 'Posting', verify: 'Verifying' };

/** Caption limits (§3.15): length and link hosts for member publish. */
export function captionProblems(caption: string, hosts: string[] | null): string[] {
  const out: string[] = [];
  if (caption.length > 2200) out.push(`The caption is ${caption.length - 2200} characters over 2,200.`);
  if (hosts) {
    for (const m of caption.matchAll(/https?:\/\/([^/\s]+)/gi)) {
      const host = m[1]!.toLowerCase().replace(/^www\./, '');
      if (!hosts.some((h) => host === h || host.endsWith(`.${h}`))) out.push(`Links to ${host} aren't allowed.`);
    }
  }
  return out;
}

// ---- dependencies (§3.3 not configured map) ----

export type Dependency = 'llm' | 'google_drive' | 'miosa' | 'glassjaw' | 'zernio' | 'apify' | 'optimal_engine';
/** The connection slug behind each dependency; glassjaw has none (it is install config, see SETUP). */
export const DEPENDENCY_SLUG: Record<Dependency, string | null> = {
  llm: 'llm',
  google_drive: 'googledrive',
  miosa: 'miosa',
  glassjaw: null,
  zernio: 'zernio',
  apify: 'apify',
  optimal_engine: 'optimalengine',
};
export const DEPENDENCY_NAME: Record<Dependency, string> = {
  llm: 'The model',
  google_drive: 'Google Drive',
  miosa: 'Cloud workers (MIOSA)',
  glassjaw: 'The render pipeline',
  zernio: 'Zernio',
  apify: 'Apify',
  optimal_engine: 'OptimalEngine',
};

/** A dependency is usable when it is live or has a key saved (fakes report key_saved). */
export function usable(state: string | undefined): boolean {
  return state === 'live' || state === 'key_saved';
}

/** Short ids for tests and labels. */
export function shortSha(v: string | null | undefined): string | null {
  return v ? v.slice(0, 7) : null;
}
