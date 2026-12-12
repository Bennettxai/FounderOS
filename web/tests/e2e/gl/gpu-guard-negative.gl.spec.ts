import { chromium, expect, test } from '@playwright/test';
import { guardProblems, readGpu, requireChrome } from './gl-helpers';

/**
 * W06-01: the guard itself is tested. The bundled headless shell (no
 * channel, no GPU flags) renders WebGL on SwiftShader, so the same guard
 * must fail there.
 */
test.beforeAll(() => requireChrome());

test('the GPU guard fails in the bundled headless shell', async () => {
  // Explicit defaults: the runner would otherwise lend this launch perf-gl's channel and GPU flags.
  const shell = await chromium.launch({ headless: true, channel: undefined, args: [] });
  try {
    const page = await shell.newPage();
    await page.goto('about:blank');
    const g = await readGpu(page);
    console.log(`bundled shell ${shell.version()}: ${g.renderer || 'no WebGL2'}`);
    const problems = guardProblems(g);
    expect(problems.length, `the guard passed a software renderer: ${g.renderer}`).toBeGreaterThan(0);
    expect(problems.some((p) => p.startsWith('software renderer') || p === 'no WebGL2')).toBe(true);
  } finally {
    await shell.close();
  }
});
