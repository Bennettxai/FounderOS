import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { requireChrome } from './gl-helpers';
import { appearance } from './brain-page-gl';
import { liveFor, openSkillsGl, treeApi } from './skills-page-gl';
import { withExtraSkill } from '../mocks/skills';
import type { GraphPayload } from '../../../src/graph/types';

/**
 * W07-22: the visual review set for Brody, on skills-tree-79 and the
 * default dark ground: 10 frames over 5 s of a live growth, and 10 frames of
 * a full replay at 2x, each with a contact sheet. Written to
 * research/v2/parity/skills/ only with FOS_SKILLS_FRAMES=1.
 */
test.beforeAll(() => requireChrome());
test.use({ trace: 'off', viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../research/v2/parity/skills');

async function shot(page: Page): Promise<Buffer> {
  return page.getByTestId('skills-tree-card').screenshot({ type: 'jpeg', quality: 88 });
}

async function sheet(page: Page, name: string, shots: Buffer[], marks: string[], note: string): Promise<Buffer> {
  const p = await page.context().newPage();
  const cells = shots.map((b, i) => `<figure><img src="data:image/jpeg;base64,${b.toString('base64')}"><figcaption>${marks[i]}</figcaption></figure>`).join('');
  await p.setViewportSize({ width: 2400, height: 1000 });
  await p.setContent(
    `<html><body style="margin:0;background:#0b0d12;color:#c9ced8;font:14px system-ui"><h1 style="font:500 18px system-ui;margin:16px 20px">Skills: ${name}, ${note}</h1><main style="display:grid;grid-template-columns:repeat(5,1fr);gap:12px;padding:0 20px 20px">${cells}</main><style>figure{margin:0}img{width:100%;display:block;border-radius:6px}figcaption{padding:4px 0}</style></body></html>`,
  );
  const out = await p.screenshot({ type: 'jpeg', quality: 85, fullPage: true });
  await p.close();
  return out;
}

test.describe('the review set', () => {
  const live = liveFor(79);
  test.use({ apiOptions: treeApi(79, { live }) });

  test('frames: live growth (10 over 5 s) and a full replay at 2x (10)', async ({ page }) => {
    test.skip(process.env.FOS_SKILLS_FRAMES !== '1', 'writes the review set only with FOS_SKILLS_FRAMES=1');
    test.setTimeout(120_000);
    mkdirSync(OUT, { recursive: true });
    await appearance(page, 'grey');
    await openSkillsGl(page);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(2000);
    // Growth: six new skills over three domains, sent at once; frames every 500 ms.
    let next: GraphPayload = live.payload;
    const adds: [string, string, string][] = [
      ['write-launch-thread', 'Content', 'Scripts'],
      ['plan-collab-reel', 'Content', 'Reels'],
      ['score-pipeline-risk', 'Revenue', 'Pipeline'],
      ['draft-renewal-note', 'Client work', 'Accounts'],
      ['tag-support-macro', 'General', 'Utilities'],
      ['map-quarter-plan', 'Operating system', 'Planning'],
    ];
    for (const [s, d, g] of adds) next = withExtraSkill(next, s, d, g);
    live.push(adds.map(([slug]) => ({ type: 'skills.created', data: { slug } })), next);
    const grow: Buffer[] = [];
    const growMarks: string[] = [];
    const t0 = Date.now();
    for (let k = 0; k < 10; k++) {
      await page.waitForTimeout(Math.max(0, t0 + k * 500 - Date.now()));
      grow.push(await shot(page));
      growMarks.push(`${k * 500} ms`);
      writeFileSync(path.join(OUT, `growth-${String(k + 1).padStart(2, '0')}-${k * 500}ms.jpg`), grow[k]);
    }
    writeFileSync(path.join(OUT, 'growth--sheet.jpg'), await sheet(page, 'live growth', grow, growMarks, 'six new skills: the twig draws, the leaf pops, a ring bursts, the count ticks'));
    await page.waitForTimeout(1500);
    // The replay at 2x: 87 timeline skills, about 6.5 s.
    await page.getByTestId('skills-replay-play').click();
    await page.getByTestId('skills-replay-speed-2').click();
    const rp: Buffer[] = [];
    const rpMarks: string[] = [];
    for (let k = 0; k < 10; k++) {
      await page.waitForTimeout(k === 0 ? 150 : 680);
      rp.push(await shot(page));
      const date = await page.getByTestId('skills-replay-date').innerText();
      rpMarks.push(date);
      writeFileSync(path.join(OUT, `replay-${String(k + 1).padStart(2, '0')}.jpg`), rp[k]);
    }
    writeFileSync(path.join(OUT, 'replay--sheet.jpg'), await sheet(page, 'Watch it grow at 2x', rp, rpMarks, 'the library\'s 18 months, then back to live'));
    expect(grow).toHaveLength(10);
    expect(rp).toHaveLength(10);
  });
});
