import { z } from 'zod';

/**
 * zod's JIT probe runs `new Function('')` on the first object parse. The page's
 * policy has no 'unsafe-eval' (W01-SEC-05c), so the probe is refused and logs a
 * securitypolicyviolation on every load (found by W15-04's go-served.spec.ts).
 * jitless skips the probe and parses without generated code. Imported first in
 * main.tsx, before any schema parses.
 */
z.config({ jitless: true });
