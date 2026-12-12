import type { KindSpec, KindsRegistry } from '../types';

/**
 * Tests only: the K2 registry as a plain import. In the app the Work page
 * fetches it from `GET /api/v1/fos/canvas/kinds`; the unit tests and the
 * canvas test page read the contract file itself, so they test against the
 * real sizes and costs.
 */
import registry from '../../../../contracts/canvas/kinds.json';

export const KINDS: KindSpec[] = (registry as unknown as KindsRegistry).kinds;
