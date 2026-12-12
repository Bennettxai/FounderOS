import { LiveBudgets } from './budgets';
import file from './budgets.json';

/**
 * Budgets compiled in, and the test-only override (C §3.7, C-32). The P0
 * sweep's numbers (`budgets.json`) are bundled with the app. The server's
 * `FOS_CANVAS_BUDGETS` override reaches the client through
 * `GET /api/v1/fos/canvas/config` as `budgets`; `resolveBudgets` takes that
 * value and returns it when it is valid, or the compiled budgets when it is
 * missing or invalid. An invalid override is ignored and logged once.
 */
export const COMPILED_BUDGETS: LiveBudgets = LiveBudgets.parse(file.budgets);

let warned = false;

export function resolveBudgets(override: unknown, log: (msg: string) => void = (m) => console.warn(m)): LiveBudgets {
  if (override === undefined || override === null) return COMPILED_BUDGETS;
  const r = LiveBudgets.safeParse(override);
  if (r.success) return r.data;
  if (!warned) {
    warned = true;
    log(`canvas: the FOS_CANVAS_BUDGETS override is invalid and was ignored (${r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')})`);
  }
  return COMPILED_BUDGETS;
}

/** Tests only: forget that the invalid override was already logged. */
export const _resetWarned = (): void => {
  warned = false;
};

/** `GET /canvas/config` as the client reads it: `{budgets, max_windows}`. */
export async function loadBudgets(fetchConfig: () => Promise<{ budgets?: unknown } | null>): Promise<LiveBudgets> {
  try {
    const cfg = await fetchConfig();
    return resolveBudgets(cfg?.budgets);
  } catch {
    return COMPILED_BUDGETS;
  }
}
