// The spec helpers' TOTP against RFC 6238's SHA-1 test vectors (Appendix B),
// the same vectors the server's TestTOTPVectors checks, so a spec's code is
// the code the server expects.

import assert from "node:assert/strict";
import { test } from "node:test";
import { base32Decode, freshCode, totp, totpStep } from "./mfa";

// "12345678901234567890" in base32.
const KEY = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

test("RFC 6238 SHA-1 vectors, 8 and 6 digits", () => {
  const vectors: [number, string][] = [
    [59, "94287082"],
    [1111111109, "07081804"],
    [1111111111, "14050471"],
    [1234567890, "89005924"],
    [2000000000, "69279037"],
    [20000000000, "65353130"],
  ];
  for (const [t, want] of vectors) {
    assert.equal(totp(KEY, t * 1000, 8), want, `T=${t}`);
    assert.equal(totp(KEY, t * 1000), want.slice(2), `T=${t}, 6 digits`);
  }
});

test("the setup key as the page shows it, in groups of four", () => {
  assert.deepEqual(base32Decode("GEZD GNBV GY3T QOJQ GEZD GNBV GY3T QOJQ"), Buffer.from("12345678901234567890"));
  assert.throws(() => base32Decode("GEZD1"), /not a base32/);
});

test("a fresh code is for a step after the last one used", async () => {
  const now = totpStep();
  const { step, code } = await freshCode({ key: KEY, lastStep: now - 1 });
  assert.ok(step >= now);
  assert.match(code, /^\d{6}$/);
});
