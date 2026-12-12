import { useQuery } from '@tanstack/react-query';
import { instrumentFlagLocal } from '@/instrument/flag';
import { prefsQuery } from '@/instrument/api/prefs';

/**
 * Whether the /brain page draws the Instrument (SPEC CR83): a local answer
 * (test builds, the build flag), else the server's FOS_INSTRUMENT on the
 * prefs route. Null while the server is asked, so neither stage flashes.
 * Kept out of the Instrument's chunk, so the 2.1 page never loads it.
 */
export function useInstrumentOn(): boolean | null {
  const local = instrumentFlagLocal();
  const prefs = useQuery({ ...prefsQuery, enabled: local === null });
  if (local !== null) return local;
  if (prefs.isPending) return null;
  return prefs.data?.instrument === 'on';
}
