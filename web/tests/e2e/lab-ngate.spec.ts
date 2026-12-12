import { expect, test } from './fixtures';
import { LAB_IDS, labOptions } from './lab-helpers';
import { labWorld } from './mocks/lab';

/**
 * M03-U09, the n-gates (§3.0): a number with fewer than 5 posts behind it is
 * "not enough yet". On the thin world, no digit renders inside any element
 * bound to a Num whose value is null, on any route or the post sheet.
 */
type Num = { value: number | null; n: number; text: string };
const isNum = (x: unknown): x is Num => Boolean(x) && typeof x === 'object' && 'value' in (x as object) && 'n' in (x as object) && 'text' in (x as object);
function nullNums(x: unknown, out: Num[] = []): Num[] {
  if (isNum(x)) {
    if (x.value === null) out.push(x);
  } else if (Array.isArray(x)) for (const v of x) nullNums(v, out);
  else if (x && typeof x === 'object') for (const v of Object.values(x)) nullNums(v, out);
  return out;
}

test('the thin world gates its numbers server-side: every null Num says so without a digit', () => {
  const w = labWorld('thin');
  const gated = nullNums(w.pages);
  expect(gated.length).toBeGreaterThan(0);
  for (const n of gated) expect(n.text, JSON.stringify(n)).not.toMatch(/\d/);
});

test.describe('thin world', () => {
  test.use({ apiOptions: labOptions({ world: 'thin' }) });

  for (const [path, ready] of [
    ['/lab', 'lab-today'],
    ['/lab/radar', 'lab-radar'],
    ['/lab/breakouts', 'lab-breakouts'],
    ['/lab/playbook', 'lab-playbook'],
    ['/lab/ideas', 'lab-ideas'],
    ['/lab/ledger', 'lab-ledger'],
    [`/lab?post=${LAB_IDS.post1}`, 'sheet-post'],
  ] as const) {
    test(`${path}: no digit inside a gated number`, async ({ page }) => {
      await page.goto(path);
      await expect(page.getByTestId(ready)).toBeVisible();
      const gated = page.locator('[data-num="none"]');
      if (path === '/lab') await expect(gated.first()).toBeVisible();
      for (const el of await gated.all()) expect((await el.innerText()).trim(), 'a gated number').not.toMatch(/\d/);
    });
  }
});
