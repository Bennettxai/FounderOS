import * as React from 'react';
import { useNavigate } from '@tanstack/react-router';

/** The search params every Studio route shares (§3.1): the sheet, its tab, and ?about=. */
export type StudioSearch = { sheet?: string; tab?: string; about?: string };

/** Open or close a sheet over the current Studio route (deep-linkable; Back closes it). */
export function useSheet() {
  const navigate = useNavigate();
  return React.useCallback(
    (sheet: string | null, extra: Record<string, string | undefined> = {}) =>
      void navigate({ to: '.', search: ((s: Record<string, unknown>) => ({ ...s, sheet: sheet ?? undefined, ...(sheet ? extra : { tab: undefined }) })) as never }),
    [navigate],
  );
}
