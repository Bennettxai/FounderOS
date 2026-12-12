import { test } from '@playwright/test';
import { DESTRUCTIVE } from '../visual/probes/selectors';
import { enumerateTriggers, findTrigger } from '../visual/crawl';
import { CONTROL, MODULE_ROUTES, expectNoDenyWords, open } from './helpers';

// W12-23: the demo workspace never says what it is. Every route, and every
// surface its triggers open (W03's crawler), shows no deny-list word in its
// text, title, aria-label, placeholder or alt, the document title included.
//
// Home's "Not configured" (master §12 CR28, the media pack's Home tour) got
// past this because the suite's install had a MIOSA canary key and Usage
// asked the install, not the demo scope, whether credits were set up. The
// runner now also runs this file on an install with no service keys (the
// bare pass in run-egress-suite.mjs), where that leaning shows.
test.skip(CONTROL, 'the control run crawls a real workspace, where these words are allowed');

for (const r of MODULE_ROUTES) {
  test(`${r.title} (${r.path}) never says it`, async ({ page }) => {
    // Up to 25 surfaces, each opened from a fresh load of the route.
    test.setTimeout(300_000);
    await open(page, r.path);
    await expectNoDenyWords(page, r.path);
    const triggers = (await enumerateTriggers(page)).filter((t) => t.skip === null && !DESTRUCTIVE.test(t.name)).slice(0, 25);
    for (const t of triggers) {
      await open(page, r.path);
      if (!(await findTrigger(page, t.key))) continue;
      await page.locator('[data-vis-target]').first().click({ timeout: 5000 }).catch(() => undefined);
      await page.waitForTimeout(300);
      await expectNoDenyWords(page, `${r.path} after ${t.key}`);
      await page.keyboard.press('Escape');
    }
  });
}
