import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { RotateCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { DotNumber } from '@/components/ui/dot-number';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { ErrorLine } from '@/components/ui/error-line';
import { FileTree } from '@/components/ui/file-tree';
import { Skeleton } from '@/components/ui/skeleton';
import { Stat, type StatState } from '@/components/ui/stat';
import { Muted, SectionHeader, Small } from '@/components/ui/typography';
import { setupHrefFor } from '@/modules/connections/public';
import { OE_SLUG, filesQuery, nodesQuery, statsQuery, type BrainState } from './api';
import { AddToBrain } from './add';
import { STAT_ROWS, buildForest, countSource, fileTree, isEmptyBrain, slugOf, subtreeNodes } from './files-model';
import { IngestLog, useIngests } from './ingest-log';
import { BrainPreviewSheet } from './preview';
import { BrainStateNotice, ageWords, useBrainState } from './state';

/** The focused department's place in the brain (W06-31): its mapped node, or none. */
export type FilesScope = { deptName: string; slug: string | null } | null;

/**
 * Brain files (M07 §3.3), a section of the Brain page: the OE node forest, a
 * node's files, what's indexed, adding (files, text, websites) and the
 * ingest log with each ingest's real state. Browsing needs a live brain;
 * counts show from the snapshot while it's unreachable; a count whose read
 * failed says "Not reported", never 0. With a department focused, the
 * forest is that department's mapped subtree (W06-31).
 */
export const BrainFilesSection = React.memo(function BrainFilesSection({ scope = null }: { scope?: FilesScope }) {
  const state = useBrainState();
  const st = state.data;
  const live = st?.state === 'live';
  const nodes = useQuery({ ...nodesQuery, enabled: live });
  const stats = useQuery({ ...statsQuery, enabled: !!st && st.state !== 'none', retry: false });
  const ingests = useIngests();
  const [selected, setSelected] = React.useState<string | null>(null);
  const [preview, setPreview] = React.useState<{ uri: string; title?: string } | null>(null);
  const shown = React.useMemo(() => (scope ? (scope.slug ? subtreeNodes(nodes.data ?? [], scope.slug) : []) : (nodes.data ?? [])), [nodes.data, scope]);
  // A focus picks its mapped node; a selection outside the scope falls back to it.
  const pick = selected && shown.some((n) => n.id === selected) ? selected : scope?.slug ? (shown[0]?.id ?? null) : selected;
  const slug = slugOf(shown, pick);
  const files = useQuery({ ...filesQuery(slug ?? ''), enabled: live && !!slug });
  const forest = React.useMemo(() => buildForest(shown), [shown]);
  const empty = live && !scope && isEmptyBrain(stats.data, nodes.data, ingests.data?.items);
  const node = shown.find((n) => n.id === pick);

  return (
    <>
      <div className="flex flex-col gap-6" data-testid="brain-files" data-scope={scope ? (scope.slug ?? 'unmapped') : 'all'}>
        <div className="flex flex-wrap items-center justify-between gap-2" data-testid="brain-toolbar">
          <FilesNotice state={st} onRetry={() => void state.refetch()} />
          <div className="ms-auto">
            <AddToBrain disabled={!st || st.state === 'none'} disabledReason={st?.state === 'none' ? 'The brain is not set up' : 'Checking the brain'} />
          </div>
        </div>
        {empty ? (
          <Card className="brain-face">
            <Empty data-testid="brain-files-empty">
              <EmptyHeader>
                <EmptyTitle>Nothing in the brain yet.</EmptyTitle>
                <EmptyDescription>Nothing in the brain yet. Upload a file, paste text or add a website.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          </Card>
        ) : null}
        <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,16rem)_minmax(0,1fr)_minmax(0,20rem)]">
          <Card className="brain-face min-w-0 p-3" data-depends={OE_SLUG} data-testid="brain-nodes">
            <SectionHeader title="Nodes" size={22} as="h3" />
            {!live ? (
              <Muted className="mt-2">{st?.state === 'snapshot' ? 'Files need a live brain.' : 'No nodes to browse.'}</Muted>
            ) : nodes.isPending ? (
              <Skeleton lines={5} className="mt-3" />
            ) : nodes.isError ? (
              <ErrorLine align="start">{nodes.error instanceof Error ? nodes.error.message : 'The nodes could not load.'}</ErrorLine>
            ) : scope && !scope.slug ? (
              <Muted className="mt-2" data-testid="brain-files-unmapped">
                {scope.deptName} isn't mapped to a brain folder yet. Map it in Coverage.
              </Muted>
            ) : forest.length ? (
              <FileTree className="mt-2" nodes={forest} label="Brain nodes" selectedId={pick} onSelect={(n) => setSelected(n.id)} defaultExpanded={forest.map((n) => n.id)} key={scope?.slug ?? 'all'} />
            ) : (
              <Muted className="mt-2">{scope ? `No folder named ${scope.slug} in the brain.` : 'No nodes yet.'}</Muted>
            )}
          </Card>
          <Card className="brain-face min-w-0 p-3" data-depends={OE_SLUG} data-testid="brain-node-files">
            <SectionHeader title={node ? node.name : 'Files'} size={22} as="h3" />
            {!live ? (
              <Muted className="mt-2">{st?.state === 'snapshot' ? 'Files need a live brain.' : 'No files to show.'}</Muted>
            ) : !slug ? (
              <Muted className="mt-2">Pick a node to see its files.</Muted>
            ) : files.isPending ? (
              <Skeleton lines={4} className="mt-3" />
            ) : files.isError ? (
              <ErrorLine align="start">{files.error instanceof Error ? files.error.message : 'The files could not load.'}</ErrorLine>
            ) : files.data?.length ? (
              <FileTree
                className="mt-2"
                nodes={fileTree(files.data)}
                label={`Files in ${node?.name ?? slug}`}
                onSelect={(f) => {
                  if (f.kind === 'file') setPreview({ uri: f.id, title: f.name });
                }}
              />
            ) : (
              <Muted className="mt-2">No files in this node yet.</Muted>
            )}
          </Card>
          <IndexedStats state={st} stats={stats.data} loading={!!st && st.state !== 'none' && stats.isPending} error={stats.isError && st?.state !== 'none'} />
        </div>
        <section className="flex flex-col gap-3">
          <SectionHeader title="Ingest log" size={22} as="h3" />
          <IngestLog />
        </section>
      </div>
      <BrainPreviewSheet uri={preview?.uri ?? null} title={preview?.title} onClose={() => setPreview(null)} />
    </>
  );
});

function FilesNotice({ state, onRetry }: { state: BrainState | undefined; onRetry: () => void }) {
  if (state?.state === 'snapshot') {
    const age = ageWords(state.age_s);
    return (
      <div data-testid="brain-notice" data-state="snapshot" data-depends={OE_SLUG}>
        <ErrorLine
          align="start"
          action={
            <Button size="sm" variant="ghost" onClick={onRetry}>
              <RotateCw /> Retry
            </Button>
          }
        >
          Files need a live brain; showing counts from {age ? `${age} ago` : 'the last good read'}.
        </ErrorLine>
      </div>
    );
  }
  return <BrainStateNotice state={state} what="Brain files" />;
}

/** What's indexed (§3.3): signals as a dot number, then the other counts; a failed read is "Not reported". */
function IndexedStats({ state, stats, loading, error }: { state: BrainState | undefined; stats: { [k: string]: number | null } | undefined; loading: boolean; error: boolean }) {
  const s: StatState = !state ? 'loading' : state.state === 'none' ? 'unconfigured' : error ? 'error' : loading ? 'loading' : 'ready';
  const setup = setupHrefFor(OE_SLUG);
  const signals = stats?.signals ?? null;
  return (
    <Card className="brain-face flex min-w-0 flex-col gap-4 p-4" data-depends={OE_SLUG} data-testid="brain-stats">
      <SectionHeader title="What's indexed" size={22} as="h3" />
      <div className="flex flex-col gap-1" data-testid="brain-stat-signals">
        <DotNumber value={s === 'ready' ? signals : null} label="Signals" size={4} />
        <Small>{s === 'unconfigured' ? 'Signals: not set up' : s === 'error' ? 'Signals: could not load' : s === 'loading' ? 'Signals' : `Signals: ${countSource(signals)}`}</Small>
      </div>
      <div className="grid grid-cols-2 gap-3">
        {STAT_ROWS.filter((r) => r.key !== 'signals').map((r) => {
          const v = stats ? stats[r.key] : null;
          return (
            <Stat
              key={r.key}
              label={r.label}
              value={s === 'ready' ? (v ?? null) : null}
              source={s === 'ready' ? countSource(v) : 'from the brain'}
              state={s}
              setupHref={setup}
              data-testid={`brain-stat-${r.key}`}
            />
          );
        })}
      </div>
    </Card>
  );
}
