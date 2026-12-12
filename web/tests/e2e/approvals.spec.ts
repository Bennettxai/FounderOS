import { expect, test } from './fixtures';
import { approval, withW14, w14States } from './mocks/w14';

// W14-07 and W14-08: approvals at 390, 430 and 1440. One tap decides, with
// the cost line ("About $0.42", or "Cost not given" when null); Reject takes
// an optional reason; a settled approval says who and when and offers
// nothing to press. Decisions are live only: offline (or data older than
// the last poll) disables both buttons, and nothing is queued.

const SIZES = [
  { width: 390, height: 844 },
  { width: 430, height: 932 },
  { width: 1440, height: 900 },
];

for (const size of SIZES) {
  test.describe(`${size.width} px`, () => {
    test.use({ viewport: size, hasTouch: size.width < 600 });

    test('one tap approve with cost line', async ({ page }) => {
      await page.goto('/approvals/ap-post');
      const d = page.getByTestId('approval-detail');
      await expect(d.getByTestId('approval-cost')).toHaveText('About $0.42');
      const approve = d.getByTestId('approval-approve');
      const b = (await approve.boundingBox())!;
      expect(b.height).toBeGreaterThanOrEqual(48);
      await approve.click();
      await expect(d).toHaveAttribute('data-status', 'approved');
      await expect(d.getByTestId('approval-settled')).toContainText('Approved by Ada Founder at');
      const st = w14States.get(page)!;
      expect(st.decisions.map((x) => x.verb)).toEqual(['approve']);
      expect(st.decisions[0]!.key).toMatch(/^[0-9a-f-]{36}$/);
      expect(st.executions['ap-post']).toBe(1);
    });

    test('cost not given when null', async ({ page }) => {
      await page.goto('/approvals/ap-nocost');
      await expect(page.getByTestId('approval-cost')).toHaveText('Cost not given');
      await page.goto('/approvals');
      await expect(page.getByTestId('approval-row').filter({ hasText: 'Start the render Mac' }).getByTestId('approval-row-cost')).toHaveText('Cost not given');
    });

    test('reject with reason', async ({ page }) => {
      await page.goto('/approvals/ap-post');
      await page.getByTestId('approval-reject').click();
      await page.getByTestId('approval-reason').fill('Not this week');
      await page.getByTestId('approval-reject-confirm').click();
      await expect(page.getByTestId('approval-detail')).toHaveAttribute('data-status', 'rejected');
      expect(w14States.get(page)!.decisions).toEqual([expect.objectContaining({ verb: 'reject', body: { reason: 'Not this week' } })]);
    });

    test('settled shows who and when', async ({ page }) => {
      await page.goto('/approvals/ap-done');
      const d = page.getByTestId('approval-detail');
      await expect(d.getByTestId('approval-settled')).toContainText(/Approved by Ada Founder at \d{2}:\d{2}/);
      await expect(d.getByRole('button', { name: /^(Approve|Reject)$/ })).toHaveCount(0);
      // The list: pending first, then today's decided ones.
      await page.goto('/approvals');
      const rows = page.getByTestId('approval-row');
      await expect(rows).toHaveCount(3);
      await expect(rows.nth(0)).toHaveAttribute('data-status', 'pending');
      await expect(rows.nth(2)).toHaveAttribute('data-status', 'approved');
    });

    test('offline disables decide', async ({ page, context }) => {
      await page.goto('/approvals/ap-post');
      const approve = page.getByTestId('approval-approve');
      await expect(approve).toBeEnabled();
      await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => undefined);
      await context.setOffline(true);
      await expect(approve).toBeDisabled();
      await expect(page.getByTestId('approval-reject')).toBeDisabled();
      await expect(page.getByTestId('approval-live-only')).toHaveText('Decisions need a live connection.');
      await approve.click({ force: true }).catch(() => undefined);
      await context.setOffline(false);
      await expect(approve).toBeEnabled();
      expect(w14States.get(page)!.decisions).toEqual([]);
    });

    test('outbox stays empty', async ({ page, context }) => {
      await page.goto('/approvals/ap-post');
      await expect(page.getByTestId('approval-approve')).toBeEnabled();
      await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => undefined);
      await context.setOffline(true);
      await page.getByTestId('approval-approve').click({ force: true }).catch(() => undefined);
      const items = await page.evaluate(
        () =>
          new Promise<number>((resolve) => {
            const r = indexedDB.open('fos-outbox', 1);
            r.onupgradeneeded = () => r.result.createObjectStore('kv');
            r.onsuccess = () => {
              const q = r.result.transaction('kv', 'readonly').objectStore('kv').count();
              q.onsuccess = () => resolve(q.result);
            };
          }),
      );
      expect(items).toBe(0);
      await context.setOffline(false);
      await page.waitForTimeout(500);
      expect(w14States.get(page)!.decisions).toEqual([]);
    });
  });
}

test.describe('stale data', () => {
  test.use({ viewport: { width: 390, height: 844 }, apiOptions: withW14({ approvals: [approval('ap-post')] }), expectedHttpErrors: ['/api/v1/fos/approvals/ap-post'] });
  test('older than the last poll disables decide', async ({ page }) => {
    await page.clock.install();
    await page.goto('/approvals/ap-post');
    await expect(page.getByTestId('approval-approve')).toBeEnabled();
    // The server stops answering (a poll fails), and the data ages past two polls.
    await page.route('**/api/v1/fos/approvals/ap-post', (r) => (r.request().method() === 'GET' ? r.abort() : r.fallback()));
    await page.clock.runFor(70_000);
    await expect(page.getByTestId('approval-approve')).toBeDisabled();
    await expect(page.getByTestId('approval-live-only')).toBeVisible();
  });
});
