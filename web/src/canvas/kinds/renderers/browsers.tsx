import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useViewer } from '@/modules/compute/hooks';
import { canvasJSON } from '@/modules/work/http';
import type { KindRenderer, LiveProps, SnapshotProps } from '../contract';
import { CaptureOrCard, NotConfigured, WindowState, useConnectionUsable } from './shared';

/**
 * The browser tiers (C §3.10, R-C2): browser_embed (an iframe, anywhere,
 * after the embed check), browser_cloud (MIOSA's viewer, or needs_setup),
 * computer (M06's desktop view, or needs_setup). browser_local is the
 * Electron host in desktop/src/main/browser-view/ (C-52).
 */

export type EmbedProps = { url?: string; history?: string[] };

/** The exact sandbox an embedded page runs in (C-51): never allow-same-origin. */
export const EMBED_SANDBOX = 'allow-scripts allow-forms allow-popups';
export const EMBED_BLOCKED = "This site can't be shown in an embedded window";

/** http and https only; anything else (javascript:, data:, file:) is refused. */
export function safeEmbedUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (u.username || u.password) return null;
    return u.toString();
  } catch {
    return null;
  }
}

type Check = { embeddable: 'yes' | 'no' | 'unknown'; reason?: string };

function useEmbedCheck(url: string | null) {
  return useQuery({
    queryKey: ['canvas', 'embed-check', url ? new URL(url).origin : ''],
    queryFn: () => canvasJSON<Check>(`/embed-check?url=${encodeURIComponent(url ?? '')}`),
    enabled: !!url,
    staleTime: 10 * 60_000,
  });
}

function hostOf(url: string | null): string {
  try {
    return url ? new URL(url).host : '';
  } catch {
    return '';
  }
}

function EmbedLive({ win, level, provideSnapshot }: LiveProps<EmbedProps>) {
  const url = safeEmbedUrl(win.props.url);
  const check = useEmbedCheck(url);
  // A cross-origin page can't be pictured: its snapshot is a card (C §3.7).
  useEffect(() => provideSnapshot(() => ({ type: 'card', title: win.title || hostOf(url), host: hostOf(url) })), [provideSnapshot, win.title, url]);
  if (!win.props.url) return <WindowState title="Web page" line="No address yet." state="empty" />;
  if (!url) return <WindowState title="Web page" line="Only http and https pages can be shown." state="refused" />;
  if (check.data?.embeddable === 'no') {
    return (
      <WindowState title={hostOf(url)} line={EMBED_BLOCKED} state="blocked">
        <span className="cv-muted">Open it in the desktop app's local browser, or in a cloud browser once MIOSA is set up.</span>
      </WindowState>
    );
  }
  if (check.isPending) return <WindowState title={hostOf(url)} line="Checking the page" state="checking" />;
  return (
    <iframe
      className="cv-embed"
      title={win.title || hostOf(url)}
      src={url}
      sandbox={EMBED_SANDBOX}
      allow=""
      referrerPolicy="no-referrer"
      // credentialless: the page gets no cookies of its own origin (Chromium). React 19 knows it as a
      // boolean attribute: true renders credentialless="", an empty string renders nothing.
      {...({ credentialless: true } as Record<string, boolean>)}
      style={level === 'warm' ? { pointerEvents: 'none' } : undefined}
      data-embed
    />
  );
}

function EmbedSnapshot({ win, snapshot, level, reload }: SnapshotProps<EmbedProps>) {
  const url = safeEmbedUrl(win.props.url);
  return <CaptureOrCard snapshot={snapshot ?? { type: 'card', title: win.title || hostOf(url), host: hostOf(url) }} level={level} reload={reload} title="Web page" />;
}

/** The Add menu's address form (an embedded page, or the desktop app's local browser). */
export function EmbedAddressForm({ onOpen, label = 'Web address', action = 'Open' }: { onOpen: (url: string) => void; label?: string; action?: string }) {
  const [v, setV] = useState('');
  const url = safeEmbedUrl(/^[a-z]+:/i.test(v) ? v : `https://${v}`);
  return (
    <form
      className="cv-row"
      onSubmit={(e) => {
        e.preventDefault();
        if (url) onOpen(url);
      }}
    >
      <Input aria-label={label} placeholder="example.com" value={v} onChange={(e) => setV(e.target.value)} />
      <Button type="submit" size="sm" disabled={!url}>
        {action}
      </Button>
    </form>
  );
}

export const browserEmbedRenderer: KindRenderer<EmbedProps> = {
  kind: 'browser_embed',
  Live: EmbedLive,
  Snapshot: EmbedSnapshot,
  badge: () => ({ label: 'Web', tone: 'neutral' }),
};

// ---- MIOSA tiers: needs_setup until the connection is usable ----

function MiosaGate({ title, children }: { title: string; children: () => ReactNode }) {
  const usable = useConnectionUsable('miosa');
  if (usable === null) return <WindowState title={title} line="Checking MIOSA" state="checking" />;
  if (!usable) return <NotConfigured title={title} slug="miosa" />;
  return <>{children()}</>;
}

/** computer: M06's desktop view, its owner token re-minted before it runs out (useViewer). */
function ComputerLive({ win, level }: LiveProps) {
  return (
    <MiosaGate title="Computer">
      {() => <ComputerViewer id={win.ref?.id ?? ''} title={win.title || 'Computer'} paused={level === 'warm'} />}
    </MiosaGate>
  );
}

function ComputerViewer({ id, title, paused }: { id: string; title: string; paused: boolean }) {
  const v = useViewer(id, !!id && !paused);
  if (!id) return <WindowState title={title} line="No computer is linked to this window." state="empty" />;
  if (paused) return <WindowState title={title} line="Paused while zoomed out" state="warm" />;
  if (v.state === 'error')
    return (
      <WindowState title={title} line={v.message} state="error">
        <Button size="sm" variant="ghost" onClick={v.reconnect}>
          Reconnect
        </Button>
      </WindowState>
    );
  if (v.state !== 'ready') return <WindowState title={title} line="Opening the desktop" state="loading" />;
  return (
    <iframe
      key={v.viewer.url}
      className="cv-embed"
      title={`${title} desktop`}
      src={v.viewer.url}
      sandbox="allow-scripts allow-same-origin allow-forms allow-pointer-lock allow-popups"
      allow="clipboard-read; clipboard-write; fullscreen"
      referrerPolicy="no-referrer"
    />
  );
}

/** browser_cloud: needs MIOSA; MIOSA's browser viewer has no route on this server yet, so it says so. */
function CloudBrowserLive({ win }: LiveProps) {
  return <MiosaGate title="Cloud browser">{() => <WindowState title={win.title || 'Cloud browser'} line="Not available yet" state="unavailable" />}</MiosaGate>;
}

function cloudSnapshot(title: string) {
  return function Snapshot({ win, snapshot, level, reload }: SnapshotProps) {
    return <CaptureOrCard snapshot={snapshot} level={level} reload={reload} title={win.title || title} line="Cloud" />;
  };
}

export const browserCloudRenderer: KindRenderer = { kind: 'browser_cloud', Live: CloudBrowserLive, Snapshot: cloudSnapshot('Cloud browser'), badge: () => ({ label: 'Cloud', tone: 'neutral' }) };
export const computerRenderer: KindRenderer = { kind: 'computer', Live: ComputerLive, Snapshot: cloudSnapshot('Computer'), aspect: () => 16 / 9, badge: () => ({ label: 'Cloud', tone: 'neutral' }) };
