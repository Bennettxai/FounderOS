import { withCanvas } from '../mocks/canvas';
import { win } from './helpers';

/**
 * C-41: /work in the honesty runner (SPEC §6.7). With every connection Not
 * set up, the canvas fixture's MIOSA windows (a computer, a cloud browser and
 * a cloud terminal) keep their frames and show Not configured with a Set up
 * link to /connections#miosa, and no number renders inside them. The top
 * bar's window count and the zoom pill are the canvas's own numbers, not a
 * connection's, so only the windows' content is number-free.
 */
export const CANVAS_HONESTY_WINDOWS = [
  win('computer', { x: 20, y: 20, w: 480, h: 300 }),
  win('browser_cloud', { x: 520, y: 20, w: 480, h: 300 }),
  win('terminal_cloud', { x: 20, y: 340, w: 480, h: 280 }),
];

export const CANVAS_HONESTY_OPTIONS = withCanvas({ windows: CANVAS_HONESTY_WINDOWS }, { connections: 'not_set_up', unread: null });

export const CANVAS_HONESTY_CASES = [
  {
    path: '/work',
    sources: ['miosa' as const],
    numberFree: ['computer', 'browser_cloud', 'terminal_cloud'].map((k) => `[data-window][data-kind="${k}"] [data-window-content]`).join(', '),
    ready: '[data-canvas-stage] [data-window]',
  },
];
