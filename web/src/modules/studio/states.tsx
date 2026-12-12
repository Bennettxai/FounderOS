import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Lock } from 'lucide-react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { ErrorLine } from '@/components/ui/error-line';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useSession } from '@/lib/session';
import { BoardSetupLink, SetupLink } from '@/modules/connections/public';
import { membersQuery } from '@/modules/settings/api';
import { StudioError, confirmLine, statusQuery } from './api';
import { DEPENDENCY_NAME, DEPENDENCY_SLUG, usable, type Dependency } from './model';

/** §5.2: owner > admin > manager > member. The server enforces it; the UI hides and explains. */
export type Role = 'owner' | 'admin' | 'manager' | 'member';
const RANK: Record<Role, number> = { owner: 4, admin: 3, manager: 2, member: 1 };
export function atLeast(r: Role | null | undefined, min: Role): boolean {
  return !!r && RANK[r] >= RANK[min];
}

/** The viewer's role in this workspace (null while unknown) and their user id. */
export function useStudioRole(): { role: Role | null; userId: string | null; isPending: boolean } {
  const session = useSession();
  const members = useQuery(membersQuery);
  const userId = session.data?.user.id ?? null;
  const r = members.data?.find((m) => m.user_id === userId)?.role;
  const role = r === 'owner' || r === 'admin' || r === 'manager' || r === 'member' ? r : null;
  return { role, userId, isPending: members.isPending };
}

/** Studio's dependency states from GET /studio/status (unknown while loading: not usable). */
export function useStudioStatus() {
  const q = useQuery(statusQuery);
  const config = q.data?.config ?? {};
  return {
    ...q,
    state: (d: Dependency) => config[d] ?? 'not_set_up',
    ready: (d: Dependency) => usable(config[d]),
  };
}

/** The error state (§3.3): "Studio did not answer: {message}" plus Retry, the ref in a tooltip. */
export function StudioErrorLine({ error, onRetry, what = 'Studio' }: { error: unknown; onRetry?: () => void; what?: string }) {
  const msg = error instanceof Error ? error.message : String(error);
  const ref = error instanceof StudioError ? error.ref : undefined;
  const line = (
    <ErrorLine
      data-testid="studio-error"
      action={
        onRetry ? (
          <Button size="sm" variant="ghost" onClick={onRetry}>
            Retry
          </Button>
        ) : null
      }
    >
      {what} did not answer: {msg}
    </ErrorLine>
  );
  if (!ref) return line;
  return (
    <Tooltip>
      <TooltipTrigger render={<div />}>{line}</TooltipTrigger>
      <TooltipContent>Ref {ref}</TooltipContent>
    </Tooltip>
  );
}

/**
 * Not configured (§3.3): "{Thing} is not set up." plus Set up to the
 * connection's card (setupHrefFor). The render pipeline has no connection, so its Set up
 * goes to the board with the SETUP pointer as the hint.
 */
export function NotSetUp({ dep, thing, children, className }: { dep: Dependency; thing?: string; children?: React.ReactNode; className?: string }) {
  const slug = DEPENDENCY_SLUG[dep];
  return (
    <div data-testid={`not-set-up-${dep}`} data-depends={slug ?? dep} className={['flex flex-wrap items-center gap-2 text-cap text-g-muted', className].filter(Boolean).join(' ')}>
      <Badge variant="outline">Not set up</Badge>
      <span>{children ?? `${thing ?? DEPENDENCY_NAME[dep]} is not set up.`}</span>
      {slug ? <SetupLink slug={slug} /> : <BoardSetupLink hint="Set GLASSJAW_PIPELINE_REPO and GLASSJAW_PIPELINE_SHA (docs/founderos/SETUP.md, Studio)." />}
    </div>
  );
}

/** The 403 view (§3.1): "Your role can't open {what}. Ask an admin." */
export function Forbidden({ what }: { what: string }) {
  return (
    <Empty kind="unconfigured" data-testid="studio-forbidden">
      <EmptyHeader>
        <EmptyMedia>
          <Lock />
        </EmptyMedia>
        <EmptyTitle>Your role can't open {what}. Ask an admin.</EmptyTitle>
        <EmptyDescription>Managers, admins and owners see this.</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

/**
 * The spend gate's 412 (§5.1): run the call; on confirm_required show the
 * cost or loss line in an alert-dialog, then re-send once with confirm: true.
 */
export function useConfirmGate() {
  const [pending, setPending] = React.useState<{ line: string; title: string; resolve: (ok: boolean) => void } | null>(null);
  const run = React.useCallback(async <T,>(fn: (confirm: boolean) => Promise<T>, title = 'Confirm the cost'): Promise<T | null> => {
    try {
      return await fn(false);
    } catch (e) {
      const line = confirmLine(e);
      if (!line) throw e;
      const ok = await new Promise<boolean>((resolve) => setPending({ line, title, resolve }));
      if (!ok) return null;
      return fn(true);
    }
  }, []);
  const dialog = (
    <AlertDialog
      open={!!pending}
      onOpenChange={(o) => {
        if (!o && pending) {
          pending.resolve(false);
          setPending(null);
        }
      }}
    >
      <AlertDialogContent data-testid="confirm-cost">
        <AlertDialogHeader>
          <AlertDialogTitle>{pending?.title}</AlertDialogTitle>
          <AlertDialogDescription data-testid="confirm-line">{pending?.line}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Not now</AlertDialogCancel>
          <AlertDialogAction
            onAction={() => {
              pending?.resolve(true);
              setPending(null);
            }}
          >
            Confirm
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
  return { run, dialog };
}

/** The message of any thrown value. */
export function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

