// When a packaged FounderOS starts its bundled OptimalEngine (see manager.ts):
// with the local Go server (FOUNDEROS_ENABLE_LOCAL_BACKEND=1), its only
// consumer, or on its own with FOUNDEROS_BUNDLED_ENGINE=1. FOUNDEROS_BUNDLED_ENGINE=0
// keeps it off. Never in development, where the dev stack runs its own engine.
export function shouldStartBundledEngine(
  env: NodeJS.ProcessEnv,
  isPackaged: boolean,
): boolean {
  if (!isPackaged) return false;
  if (env.FOUNDEROS_BUNDLED_ENGINE === "0") return false;
  return (
    env.FOUNDEROS_BUNDLED_ENGINE === "1" ||
    env.FOUNDEROS_ENABLE_LOCAL_BACKEND === "1"
  );
}
