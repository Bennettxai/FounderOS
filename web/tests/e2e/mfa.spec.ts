import type { Page, Request } from '@playwright/test';
import { encode } from 'uqr';
import { expect, test } from './fixtures';
import { E2E_USER } from './mock-api';
import { E2E_CHALLENGE, E2E_RECOVERY_CODES, E2E_TOTP, E2E_TOTP_SECRET, type MfaMockState } from './mocks/mfa';

/**
 * W01-SEC-06b and 06e (master D26): two-step sign-in. An owner without it is
 * sent to /mfa before any workspace screen, sets it up with the setup key and
 * a first code, keeps the ten recovery codes, and from then on signs in with
 * a code. A recovery code works once. Turning it off or making new codes
 * asks them to confirm it's them first.
 */

const mfaState = (api: unknown) => (api as { mfa: MfaMockState }).mfa;

async function signInWithPassword(page: Page) {
  await page.getByLabel('Email').fill(E2E_USER.email);
  await page.getByLabel('Password').fill(E2E_USER.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

/** Signed out on the server, away from any screen that would refetch. */
async function signedOut(page: Page, api: { state: { signedIn: boolean } }) {
  await page.goto('/mfa');
  await expect(page.getByTestId('mfa-setup')).toBeVisible();
  api.state.signedIn = false;
}

async function typeCode(page: Page, code: string) {
  const first = page.getByLabel(/digit 1 of 6/).first();
  await first.click();
  await page.keyboard.type(code);
}

test.describe('two-step sign-in', () => {
  test.use({
    apiOptions: { mfa: { required: true } },
    expectedHttpErrors: ['/api/v1/fos/auth/mfa/verify', '/api/v1/auth/session'],
  });

  test('enrol, sign out, sign in with a code, a recovery code works once', async ({ page, api }) => {
    // An owner without a factor lands on /mfa, whatever they open.
    await page.goto('/approvals');
    await expect(page).toHaveURL(/\/mfa\?redirect=/);
    await expect(page.getByRole('heading', { level: 1, name: 'Two-step sign-in' })).toBeVisible();
    await expect(page.getByText('You own or administer a workspace')).toBeVisible();
    await page.getByRole('button', { name: 'Set up' }).click();

    // The setup key, grouped, and the authenticator link.
    await expect(page.getByTestId('mfa-setup-key')).toHaveText(E2E_TOTP_SECRET.replace(/(.{4})/g, '$1 ').trim());
    await expect(page.locator('a[href^="otpauth://totp/FounderOS:"]')).toHaveText('Open in your authenticator app');
    await typeCode(page, E2E_TOTP);

    // Ten recovery codes, once; Continue waits until they're saved.
    const list = page.getByTestId('mfa-recovery-codes');
    await expect(list.getByRole('listitem')).toHaveCount(10);
    await expect(list).toContainText(E2E_RECOVERY_CODES[0]!);
    const go = page.getByRole('button', { name: 'Continue' });
    await expect(go).toBeDisabled();
    await page.getByRole('checkbox', { name: 'I saved my recovery codes' }).click();
    await go.click();
    await expect(page).toHaveURL(/\/approvals$/);
    expect(mfaState(api).enrolled).toBe(true);

    // Signed out, a password alone isn't enough: the code step follows.
    await signedOut(page, api);
    await page.goto('/approvals');
    await expect(page).toHaveURL(/\/login/);
    await signInWithPassword(page);
    await expect(page.getByTestId('mfa-step')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'Enter the code' })).toBeVisible();
    expect(api.state.signedIn).toBe(false);
    await typeCode(page, '000000');
    await expect(page.getByText("That code didn't work")).toBeVisible();
    expect(api.state.signedIn).toBe(false);
    await typeCode(page, E2E_TOTP);
    await expect(page).toHaveURL(/\/approvals$/);

    // A recovery code signs in once.
    for (const attempt of ['first', 'again'] as const) {
      await signedOut(page, api);
      await page.goto('/approvals');
      await signInWithPassword(page);
      await page.getByRole('button', { name: 'Use a recovery code instead' }).click();
      await page.getByLabel('Recovery code').fill(E2E_RECOVERY_CODES[0]!.toUpperCase());
      await page.getByRole('button', { name: 'Verify' }).click();
      if (attempt === 'first') {
        await expect(page).toHaveURL(/\/approvals$/);
      } else {
        await expect(page.getByText("That code didn't work")).toBeVisible();
        await expect(page).toHaveURL(/\/login/);
        expect(api.state.signedIn).toBe(false);
      }
    }
  });

  test('set-up QR is encoded on the device: no request carries the secret', async ({ page, context }) => {
    // Every request from the page and the context (the context also sees service worker fetches; the dev
    // server registers none, so this holds for the page's own loads too).
    const seen = new Map<Request, true>();
    const record = (r: Request) => void seen.set(r, true);
    page.on('request', record);
    context.on('request', record);

    await page.goto('/mfa');
    await page.getByRole('button', { name: 'Set up' }).click();
    const qr = page.getByTestId('mfa-scan').getByRole('img', { name: 'Scan with your authenticator app' });
    await expect(qr).toBeVisible();
    // Beside it: the authenticator link, and the grouped setup key with Copy.
    const link = page.locator('a[href^="otpauth://totp/FounderOS:"]');
    await expect(link).toHaveText('Open in your authenticator app');
    await expect(page.getByTestId('mfa-setup-key')).toHaveText(E2E_TOTP_SECRET.replace(/(.{4})/g, '$1 ').trim());
    await expect(page.getByRole('button', { name: 'Copy' })).toBeVisible();
    const uri = (await link.getAttribute('href'))!;
    expect(uri).toContain(`secret=${E2E_TOTP_SECRET}`);

    // The QR is the kit's inline SVG (no image, canvas or frame loads a picture of it).
    await expect(qr).toHaveAttribute('data-slot', 'qr-code');
    expect(await qr.evaluate((el) => el.tagName.toLowerCase())).toBe('svg');
    expect(await page.getByTestId('mfa-scan').locator('img, canvas, iframe, object, embed, image').count()).toBe(0);
    const srcs = await page.locator('[src], [srcset], [data], [href]:not(a)').evaluateAll((els) => els.flatMap((el) => ['src', 'srcset', 'data', 'href'].map((a) => el.getAttribute(a) ?? '')));
    for (const v of srcs) expect(v.includes(E2E_TOTP_SECRET), `a loaded resource carries the secret: ${v.slice(0, 60)}`).toBe(false);
    // It encodes exactly the otpauth URI: read the modules back from the path and compare them with uqr's matrix.
    const quiet = 4;
    const want = encode(uri, { ecc: 'M', border: 0 });
    expect(await qr.getAttribute('viewBox')).toBe(`0 0 ${want.size + quiet * 2} ${want.size + quiet * 2}`);
    const d = (await qr.locator('path').getAttribute('d'))!;
    const got = Array.from({ length: want.size }, () => Array<boolean>(want.size).fill(false));
    for (const m of d.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)) {
      const [x, y, run] = [Number(m[1]) - quiet, Number(m[2]) - quiet, Number(m[3])];
      for (let i = 0; i < run; i++) got[y]![x + i] = true;
    }
    expect(got).toEqual(want.data);

    // Nothing that left the page carries the secret or the URI: not a URL, a header or a body.
    await page.waitForLoadState('networkidle');
    const needles = [E2E_TOTP_SECRET, uri, encodeURIComponent(uri), E2E_TOTP_SECRET.toLowerCase()];
    expect(seen.size).toBeGreaterThan(0);
    for (const r of seen.keys()) {
      const parts = [r.url(), decodeURIComponent(r.url()), r.postData() ?? '', ...Object.values(await r.allHeaders())];
      for (const n of needles) {
        for (const part of parts) expect(part.includes(n), `${r.method()} ${r.url()} carries the secret`).toBe(false);
      }
    }
  });

  test('a sign-in link with a challenge (Google, the desktop app) opens the code step', async ({ page, api }) => {
    mfaState(api).enrolled = true;
    api.state.signedIn = false;
    await page.goto(`/login?challenge=${E2E_CHALLENGE}&redirect=%2Fapprovals`);
    await expect(page.getByTestId('mfa-step')).toBeVisible();
    await typeCode(page, E2E_TOTP);
    await expect(page).toHaveURL(/\/approvals$/);
  });
});

test.describe('confirm it is you', () => {
  test.use({
    apiOptions: { mfa: { enrolled: true, required: true } },
    expectedHttpErrors: ['/api/v1/fos/account/mfa/recovery-codes', '/api/v1/fos/account/reauth', '/api/v1/fos/account/mfa/totp'],
  });

  test('new recovery codes and turning it off ask for the password and a code first', async ({ page, api }) => {
    await page.goto('/settings/security');
    const card = page.getByTestId('mfa-card');
    await expect(card).toContainText('On');
    await expect(card).toContainText('10 of 10 recovery codes left');

    await page.getByRole('button', { name: 'New recovery codes' }).click();
    const dialog = page.getByTestId('reauth-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('a code from your authenticator app');
    // A wrong password is refused in the dialog.
    await dialog.getByLabel('Password').fill('not-it');
    await dialog.getByLabel(/digit 1 of 6/).click();
    await page.keyboard.type(E2E_TOTP);
    await dialog.getByRole('button', { name: 'Confirm' }).click();
    await expect(dialog).toContainText("That password or code didn't work.");
    await dialog.getByLabel('Password').fill(E2E_USER.password);
    await dialog.getByLabel(/digit 1 of 6/).click();
    await page.keyboard.type(E2E_TOTP);
    await dialog.getByRole('button', { name: 'Confirm' }).click();
    await expect(dialog).toBeHidden();
    // The request ran again after the re-auth: the new codes are shown.
    await expect(page.getByTestId('mfa-new-codes').getByRole('listitem')).toHaveCount(10);
    expect(api.calls.filter((c) => c.method === 'POST' && c.url.pathname === '/api/v1/fos/account/mfa/recovery-codes')).toHaveLength(2);

    // Fresh now: turning it off asks only the usual "are you sure".
    await page.getByRole('button', { name: 'Turn off' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Turn off' }).click();
    await expect(card).toContainText('Off, required');
    expect(mfaState(api).enrolled).toBe(false);
  });

  test('cancelling the re-auth leaves everything as it was', async ({ page, api }) => {
    await page.goto('/settings/security');
    await page.getByRole('button', { name: 'Turn off' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Turn off' }).click();
    const dialog = page.getByTestId('reauth-dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    expect(mfaState(api).enrolled).toBe(true);
    await expect(page.getByTestId('mfa-card')).toContainText('On');
  });
});

test.describe('not configured', () => {
  test.use({ apiOptions: { mfa: { required: true, available: false } } });
  test('says the server needs its key, never pretends', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveURL(/\/mfa/);
    await expect(page.getByTestId('mfa-not-configured')).toContainText('TOKEN_ENCRYPTION_KEY');
    await expect(page.getByRole('button', { name: 'Set up' })).toHaveCount(0);
  });
});
