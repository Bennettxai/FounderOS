import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { MODES } from './modes';
import { phoneRoutes } from './routes';

// W14-02: the phone rules on every route in the route tree, at the project's
// width (390 and 430), light and dark:
// - every interactive element is at least 44 x 44 px (an inline link inside
//   running text is the exception; a small switch or checkbox counts its row);
// - inputs have a computed font size of 16 px or more (no zoom on focus in iOS);
// - nothing scrolls sideways;
// - no control only shows on hover (a drawn control is never transparent).

type Finding = { rule: string; what: string };

async function audit(page: Page): Promise<Finding[]> {
  return page.evaluate(() => {
    const out: { rule: string; what: string }[] = [];
    const name = (el: Element) => {
      const t = (el.getAttribute('aria-label') || (el as HTMLElement).innerText || el.getAttribute('placeholder') || el.getAttribute('name') || '').trim().replace(/\s+/g, ' ').slice(0, 40);
      const id = el.getAttribute('data-testid');
      return `${el.tagName.toLowerCase()}${id ? `[${id}]` : ''} "${t}"`;
    };
    const shown = (el: Element) => {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
      if (el.closest('[aria-hidden="true"], [hidden], .sr-only, [inert]')) return false;
      const cs = getComputedStyle(el);
      return cs.visibility !== 'hidden' && cs.display !== 'none';
    };
    const opacity = (el: Element) => {
      let o = 1;
      for (let e: Element | null = el; e; e = e.parentElement) o *= Number(getComputedStyle(e).opacity);
      return o;
    };
    // Horizontal scroll.
    const doc = document.scrollingElement ?? document.documentElement;
    if (doc.scrollWidth > window.innerWidth + 1) {
      const wide = [...document.querySelectorAll('main *, body > div *')]
        .filter((e) => {
          const r = e.getBoundingClientRect();
          return r.right > window.innerWidth + 1 && r.width > 0 && !e.closest('[data-slot="scroll-area-viewport"], [role="tablist"], table, pre, [style*="overflow"]');
        })
        .slice(0, 3)
        .map(name);
      out.push({ rule: 'no horizontal scroll', what: `scrollWidth ${doc.scrollWidth} > ${window.innerWidth}: ${wide.join(', ')}` });
    }
    const interactive = [
      ...document.querySelectorAll(
        'button, a[href], input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="tab"], [role="link"], [role="menuitem"], [role="option"], [role="combobox"], [role="switch"], [role="checkbox"], [role="radio"], [contenteditable="true"]',
      ),
    ].filter(shown);
    for (const el of interactive) {
      const r = el.getBoundingClientRect();
      // An inline link in running text.
      if (el.tagName === 'A' && el.closest('p, li > span, figcaption, td') && getComputedStyle(el).display === 'inline') continue;
      // A disabled control isn't a target.
      if ((el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true') continue;
      // A scroll area's thumb is not a tap target.
      if (el.closest('[data-slot="scroll-area-scrollbar"]')) continue;
      // Content drawn on a zoomed canvas (the Blueprint fits its world to the width; W14 §4.1 "wide canvases fit the width").
      if (el.closest('[data-testid="bp-canvas"]')) continue;
      // Layout size, not the painted box: an arriving card's rise animation scales its contents for a moment.
      const he = el as HTMLElement;
      let target = typeof he.offsetWidth === 'number' ? ({ width: he.offsetWidth, height: he.offsetHeight } as DOMRect) : r;
      const role = el.getAttribute('role');
      const toggle = role === 'switch' || role === 'checkbox' || role === 'radio' || (el as HTMLInputElement).type === 'checkbox' || (el as HTMLInputElement).type === 'radio';
      if (toggle) {
        const row = el.closest('label, [data-slot="field"], [data-slot="switch-label"], [data-slot="checkbox-label"], [data-slot="radio-group-label"]');
        if (row) target = { width: (row as HTMLElement).offsetWidth, height: (row as HTMLElement).offsetHeight } as DOMRect;
        // The phone's hit area: phone.css extends a small toggle's ::before to 44 x 44.
        const before = getComputedStyle(el, '::before');
        if (before.content !== 'none' && before.position === 'absolute') target = { ...target, width: Math.max(target.width, 44), height: Math.max(target.height, 44) } as DOMRect;
      }
      if (Math.round(target.width) < 44 || Math.round(target.height) < 44) out.push({ rule: 'target 44 x 44', what: `${name(el)} ${Math.round(target.width)}x${Math.round(target.height)}` });
      // On screen yet transparent: shown only by a hover. (Below the fold, a section may not have risen in yet.)
      if (r.bottom > 0 && r.top < window.innerHeight && opacity(el) < 0.05) out.push({ rule: 'no hover-only control', what: name(el) });
    }
    for (const el of document.querySelectorAll('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="range"]), textarea, select, [contenteditable="true"]')) {
      if (!shown(el)) continue;
      const fs = parseFloat(getComputedStyle(el).fontSize);
      if (fs < 16) out.push({ rule: 'input 16 px', what: `${name(el)} ${fs}px` });
    }
    return out;
  });
}

// The filled-in ids that match nothing answer 404 (each route's not-found state).
test.use({
  expectedHttpErrors: [
    '/api/v1/fos/compute/computers/c-missing',
    '/api/v1/fos/skills/missing-skill',
    '/api/v1/fos/studio/edits/e-missing',
    '/api/v1/fos/studio/styles/e-missing',
    '/api/v1/fos/threads/thread-missing',
  ],
});

for (const route of phoneRoutes()) {
  test(`phone rules on ${route}`, async ({ page }) => {
    test.setTimeout(60_000);
    const findings: string[] = [];
    for (const mode of MODES) {
      await page.emulateMedia({ colorScheme: mode });
      await page.goto(route);
      await expect(page.locator('main [data-slot="page"], main [data-slot="phone-frame"] , [data-slot="phone-frame"] main > *').first()).toBeVisible();
      // Let the screen's first reads settle (skeletons give way to content).
      await page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => undefined);
      await page.waitForTimeout(300);
      for (const f of await audit(page)) findings.push(`${mode}: ${f.rule}: ${f.what}`);
    }
    expect([...new Set(findings)], `phone rules on ${route}`).toEqual([]);
  });
}
