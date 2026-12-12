/**
 * The failure report (W16 §3.2): the page's screenshot with the expected boxes
 * (dashed) and the actual boxes (solid) drawn over it, and a table of every
 * check. One self-contained HTML file per screen and state.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { LayoutReport } from './checks.ts';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function reportFileName(report: Pick<LayoutReport, 'screen' | 'state' | 'at'>): string {
  return `${report.screen}${report.at === 390 ? '@390' : ''}--${report.state}.html`;
}

export function renderReport(report: LayoutReport, screenshot: { png: Buffer; w: number; h: number } | null): string {
  const m = report.measurement;
  const w = screenshot?.w ?? Math.max(m.doc.scrollW, m.viewport.w);
  const h = screenshot?.h ?? Math.max(m.doc.scrollH, m.viewport.h);
  const failing = new Set(report.failures.map((f) => f.region).filter(Boolean));
  const rect = (id: string, b: { x: number; y: number; w: number; h: number }, kind: 'expected' | 'actual') => {
    const bad = failing.has(id);
    const cls = `${kind}${bad ? ' bad' : ''}`;
    const label = kind === 'actual' ? `<text x="${b.x + 4}" y="${b.y + 14}" class="label${bad ? ' bad' : ''}">${esc(id)}</text>` : '';
    return `<rect data-box="${kind}" data-region="${esc(id)}" class="${cls}" x="${b.x}" y="${b.y}" width="${Math.max(1, b.w)}" height="${Math.max(1, b.h)}"/>${label}`;
  };
  const expected = Object.entries(report.expected).map(([id, b]) => rect(id, b, 'expected'));
  const actual = Object.entries(m.regions)
    .filter(([, r]) => r.box && r.count >= 1)
    .map(([id, r]) => rect(id, r.box!, 'actual'));
  const content = `<rect data-box="content" class="content" x="${m.content.x}" y="${m.content.y}" width="${m.content.w}" height="${m.content.h}"/>`;
  const rows = report.results
    .map(
      (r) =>
        `<tr class="${r.ok ? (r.skipped ? 'skip' : 'pass') : 'fail'}"><td>${r.n}</td><td>${esc(r.check)}</td><td>${esc(r.region ?? '')}</td><td>${r.ok ? (r.skipped ? 'skipped' : 'pass') : 'FAIL'}</td><td>${esc(r.expected)}</td><td>${esc(r.actual)}</td><td>${esc(r.message)}</td></tr>`,
    )
    .join('\n');
  const img = screenshot ? `<img src="data:image/png;base64,${screenshot.png.toString('base64')}" width="${w}" height="${h}" alt="">` : '<div class="noshot">No screenshot</div>';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Layout: ${esc(report.screen)} ${esc(report.state)}${report.at === 390 ? ' @390' : ''}</title>
<style>
  :root { color-scheme: dark; --bg: #101114; --fg: #e8e8ea; --muted: #9a9ca3; --exp: #6fb6ff; --act: #7ee2a8; --bad: #ff6b6b; --content: #c9a227; }
  body { margin: 0; background: var(--bg); color: var(--fg); font: 13px/1.45 ui-sans-serif, system-ui, sans-serif; }
  header { padding: 16px 20px; }
  h1 { font-size: 18px; margin: 0 0 4px; }
  .muted { color: var(--muted); }
  .legend span { margin-right: 16px; }
  .shot { position: relative; width: ${w}px; height: ${h}px; margin: 0 20px 20px; outline: 1px solid #333; }
  .shot img, .shot svg { position: absolute; inset: 0; }
  svg rect { fill: none; stroke-width: 2; }
  rect.expected { stroke: var(--exp); stroke-dasharray: 6 4; }
  rect.actual { stroke: var(--act); }
  rect.bad { stroke: var(--bad); }
  rect.content { stroke: var(--content); stroke-width: 1; stroke-dasharray: 2 3; }
  text.label { fill: var(--act); font: 12px ui-monospace, monospace; paint-order: stroke; stroke: var(--bg); stroke-width: 3px; }
  text.label.bad { fill: var(--bad); }
  table { border-collapse: collapse; margin: 0 20px 40px; }
  td, th { border-bottom: 1px solid #2a2b30; padding: 4px 8px; text-align: left; vertical-align: top; }
  tr.fail td { color: var(--bad); }
  tr.skip td { color: var(--muted); }
  .noshot { padding: 40px; color: var(--muted); }
</style></head>
<body>
<header>
  <h1>${esc(report.screen)} &rsaquo; ${esc(report.state)}${report.at === 390 ? ' @390' : ''} &middot; ${report.ok ? 'all checks pass' : `${report.failures.length} of ${report.results.length} checks fail`} &middot; ${esc(report.status)}</h1>
  <div class="muted">${esc(m.url)} &middot; window ${m.viewport.w} &times; ${m.viewport.h} &middot; content box ${m.content.w} px from ${esc(m.contentFrom)} at x ${m.content.x}</div>
  <div class="legend"><span style="color:var(--exp)">- - - expected</span><span style="color:var(--act)">&mdash; actual</span><span style="color:var(--bad)">&mdash; failing</span><span style="color:var(--content)">&middot;&middot;&middot; content box</span></div>
</header>
<div class="shot">${img}<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg">${content}${expected.join('')}${actual.join('')}</svg></div>
<table data-checks><thead><tr><th>#</th><th>Check</th><th>Region</th><th>Result</th><th>Expected</th><th>Actual</th><th>Message</th></tr></thead><tbody>
${rows}
</tbody></table>
</body></html>
`;
}

export function writeReport(file: string, report: LayoutReport, screenshot: { png: Buffer; w: number; h: number } | null): string {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, renderReport(report, screenshot));
  return file;
}
