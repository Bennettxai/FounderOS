import { useEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { useAppearance } from '@/components/ui/appearance';
import { toast } from '@/components/ui/toast';
import { ACCENTS, normalisePrefs, type AppearancePrefs } from '@/lib/appearance-model';
import { FOS_GROUNDS, toFosGround, toLibraryGround } from '@/app/appearance';
import { useWorkspaceId } from '@/api/workspace';
import { apiError } from './api-error';
import { pendingRequest } from './pending-api';

/**
 * Appearance persistence (SPEC §6.6). The library provider applies a change
 * at once and writes the `fos-appearance` cookie mirror that index.html's
 * pre-paint script reads. This hook adds the per-user server copy: M12's
 * `GET`/`PUT /api/v1/fos/settings/appearance` (M12 §5.2), with the ground
 * stored as `system` where the library says `auto`.
 *
 * While that route answers 404 the cookie is the only copy. Mount once, in the
 * signed-in frame. M12 can swap the store (for example to its typed client)
 * by passing its own `AppearanceStore`.
 */
export const APPEARANCE_PATH = '/api/v1/fos/settings/appearance';
export const APPEARANCE_KEY = ['settings', 'appearance'] as const;

const pref = z.enum(['auto', 'full', 'reduced']);
export const fosAppearanceSchema = z.object({
  ground: z.enum(FOS_GROUNDS),
  accent: z.enum(ACCENTS),
  transparency: pref,
  motion: pref,
});
export type FosAppearance = z.infer<typeof fosAppearanceSchema>;

export type AppearanceStore = {
  /** The saved appearance; null when the server has no store yet (route not there). */
  load: () => Promise<FosAppearance | null>;
  save: (appearance: FosAppearance) => Promise<void>;
};

export function toFosAppearance(p: AppearancePrefs): FosAppearance {
  return { ground: toFosGround(p.ground), accent: p.accent, transparency: p.transparency, motion: p.motion };
}

export function fromFosAppearance(a: FosAppearance): AppearancePrefs {
  return { ground: toLibraryGround(a.ground), accent: a.accent, transparency: a.transparency, motion: a.motion };
}

export const settingsAppearanceStore: AppearanceStore = {
  async load() {
    const res = await pendingRequest('GET', APPEARANCE_PATH);
    if (res.status === 404) return null;
    if (res.status < 200 || res.status >= 300) throw apiError(res.status, res.body, `Loading your appearance failed (HTTP ${res.status}).`);
    const parsed = fosAppearanceSchema.safeParse(res.body);
    if (!parsed.success) throw apiError(res.status, null, 'Your saved appearance came back in a shape the app does not know.');
    return parsed.data;
  },
  async save(appearance) {
    const res = await pendingRequest('PUT', APPEARANCE_PATH, appearance);
    if (res.status < 200 || res.status >= 300) throw apiError(res.status, res.body, `Saving your appearance failed (HTTP ${res.status}).`);
  },
};

const key = (a: FosAppearance) => `${a.ground}|${a.accent}|${a.transparency}|${a.motion}`;

/** Field by field, after normalising (W03-07): equal prefs mean nothing to apply. */
export function sameAppearance(a: AppearancePrefs, b: AppearancePrefs): boolean {
  return a.ground === b.ground && a.accent === b.accent && a.transparency === b.transparency && a.motion === b.motion;
}

/**
 * On load the server copy wins (it is the user's setting; the cookie only
 * mirrors it). After that, each change the user makes is saved.
 */
export function useAppearanceSync(store: AppearanceStore = settingsAppearanceStore): void {
  const { prefs, setPrefs } = useAppearance();
  // The route needs a workspace (400 workspace_required): right after sign-up the shell mounts before onboarding picks one.
  const workspaceId = useWorkspaceId();
  const server = useQuery({ queryKey: APPEARANCE_KEY, queryFn: store.load, retry: false, staleTime: 5 * 60_000, enabled: workspaceId !== null });
  const available = server.data !== undefined && server.data !== null;
  const serverKey = useRef<string | null>(null);
  const seenKey = useRef<string | null>(null);
  const current = useRef(prefs);
  useEffect(() => {
    current.current = prefs;
  }, [prefs]);

  // A server copy arrived (first load, or a `settings` event refetched it).
  // When it equals what's applied, nothing is set: a new prefs object would
  // make the provider run a Ground Shift over the whole page for no change
  // (W03-07, research 05 §1.6).
  const data = server.data;
  useEffect(() => {
    if (!data) return;
    const k = key(data);
    if (k === serverKey.current) return;
    serverKey.current = k;
    const next = normalisePrefs(fromFosAppearance(data), current.current);
    if (sameAppearance(next, current.current)) return;
    setPrefs(next);
  }, [data, setPrefs]);

  // The user changed something: save it when the server keeps a copy.
  useEffect(() => {
    const current = toFosAppearance(prefs);
    const k = key(current);
    if (k === seenKey.current) return;
    seenKey.current = k;
    if (!available || k === serverKey.current) return;
    serverKey.current = k;
    store.save(current).catch((err: unknown) => {
      serverKey.current = null;
      toast.error('Appearance not saved', { description: err instanceof Error ? err.message : String(err) });
    });
  }, [prefs, available, store]);
}
