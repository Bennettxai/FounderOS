import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { connectionsQuery } from '@/modules/connections/api';
import { SetupLink } from '@/modules/connections/setup-link';
import type { SnapshotProps } from '../contract';

/** An honest state inside a frame: a title, one line, and maybe an action. */
export function WindowState({ title, line, state, children }: { title: string; line: string; state: string; children?: ReactNode }) {
  return (
    <Empty inline className="cv-state" data-window-availability={state}>
      <EmptyHeader>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{line}</EmptyDescription>
      </EmptyHeader>
      {children ? <EmptyContent>{children}</EmptyContent> : null}
    </Empty>
  );
}

/** needs_setup (C §3.9): the frame stays, with Not configured and a Set up link. */
export function NotConfigured({ title, slug, line }: { title: string; slug: string; line?: string }) {
  return (
    <WindowState title={title} line={line ?? 'Not configured'} state="needs_setup">
      <SetupLink slug={slug} returnTo="/work" />
    </WindowState>
  );
}

/** Older saved cloud windows can be missing a resource reference. Offer setup before picking a resource. */
export function UnlinkedCloudWindow({ title }: { title: string }) {
  const usable = useConnectionUsable('miosa');
  if (usable === null) return <WindowState title={title} line="Checking MIOSA" state="checking" />;
  if (!usable) return <NotConfigured title={title} slug="miosa" />;
  return <WindowState title={title} line="Drag a resource from Sessions to open it on the canvas." state="empty" />;
}

/** Whether a connection is usable, from the cached catalogue (null while loading). */
export function useConnectionUsable(slug: string): boolean | null {
  const q = useQuery(connectionsQuery);
  if (!q.data) return q.isError ? false : null;
  return q.data.items.find((c) => c.slug === slug)?.usable ?? false;
}

/** The engine's last capture, or a plain card with the window's title (never a fake picture). */
export function CaptureOrCard({ snapshot, title, line, level, reload }: Pick<SnapshotProps, 'snapshot' | 'level' | 'reload'> & { title: string; line?: string }) {
  if (snapshot?.type === 'text') return <pre className="cv-snap-text">{snapshot.text}</pre>;
  if (snapshot?.type === 'image') return <img className="cv-snap-image" src={snapshot.url} alt={title} width={snapshot.w} height={snapshot.h} />;
  const card = snapshot?.type === 'card' ? snapshot : null;
  return (
    <WindowState title={card?.title || title} line={level === 'frozen' ? 'Paused to save memory. Reload shows it again; anything unsaved on the page is lost.' : (card?.host ?? card?.line ?? line ?? '')} state={level}>
      {level === 'frozen' ? (
        <button type="button" className="cv-link" onClick={reload}>
          Reload
        </button>
      ) : null}
    </WindowState>
  );
}
