import { useQueries } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { onFosEvent } from '@/api/events';
import { createEngine, registerRenderer, resolveBudgets, type CanvasEngine, type SpaceSettings } from '@/canvas';
import { registerCRenderers } from '@/canvas/kinds/renderers';
import { registerTerminalRenderers } from '@/modules/terminals/window/terminal-window';
import { agentsRenderer } from '@/modules/agents/windows/agents-window';
import { RestTransport } from '@/canvas/sync/rest';
import { useLocalOperator } from '@/lib/launch';
import { configQuery, kindsQuery, putViewport, stateQuery, viewportQuery, type View, type Viewport } from './api';
import { canvasFetch } from './http';

// C's renderers and T's terminal_local and terminal_cloud (T-21), registered
// once when Work's code loads. Never during a render: the Add window menu
// subscribes to the registry, and a registration inside WorkSpace's render
// would update it mid-render.
registerCRenderers();
registerTerminalRenderers();
registerRenderer(agentsRenderer);

/** How long the camera must rest before the viewport is saved (C §3.12). */
export const VIEWPORT_DEBOUNCE_MS = 1000;

export type Session = { engine: CanvasEngine; view: View; viewport: Viewport } | { error: Error } | null;

/**
 * One open space: its kinds, budgets, state and the member's viewport,
 * mounted in an engine that saves through RestTransport (C-82). The camera
 * is saved per member a second after it settles; it is never an op.
 */
export function useSpaceSession(spaceId: string | null, settings?: Partial<SpaceSettings>): Session {
  const { operator, pending } = useLocalOperator();
  const qs = useQueries({
    queries: [kindsQuery, configQuery, { ...stateQuery(spaceId ?? ''), enabled: !!spaceId }, { ...viewportQuery(spaceId ?? ''), enabled: !!spaceId }],
  });
  const [kinds, config, state, viewport] = qs;
  const error = qs.find((q) => q.error)?.error ?? null;
  // The engine captures operator access once, so let the Electron check finish first.
  const ready = !!(!pending && spaceId && kinds.data && config.data && state.data && viewport.data);

  const engine = useMemo(() => {
    if (!ready) return null;
    const transport = new RestTransport(spaceId!, { fetch: (u, i) => canvasFetch(u, i), onCanvasEvent: (cb) => onFosEvent('canvas', (e) => cb(e.data as { space_id: string; seq: number })) }, { seq: state.data!.seq });
    return createEngine({
      spaceId: spaceId!,
      transport,
      kinds: kinds.data!.kinds,
      budgets: resolveBudgets(config.data!.budgets),
      windows: state.data!.windows,
      groups: state.data!.groups,
      seq: state.data!.seq,
      // The space's own grid, snap and background (C-16): a space saved with snap off opens with it off.
      settings,
      camera: { x: viewport.data!.x, y: viewport.data!.y, zoom: viewport.data!.zoom },
      operator,
    });
    // One engine per space mount; later state arrives through the transport.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, spaceId]);

  useEffect(() => {
    if (!engine || !spaceId) return;
    let t: ReturnType<typeof setTimeout> | null = null;
    const off = engine.camera.subscribe((c) => {
      if (t) clearTimeout(t);
      t = setTimeout(() => void putViewport(spaceId, { x: c.x, y: c.y, zoom: c.zoom, view: currentView(), focus_window_id: engine.getUi().focusedId }).catch(() => undefined), VIEWPORT_DEBOUNCE_MS);
    });
    return () => {
      off();
      if (t) clearTimeout(t);
      engine.transport.close?.();
      engine.dispose();
    };
  }, [engine, spaceId]);

  const [view] = useState<View>(viewport.data?.view ?? 'space');
  if (error) return { error: error as Error };
  if (!engine || !viewport.data) return null;
  return { engine, view, viewport: viewport.data };
}

/** The view lives in the URL (?view=); the viewport save reads it there. */
export function currentView(): View {
  const v = new URLSearchParams(window.location.search).get('view');
  return v === 'grid' || v === 'focus' || v === 'chat' ? v : 'space';
}
