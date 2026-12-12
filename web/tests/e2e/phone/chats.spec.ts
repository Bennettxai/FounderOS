import { expect, test } from '../fixtures';
import { forModes, openPhone } from './modes';

// W14-09: Chats on a phone. The list fills the column; a conversation opens
// full screen; the composer is pinned to the bottom above the safe area;
// the stream reopens when the app comes back to the front (iOS drops it).

forModes(() => {
  test('list then thread', async ({ page }) => {
    await openPhone(page, '/chat');
    const list = page.getByTestId('phone-chat-list');
    await expect(list).toBeVisible();
    const lb = (await list.boundingBox())!;
    const vw = page.viewportSize()!.width;
    expect(lb.width).toBeGreaterThanOrEqual(vw - 40);
    const rows = page.getByTestId('phone-chat-row');
    await expect(rows.first()).toHaveAttribute('data-kind', 'team');
    await rows.first().click();
    await expect(page).toHaveURL(/\/chat\?thread=/);
    await expect(page.getByTestId('phone-thread')).toBeVisible();
    await expect(page.getByTestId('phone-bar')).toHaveCount(0);
    await expect(page.getByTestId('phone-back')).toBeVisible();
  });

  test('composer pinned', async ({ page }) => {
    await openPhone(page, '/chat');
    await page.getByTestId('phone-chat-row').first().click();
    const input = page.getByTestId('phone-thread').locator('textarea').first();
    await expect(input).toBeVisible();
    const vh = page.viewportSize()!.height;
    const b = (await input.boundingBox())!;
    expect(b.y + b.height).toBeLessThanOrEqual(vh);
    expect(b.y + b.height).toBeGreaterThan(vh - 160);
    // Scrolling the page doesn't move it: the thread fills the screen, its messages scroll inside.
    await page.evaluate((y) => window.scrollBy(0, y), 800);
    await page.waitForTimeout(200);
    const after = (await input.boundingBox())!;
    expect(Math.abs(after.y - b.y)).toBeLessThan(2);
    const fs = await input.evaluate((e) => parseFloat(getComputedStyle(e).fontSize));
    expect(fs).toBeGreaterThanOrEqual(16);
  });

  test('stream resumes on visibility', async ({ page }) => {
    const streams: string[] = [];
    page.on('request', (r) => {
      if (/\/api\/v1\/fos\/threads\/[^/]+\/stream/.test(r.url())) streams.push(r.url());
    });
    await openPhone(page, '/chat');
    await page.getByTestId('phone-chat-row').first().click();
    await expect.poll(() => streams.length).toBeGreaterThanOrEqual(1);
    const before = streams.length;
    const setVisibility = (state: 'hidden' | 'visible') =>
      page.evaluate((s) => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => s });
        document.dispatchEvent(new Event('visibilitychange'));
      }, state);
    await setVisibility('hidden');
    await setVisibility('visible');
    await expect.poll(() => streams.length).toBeGreaterThan(before);
    await expect(page.getByTestId('phone-thread')).toHaveAttribute('data-resume', '1');
  });
});
