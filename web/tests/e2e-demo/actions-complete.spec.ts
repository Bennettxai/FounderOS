import { expect, test, type APIResponse, type Page } from '@playwright/test';
import { CONTROL, WORKSPACE, open } from './helpers';

// W12-25: actions complete against the fakes. Each one goes through the
// app's own API exactly as its button does, and must answer success; the
// suite's proxy, not these assertions, proves nothing left the Mac.
const H = () => ({ 'X-Workspace-ID': WORKSPACE, 'Content-Type': 'application/json' });

async function csrf(page: Page) {
  for (let i = 0; ; i++) {
    const r = await page.request.get('/api/v1/auth/csrf');
    const j = (await r.json().catch(() => ({}))) as { csrf_token?: string };
    if (j.csrf_token || i >= 8) return j.csrf_token ?? '';
    await new Promise((res) => setTimeout(res, 1000 + Math.floor(Math.random() * 500)));
  }
}

/**
 * One API call as the page makes it: the workspace, the CSRF token and, for
 * writes, a fresh Idempotency-Key. The server's per-IP limit answers 429
 * before any handler runs, so a 429 rate_limit_exceeded is sent again after
 * its Retry-After (the action never ran); any other answer is returned.
 */
async function call(page: Page, method: 'GET' | 'POST', path: string, data?: unknown): Promise<APIResponse> {
  for (let i = 0; ; i++) {
    const headers: Record<string, string> = { ...H(), 'X-CSRF-Token': await csrf(page) };
    if (method !== 'GET') headers['Idempotency-Key'] = crypto.randomUUID();
    const r = method === 'GET' ? await page.request.get(path, { headers }) : await page.request.post(path, { headers, data: data ?? {} });
    if (r.status() !== 429 || i >= 8 || !(await r.text()).includes('rate_limit_exceeded')) return r;
    await new Promise((res) => setTimeout(res, 1000 + Math.floor(Math.random() * 500)));
  }
}

async function ok<T>(r: APIResponse, status?: number): Promise<T> {
  const text = await r.text();
  if (status) expect(r.status(), text).toBe(status);
  else expect(r.status(), text).toBeLessThan(300);
  return JSON.parse(text || 'null') as T;
}

type Approval = { id: string; action_class: string; status: string; summary: string; executed_at: string | null; exec_error: string | null };
type EditHit = { id: string; name: string; stage: string; version: number | null; open_notes: number };
type Computer = { id: string; name: string; status: string; actions_allowed: { action: string; allowed: boolean }[] };

test.describe('actions in the demo workspace', () => {
  test.skip(CONTROL, 'the control run only crawls');

  test('send a chat', async ({ page }) => {
    await open(page, '/chat');
    const box = page.getByRole('textbox').first();
    await box.fill('What needs me?');
    await box.press('Enter');
    await expect(page.getByText(/waiting on you/i).first()).toBeVisible({ timeout: 30_000 });
  });

  test('connect a service', async ({ page }) => {
    await open(page, '/connections');
    await ok(await call(page, 'POST', '/api/v1/fos/connections/notion/oauth/start', {}));
  });

  test('invite someone', async ({ page }) => {
    await open(page, '/settings/people');
    await ok(await call(page, 'POST', '/api/v1/fos/settings/invites', { role: 'member', email: 'new.hire@harborlinehomes.co' }));
  });

  test('brain dump and ask', async ({ page }) => {
    await open(page, '/brain');
    await ok(await call(page, 'POST', '/api/v1/fos/brain/ingest/text', { title: 'Call notes', text: 'Fern Hollow wants a second location page.' }));
    await ok(await call(page, 'POST', '/api/v1/fos/brain/asks', { question: 'What does Fern Hollow Dental want?' }));
  });

  test('approve a spend', async ({ page }) => {
    // Home's Needs you: the world's waiting spend (the render or the computer).
    await open(page, '/');
    const list = await ok<{ items: Approval[] }>(await call(page, 'GET', '/api/v1/fos/approvals?status=pending'));
    const spend = list.items.find((a) => a.action_class === 'spend');
    expect(spend, `a waiting spend in ${JSON.stringify(list.items.map((a) => a.summary))}`).toBeTruthy();
    const done = await ok<Approval>(await call(page, 'POST', `/api/v1/fos/approvals/${spend!.id}/approve`, {}), 200);
    expect(done.status).toBe('approved');
    expect(done.executed_at, 'it ran').not.toBeNull();
    expect(done.exec_error).toBeNull();
  });

  test('start a computer', async ({ page }) => {
    await open(page, '/compute');
    const list = await ok<{ items: Computer[] }>(await call(page, 'GET', '/api/v1/fos/compute/computers'));
    const c = list.items.find((x) => x.actions_allowed.some((a) => a.action === 'start' && a.allowed));
    expect(c, 'a stopped computer that can start').toBeTruthy();
    const path = `/api/v1/fos/compute/computers/${c!.id}/actions/start`;
    // The confirm sheet: the price line first, then Start with its token.
    const ask = await call(page, 'POST', path, {});
    const asked = await ok<{ error: { code: string; detail: { confirm_token: string; lines: string[] } } }>(ask, 412).catch(async () => {
      throw new Error(`no confirm step: ${ask.status()} ${await ask.text()}`);
    });
    expect(asked.error.code).toBe('confirm_required');
    const started = await ok<{ computer: { status: string } }>(await call(page, 'POST', path, { confirm: true, confirm_token: asked.error.detail.confirm_token }));
    expect(['starting', 'running']).toContain(started.computer.status);
  });

  // Render and post share the world's two edits in review, so they run in order.
  test.describe('studio', () => {
    test.describe.configure({ mode: 'serial' });

    const inReview = async (page: Page) => {
      const hits = await ok<{ items: EditHit[] }>(await call(page, 'GET', '/api/v1/fos/studio/edits/search?limit=60'));
      return hits.items.filter((e) => e.stage === 'review' && e.version !== null).sort((a, b) => b.open_notes - a.open_notes || a.id.localeCompare(b.id));
    };

    test('render', async ({ page }) => {
      // The edit with the most open notes: a new render takes them in. It
      // runs to done on the workspace's own Studio machines (the worker
      // slug's fake, in-process): queued, running with its phases, then
      // done, and the new version plays on the edit's page.
      test.setTimeout(150_000);
      await open(page, '/studio');
      const [edit] = await inReview(page);
      expect(edit, 'an edit in review').toBeTruthy();
      const job = await ok<{ job_id: string }>(await call(page, 'POST', `/api/v1/fos/studio/edits/${edit!.id}/rerender`, {}), 201);
      type Job = { kind: string; edit_id: string; status: string; reason: string | null };
      const first = await ok<Job>(await call(page, 'GET', `/api/v1/fos/studio/jobs/${job.job_id}`));
      expect(first.kind).toBe('rerender');
      expect(first.edit_id).toBe(edit!.id);
      const seen = [first.status];
      let phases = 0;
      for (let i = 0; i < 120 && seen.at(-1) !== 'done'; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        const j = await ok<Job>(await call(page, 'GET', `/api/v1/fos/studio/jobs/${job.job_id}`));
        expect(['queued', 'running', 'done'], `${j.status}: ${j.reason ?? ''}`).toContain(j.status);
        if (j.status !== seen.at(-1)) seen.push(j.status);
        if (j.status === 'running') {
          const q = await ok<{ running: { job: { id: string }; run: { phase: string } | null }[] }>(await call(page, 'GET', '/api/v1/fos/studio/queue'));
          if (q.running.some((r) => r.job.id === job.job_id && r.run?.phase)) phases++;
        }
      }
      expect(seen, 'the job went queued (or straight to running), running, done').toEqual(seen[0] === 'queued' ? ['queued', 'running', 'done'] : ['running', 'done']);
      expect(phases, 'the queue showed its phases while it ran').toBeGreaterThan(0);
      // The new version, in review, with a video the server serves as MP4.
      const detail = await ok<{ edit: { stage: string }; versions: { number: number; video_url: string | null }[] }>(await call(page, 'GET', `/api/v1/fos/studio/edits/${edit!.id}`));
      expect(detail.edit.stage).toBe('review');
      const latest = detail.versions.reduce((a, b) => (b.number > a.number ? b : a));
      expect(latest.number, 'a new version').toBe((edit!.version ?? 0) + 1);
      expect(latest.video_url, 'its video').toBeTruthy();
      const media = await page.request.get(latest.video_url!);
      expect(media.status()).toBe(200);
      expect(media.headers()['content-type']).toBe('video/mp4');
      expect((await media.body()).subarray(4, 8).toString(), 'an MP4').toBe('ftyp');
      // And the edit's page plays it: the player loads its metadata.
      await open(page, `/studio/videos/${edit!.id}?v=${latest.number}`);
      const video = page.getByTestId('studio-player').locator('video');
      await expect(video).toHaveAttribute('src', /.+/);
      await expect.poll(async () => video.evaluate((v: HTMLVideoElement) => (v.readyState >= 1 ? v.duration : 0)), { timeout: 20_000 }).toBeGreaterThan(0);
    });

    test('post a video', async ({ page }) => {
      await open(page, '/studio');
      const edit = (await inReview(page)).at(-1);
      expect(edit, 'an edit in review').toBeTruthy();
      // Approve refuses while notes are open: resolve them first, as the review sheet does.
      const detail = await ok<{ notes: { id: string; status: string }[] }>(await call(page, 'GET', `/api/v1/fos/studio/edits/${edit!.id}`));
      for (const n of detail.notes.filter((x) => x.status === 'open')) await ok(await call(page, 'POST', `/api/v1/fos/studio/notes/${n.id}/resolve`, {}));
      await ok(await call(page, 'POST', `/api/v1/fos/studio/edits/${edit!.id}/approve`, {}));
      // The post sheet: the account it goes to, confirmed exactly.
      const pre = await ok<{ accounts: Record<string, { id: string; name: string }> }>(
        await call(page, 'POST', `/api/v1/fos/studio/edits/${edit!.id}/publish/preview`, { platforms: ['instagram'] }),
      );
      const acc = pre.accounts.instagram;
      expect(acc?.name, 'the world account').toBe('@pinecrest.studio');
      const out = await ok<{ publishes: { platform: string; status: string; error: string | null }[] }>(
        await call(page, 'POST', `/api/v1/fos/studio/edits/${edit!.id}/publish`, { platforms: ['instagram'], caption: 'Five questions, answered once.', confirmed_accounts: { instagram: acc!.id } }),
      );
      expect(out.publishes.map((p) => `${p.platform}:${p.status}:${p.error ?? ''}`)).toEqual(['instagram:posted:']);
    });
  });

  test('Funnel push', async ({ page }) => {
    // Push now: the leads that need a push, then a fresh read of the CRM and
    // a new lead magnet in the register.
    await open(page, '/funnel?focus=push');
    const push = await ok<{ kind: string; items: { id: string; name: string }[] }>(await call(page, 'GET', '/api/v1/fos/funnel/attention?kind=push'));
    expect(push.items.length, 'leads to push').toBeGreaterThan(0);
    await ok(await call(page, 'POST', '/api/v1/fos/funnel/refresh', {}), 202);
    const magnet = await ok<{ id: string; status: string }>(
      await call(page, 'POST', '/api/v1/fos/funnel/lead-magnets', { name: 'Missed-call text checklist', offer: 'A one-page checklist', destination: 'email', status: 'live', live_url: 'https://pinecrest.studio/checklist' }),
      201,
    );
    expect(magnet.status).toBe('live');
  });

  test('Lab add source', async ({ page }) => {
    await open(page, '/lab');
    const added = await ok<{ id: string; handle: string }>(
      await call(page, 'POST', '/api/v1/fos/lab/sources', { platform: 'instagram', handle: 'marketingforplumbers', kind: 'tracked' }),
      201,
    );
    const list = await ok<{ items: { id: string }[] }>(await call(page, 'GET', '/api/v1/fos/lab/sources'));
    expect(list.items.map((s) => s.id)).toContain(added.id);
  });

  test('every module loads without a failed API call', async ({ page }) => {
    const failed: string[] = [];
    page.on('response', (r) => {
      if (r.url().includes('/api/') && r.status() >= 500) failed.push(`${r.status()} ${r.url()}`);
    });
    for (const p of ['/', '/agents', '/studio', '/funnel', '/lab', '/compute', '/usage', '/brain', '/skills', '/connections']) await open(page, p);
    expect(failed).toEqual([]);
  });
});
