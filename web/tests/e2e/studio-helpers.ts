import { expect, type Locator, type Page } from '@playwright/test';
import { API_URL, type MockApiOptions } from './mock-api';
import { mockComputer } from './mocks/compute';
import { settingsState } from './mocks/settings';
import { withStudio, type StudioMockOptions } from './mocks/studio';

/**
 * Studio spec options: the fixture library with every fake on (FOS_FAKES=
 * llm,miosa,zernio,apify,oe,drive,worker), the pipeline configured, and M06's
 * picker holding the fixture's two machines.
 */
export const STUDIO_FAKES = ['llm', 'miosa', 'zernio', 'apify', 'oe', 'drive', 'worker'];

export function studioLibrary(studio: StudioMockOptions = {}, base: MockApiOptions = {}): MockApiOptions {
  return withStudio(
    { fixture: 'library', ...studio, deps: { glassjaw: 'key_saved', ...studio.deps } },
    {
      fakes: STUDIO_FAKES,
      ...base,
      compute: {
        source: 'live',
        computers: [
          mockComputer({ id: 'cmp-mac', name: 'the mini', kind: 'own_machine', status: 'running' }),
          mockComputer({ id: 'cmp-cloud', name: 'Studio worker 2', kind: 'miosa_sandbox', status: 'asleep' }),
        ],
      },
    } as MockApiOptions,
  );
}

/** The viewer is a member (owner is someone else). */
export function asMember(role: 'member' | 'manager' | 'admin' = 'member') {
  const state = settingsState({ owner: { id: 'user-owner', name: 'Olu Owner', email: 'olu@example.com' } });
  state.members.push({ user_id: 'user-e2e', name: 'Ada Founder', email: 'ada@example.com', role, status: 'active', joined_at: '2026-11-22T10:00:00Z', last_active_at: '2026-11-22T10:00:00Z' });
  return { settings: { state } } as MockApiOptions;
}

/** Bodies of the Studio calls the page made (the mock answers them, so api.calls misses them). */
export function recordStudio(page: Page) {
  const calls: { method: string; path: string; body: unknown }[] = [];
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (!u.pathname.startsWith('/api/v1/fos/')) return;
    let body: unknown;
    try {
      body = r.postDataJSON();
    } catch {
      body = r.postData();
    }
    calls.push({ method: r.method(), path: u.pathname, body });
  });
  return calls;
}

/** From the landing: the first send makes the thread and opens it. */
export async function startChat(page: Page, text: string) {
  const box = page.getByRole('textbox', { name: 'Ask Studio' });
  await box.fill(text);
  await box.press('Enter');
  await expect(page).toHaveURL(/\/studio\/t\//, { timeout: 15_000 });
}

/** In an open thread: send through M05's composer. */
export async function ask(page: Page, text: string) {
  const box = page.locator('[data-slot="agent-thread"] textarea[data-slot="ask-input"]');
  await box.fill(text);
  await box.press('Enter');
}

/** @ picker: type, Enter on the first row; for an edit the subject bar then names it. */
export async function pinSubject(page: Page, query: string, name: string) {
  await page.getByTestId('mention-open').click();
  await page.getByRole('searchbox', { name: 'Mention' }).fill(query);
  await expect(page.getByTestId('mention-row').first()).toContainText(name, { timeout: 15_000 });
  await page.getByRole('searchbox', { name: 'Mention' }).press('Enter');
  await expect(page.getByTestId('subject-bar')).toContainText(name, { timeout: 15_000 });
}

/** Drag the playhead: what scrubbing the seek bar does to the element (the library player follows its timeupdate). */
export async function scrubTo(player: Locator, seconds: number) {
  await player.locator('video').evaluate((v: HTMLVideoElement, s: number) => {
    v.pause();
    v.currentTime = s;
  }, seconds);
}

/** Let the fake worker past its next hold point (mock option holdWorker). */
export async function releaseWorker(page: Page) {
  await page.evaluate(async (url) => {
    const r = await fetch(`${url}/api/v1/fos/studio/__e2e/worker`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ release: true }) });
    if (!r.ok) throw new Error(`release: ${r.status}`);
  }, API_URL);
}
