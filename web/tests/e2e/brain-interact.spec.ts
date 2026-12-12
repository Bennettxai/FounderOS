import type { Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from './fixtures';
import { dept, firstOf, focusPoint, layerBox, openBrain, restPoint } from './brain-helpers';
import { brainFocus } from '../../src/graph/layout/brain-focus';
import { brainRadial } from '../../src/graph/layout/brain-radial';
import type { GraphPayload } from '../../src/graph/types';
import { BRAIN_1000, BRAIN_530, brainFocusExtras, withBrain } from './mocks/brain';

/**
 * W06-29 and W06-30: the Brain stage's interaction, one test per row of
 * W06 §6.3, then the keyboard model (M07 §3.2.12), the screen-reader table
 * and axe. Node places come from the same pure layouts the page runs
 * (brain-helpers.ts).
 */
test.use({ apiOptions: withBrain({}, { connections: 'live' }) });

const stage = (page: Page) => page.getByTestId('kg-stage');

test('§6.3 hover: the chain lights and a glass chip shows the name and kind', async ({ page }) => {
  await openBrain(page);
  const agent = await firstOf(page, 'agent', 'Sales');
  await page.mouse.move(agent.x, agent.y);
  const chip = page.getByTestId('brain-hover-chip');
  await expect(chip).toBeVisible();
  await expect(chip).toContainText(agent.label);
  await expect(chip).toContainText('Agent');
  const file = await firstOf(page, 'file', 'Finance');
  await page.mouse.move(file.x, file.y);
  await expect(chip).toContainText('File');
  // Away from every node: the chip goes.
  const box = await layerBox(page);
  await page.mouse.move(box.x + 8, box.y + 8);
  await expect(chip).toBeHidden();
});

test('§6.3 click a seat, or ← and →: focus turns the wheel and the sections filter', async ({ page }) => {
  await openBrain(page);
  const sales = dept('Sales');
  const seat = await restPoint(page, sales.id);
  await page.mouse.click(seat.x, seat.y);
  await expect(stage(page)).toHaveAttribute('data-mode', 'focus');
  await expect(page.getByTestId('brain-focus-chip')).toContainText('Sales');
  // → steps to the next department, ← back.
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('brain-focus-chip')).toContainText('Finance');
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByTestId('brain-focus-chip')).toContainText('Sales');
});

test('W06-19 focus extras: up to 12 agents, their skills and up to 60 files join the fan; the files button gives the true count', async ({ page, api }) => {
  await openBrain(page);
  const sales = dept('Sales');
  const id = sales.id.replace(/^department:/, '');
  const meta = (BRAIN_530.meta as unknown as { departments: { id: string; files_total: number | null }[] }).departments;
  const x = brainFocusExtras(BRAIN_530, BRAIN_1000, id, true, meta.find((d) => d.id === id)?.files_total);
  // What /brain/focus adds: 3 agents past the rest set's 6 (Sales has 9), and 60 of its pages.
  expect(x.agents).toHaveLength(9);
  expect(x.files).toHaveLength(60);
  const seat = await restPoint(page, sales.id);
  await page.mouse.click(seat.x, seat.y);
  await expect(stage(page)).toHaveAttribute('data-mode', 'focus');
  await expect.poll(() => api.calls.some((c) => c.url.pathname.endsWith(`/brain/focus/${id}`))).toBe(true);
  await expect(page.getByTestId('brain-all-files')).toHaveText(`All ${x.files_total} in Files`);

  // Where the page puts them: the rest layout of the rest set, the fan of the merged set.
  const have = new Set(BRAIN_530.nodes.map((n) => n.id));
  const merged: GraphPayload = { ...BRAIN_530, nodes: [...BRAIN_530.nodes, ...[...x.agents, ...x.skills, ...x.files].filter((n) => !have.has(n.id))], edges: [...BRAIN_530.edges, ...x.edges] };
  const box = await layerBox(page);
  const rest = brainRadial(BRAIN_530, { w: box.w, h: box.h });
  const index = rest.seats.findIndex((s) => s.id === sales.id);
  const fan = brainFocus({ payload: merged, rest, index, prevRotation: 0 });
  const at = (nid: string) => {
    const p = fan.poses.get(nid);
    if (!p) throw new Error(`${nid} has no focus pose`);
    return { x: box.x + p.x, y: box.y + p.y };
  };

  // An agent the rest set leaves out: labelled under its dot, and its card opens.
  const extra = x.agents.find((a) => a.id.includes('-extra-'))!;
  await expect(page.locator('.brain-label', { hasText: extra.label })).toBeVisible();
  await page.waitForTimeout(900);
  const a = at(extra.id);
  await page.mouse.click(a.x, a.y);
  const card = page.getByTestId('brain-card');
  await expect(card).toHaveAttribute('data-kind', 'agent');
  await expect(card).toContainText(extra.label);
  await card.getByTestId('brain-card-close').click();

  // A page past the rest set's canopy files: drawn in the fan's file rows, its card opens.
  const drawn = new Set(rest.nodes.map((n) => n.id));
  const file = x.files.find((f) => !drawn.has(f.id) && fan.poses.get(f.id)?.alpha === 1)!;
  const f = at(file.id);
  await page.mouse.click(f.x, f.y);
  await expect(card).toHaveAttribute('data-kind', 'file');
  await expect(card).toContainText(String(file.data.title ?? file.label));
});

test('§6.3 click the core: the brain opens (the dive)', async ({ page }) => {
  await openBrain(page);
  const core = await restPoint(page, 'core');
  await page.mouse.click(core.x, core.y);
  await expect(stage(page)).toHaveAttribute('data-mode', 'core');
  await expect(page.getByTestId('brain-orb')).toHaveAttribute('data-mode', 'core');
});

test('§6.3 click an agent, a skill or a file: the detail card docks at the right edge', async ({ page }) => {
  await openBrain(page);
  const agent = await firstOf(page, 'agent', 'Sales');
  await page.mouse.click(agent.x, agent.y);
  const card = page.getByTestId('brain-card');
  await expect(card).toHaveAttribute('data-kind', 'agent');
  await expect(card).toContainText(agent.label);
  await expect(card.getByRole('button', { name: 'Open in Agents' })).toBeVisible();
  // Measure the card where it rests: its arrival (W06-42) slides it in.
  await card.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
  const st = (await stage(page).boundingBox())!;
  const c = (await card.boundingBox())!;
  expect(Math.round(st.x + st.width - (c.x + c.width))).toBe(16);
  expect(Math.round(c.width)).toBe(360);
  await card.getByTestId('brain-card-close').click();
  await expect(card).toHaveCount(0);

  const skill = await firstOf(page, 'skill', 'Finance');
  await page.mouse.click(skill.x, skill.y);
  await expect(card).toHaveAttribute('data-kind', 'skill');
  await expect(card).toContainText('Used by');
  await card.getByTestId('brain-card-close').click();

  const file = await firstOf(page, 'file', 'Clients');
  await page.mouse.click(file.x, file.y);
  await expect(card).toHaveAttribute('data-kind', 'file');
  await card.getByTestId('brain-card-open').click();
  await expect(page.getByTestId('brain-preview')).toBeVisible();
});

test('§6.3 a file card asks about the file in the Ask section', async ({ page }) => {
  await openBrain(page);
  const file = await firstOf(page, 'file', 'Sales');
  await page.mouse.click(file.x, file.y);
  await page.getByTestId('brain-card-ask').click();
  await expect(page.getByTestId('brain-card')).toHaveCount(0);
  await expect(page.getByTestId('brain-answer')).toBeVisible();
  await expect(page.getByTestId('brain-section-ask')).toBeInViewport();
});

test('§6.3 click "+N" or "All N in Files": Files, filtered to that department', async ({ page }) => {
  await openBrain(page);
  const more = await firstOf(page, 'more', 'Sales');
  await page.mouse.click(more.x, more.y);
  await expect(page.getByTestId('brain-focus-chip')).toContainText('Sales');
  await expect(page.getByTestId('brain-section-files')).toBeInViewport();
  await expect(page.getByTestId('brain-files')).toHaveAttribute('data-scope', 'sales');
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(page.getByTestId('brain-all-files')).toHaveText('All 61 in Files');
  await page.getByTestId('brain-all-files').click();
  await expect(page.getByTestId('brain-section-files')).toBeInViewport();
});

test('§6.3 Esc closes, in order: the card, then the focus, then the open core, then home', async ({ page }) => {
  await openBrain(page);
  const sales = dept('Sales');
  const seat = await restPoint(page, sales.id);
  await page.mouse.click(seat.x, seat.y);
  await expect(stage(page)).toHaveAttribute('data-mode', 'focus');
  await page.waitForTimeout(900);
  const agentId = (await firstOf(page, 'agent', 'Sales')).id;
  const p = await focusPoint(page, 0, agentId);
  await page.mouse.click(p.x, p.y);
  await expect(page.getByTestId('brain-card')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('brain-card')).toHaveCount(0);
  await expect(stage(page)).toHaveAttribute('data-mode', 'focus');
  await page.keyboard.press('Escape');
  await expect(stage(page)).toHaveAttribute('data-mode', 'rest');
  const core = await restPoint(page, 'core');
  await page.waitForTimeout(700);
  await page.mouse.click(core.x, core.y);
  await expect(stage(page)).toHaveAttribute('data-mode', 'core');
  await page.keyboard.press('Escape');
  await expect(stage(page)).toHaveAttribute('data-mode', 'rest');
});

test('§6.3 wheel, trackpad and drag scroll the page only: no pan, no zoom', async ({ page }) => {
  await openBrain(page);
  const box = await layerBox(page);
  await page.mouse.move(box.x + box.w * 0.7, box.y + box.h * 0.3);
  await page.mouse.wheel(0, 600);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThanOrEqual(540);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.mouse.move(box.x + 40, box.y + 40);
  await page.mouse.down();
  await page.mouse.move(box.x + 240, box.y + 40, { steps: 8 });
  await page.mouse.up();
  await expect(stage(page)).toHaveAttribute('data-mode', 'rest');
  expect(await page.locator('[data-kg-canvas]').evaluate((c) => getComputedStyle(c).touchAction)).toBe('pan-y');
});

test.describe('keyboard and screen readers (W06-30)', () => {
  test('one tab stop; ← → step departments, ↑ ↓ walk the chain, Enter opens, Esc goes back; each move is announced', async ({ page }) => {
    await openBrain(page);
    const canvas = page.locator('[data-kg-canvas]');
    await expect(canvas).toHaveAttribute('tabindex', '0');
    await expect(canvas).toHaveAttribute('role', 'img');
    await expect(canvas).toHaveAttribute('aria-label', /^Brain graph: 8 departments/);
    await canvas.focus();
    await page.keyboard.press('ArrowRight');
    await expect(stage(page)).toHaveAttribute('data-mode', 'focus');
    const live = page.getByTestId('brain-announce');
    await expect(live).toHaveText('Sales, Department');
    await expect(page.locator('[data-kg-part="ring"]')).toBeVisible();
    await page.keyboard.press('ArrowUp');
    await expect(live).toContainText(', Agent');
    const name = (await live.textContent())!.replace(', Agent', '');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('brain-card')).toContainText(name);
    await page.keyboard.press('ArrowDown');
    await expect(live).toHaveText('Sales, Department');
    await canvas.focus();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('brain-card')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(stage(page)).toHaveAttribute('data-mode', 'rest');
    // At rest, Enter opens the core.
    await page.keyboard.press('Enter');
    await expect(stage(page)).toHaveAttribute('data-mode', 'core');
  });

  test('while the stage is on screen, Tab from the canvas never lands in the chat dock bar (CR21)', async ({ page }) => {
    await openBrain(page);
    const bar = page.getByTestId('chat-dock-bar');
    await expect(bar).toBeHidden();
    await page.locator('[data-kg-canvas]').focus();
    for (let i = 0; i < 8; i++) {
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => !!document.activeElement?.closest('[data-testid="chat-dock-bar"]')), `Tab ${i + 1}`).toBe(false);
    }
    // Cmd J still opens the chat.
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+j' : 'Control+j');
    await expect(page.getByTestId('chat-dock-toggle')).toHaveAttribute('aria-pressed', 'true');
    // Once the stage has scrolled away, the bar is back.
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+j' : 'Control+j');
    await page.evaluate(() => window.scrollTo(0, 2400));
    await expect(bar).toBeVisible();
  });

  test('the screen-reader table lists every drawn node and follows the focus', async ({ page }) => {
    await openBrain(page);
    const table = page.getByTestId('kg-sr-table');
    const all = await table.locator('[data-sr-node]').count();
    expect(all).toBeGreaterThan(400);
    await page.locator('[data-kg-canvas]').focus();
    await page.keyboard.press('ArrowRight');
    await expect(table.locator('caption')).toContainText('Focused: Sales');
    const sales = table.locator(`tbody tr[data-dept="${dept('Sales').id}"]`);
    expect(await sales.count()).toBeGreaterThan(10);
    for (const dep of await sales.locator('td:nth-child(3)').allTextContents()) expect(dep).toBe('Sales');
    await expect(table.locator('[data-sr-node]')).toHaveCount(all);
  });

  test('axe: no serious or critical issue on /brain', async ({ page }) => {
    await openBrain(page);
    const r = await new AxeBuilder({ page }).include('[data-testid="brain-page"]').analyze();
    const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')} (${v.help})`);
    expect(bad).toEqual([]);
  });
});
