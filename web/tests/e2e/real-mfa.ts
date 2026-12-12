import crypto from 'node:crypto';
import type { APIRequestContext } from '@playwright/test';

/**
 * W01-SEC-06b (master D26) for the specs that run a real Go server: a
 * workspace owner must set up two-step sign-in before any workspace route
 * answers. These compute the authenticator app's code the way an app does
 * (RFC 6238: SHA-1, 30 seconds, 6 digits).
 */
export function totp(base32: string, at = Date.now()): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const c of base32.replace(/\s+/g, '').toUpperCase()) bits += alphabet.indexOf(c).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const mac = crypto.createHmac('sha1', key).update(counter).digest();
  const off = mac[mac.length - 1]! & 0x0f;
  const bin = ((mac[off]! & 0x7f) << 24) | (mac[off + 1]! << 16) | (mac[off + 2]! << 8) | mac[off + 3]!;
  return String(bin % 1_000_000).padStart(6, '0');
}

/** Turn on two-step sign-in for the signed-in account of api, through the API. */
export async function enrolMfa(api: APIRequestContext, headers: Record<string, string>): Promise<void> {
  const begin = await api.post('/api/v1/fos/account/mfa/totp', { headers: { ...headers, 'Content-Type': 'application/json' }, data: {} });
  if (begin.status() !== 200) throw new Error(`start MFA: ${begin.status()} ${await begin.text()}`);
  const { secret } = (await begin.json()) as { secret: string };
  const confirm = await api.post('/api/v1/fos/account/mfa/totp/confirm', { headers: { ...headers, 'Content-Type': 'application/json' }, data: { code: totp(secret) } });
  if (confirm.status() !== 200) throw new Error(`confirm MFA: ${confirm.status()} ${await confirm.text()}`);
}
