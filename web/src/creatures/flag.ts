/**
 * `FOS_INSTRUMENT` on the web (SPEC §8, CR83).
 *
 * P3's Instrument Brain and creatures build on main behind this flag. It is
 * off until Brody approves the look-dev sheet (B-06, D58); with it off the
 * app keeps 2.1's Brain and avatars. Approval flips `INSTRUMENT_DEFAULT`.
 *
 * The build reads `VITE_FOS_INSTRUMENT` (`on` or `off`) from the repo's
 * `.env` or the environment, like every other `VITE_` setting. A test build
 * (`VITE_FOS_TEST_HOOKS=1`) may also flip it per page with
 * `localStorage['fos.instrument'] = 'on' | 'off'`, so one build can run both
 * sides of the flag; a production build ignores that key.
 */
export const INSTRUMENT_DEFAULT = false;

const BUILD: string | undefined = import.meta.env.VITE_FOS_INSTRUMENT;

let override: boolean | null = null;

function fromStorage(): boolean | null {
  if (import.meta.env.VITE_FOS_TEST_HOOKS === '1') {
    try {
      const v = globalThis.localStorage?.getItem('fos.instrument');
      if (v === 'on') return true;
      if (v === 'off') return false;
    } catch {
      // storage blocked: fall through to the build value
    }
  }
  return null;
}

/** Whether the Instrument and creatures are on. */
export function instrumentOn(): boolean {
  if (override !== null) return override;
  const stored = fromStorage();
  if (stored !== null) return stored;
  if (BUILD === 'on') return true;
  if (BUILD === 'off') return false;
  return INSTRUMENT_DEFAULT;
}

/** Unit tests only: force the flag (null restores the build value). */
export function setInstrumentForTests(v: boolean | null): void {
  override = v;
}
