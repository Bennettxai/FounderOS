/**
 * The kept Calendar's layout state (W09-09, W16 §3.6): the fixture library on
 * November 2026, as the 2.0 baseline was measured
 * (records/kept/studio-calendar.json, scripts/fos/parity/founderos-2.0-regions.json).
 * The Studio module's own states are in ./studio.ts.
 */
import type { LayoutState } from '../layout/harness/states';
import { studioLibrary } from '../studio-helpers';

export const layoutStates: Record<string, LayoutState> = {
  ready: { api: studioLibrary(), path: '/studio/calendar?month=2026-11' },
};
