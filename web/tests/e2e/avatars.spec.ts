import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { team } from './agents-fixtures';

/**
 * W05-03, W05-05, W05-07: avatar states follow the thread, reduced motion
 * runs nothing and shows still poses, and every avatar is named or hidden
 * beside a printed name. Ada's direct chat is opened with Message.
 */
async function openAdaChat(page: Page) {
  await page.goto('/agents');
  await page.getByTestId('agent-card').filter({ hasText: 'Ada' }).getByTestId('agent-message').click();
  await expect(page).toHaveURL(/\/chat\?thread=/);
  const avatar = page.getByTestId('thread-avatar').locator('[data-agent-avatar]');
  await expect(avatar).toHaveAttribute('data-agent-id', 'agent-ada');
  return avatar;
}

async function send(page: Page, text: string) {
  const box = page.getByTestId('agent-thread').getByRole('textbox').first();
  await box.fill(text);
  await box.press('Enter');
}

test.describe('states from the thread', () => {
  test.describe('a slow reply', () => {
    test.use({ apiOptions: team({ replyDelay: 2500 }) });
    test('talking while streaming then idle after run.done', async ({ page }) => {
      const avatar = await openAdaChat(page);
      await expect(avatar).toHaveAttribute('data-state', 'idle');
      await send(page, 'hello there');
      await expect(avatar).toHaveAttribute('data-state', 'talking');
      // The live reply's author talks too.
      await expect(page.locator('[data-testid="message"][data-status="streaming"] [data-agent-avatar]')).toHaveAttribute('data-state', 'talking');
      await expect(page.locator('[data-testid="message"][data-role="assistant"][data-status="done"]')).toHaveCount(1, { timeout: 10_000 });
      await expect(avatar).toHaveAttribute('data-state', 'idle');
    });
  });

  test.describe('a tool that takes a while', () => {
    test.use({ apiOptions: team({ toolDelay: 2500, replyDelay: 400 }) });
    test('working while a tool runs', async ({ page }) => {
      const avatar = await openAdaChat(page);
      await send(page, 'look it up [[tool:agents_list]]');
      await expect(avatar).toHaveAttribute('data-state', 'working');
      await expect(avatar).toHaveAttribute('data-pose', 'eyes-down-spark');
      await expect(avatar).toHaveAttribute('data-state', 'idle', { timeout: 10_000 });
    });
  });

  test.describe('a gated tool', () => {
    test.use({ apiOptions: team() });
    test('waiting on approval', async ({ page }) => {
      const avatar = await openAdaChat(page);
      await send(page, 'write it [[tool:agents_demo_write]]');
      await expect(page.getByTestId('approval-card')).toBeVisible();
      await expect(avatar).toHaveAttribute('data-state', 'waiting');
      const requester = page.getByTestId('approval-requested-by').locator('[data-agent-avatar]');
      await expect(requester).toHaveAttribute('data-state', 'waiting');
      await expect(requester).toHaveAttribute('aria-label', 'Ada, waiting on approval');
      await page.getByTestId('approval-card').getByRole('button', { name: 'Approve' }).click();
      await expect(avatar).not.toHaveAttribute('data-state', 'waiting', { timeout: 10_000 });
    });
  });
});

const running = (page: Page) =>
  page.evaluate(() => {
    const out: string[] = [];
    for (const el of document.querySelectorAll('[data-agent-avatar]'))
      for (const a of el.getAnimations({ subtree: true }))
        if (a.playState === 'running') out.push(`${(a as CSSAnimation).animationName ?? (a as CSSTransition).transitionProperty} on ${((a.effect as KeyframeEffect).target as Element).getAttribute('class')}`);
    return out;
  });

function reducedWorld(motion: 'auto' | 'reduced') {
  const o = team({ replyDelay: 4000 }) as ReturnType<typeof team> & { settings: { state: { appearance: unknown } } };
  o.settings.state.appearance = { ground: 'system', accent: 'ice', transparency: 'auto', motion };
  return o;
}

const poses = (page: Page) =>
  page.evaluate(() => {
    const out: Record<string, string> = {};
    for (const el of document.querySelectorAll('[data-agent-avatar]')) out[el.getAttribute('data-state')!] = el.getAttribute('data-pose')!;
    return out;
  });

test.describe('reduced motion', () => {
  test.describe('the OS setting', () => {
    test.use({ apiOptions: reducedWorld('auto') });
    test('reduced motion runs no animations', async ({ page }) => {
      // Motion on: the roster's avatars breathe and blink.
      await page.goto('/agents');
      await expect(page.locator('[data-agent-avatar]').first()).toBeVisible();
      await expect.poll(async () => (await running(page)).length).toBeGreaterThan(0);

      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.reload();
      await expect(page.locator('[data-agent-avatar]').first()).toBeVisible();
      expect(await running(page)).toEqual([]);
      const p = await poses(page);
      expect(new Set(Object.values(p)).size).toBe(Object.keys(p).length);
      expect(p.idle).toBe('eyes-open');
      expect(p.asleep).toBe('eyes-closed');

      const avatar = await openAdaChat(page);
      await send(page, 'hello there');
      await expect(avatar).toHaveAttribute('data-state', 'talking');
      await expect(avatar).toHaveAttribute('data-pose', 'mouth-open-speech');
      expect(await running(page)).toEqual([]);
    });
  });

  test.describe("the app's setting", () => {
    test.use({ apiOptions: reducedWorld('reduced') });
    test('reduced motion runs no animations under the app setting', async ({ page }) => {
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await page.goto('/agents');
      await expect(page.locator('html')).toHaveAttribute('data-motion', 'reduced');
      await expect(page.locator('[data-agent-avatar]').first()).toBeVisible();
      await page.waitForTimeout(500);
      await expect(page.locator('html')).toHaveAttribute('data-motion', 'reduced');
      expect(await running(page)).toEqual([]);
      const avatar = await openAdaChat(page);
      await send(page, 'hello there');
      await expect(avatar).toHaveAttribute('data-state', 'talking');
      expect(await running(page)).toEqual([]);
    });
  });
});

test.describe('accessible names', () => {
  test.use({ apiOptions: team() });

  test('accessible names', async ({ page }) => {
    await page.goto('/agents');
    await expect(page.locator('[data-agent-avatar]').first()).toBeVisible();
    const check = () =>
      page.evaluate(() => {
        const bad: string[] = [];
        for (const el of document.querySelectorAll('[data-agent-avatar]')) {
          if (el.getAttribute('aria-hidden') === 'true') {
            // Hidden only where the name is printed beside it (within three levels up) or a control names it.
            let host: Element | null = el.parentElement;
            let named = false;
            for (let i = 0; host && i < 3 && !named; i++, host = host.parentElement) named = /\S/.test(host.textContent ?? '') || !!host.getAttribute('aria-label');
            if (!named) bad.push(`hidden without a printed name: ${el.outerHTML.slice(0, 80)}`);
          } else if (el.getAttribute('role') !== 'img' || !/^.+, (idle|talking|working|waiting on approval|paused|last run failed|needs setup|archived)$/.test(el.getAttribute('aria-label') ?? '')) {
            bad.push(`unnamed: ${el.getAttribute('aria-label')}`);
          }
        }
        return bad;
      });
    expect(await check()).toEqual([]);
    // A paused agent is named with its state where it stands alone.
    await page.getByTestId('agent-card').filter({ hasText: 'Ed' }).getByRole('button', { name: 'Open Ed' }).click();
    await expect(page.getByTestId('sheet-header').locator('[data-agent-avatar]')).toHaveAttribute('data-state', 'asleep');
    expect(await check()).toEqual([]);
  });

  test('axe finds no violations on /agents and /chat', async ({ page }) => {
    await page.goto('/agents');
    await expect(page.getByTestId('agent-card').first()).toBeVisible();
    const agents = await new AxeBuilder({ page }).include('main').analyze();
    expect(agents.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
    await page.goto('/chat');
    await expect(page.getByTestId('chat-rail')).toBeVisible();
    await page.getByTestId('new-chat').click();
    await page.getByTestId('new-chat-agent').filter({ hasText: 'Ada' }).click();
    await expect(page.getByTestId('thread-avatar')).toBeVisible();
    const chat = await new AxeBuilder({ page }).include('main').analyze();
    expect(chat.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
  });
});
