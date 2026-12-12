// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * P-27 and P-28 (spec/v3/workstreams/P-apps.md §10): the two research
 * write-ups have the sections §10 names, the R-P1 tables source every row,
 * and every terms-of-service claim in R-C3 links its source.
 */
const DIR = join(__dirname, '../../../research/v3-canvas');
const read = (f: string) => readFileSync(join(DIR, f), 'utf8');
const h2 = (md: string) => [...md.matchAll(/^## (.+)$/gm)].map((m) => m[1].trim());

/** The body under one heading, up to the next heading of the same or a higher level. */
function section(md: string, heading: string, level: number): string {
  const lines = md.split('\n');
  const start = lines.findIndex((l) => l.trim() === `${'#'.repeat(level)} ${heading}`);
  if (start < 0) return '';
  const end = lines.findIndex((l, i) => i > start && new RegExp(`^#{1,${level}} `).test(l));
  return lines.slice(start + 1, end < 0 ? undefined : end).join('\n');
}

/** Table body rows (not the header or the separator). */
function tableRows(md: string): string[] {
  const out: string[] = [];
  const lines = md.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*\|/.test(lines[i])) continue;
    const isSep = /^\s*\|?\s*:?-{3,}/.test(lines[i].replace(/\|/g, ' ').trim()) || /^\s*\|[\s:|-]+\|\s*$/.test(lines[i]);
    const isHeader = i + 1 < lines.length && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1]);
    if (!isSep && !isHeader) out.push(lines[i]);
  }
  return out;
}

describe('P-27: research/v3-canvas/07-user-modules.md (R-P1)', () => {
  const md = read('07-user-modules.md');
  const want = ['1. The sandbox', '2. The capability bridge', '3. The install-time permission prompt', '4. Review and signing', '5. What can never be granted', '6. How other platforms do it', '7. Recommendation'];

  it('has the 7 sections of §10, in order, and ends with the Recommendation', () => {
    expect(h2(md).filter((h) => want.includes(h))).toEqual(want);
    expect(h2(md).at(-1)).toBe('7. Recommendation');
  });

  it('every table row has a source or says unverified', () => {
    const rows = tableRows(md);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.filter((r) => !/https?:\/\//.test(r) && !/unverified/i.test(r))).toEqual([]);
  });

  it('the bridge section reports a measured round trip', () => {
    expect(section(md, '2. The capability bridge', 2)).toMatch(/\d+(\.\d+)?\s*ms/);
  });
});

describe('P-28: research/v3-canvas/08-whatsapp.md (R-C3)', () => {
  const md = read('08-whatsapp.md');
  const routes = ['Route A: Unofficial bridge (whatsmeow)', "Route B: Composio's WhatsApp toolkit", 'Route C: WhatsApp Business Cloud API'];
  const sub = ['1. Terms of service', '2. Ban risk for a personal number', '3. What is stored and where', '4. Can personal chats be read', '5. The 24-hour window and templates', '6. Reliability', '7. Cost'];

  it('compares the three routes, each under the 7 headings, and ends with the recommendation (the 8th)', () => {
    for (const r of routes) {
      const body = section(md, r, 2);
      expect(body, r).not.toBe('');
      expect([...body.matchAll(/^### (.+)$/gm)].map((m) => m[1].trim()), r).toEqual(sub);
    }
    expect(h2(md).at(-1)).toBe('8. Recommendation for 2.3');
  });

  it('each terms-of-service section links its source', () => {
    for (const r of routes) {
      const tos = section(section(md, r, 2), '1. Terms of service', 3);
      expect(tos, r).toMatch(/https:\/\/\S+/);
    }
  });
});
