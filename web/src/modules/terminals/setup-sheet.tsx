import * as React from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import type { FosTerm, ScriptPhase, ScriptPreview } from './bridge';

/**
 * The Set up sheet's scripts (T-27, T §3.7): every command exactly, with its
 * phase and the file it came from, before anything runs. Approving stores
 * the SHA-256 of these exact commands (Go, fos_term_config_approvals), so a
 * changed command set shows as not approved and asks again. Run opens a
 * visible pane in the workspace; main runs it only when the digest it reads
 * now was approved.
 */

const PHASE_LABEL: Record<ScriptPhase, string> = {
  setup: 'Setup',
  teardown: 'Teardown',
  run: 'Run',
};
const PHASES: ScriptPhase[] = ['setup', 'run', 'teardown'];

export type SetupSheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  scripts: NonNullable<FosTerm['scripts']> | null;
  project: { id: string; name: string } | null;
  workspaceId: string | null;
  /** A phase started in a pane: its session id. */
  onRan: (sessionId: string, phase: ScriptPhase) => void;
};

export function SetupSheet({ open, onOpenChange, scripts, project, workspaceId, onRan }: SetupSheetProps) {
  const [preview, setPreview] = React.useState<ScriptPreview | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  const projectId = project?.id ?? null;
  const read = React.useCallback(
    (): Promise<void> =>
      !scripts || !projectId
        ? Promise.resolve()
        : scripts.preview(projectId).then(
            (p) => setPreview(p),
            (e: unknown) => {
              setPreview(null);
              setError(e instanceof Error ? e.message : "The project's scripts couldn't be read.");
            },
          ),
    [scripts, projectId],
  );
  const load = async () => {
    setError(null);
    await read();
  };

  // Read again on every open: the repo's files may have changed since.
  React.useEffect(() => {
    if (open) void read();
  }, [open, read]);
  const openChange = (o: boolean) => {
    if (!o) {
      setPreview(null);
      setError(null);
    }
    onOpenChange(o);
  };

  const approve = async () => {
    if (!scripts || !project || !preview) return;
    setBusy(true);
    try {
      await scripts.approve(project.id, preview.sha256);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "The approval wasn't saved.");
      await load();
    } finally {
      setBusy(false);
    }
  };

  const run = async (phase: ScriptPhase) => {
    if (!scripts || !workspaceId) return;
    setBusy(true);
    try {
      const r = await scripts.run(workspaceId, phase);
      if (r.ok) {
        onRan(r.sessionId, phase);
        openChange(false);
        return;
      }
      if (r.reason === 'not_approved') {
        setError('The commands changed since you approved them. Review them again.');
        await load();
      } else setError(r.reason === 'cwd_outside' ? 'A command runs in a folder outside the workspace, so nothing ran.' : 'There is nothing to run for that phase.');
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't run.");
    } finally {
      setBusy(false);
    }
  };

  const phases = preview ? PHASES.filter((p) => preview.commands.some((c) => c.phase === p)) : [];

  return (
    <Sheet open={open} onOpenChange={openChange}>
      <SheetContent size={520} data-slot="setup-sheet">
        <SheetHeader>
          <SheetTitle>Set up</SheetTitle>
          <SheetDescription>
            {project ? `${project.name}'s scripts, exactly as they would run. Nothing runs until you approve them.` : 'Pick a workspace on the left to see its project.'}
          </SheetDescription>
        </SheetHeader>
        <SheetBody className="flex flex-col gap-4">
          {!scripts ? <p className="text-body text-g-muted">Scripts run in the FounderOS app on this Mac.</p> : null}
          {error ? (
            <p role="alert" className="text-body text-g-ink">
              {error}
            </p>
          ) : null}
          {preview ? (
            <>
              <p data-slot="approval" data-approved={preview.approved ? 'true' : 'false'} className="text-body text-g-ink">
                {preview.commands.length === 0
                  ? 'This project has no scripts.'
                  : preview.approved
                    ? 'Approved. These exact commands may run.'
                    : 'Not approved yet. Nothing runs until you approve these exact commands.'}
              </p>
              {phases.map((phase) => (
                <section key={phase} aria-label={PHASE_LABEL[phase]} data-phase={phase} className="flex flex-col gap-1.5">
                  <p className="text-cap text-g-muted">{PHASE_LABEL[phase]}</p>
                  <ul className="flex flex-col gap-1.5">
                    {preview.commands
                      .filter((c) => c.phase === phase)
                      .map((c, i) => (
                        <li key={i} data-slot="script-command" className="flex flex-col gap-1 rounded-nested glass-well px-3 py-2">
                          <code className="whitespace-pre-wrap break-all font-mono text-body text-g-ink">{c.command}</code>
                          <span className="flex flex-wrap items-center gap-1.5 text-faint text-g-muted">
                            <Badge variant="outline" data-slot="script-file">
                              {c.file}
                            </Badge>
                            {c.cwd ? <span>in {c.cwd}</span> : null}
                          </span>
                        </li>
                      ))}
                  </ul>
                </section>
              ))}
              {preview.problems.length ? (
                <ul aria-label="Files not used" className="flex flex-col gap-1 text-faint text-g-muted">
                  {preview.problems.map((p, i) => (
                    <li key={i}>
                      {p.file}: {p.reason}
                    </li>
                  ))}
                </ul>
              ) : null}
            </>
          ) : null}
        </SheetBody>
        {preview && preview.commands.length ? (
          <SheetFooter>
            {!preview.approved ? (
              <Button onClick={() => void approve()} disabled={busy}>
                Approve these commands
              </Button>
            ) : (
              phases
                .filter((p) => p !== 'teardown')
                .map((p) => (
                  <Button key={p} variant={p === 'setup' ? 'default' : 'ghost'} onClick={() => void run(p)} disabled={busy || !workspaceId}>
                    {p === 'setup' ? 'Run setup' : 'Run'}
                  </Button>
                ))
            )}
          </SheetFooter>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
