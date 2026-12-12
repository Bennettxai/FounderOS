import * as React from 'react';
import { Button } from '@/components/ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { ErrorLine } from '@/components/ui/error-line';
import { Skeleton } from '@/components/ui/skeleton';
import type { FosLocalFs, FosLocalPty } from '@/lib/launch';
import { execStreamUrl, type ComputerDetail } from '../api';
import { ConfirmActionDialog } from '../confirm';
import { useComputeAction } from '../hooks';
import { computeFiles, localFiles } from './files';
import { execSession, localSession } from './term';
import { TerminalTabs, type OpenSession } from './terminal';

export { TerminalTabs, TerminalPane } from './terminal';
export { computeFiles, localFiles } from './files';

/** The editor ships with its tab only (§11.2: Monaco's size, and today the textarea). */
export const LazyEditor = React.lazy(() => import('./editor'));

export function EditorFallback() {
  return (
    <div className="flex flex-col gap-3" data-testid="ide-editor-loading">
      <Skeleton shape="input" />
      <Skeleton shape="input" />
    </div>
  );
}

/** "Start it to open a terminal." with Start, through M06's confirm and the spend gate. */
function NotRunning({ c, what, testId }: { c: ComputerDetail; what: 'terminal' | 'editor'; testId: string }) {
  const actions = useComputeAction();
  const start = c.actions_allowed.find((a) => a.action === 'start');
  return (
    <Empty data-testid={testId}>
      <EmptyHeader>
        <EmptyTitle>{c.name} isn't running</EmptyTitle>
        <EmptyDescription>
          It is {c.status_text.toLowerCase()}. {what === 'terminal' ? 'Start it to open a terminal.' : 'Start it to edit its files.'}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button disabled={!start?.allowed} title={start?.reason ?? undefined} onClick={() => void actions.ask(c.id, 'start')} data-testid={`${testId}-start`}>
          Start
        </Button>
        {actions.error ? <ErrorLine live>{actions.error}</ErrorLine> : null}
      </EmptyContent>
      <ConfirmActionDialog pending={actions.pending} onConfirm={actions.confirm} onDismiss={actions.dismiss} />
    </Empty>
  );
}

/** The Terminal tab on a cloud computer or sandbox (W13-13): M06's exec stream. */
export function ComputerTerminal({ c }: { c: ComputerDetail }) {
  const open = React.useCallback<OpenSession>((ev, size) => execSession(execStreamUrl(c.id), ev, size), [c.id]);
  if (c.status !== 'running') return <NotRunning c={c} what="terminal" testId="terminal-not-live" />;
  return <TerminalTabs title={c.name} open={open} testId="terminal" />;
}

/** The Editor tab on a cloud computer or sandbox (W13-16): M06's files routes under /workspace. */
export function ComputerEditor({ c }: { c: ComputerDetail }) {
  const source = React.useMemo(() => computeFiles(c.id), [c.id]);
  if (c.status !== 'running') return <NotRunning c={c} what="editor" testId="editor-not-live" />;
  return (
    <React.Suspense fallback={<EditorFallback />}>
      <LazyEditor source={source} testId="editor" />
    </React.Suspense>
  );
}

/** This Mac's terminal (W13-18): Electron's PTY, operator only. */
export function LocalTerminal({ pty, name = 'This Mac' }: { pty: FosLocalPty; name?: string }) {
  const open = React.useCallback<OpenSession>((ev, size) => localSession(pty, ev, size), [pty]);
  return <TerminalTabs title={name} open={open} testId="this-mac-terminal" />;
}

/** This Mac's editor (W13-18): window.fos.local.fs, rooted at the FounderOS home folder. */
export function LocalEditor({ fs }: { fs: FosLocalFs }) {
  const source = React.useMemo(() => localFiles(fs), [fs]);
  return (
    <React.Suspense fallback={<EditorFallback />}>
      <LazyEditor source={source} testId="this-mac-editor" />
    </React.Suspense>
  );
}
