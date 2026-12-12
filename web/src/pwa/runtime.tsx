import * as React from 'react';
import { onlineManager, useQueryClient } from '@tanstack/react-query';
import { toast } from '@/components/ui/toast';
import { getWorkspaceId, subscribeWorkspace } from '@/api/workspace';
import { sendIdea } from './ideas';
import { outbox, type FlushReport } from './outbox';
import { persistKey, startPersistence } from './persist';
import { applyUpdate, onUpdateReady } from './register';
import { onWriteRefused, ViewOnlyError, VIEW_ONLY_MESSAGE } from './write-guard';

/** Online, as the browser reports it (the `online` and `offline` events). */
export function useOnline(): boolean {
  return React.useSyncExternalStore(
    (fn) => onlineManager.subscribe(fn),
    () => onlineManager.isOnline(),
    () => true,
  );
}

/** This user's and workspace's unsent ideas. */
export function useOutboxCount(userId: string | null, workspaceId: string | null): number {
  const [n, setN] = React.useState(0);
  React.useEffect(() => {
    if (!userId || !workspaceId) return;
    let live = true;
    const read = () => void outbox().items(userId, workspaceId).then((items) => live && setN(items.length), () => undefined);
    read();
    const off = outbox().onChange(read);
    return () => {
      live = false;
      off();
    };
  }, [userId, workspaceId]);
  return n;
}

const announced = new WeakSet<FlushReport>();

/** Tell the person what a flush did: sent ones quietly, duplicates by name (once, however many callers shared the run). */
function announce(r: FlushReport) {
  if (announced.has(r)) return;
  announced.add(r);
  if (r.sent.length) toast.success(r.sent.length === 1 ? 'Your saved idea sent.' : `Your ${r.sent.length} saved ideas sent.`);
  for (const e of r.existed) toast(`You already have this one: ${e.item.body.title}`);
}

export async function flushOutbox(userId: string, workspaceId: string): Promise<FlushReport> {
  const r = await outbox().flush(userId, workspaceId, sendIdea);
  announce(r);
  return r;
}

/**
 * The PWA's work while signed in (W14-19 to W14-21): persist the phone's
 * reads under <user>:<workspace>, flush the idea outbox when the app opens,
 * comes back online or returns to the front, and offer a new build with
 * Reload (never reloading by itself).
 */
export function PwaRuntime({ userId }: { userId: string }) {
  const qc = useQueryClient();
  const workspaceId = React.useSyncExternalStore(subscribeWorkspace, getWorkspaceId, () => null);

  React.useEffect(() => {
    if (!workspaceId) return;
    return startPersistence(qc, persistKey(userId, workspaceId));
  }, [qc, userId, workspaceId]);

  React.useEffect(() => {
    if (!workspaceId) return;
    const flush = () => {
      if (onlineManager.isOnline()) void flushOutbox(userId, workspaceId).catch(() => undefined);
    };
    flush(); // the app opened
    const onVisible = () => document.visibilityState === 'visible' && flush();
    window.addEventListener('online', flush);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('online', flush);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [userId, workspaceId]);

  React.useEffect(
    () =>
      onUpdateReady(() => {
        toast({ id: 'fos-update-ready', title: 'A new version is ready.', tone: 'accent', duration: 0, action: { label: 'Reload', onClick: applyUpdate } });
      }),
    [],
  );

  // A refused write is said once, as a toast; the caller's own promise rejecting isn't a second error.
  React.useEffect(() => {
    const quiet = (e: PromiseRejectionEvent) => {
      if (e.reason instanceof ViewOnlyError) e.preventDefault();
    };
    window.addEventListener('unhandledrejection', quiet);
    return () => window.removeEventListener('unhandledrejection', quiet);
  }, []);

  React.useEffect(() => {
    let last = 0;
    return onWriteRefused(() => {
      // Once per few seconds: a missed control tapped twice says it once.
      if (Date.now() - last < 4000) return;
      last = Date.now();
      toast({ id: 'fos-view-only', title: VIEW_ONLY_MESSAGE, tone: 'neutral' });
    });
  }, []);

  return null;
}
