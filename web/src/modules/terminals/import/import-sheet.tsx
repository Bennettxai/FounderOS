import * as React from 'react';
import { ChevronDown } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import {
  IMPORT_COPY,
  commitIds,
  countLine,
  defaultTicks,
  groupBySource,
  mainMessage,
  plural,
  previewState,
  projectsWithScripts,
  skippedByReason,
  toggle,
  type ImportBlocked,
  type ImportBridge,
  type ImportPreview,
  type ImportResult,
  type ImportRow,
} from './model';

/**
 * "Import from other tools" (T-41, T §3.12): the review sheet, as in
 * MIOSA's "Review ... setup" then "Save setup (N)". Sources found with
 * their counts; projects, workspaces and agent presets as a checklist
 * grouped by source; scripts from repo configs shown, never run; skipped
 * findings grouped by reason; then a result with counts. Main reads the
 * files through S's guard; this sheet sees rows and sends back row ids.
 */

type Step =
  | { kind: 'blocked'; why: ImportBlocked }
  | { kind: 'loading' }
  | { kind: 'failed'; message: string }
  | { kind: 'review'; preview: ImportPreview; rows: ImportRow[] }
  | { kind: 'done'; result: ImportResult };

export type ImportSheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** window.fos.term.import, when this window may import. */
  bridge: ImportBridge | null;
  /** Why it may not, else null. */
  blocked: ImportBlocked | null;
  /** After a save, so the page reads its projects and workspaces again. */
  onSaved?: (result: ImportResult) => void;
};

export function ImportSheet({ open, onOpenChange, bridge, blocked, onSaved }: ImportSheetProps) {
  // What main answered for this open; null while it reads (and before).
  const [answer, setAnswer] = React.useState<Exclude<Step, { kind: 'blocked' } | { kind: 'loading' }> | null>(null);
  const [ticked, setTicked] = React.useState<Set<string>>(new Set());
  const [saving, setSaving] = React.useState(false);
  const [saveError, setSaveError] = React.useState<string | null>(null);
  const run = React.useRef(0);
  const can = !blocked && bridge !== null;

  // Reads this Mac through main; state changes only when main answers.
  const read = React.useCallback(() => {
    const n = ++run.current;
    if (!bridge) return;
    bridge.preview().then(
      (a) => {
        if (n !== run.current) return;
        const rows = Array.isArray(a?.rows) ? a.rows : [];
        const preview = a?.preview && Array.isArray(a.preview.sources) ? a.preview : { sources: [] };
        setTicked(defaultTicks(rows));
        setAnswer({ kind: 'review', preview, rows });
      },
      (e: unknown) => {
        if (n === run.current) setAnswer({ kind: 'failed', message: mainMessage(e, IMPORT_COPY.previewFailed) });
      },
    );
  }, [bridge]);

  // Every open reads this Mac again: the tools' setup may have changed since.
  React.useEffect(() => {
    if (open && can) read();
    else run.current++;
  }, [open, can, read]);

  const lookAgain = () => {
    setAnswer(null);
    setSaveError(null);
    read();
  };
  const openChange = (o: boolean) => {
    if (!o) {
      setAnswer(null);
      setSaveError(null);
    }
    onOpenChange(o);
  };

  const step: Step = !can ? { kind: 'blocked', why: blocked ?? 'old_app' } : (answer ?? { kind: 'loading' });

  const save = async () => {
    if (step.kind !== 'review' || !bridge) return;
    const ids = commitIds(step.rows, ticked);
    if (ids.length === 0) return;
    setSaving(true);
    setSaveError(null);
    try {
      const result = await bridge.commit(ids);
      setAnswer({ kind: 'done', result });
      onSaved?.(result);
    } catch (e) {
      setSaveError(mainMessage(e, IMPORT_COPY.saveFailed));
    } finally {
      setSaving(false);
    }
  };

  const review = step.kind === 'review' ? step : null;
  const state = review ? previewState(review.preview, review.rows) : null;
  const n = review ? commitIds(review.rows, ticked).length : 0;

  return (
    <Sheet open={open} onOpenChange={openChange}>
      <SheetContent size={560} data-slot="import-sheet" data-step={step.kind}>
        <SheetHeader>
          <SheetTitle>{IMPORT_COPY.title}</SheetTitle>
          <SheetDescription>{IMPORT_COPY.description}</SheetDescription>
        </SheetHeader>
        <SheetBody className="flex flex-col gap-5">
          {step.kind === 'blocked' ? (
            <p data-slot="import-blocked" data-why={step.why} className="text-body text-g-muted">
              {IMPORT_COPY.blocked[step.why]}
            </p>
          ) : null}
          {step.kind === 'loading' ? (
            <p data-slot="import-loading" role="status" className="text-body text-g-muted">
              {IMPORT_COPY.loading}
            </p>
          ) : null}
          {step.kind === 'failed' ? (
            <p data-slot="import-failed" role="alert" className="text-body text-g-ink">
              {step.message}
            </p>
          ) : null}
          {review ? (
            <>
              <SourcesFound preview={review.preview} rows={review.rows} />
              {state === 'nothing' ? (
                <p data-slot="import-nothing" className="text-body text-g-muted">
                  {IMPORT_COPY.nothing}
                </p>
              ) : null}
              {state === 'refused' ? (
                <p data-slot="import-refused" role="alert" className="text-body text-g-ink">
                  {IMPORT_COPY.refused}
                </p>
              ) : null}
              {state === 'rows' ? <Checklist preview={review.preview} rows={review.rows} ticked={ticked} onToggle={(id, on) => setTicked((t) => toggle(t, review.rows, id, on))} /> : null}
              <Scripts rows={review.rows} />
              <Skipped preview={review.preview} />
              {saveError ? (
                <p data-slot="import-save-error" role="alert" className="text-body text-g-ink">
                  {saveError}
                </p>
              ) : null}
            </>
          ) : null}
          {step.kind === 'done' ? <Result result={step.result} /> : null}
        </SheetBody>
        {review && state === 'rows' ? (
          <SheetFooter>
            <Button data-slot="import-save" onClick={() => void save()} disabled={saving || n === 0}>
              {`Save setup (${n})`}
            </Button>
            {saveError ? (
              <Button variant="ghost" onClick={lookAgain} disabled={saving}>
                Look again
              </Button>
            ) : null}
          </SheetFooter>
        ) : step.kind === 'failed' ? (
          <SheetFooter>
            <Button variant="ghost" onClick={lookAgain}>
              Look again
            </Button>
          </SheetFooter>
        ) : step.kind === 'done' ? (
          <SheetFooter>
            <Button onClick={() => openChange(false)}>Done</Button>
          </SheetFooter>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

function SourcesFound({ preview, rows }: { preview: ImportPreview; rows: ImportRow[] }) {
  const groups = groupBySource(preview, rows);
  if (groups.length === 0) return null;
  return (
    <section aria-label="Sources found" data-slot="import-sources" className="flex flex-col gap-1.5">
      <p className="text-cap text-g-muted">Sources found</p>
      <ul className="flex flex-col gap-1">
        {groups.map((g) => (
          <li key={g.source} data-slot="import-source-count" data-source={g.source} className="flex flex-wrap items-baseline gap-x-2 text-body text-g-ink">
            <span>{g.label}</span>
            {g.source === 'paradev-v1' ? <span className="text-faint text-g-muted">{g.note}</span> : null}
            <span className="ms-auto text-faint text-g-muted">
              {countLine(g.found)}
              {g.skipped ? `, ${g.skipped} skipped` : ''}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Checklist({ preview, rows, ticked, onToggle }: { preview: ImportPreview; rows: ImportRow[]; ticked: Set<string>; onToggle: (id: string, on: boolean) => void }) {
  const groups = groupBySource(preview, rows).filter((g) => g.projects.length + g.workspaces.length + g.presets.length > 0);
  return (
    <div className="flex flex-col gap-3">
      {groups.map((g) => {
        const all = [...g.projects, ...g.workspaces.map((w) => w.row), ...g.presets];
        const on = all.filter((r) => ticked.has(r.id)).length;
        return (
          <Collapsible key={g.source} defaultOpen>
            <section aria-label={`${g.label} ${g.note ?? ''}`.trim()} data-slot="import-source" data-source={g.source} className="flex flex-col gap-2 rounded-nested glass-well px-3 py-2.5">
              <CollapsibleTrigger className="group flex w-full items-center gap-2 text-start outline-none focus-visible:glass-focus">
                <span className="flex min-w-0 flex-col">
                  <span className="text-body text-g-ink">{g.label}</span>
                  {g.note ? <span className="text-faint text-g-muted">{g.note}</span> : null}
                </span>
                <span data-slot="import-source-ticked" className="ms-auto text-faint text-g-muted">{`${on} of ${all.length} ticked`}</span>
                <ChevronDown className="size-3.5 text-g-muted transition-transform group-data-[panel-open]:rotate-180" />
              </CollapsibleTrigger>
              <CollapsibleContent className="flex flex-col gap-3">
                {g.projects.length ? (
                  <RowList title="Projects" rows={g.projects.map((row) => ({ row, prefix: null }))} ticked={ticked} onToggle={onToggle} />
                ) : null}
                {g.workspaces.length ? (
                  <RowList title="Workspaces" rows={g.workspaces.map((w) => ({ row: w.row, prefix: w.projectLabel }))} ticked={ticked} onToggle={onToggle} />
                ) : null}
                {g.presets.length ? (
                  <RowList title="Agent presets" rows={g.presets.map((row) => ({ row, prefix: null }))} ticked={ticked} onToggle={onToggle} mono />
                ) : null}
              </CollapsibleContent>
            </section>
          </Collapsible>
        );
      })}
    </div>
  );
}

function RowList({
  title,
  rows,
  ticked,
  onToggle,
  mono,
}: {
  title: string;
  rows: { row: ImportRow; prefix: string | null }[];
  ticked: Set<string>;
  onToggle: (id: string, on: boolean) => void;
  /** The detail is a command: shown exactly, in mono. */
  mono?: boolean;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-cap text-g-muted">{title}</p>
      <ul className="flex flex-col gap-1.5">
        {rows.map(({ row, prefix }) => (
          <li key={row.id} data-slot="import-row" data-row={row.id} data-kind={row.kind} data-ticked={ticked.has(row.id) ? 'true' : 'false'}>
            <Checkbox checked={ticked.has(row.id)} onCheckedChange={(v) => onToggle(row.id, v === true)} className="items-start [&>[data-slot=checkbox]]:mt-[3px]">
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="flex flex-wrap items-center gap-1.5">
                  <span data-slot="import-row-label">{prefix ? `${prefix} / ${row.label}` : row.label}</span>
                  {row.reason === 'deleted' ? <Badge variant="outline">Deleted</Badge> : null}
                  {row.reason === 'archived' ? <Badge variant="outline">Archived</Badge> : null}
                  {row.untracked ? <Badge variant="outline">Not tracked by a tool</Badge> : null}
                </span>
                <span data-slot="import-row-detail" className={mono ? 'break-all font-mono text-faint text-g-muted' : 'break-all text-faint text-g-muted'}>
                  {row.detail}
                </span>
              </span>
            </Checkbox>
          </li>
        ))}
      </ul>
    </div>
  );
}

const PHASE_LABEL = { setup: 'Setup', run: 'Run', teardown: 'Teardown' } as const;

function Scripts({ rows }: { rows: ImportRow[] }) {
  const projects = projectsWithScripts(rows);
  if (projects.length === 0) return null;
  return (
    <section aria-label="Scripts found in repo configs" data-slot="import-scripts" className="flex flex-col gap-2">
      <div className="flex flex-col gap-0.5">
        <p className="text-cap text-g-muted">Scripts found in repo configs</p>
        <p data-slot="import-scripts-note" className="text-faint text-g-muted">
          {IMPORT_COPY.scriptsNote}
        </p>
      </div>
      {projects.map((p) => (
        <div key={p.id} data-slot="import-script-project" data-row={p.id} className="flex flex-col gap-1.5">
          <p className="text-body text-g-ink">{p.label}</p>
          <ul className="flex flex-col gap-1.5">
            {(p.commands ?? []).map((c, i) => (
              <li key={i} data-slot="import-script" className="flex flex-col gap-1 rounded-nested glass-well px-3 py-2">
                <code className="whitespace-pre-wrap break-all font-mono text-body text-g-ink">{c.command}</code>
                <span className="flex flex-wrap items-center gap-1.5 text-faint text-g-muted">
                  <Badge variant="outline">{PHASE_LABEL[c.phase] ?? c.phase}</Badge>
                  <span>{c.file}</span>
                  {c.cwd ? <span>in {c.cwd}</span> : null}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

function Skipped({ preview }: { preview: ImportPreview }) {
  const groups = skippedByReason(preview);
  if (groups.length === 0) return null;
  const total = groups.reduce((a, g) => a + g.count, 0);
  return (
    <Collapsible defaultOpen>
      <section aria-label="Skipped" data-slot="import-skipped" className="flex flex-col gap-2">
        <CollapsibleTrigger className="group flex w-full items-center gap-2 text-start outline-none focus-visible:glass-focus">
          <span className="text-cap text-g-muted">{`Skipped (${total})`}</span>
          <ChevronDown className="ms-auto size-3.5 text-g-muted transition-transform group-data-[panel-open]:rotate-180" />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <ul className="flex flex-col gap-1.5">
            {groups.map((g) => (
              <li key={g.reason} data-slot="import-skip" data-reason={g.reason} className="flex flex-col gap-0.5">
                <span className="flex items-baseline gap-2 text-body text-g-ink">
                  <span>{g.label}</span>
                  <span data-slot="import-skip-count" className="ms-auto text-faint text-g-muted">
                    {g.count}
                  </span>
                </span>
                <span className="text-faint text-g-muted">{g.bySource.map((s) => `${s.label} ${s.count}`).join(', ')}</span>
              </li>
            ))}
          </ul>
        </CollapsibleContent>
      </section>
    </Collapsible>
  );
}

function Result({ result }: { result: ImportResult }) {
  return (
    <section data-slot="import-result" aria-label="Import saved" className="flex flex-col gap-2">
      <p className="text-body text-g-ink">{IMPORT_COPY.saved}</p>
      <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-body">
        <dt className="text-g-muted">Added</dt>
        <dd data-slot="import-created" className="text-g-ink">
          {countLine(result.created)}
        </dd>
        <dt className="text-g-muted">Updated</dt>
        <dd data-slot="import-updated" className="text-g-ink">
          {countLine(result.updated)}
        </dd>
        {/* CR82: removed projects this import brought back. An older app doesn't say, so the row is left out rather than guessed. */}
        {result.restored ? (
          <>
            <dt className="text-g-muted">Restored</dt>
            <dd data-slot="import-restored" className="text-g-ink">
              {countLine(result.restored)}
            </dd>
          </>
        ) : null}
        {result.skipped ? (
          <>
            <dt className="text-g-muted">Not saved</dt>
            <dd data-slot="import-server-skipped" className="text-g-ink">
              {plural(result.skipped, 'rows')}
            </dd>
          </>
        ) : null}
      </dl>
      <p data-slot="import-undo" className="text-faint text-g-muted">
        {IMPORT_COPY.undo}
      </p>
    </section>
  );
}
