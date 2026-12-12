/**
 * Imported first by everything that loads the e2e mocks: the API they answer
 * is a dead port (W03-09, §9), set before `mock-api.ts` reads it.
 */
process.env.FOS_E2E_API_URL ??= 'http://127.0.0.1:8899';

export const VISUAL_PORT = Number(process.env.FOS_VISUAL_PORT || 5390);
/** Where the web app is served: the preview server, or (the packaged run) serve-dist. */
export const VISUAL_BASE_URL = process.env.FOS_VISUAL_BASE_URL ?? `http://127.0.0.1:${VISUAL_PORT}`;
export const VISUAL_API_URL = process.env.FOS_E2E_API_URL;

/**
 * W14-04: FOS_VISUAL_PHONE=390 (or 430) runs the harness at that phone width
 * (height 844 or 932), touch and mobile, device scale 3, so the phone shell
 * and the phone layouts are what's probed.
 */
const phoneWidth = Number(process.env.FOS_VISUAL_PHONE || 0);
export const VISUAL_VIEWPORT = phoneWidth ? { width: phoneWidth, height: phoneWidth >= 430 ? 932 : 844 } : { width: 1400, height: 900 };
export const VISUAL_DEVICE = phoneWidth ? { deviceScaleFactor: 3, isMobile: true, hasTouch: true } : { deviceScaleFactor: 2, isMobile: false, hasTouch: false };
/** FOS_VISUAL_ONLY: a comma-separated list of route patterns to probe (all when unset). */
export const VISUAL_ONLY: string[] | null = process.env.FOS_VISUAL_ONLY ? process.env.FOS_VISUAL_ONLY.split(',').map((s) => s.trim()).filter(Boolean) : null;
