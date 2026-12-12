import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { mockApi } from '../mock-api';
import { settingsState } from '../mocks/settings';
import { withGround } from './shell-helpers';

/**
 * W02-03: the real FounderOS mark (Brody's two PNGs, never redrawn) replaces
 * the kit's accent square in the sidebar and on sign-in, sign-up and join.
 * The white mark on grey, the dark mark on white; exactly one shows.
 */

const INVITE = 'ws-e2e.brand-secret';

async function checkMark(page: Page, ground: 'grey' | 'white', size: 20 | 32) {
  await expect(page.locator('html')).toHaveAttribute('data-ground', ground);
  const visible = page.locator('[data-brand-mark]:visible');
  await expect(visible).toHaveCount(1);
  const mark = visible.first();
  await expect.poll(() => mark.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBe(267);
  // Measure once the sign-in card's entrance (a small scale-in) has finished;
  // mid-animation the mark reads up to a pixel large.
  await page.waitForFunction(() =>
    document.getAnimations().every((a) => a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity),
  );
  const src = await mark.evaluate((img: HTMLImageElement) => img.currentSrc);
  expect(src).toMatch(ground === 'white' ? /\/brand\/founderos-mark-dark\.png$/ : /\/brand\/founderos-mark\.png$/);
  const box = (await mark.boundingBox())!;
  expect(Math.abs(box.width - size)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(box.height - size)).toBeLessThanOrEqual(0.5);
  // Decorative: the name is beside it.
  await expect(mark).toHaveAttribute('alt', '');
  await expect(mark).toHaveAttribute('aria-hidden', 'true');
  // The kit's placeholder square is gone.
  const placeholders = await page.evaluate(
    () =>
      [...document.querySelectorAll('.bg-g-accent')].filter((el) => el.classList.contains('rounded-[6px]') || el.classList.contains('rounded-[10px]'))
        .length,
  );
  expect(placeholders).toBe(0);
}

for (const ground of ['grey', 'white'] as const) {
  test.describe(`on the ${ground} ground`, () => {
    test.beforeEach(async ({ context, baseURL }) => withGround(context, baseURL!, ground));

    test.describe('signed out', () => {
      test.use({ apiOptions: { signedIn: false } });

      test('/login shows the 32 px mark', async ({ page }) => {
        await page.goto('/login');
        await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
        await checkMark(page, ground, 32);
      });

      test('/register shows the 32 px mark above the heading', async ({ page }) => {
        await page.goto('/register');
        const heading = page.getByRole('heading', { name: 'Create your account' });
        await expect(heading).toBeVisible();
        await checkMark(page, ground, 32);
        const mark = (await page.locator('[data-brand-mark]:visible').boundingBox())!;
        expect(mark.y + mark.height).toBeLessThanOrEqual((await heading.boundingBox())!.y);
      });

      test('/join/<token> shows the 32 px mark', async ({ page }) => {
        const state = settingsState();
        state.invites.push({
          id: 'inv-brand',
          token: INVITE,
          role: 'member',
          email: null,
          note: null,
          created_by_name: 'Ada Founder',
          created_at: '2026-11-22T10:00:00Z',
          expires_at: '2026-11-29T10:00:00Z',
          state: 'open',
        });
        await page.unrouteAll({ behavior: 'ignoreErrors' });
        await mockApi(page, { signedIn: false, settings: { state } });
        await page.goto(`/join/${INVITE}`);
        await expect(page.getByTestId('invite-summary')).toBeVisible();
        await checkMark(page, ground, 32);
      });
    });

    test('the sidebar shows the 20 px mark', async ({ page }) => {
      await page.goto('/');
      await expect(page.locator('[data-slot="sidebar-header"]')).toBeVisible();
      await checkMark(page, ground, 20);
    });
  });
}
