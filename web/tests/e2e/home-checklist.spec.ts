import { expect, test } from './fixtures';
import { checklist, freshHome, pushEvent, routeHome } from './mocks/home';

/**
 * M01-U09: the bring-up checklist on Home (§3.2). Counts come from M12; a
 * key going live arrives as a connections event and only the sections that
 * show a Set up are refetched, without a reload; completion hides the card.
 */
test.describe('Checklist', () => {
  test('a fake key going live updates the count without a reload', async ({ page }) => {
    const m = freshHome({ miosa: 'live', stripe: 'live', llm: 'not_set_up' });
    m.sections.checklist = checklist(5);
    m.live = true;
    await routeHome(page, m);
    await page.goto('/home');
    const card = page.locator('[data-section="checklist"]');
    await expect(card).toContainText('5 of 11 steps');
    await expect(card.getByRole('button', { name: 'Set up Add a model key' })).toHaveAttribute('href', /\/connections\?return=%2F#llm$/);
    await page.evaluate(() => ((window as unknown as { __home: number }).__home = 1));
    m.sections.checklist = checklist(6);
    pushEvent(m, 'connections', 'connection.verified');
    await expect(card).toContainText('6 of 11 steps', { timeout: 8000 });
    expect(await page.evaluate(() => (window as unknown as { __home?: number }).__home)).toBe(1);
    const refetch = m.gets.find((q) => q.get('sections'));
    expect(refetch?.get('sections')?.split(',')).toContain('checklist');
    expect(refetch?.get('sections')?.split(',')).toContain('quick_actions');
  });

  test('completion hides the card', async ({ page }) => {
    const m = freshHome('live');
    m.sections.checklist = checklist(10);
    m.prefs.tour_done_at = '2026-11-20T10:00:00Z';
    m.live = true;
    await routeHome(page, m);
    await page.goto('/home');
    await expect(page.locator('[data-section="checklist"]')).toContainText('10 of 11 steps');
    delete m.sections.checklist;
    pushEvent(m, 'settings', 'settings.step_marked');
    await expect(page.locator('[data-section="checklist"]')).toHaveCount(0, { timeout: 8000 });
    await expect(page.locator('[data-section="needs_you"]')).toBeVisible();
  });

  test('a manual step is marked from Home', async ({ page }) => {
    const m = freshHome('live');
    m.sections.checklist = checklist(7);
    m.onMark = (id, mm) => {
      const c = mm.sections.checklist!;
      const steps = c.data!.steps.map((s) => (s.id === id ? { ...s, status: 'marked' as const } : s));
      mm.sections.checklist = { ...c, data: { ...c.data!, steps, marked: 1, open: c.data!.open - 1, required_open: c.data!.required_open - 1 } };
    };
    await routeHome(page, m);
    await page.goto('/home');
    const card = page.locator('[data-section="checklist"]');
    await expect(card).toContainText('7 of 11 steps');
    await card.getByRole('button', { name: 'Mark done Encryption key stored safely' }).click();
    await expect(card).toContainText('8 of 11 steps');
    expect(m.marked).toEqual(['step.8']);
    await expect(card.getByRole('link', { name: 'Open Setup' })).toHaveAttribute('href', '/settings/setup');
  });
});
