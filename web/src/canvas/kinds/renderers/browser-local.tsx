import { useEffect, useRef, useState } from 'react';
import { registerWindowMenuItem } from '../registry';
import type { KindRenderer, LiveProps, SnapshotProps } from '../contract';
import { activeEngine } from '../../active';
import { CaptureOrCard, WindowState } from './shared';

/**
 * browser_local (C §3.10 tier 2, C-52): the owner's own signed-in browser,
 * an Electron WebContentsView on S's partition, operator only and never
 * shareable. The page tells main where the frame is each frame; main shows
 * the native view only when this window is focused, the canvas is at zoom 1
 * and nothing drags, one view at a time. Otherwise the frame shows a capture
 * (main takes one at most every 2 s). A bounds call goes only when the rect,
 * zoom, focus or drag changed (one in flight at a time), or once a second
 * while hidden.
 */

type BrowserView = {
  open: (windowId: string, url: string) => Promise<{ ok: boolean; reason?: string }>;
  bounds: (windowId: string, s: { rect: { x: number; y: number; w: number; h: number } | null; zoom: number; focused: boolean; dragging: boolean }) => Promise<{ live: boolean }>;
  hide: (windowId: string) => Promise<unknown>;
  capture: (windowId: string) => Promise<{ url: string; w: number; h: number } | null>;
  close: (windowId: string) => Promise<unknown>;
};
type Fos = { browserView?: BrowserView; browserLocal?: { clearData: () => Promise<{ ok: true }> } };

const fos = (): Fos | null => (typeof window !== 'undefined' ? ((window as unknown as { fos?: Fos }).fos ?? null) : null);

function LocalLive({ win, active, provideSnapshot }: LiveProps<{ url?: string }>) {
  const host = useRef<HTMLDivElement>(null);
  const [refused, setRefused] = useState(false);
  // Whether main shows the native view over this frame now; when it doesn't, the frame shows its last capture.
  const [live, setLive] = useState(false);
  const [shot, setShot] = useState<{ url: string; w: number; h: number } | null>(null);
  const bv = fos()?.browserView;
  useEffect(() => {
    if (!bv || !win.props.url) return;
    void bv.open(win.id, win.props.url).then((r) => setRefused(!r.ok));
  }, [bv, win.id, win.props.url]);
  useEffect(() => {
    if (!bv) return;
    let raf = 0;
    let busy = false;
    let wasLive = false;
    let lastKey = '';
    let lastAt = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      if (busy) return;
      const e = activeEngine();
      const el = host.current;
      const r = el?.getBoundingClientRect();
      const state = {
        rect: r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null,
        zoom: e?.camera.get().zoom ?? 0,
        focused: active,
        dragging: e?.getUi().interacting ?? true,
      };
      // Only what changed goes to main, plus a beat every second while hidden (for a fresh capture).
      const key = JSON.stringify(state);
      const t = performance.now();
      if (key === lastKey && (wasLive || t - lastAt < 1000)) return;
      lastKey = key;
      lastAt = t;
      busy = true;
      void bv
        .bounds(win.id, state)
        .then(async (b) => {
          wasLive = b.live;
          setLive(b.live);
          // Hidden: main captures at most once every 2 s; the frame shows the newest.
          if (!b.live) {
            const c = await bv.capture(win.id);
            if (c) setShot((s) => (s?.url === c.url ? s : c));
          }
        })
        .catch(() => undefined)
        .finally(() => {
          busy = false;
        });
    };
    raf = requestAnimationFrame(tick);
    const off = provideSnapshot(async () => {
      const c = await bv.capture(win.id);
      return c ? { type: 'image', url: c.url, w: c.w, h: c.h } : null;
    });
    return () => {
      cancelAnimationFrame(raf);
      off();
      void bv.hide(win.id);
    };
  }, [bv, win.id, active, provideSnapshot]);
  if (!bv) return <WindowState title="Local browser" line="Runs only in the desktop app on the owner's Mac" state="operator_only" />;
  if (!win.props.url) return <WindowState title="Local browser" line="No address yet." state="empty" />;
  if (refused) return <WindowState title="Local browser" line="Only http and https pages can be opened." state="refused" />;
  return (
    <div ref={host} className="h-full w-full" data-browser-local-host data-live={live ? '' : undefined}>
      {live ? null : shot ? (
        <img className="cv-snap-image" src={shot.url} alt={`${win.title || 'Local browser'}, last seen`} data-browser-local-capture />
      ) : (
        <WindowState title={win.title || 'Local browser'} line={active ? 'Shows live at 100% zoom' : 'Click to use this page'} state="hidden" />
      )}
    </div>
  );
}

function LocalSnapshot({ win, snapshot, level, reload }: SnapshotProps<{ url?: string }>) {
  return <CaptureOrCard snapshot={snapshot} level={level} reload={reload} title={win.title || 'Local browser'} />;
}

export const browserLocalRenderer: KindRenderer<{ url?: string }> = {
  kind: 'browser_local',
  Live: LocalLive,
  Snapshot: LocalSnapshot,
  badge: () => ({ label: 'Local', tone: 'neutral' }),
};

/** The coordinator's ruling: "Clear local browser data" lives in a browser_local window's ··· menu (operator only). */
export function registerClearLocalBrowserData(): () => void {
  return registerWindowMenuItem({
    id: 'browser-local.clear-data',
    label: 'Clear local browser data',
    when: (w) => w.kind === 'browser_local',
    disabledReason: () => (fos()?.browserLocal ? null : "Runs only in the desktop app on the owner's Mac"),
    onSelect: () => void fos()?.browserLocal?.clearData(),
    variant: 'danger',
  });
}
