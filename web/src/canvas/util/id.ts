/**
 * UUID v7 (RFC 9562): 48 bits of Unix ms, then random bits, version 7 and
 * the RFC variant. Window, group and op ids are client-generated v7 (K1).
 * Monotonic within one ms (the random tail is bumped), so ids made in one
 * gesture sort in creation order.
 */
let lastMs = -1;
let lastTail: Uint8Array | null = null;

export function uuidv7(now: number = Date.now()): string {
  const b = new Uint8Array(16);
  if (now === lastMs && lastTail) {
    // Same ms: add one to the 74-bit tail so ids stay ordered.
    const t = lastTail.slice();
    for (let i = 15; i >= 6; i--) {
      t[i] = (t[i]! + 1) & 0xff;
      if (t[i] !== 0) break;
    }
    b.set(t.subarray(6), 6);
  } else crypto.getRandomValues(b.subarray(6));
  let ms = now;
  for (let i = 5; i >= 0; i--) {
    b[i] = ms % 256;
    ms = Math.floor(ms / 256);
  }
  b[6] = 0x70 | (b[6]! & 0x0f);
  b[8] = 0x80 | (b[8]! & 0x3f);
  lastMs = now;
  lastTail = b.slice();
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
