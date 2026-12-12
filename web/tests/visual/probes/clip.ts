/** The clip census's node side (W03-16): findings and the scroll-step pass. */
import type { Page } from '@playwright/test';
import { atRest } from '../harness';
import type { Finding } from '../report';
import type { ClipFinding } from './agent';

export const clipKey = (c: ClipFinding) => `${c.kind}|${c.widget}|${c.ancestor}`;

export function clipFinding(route: string, mode: string, trigger: string, clips: ClipFinding[]): Finding {
  const byAncestor = new Map<string, number>();
  for (const c of clips) byAncestor.set(c.ancestor, (byAncestor.get(c.ancestor) ?? 0) + 1);
  return {
    probe: 'clip',
    route,
    mode,
    trigger,
    detail: `${clips.length} widget(s) cut (${clips.filter((c) => c.kind === 'shadow').length} shadow, ${clips.filter((c) => c.kind === 'border').length} border), by ${[...byAncestor].map(([a, n]) => `${a} x${n}`).slice(0, 3).join('; ')}`,
    data: { count: clips.length, collapse: clips.every((c) => c.collapse), clips: clips.slice(0, 20) },
  };
}

/** The census at each scroll step of the page's scroller; clips not seen at rest. */
export async function clipWhileScrolling(page: Page, atRestKeys: Set<string>): Promise<ClipFinding[]> {
  const seen = new Set(atRestKeys);
  const out: ClipFinding[] = [];
  const { steps } = await page.evaluate(() => {
    const d = document.scrollingElement ?? document.documentElement;
    return { steps: Math.ceil((d.scrollHeight - d.clientHeight) / innerHeight) };
  });
  for (let i = 1; i <= steps; i++) {
    await page.evaluate((n) => window.scrollTo(0, n * innerHeight), i);
    await atRest(page, 1000);
    for (const c of await page.evaluate(() => window.__vis.clip())) {
      if (seen.has(clipKey(c))) continue;
      seen.add(clipKey(c));
      out.push(c);
    }
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  return out;
}

