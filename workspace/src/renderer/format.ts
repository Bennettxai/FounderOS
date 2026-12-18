/** Display helpers for paths, hosts and times. */

/** Paradev prefixes names with a laptop. Sidebar rows already have their own icon. */
export function workspaceLabel(name: string): string {
  return name.replace(/^💻\uFE0F?\s+(?=\S)/u, '');
}

/** "/Users/b/x" -> "~/x". */
export function tildify(p: string, home: string): string {
  if (p === home) return '~';
  return p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p;
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

const two = (n: number) => String(n).padStart(2, '0');

/** An ISO timestamp as local HH:MM:SS. */
export function timeOfDay(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}

/** How long ago an ISO timestamp was, as one short unit: "now", "59s", "4m", "3h", "2d". */
export function ago(iso: string, nowMs: number): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '—';
  const s = Math.floor((nowMs - t) / 1000);
  if (s < 10) return 'now'; // also a time slightly ahead of this clock
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86_400)}d`;
}
