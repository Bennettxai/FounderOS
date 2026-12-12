import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { NAV_LAUNCHERS } from '@/app/nav';
import { useWorkspaceId } from '@/api/workspace';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ErrorLine } from '@/components/ui/error-line';
import { Skeleton } from '@/components/ui/skeleton';
import { Muted } from '@/components/ui/typography';
import { attachCanopy, canopyKeys, canopyReason, detachCanopy, localBridge, openCanopy, useCanopyStatus, useLocalOperator } from '@/lib/launch';
import { isLauncherOn, useModuleStates } from '@/lib/modules';

/**
 * This Mac's own surfaces on Compute (W13 §4.3, §4.4): the This Mac tile and
 * the Canopy card. Both exist only in local operator mode (the FounderOS app
 * on this Mac, the install operator, a loopback server), and only with their
 * Settings switch on. The server reports both switches off in the demo
 * workspace, so neither shows there (W12-29, SEC-10).
 */
const launcher = (id: 'desktop' | 'canopy') => NAV_LAUNCHERS.find((l) => l.id === id)!;

/** This Mac shows: operator mode, the local bridge, and the Desktop switch on (both are this Mac's host surfaces). */
export function useThisMac(): boolean {
  const op = useLocalOperator();
  const modules = useModuleStates();
  return op.operator && localBridge() !== null && isLauncherOn(modules.data, launcher('desktop'));
}

const TONE: Record<string, 'ok' | 'warn' | 'err' | 'neutral'> = { ready: 'ok', starting: 'warn', error: 'err' };
const LABEL: Record<string, string> = {
  ready: 'Ready',
  starting: 'Starting',
  not_set_up: 'Not set up',
  not_installed: 'Not installed',
  not_available_here: 'Not available here',
  other_workspace: 'In another workspace',
  error: 'Error',
};

/** The Canopy card at /compute#canopy: set it up here, open it, or detach it (owner). */
export function CanopyCard({ owner }: { owner: boolean }) {
  const modules = useModuleStates();
  const on = isLauncherOn(modules.data, launcher('canopy'));
  const q = useCanopyStatus(on);
  const qc = useQueryClient();
  const ws = useWorkspaceId();
  const [busy, setBusy] = React.useState<'attach' | 'detach' | 'open' | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  if (!on) return null;
  const refresh = () => qc.invalidateQueries({ queryKey: canopyKeys.status(ws) });
  const run = async (what: 'attach' | 'detach' | 'open', fn: () => Promise<unknown>) => {
    setBusy(what);
    setErr(null);
    try {
      await fn();
      await refresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'That did not work.');
    } finally {
      setBusy(null);
    }
  };
  const s = q.data;
  return (
    <Card id="canopy" data-testid="canopy-card" data-region="compute.canopy">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          Canopy
          {s ? (
            <Badge tone={TONE[s.state] ?? 'neutral'} data-testid="canopy-state">
              {LABEL[s.state] ?? s.state}
            </Badge>
          ) : null}
        </CardTitle>
        <CardDescription>The coding-agents workspace: terminal sessions, agent runtimes and git worktrees, running on this Mac.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {q.isPending ? (
          <Skeleton shape="input" />
        ) : q.isError ? (
          <ErrorLine align="start">{q.error.message}</ErrorLine>
        ) : s ? (
          <>
            {s.state !== 'ready' ? <Muted data-testid="canopy-reason">{canopyReason(s)}</Muted> : null}
            <div className="flex flex-wrap gap-2">
              {s.state === 'not_set_up' && owner ? (
                <Button busy={busy === 'attach'} onClick={() => void run('attach', attachCanopy)} data-testid="canopy-attach">
                  Set up Canopy here
                </Button>
              ) : null}
              {s.state === 'not_set_up' && !owner ? <Muted>The workspace owner sets up Canopy.</Muted> : null}
              {s.state === 'ready' ? (
                <Button
                  busy={busy === 'open'}
                  onClick={() =>
                    void run('open', async () => {
                      const r = await openCanopy(ws, async () => s);
                      if (!r.ok) throw new Error(r.reason);
                    })
                  }
                  data-testid="canopy-open"
                >
                  Open Canopy
                </Button>
              ) : null}
              {owner && (s.state === 'ready' || s.state === 'starting' || s.state === 'error') ? (
                <Button variant="ghost" busy={busy === 'detach'} onClick={() => void run('detach', detachCanopy)} data-testid="canopy-detach">
                  Detach
                </Button>
              ) : null}
            </div>
          </>
        ) : null}
        {err ? <ErrorLine live>{err}</ErrorLine> : null}
      </CardContent>
    </Card>
  );
}
