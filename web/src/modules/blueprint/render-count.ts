/**
 * A render counter for perf-gl (W08 §6: React commits during a pan or zoom),
 * built in only with VITE_FOS_TEST_HOOKS=1; any other build drops the body.
 * The Profiler API does nothing in a production build, and the DevTools
 * hook counts the shell's commits too, so the Blueprint counts its own.
 */
export function noteRender(where: string): void {
  if (import.meta.env.VITE_FOS_TEST_HOOKS !== '1') return;
  const w = window as unknown as { __bpRenders?: Record<string, number> };
  const r = (w.__bpRenders ??= {});
  r[where] = (r[where] ?? 0) + 1;
}
