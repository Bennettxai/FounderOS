import type { Page } from '@playwright/test';

/**
 * Holds one GET until the test calls release: the loading state is asserted
 * while the response is provably still pending, with no timer involved. It
 * is registered after the mocks, so it sees the request first, then hands it
 * on to them.
 */
export async function holdGet(page: Page, pathname: string): Promise<() => void> {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  await page.route(
    (u) => u.pathname === pathname,
    async (route) => {
      if (route.request().method() === 'GET') await held;
      return route.fallback();
    },
  );
  return release;
}
