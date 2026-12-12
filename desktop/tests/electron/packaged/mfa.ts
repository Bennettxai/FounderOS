// Two-step sign-in for the Electron and packaged specs that sign up or sign
// in an owner against a real Go server (packaged/server.ts). Since
// W01-SEC-06b (master D26) every workspace route answers an owner or admin
// without a verified factor with 403 mfa_required, and the web sends them to
// /mfa. These helpers do what the owner does there: read the setup key the
// page shows, type the code an authenticator app would show, keep the
// recovery codes, and later type a fresh code at sign-in. Nothing here turns
// the requirement off.
//
// The code is the server's own algorithm (security.TOTP in
// desktop/backend-go/internal/founderos/security/mfa.go): RFC 6238 with
// HMAC-SHA-1, a 30 second step and 6 digits. The server refuses a step it
// has already accepted (last_used_step), so a second code waits for the
// next step.

import crypto from "node:crypto";
import { expect, type Page } from "@playwright/test";

export const TOTP_PERIOD_S = 30;
export const TOTP_DIGITS = 6;

/** The RFC 4648 base32 setup key (spaces and padding ignored) as bytes. */
export function base32Decode(key: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const c of key.replace(/[\s=]+/g, "").toUpperCase()) {
    const v = alphabet.indexOf(c);
    if (v < 0) throw new Error(`not a base32 setup key (character ${JSON.stringify(c)})`);
    bits += v.toString(2).padStart(5, "0");
  }
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
}

/** The time step of a moment in ms. */
export function totpStep(atMs = Date.now()): number {
  return Math.floor(atMs / 1000 / TOTP_PERIOD_S);
}

/** The code an authenticator app shows for this setup key at this moment. */
export function totp(key: string, atMs = Date.now(), digits = TOTP_DIGITS): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(totpStep(atMs)));
  const mac = crypto.createHmac("sha1", base32Decode(key)).update(counter).digest();
  const off = mac[mac.length - 1]! & 0x0f;
  const bin = ((mac[off]! & 0x7f) << 24) | (mac[off + 1]! << 16) | (mac[off + 2]! << 8) | mac[off + 3]!;
  return String(bin % 10 ** digits).padStart(digits, "0");
}

/** What setting up two-step sign-in left the spec with. */
export interface Factor {
  /** The setup key, as typed into an authenticator app. */
  key: string;
  /** The step whose code the server accepted last. */
  lastStep: number;
  recoveryCodes: string[];
}

/**
 * A code for a step after `lastStep`, waiting for the next step when the
 * current one was already used. Never closer than 2 s to the step's end,
 * so typing it can't straddle the boundary.
 */
export async function freshCode(factor: Pick<Factor, "key" | "lastStep">): Promise<{ code: string; step: number }> {
  for (;;) {
    const now = Date.now();
    const step = totpStep(now);
    const left = (step + 1) * TOTP_PERIOD_S * 1000 - now;
    if (step > factor.lastStep && left > 2000) return { code: totp(factor.key, now), step };
    await new Promise((r) => setTimeout(r, left + 50));
  }
}

async function typeCode(page: Page, code: string): Promise<void> {
  await page.getByLabel(/digit 1 of 6/).click();
  await page.keyboard.type(code);
}

/**
 * Set up two-step sign-in through /mfa, as the new owner does right after
 * signing up: Set up, read the setup key, type the app's code, keep the ten
 * recovery codes, Continue. Returns once the page has left /mfa.
 */
export async function setUpTwoStep(page: Page, opts: { timeout?: number } = {}): Promise<Factor> {
  const timeout = opts.timeout ?? 60_000;
  await page.waitForURL((u) => u.pathname === "/mfa", { timeout });
  await page.getByRole("button", { name: "Set up", exact: true }).click({ timeout });
  const shown = page.getByTestId("mfa-setup-key");
  await expect(shown).toBeVisible({ timeout });
  const key = ((await shown.textContent()) ?? "").replace(/\s+/g, "");
  expect(key, "the setup key").toMatch(/^[A-Z2-7]{16,}$/);
  const { code, step } = await freshCode({ key, lastStep: 0 });
  await typeCode(page, code);
  const list = page.getByTestId("mfa-recovery-codes");
  await expect(list).toBeVisible({ timeout });
  const recoveryCodes = (await list.locator("li").allInnerTexts()).map((s) => s.trim()).filter(Boolean);
  expect(recoveryCodes, "ten recovery codes").toHaveLength(10);
  await page.getByRole("checkbox", { name: "I saved my recovery codes" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.waitForURL((u) => u.pathname !== "/mfa", { timeout });
  return { key, lastStep: step, recoveryCodes };
}

/**
 * The second step of a sign-in: the page shows "Enter the code" after the
 * password; type a fresh code from the factor. Updates factor.lastStep.
 */
export async function enterTwoStepCode(page: Page, factor: Factor, opts: { timeout?: number } = {}): Promise<void> {
  const timeout = opts.timeout ?? 60_000;
  await expect(page.getByTestId("mfa-step")).toBeVisible({ timeout });
  const { code, step } = await freshCode(factor);
  await typeCode(page, code);
  factor.lastStep = step;
}
