/**
 * pngjs as Playwright ships it: `playwright-core/lib/utilsBundle` is an
 * exported subpath of playwright-core (the version @playwright/test pins), so
 * the harness decodes screencast frames without a new dependency.
 */
declare module 'playwright-core/lib/utilsBundle' {
  type Image = { width: number; height: number; data: Buffer };
  interface PNGClass {
    new (opts: { width: number; height: number }): Image;
    sync: { read(buffer: Buffer): Image; write(png: Image): Buffer };
  }
  export const PNG: PNGClass;
}
