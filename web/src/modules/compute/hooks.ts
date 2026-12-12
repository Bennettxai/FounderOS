import { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSession } from '@/lib/session';
import { useSystemStatus } from '@/lib/system';
import { useCurrentWorkspace } from '@/lib/workspaces';
import { membersQuery } from '@/modules/settings/api';
import {
  catalogQuery,
  computeKeys,
  computerQuery,
  computersQuery,
  confirmDetail,
  createComputer,
  deleteComputer,
  fetchViewer,
  filesQuery,
  historyQuery,
  importQuery,
  newKey,
  pickerQuery,
  runAction,
  summaryQuery,
  type ActionOpts,
  type Computer,
  type ConfirmDetail,
  type CreateBody,
  type LifecycleAction,
  type ListFilter,
  type PickerParams,
  type Viewer,
} from './api';

/**
 * The M06 hooks (M06-U01). Keys start with 'compute', so the `compute` topic
 * on the workspace stream invalidates them; nothing here polls.
 */
export function useComputers(filter: ListFilter = {}) {
  return useQuery(computersQuery(filter));
}

export function useComputer(id: string) {
  return useQuery(computerQuery(id));
}

export function useComputeSummary() {
  return useQuery(summaryQuery);
}

export function useComputerPicker(params: PickerParams = {}) {
  return useQuery(pickerQuery(params));
}

export type ViewerState = { state: 'idle' } | { state: 'loading' } | { state: 'ready'; viewer: Viewer } | { state: 'error'; message: string };

/** The current time, ticking every `ms` (for "2 h left" style text). */
export function useNow(ms = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/**
 * The live desktop link (§6.3). It fetches a fresh link when enabled, then
 * again at renew_at and swaps it in without a reload. Links are never cached.
 */
export function useViewer(id: string, enabled: boolean, now: () => number = Date.now): ViewerState & { reconnect: () => void } {
  const [gen, setGen] = useState(0);
  const key = `${id}:${gen}`;
  const [st, setSt] = useState<{ key: string; value: ViewerState } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const load = () => {
      fetchViewer(id).then(
        (v) => {
          if (!live) return;
          setSt({ key, value: { state: 'ready', viewer: v } });
          const wait = Math.max(1000, Date.parse(v.renew_at) - now());
          timer.current = setTimeout(load, wait);
        },
        (e: unknown) => {
          if (live) setSt({ key, value: { state: 'error', message: e instanceof Error ? e.message : 'The desktop link failed.' } });
        },
      );
    };
    load();
    return () => {
      live = false;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [id, enabled, key, now]);
  const reconnect = useCallback(() => setGen((g) => g + 1), []);
  const value: ViewerState = !enabled ? { state: 'idle' } : st && st.key === key ? st.value : { state: 'loading' };
  return { ...value, reconnect };
}

export type PendingConfirm = { id: string; action: LifecycleAction | 'delete' | 'create'; detail: ConfirmDetail; ttlSec?: number; opts?: ActionOpts };

/**
 * A lifecycle action with the 412 flow: `ask` sends the probe; a 412 becomes
 * `pending` (the dialog shows its statement); `confirm` sends the confirmed
 * call with the token and a fresh Idempotency-Key.
 */
export function useComputeAction() {
  const qc = useQueryClient();
  const [pending, setPending] = useState<PendingConfirm | null>(null);
  const [error, setError] = useState<string | null>(null);
  const done = () => qc.invalidateQueries({ queryKey: computeKeys.all });
  const probe = useMutation({
    mutationFn: (v: { id: string; action: LifecycleAction | 'delete'; ttlSec?: number; opts?: ActionOpts }) =>
      v.action === 'delete' ? deleteComputer(v.id) : runAction(v.id, v.action, { ...v.opts, ttlSec: v.ttlSec, key: newKey() }),
    onSuccess: () => void done(),
  });
  const ask = useCallback(
    async (id: string, action: LifecycleAction | 'delete', ttlSec?: number, opts?: ActionOpts) => {
      setError(null);
      try {
        await probe.mutateAsync({ id, action, ttlSec, opts });
      } catch (e) {
        const d = confirmDetail(e);
        if (d) setPending({ id, action, detail: d, ttlSec, opts });
        else setError(e instanceof Error ? e.message : 'That failed.');
      }
    },
    [probe],
  );
  const confirm = useCallback(async () => {
    if (!pending) return;
    try {
      if (pending.action === 'delete') await deleteComputer(pending.id, pending.detail.confirm_token);
      else if (pending.action !== 'create') await runAction(pending.id, pending.action, { ...pending.opts, confirmToken: pending.detail.confirm_token, ttlSec: pending.ttlSec, key: newKey() });
      setPending(null);
      await done();
    } catch (e) {
      // A changed rate means a new statement: show it instead.
      const d = confirmDetail(e);
      if (d) {
        setPending({ ...pending, detail: d });
        throw new Error('The cost changed. Check the new statement.', { cause: e });
      }
      throw e;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- done reads the stable query client
  }, [pending]);
  return { ask, confirm, pending, dismiss: () => setPending(null), error, clearError: () => setError(null), busy: probe.isPending };
}

// ---- P6 ----

export function useCatalog(enabled = true) {
  return useQuery({ ...catalogQuery, enabled });
}

export function useHistory(id: string, enabled = true) {
  return useQuery({ ...historyQuery(id), enabled });
}

export function useFiles(id: string, path: string, enabled = true) {
  return useQuery({ ...filesQuery(id, path), enabled });
}

export function useImportable(enabled: boolean) {
  return useQuery({ ...importQuery, enabled });
}

export type Role = 'owner' | 'admin' | 'manager' | 'member';
const RANK: Record<Role, number> = { owner: 4, admin: 3, manager: 2, member: 1 };

/** The viewer's role here (the server enforces §5.6; the UI only explains). */
export function useMyRole(): Role | null {
  const session = useSession();
  const members = useQuery(membersQuery);
  const r = members.data?.find((m) => m.user_id === session.data?.user.id)?.role;
  return r === 'owner' || r === 'admin' || r === 'manager' || r === 'member' ? r : null;
}

export function atLeast(r: Role | null, min: Role): boolean {
  return !!r && RANK[r] >= RANK[min];
}

/**
 * W01-SEC-12c: whether the viewer may import machines from the install's
 * MIOSA account, from the system report's `install_operator` (an owner here
 * who is the install operator, the server's own check). False while unknown,
 * so Import never shows to someone the server would refuse.
 */
export function useInstallOperator(): boolean {
  const ws = useCurrentWorkspace();
  return useSystemStatus(ws.workspace?.id ?? null).data?.install_operator === true;
}

/**
 * Make a computer (§3.3): `ask` sends the body without a token; the 412 is
 * `pending` (its statement shows in the confirm dialog); `confirm` sends it
 * with the token and a fresh Idempotency-Key and returns the new machine.
 */
export function useCreateComputer() {
  const qc = useQueryClient();
  const [pending, setPending] = useState<{ body: CreateBody; detail: ConfirmDetail } | null>(null);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const ask = useCallback(async (body: CreateBody): Promise<Computer | null> => {
    setError(null);
    setBusy(true);
    try {
      const made = await createComputer(body);
      await qc.invalidateQueries({ queryKey: computeKeys.all });
      return made;
    } catch (e) {
      const d = confirmDetail(e);
      if (d) setPending({ body, detail: d });
      else setError({ message: e instanceof Error ? e.message : 'Making it failed.', code: (e as { code?: string }).code });
      return null;
    } finally {
      setBusy(false);
    }
  }, [qc]);
  const confirm = useCallback(async (): Promise<Computer | null> => {
    if (!pending) return null;
    setBusy(true);
    try {
      const made = await createComputer({ ...pending.body, confirm_token: pending.detail.confirm_token });
      setPending(null);
      await qc.invalidateQueries({ queryKey: computeKeys.all });
      return made;
    } catch (e) {
      const d = confirmDetail(e);
      if (d) {
        setPending({ ...pending, detail: d });
        throw new Error('The cost changed. Check the new statement.', { cause: e });
      }
      setPending(null);
      setError({ message: e instanceof Error ? e.message : 'Making it failed.', code: (e as { code?: string }).code });
      return null;
    } finally {
      setBusy(false);
    }
  }, [pending, qc]);
  return { ask, confirm, pending, dismiss: () => setPending(null), error, clearError: () => setError(null), busy };
}
