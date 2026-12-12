import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, Plus, Search, Settings2 } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { ErrorLine } from '@/components/ui/error-line';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import { Kbd } from '@/components/ui/kbd';
import { Page, PageBody } from '@/components/ui/page';
import { PillNav } from '@/components/ui/pill-nav';
import { Progress } from '@/components/ui/progress';
import { Ruler } from '@/components/ui/ruler';
import { SampleBadge } from '@/components/ui/sample-badge';
import { Stat } from '@/components/ui/stat';
import { TickStrip } from '@/components/ui/tick-strip';
import { SetupLink, setupHrefFor } from '@/modules/connections/public';
import { APIFY_SLUG, LAB_SLUG, labKeys, newKey, planRun, startRun, statusQuery, stopRun, type Frame, type LabError, type Plan } from './api';
import { slugOf } from './sections';
import './lab.css';
import { TERMINAL, useRunProgress } from './run-progress';
import { type LabSearch } from './search';
import { LabLink, useLabNav } from './nav';
import { LabSheets } from './sheets';
import { useScopedKeys } from '@/modules/apps/window/scoped-keys';

/** The six Lab routes (M03 §3.1). */
export const LAB_TABS = [
  { id: 'today', label: 'Today', to: '/lab' },
  { id: 'radar', label: 'Radar', to: '/lab/radar' },
  { id: 'breakouts', label: 'Breakouts', to: '/lab/breakouts' },
  { id: 'playbook', label: 'Playbook', to: '/lab/playbook' },
  { id: 'ideas', label: 'Ideas', to: '/lab/ideas' },
  { id: 'ledger', label: 'Ledger', to: '/lab/ledger' },
] as const;

export const READ_ONLY = 'Sample data is a read-only preview. Connect Apify to work on real data.';
export const NEEDS_APIFY = 'Add an Apify key in Connections first.';

type ActiveRun = { id: string; startedAt: number | null };
type LabCtx = {
  frame: Frame | null;
  setFrame: (f: Frame | null) => void;
  sample: boolean;
  /** Why writes are off right now (sample world, not configured); null when they're on. */
  writesOff: string | null;
  run: ActiveRun | null;
  setRun: (r: ActiveRun | null) => void;
  openRunDialog: () => void;
};

const Ctx = createContext<LabCtx | null>(null);

export function useLab(): LabCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error('useLab outside the Lab frame');
  return c;
}

/** A page hands its view's frame to the layout (header, banner, chips). */
export function useFrame(frame: Frame | undefined) {
  const { setFrame } = useLab();
  useEffect(() => {
    if (frame) setFrame(frame);
  }, [frame, setFrame]);
}

function tabFor(pathname: string): string {
  const p = pathname.replace(/\/$/, '');
  return LAB_TABS.find((t) => t.to !== '/lab' && p.startsWith(t.to))?.id ?? 'today';
}

/** The mode banner (§3.11): one line per frame.mode.state. */
export function ModeBanner({ frame }: { frame: Frame | null }) {
  const m = frame?.mode;
  if (!m || !m.banner || m.state === 'not_configured' || m.state === 'ready' || m.state === 'running') return null;
  // The fork names a connection as its setup anchor ("…#gemini"); `?setup=` opens the Lab's own sheet instead.
  const slug = m.setup && !m.setup.startsWith('?') ? (m.setup.split('#')[1] ?? LAB_SLUG) : null;
  return (
    <Alert data-testid="lab-banner" data-mode={m.state} tone={m.state === 'degraded' ? 'warn' : 'neutral'}>
      <AlertTitle>{m.banner}</AlertTitle>
      {m.body ? <AlertDescription>{m.body}</AlertDescription> : null}
      {m.state === 'empty' ? (
        <LabLink patch={{ setup: 'sources' }} className="text-cap underline">
          Add accounts
        </LabLink>
      ) : null}
      {slug ? (
        <a href={setupHrefFor(slug as never)} className="text-cap underline">
          Set up
        </a>
      ) : null}
    </Alert>
  );
}

type RunRow = { platform: string; state: string; done: number; total: number };

function RunStrip() {
  const { run, setRun } = useLab();
  const q = useRunProgress(run?.id ?? null, run?.startedAt ?? null);
  const qc = useQueryClient();
  const p = q.data;
  const finished = Boolean(p && TERMINAL.has(p.state));
  useEffect(() => {
    if (finished) void qc.invalidateQueries({ queryKey: labKeys.all });
  }, [finished, qc]);
  if (!run) return null;
  const rows = (Array.isArray(p?.rows) ? p.rows : []) as RunRow[];
  const done = rows.reduce((a, r) => a + r.done, 0);
  const total = rows.reduce((a, r) => a + r.total, 0);
  return (
    <div data-testid="run-progress" data-state={p?.state ?? 'queued'} className="flex flex-wrap items-center gap-3">
      <Progress value={total ? done : null} max={total || 100} label={`Run ${p?.state ?? 'queued'}`} className="w-40" />
      <TickStrip label="Run rows" values={rows.map((r) => (r.total ? r.done / r.total : null))} titles={rows.map((r) => `${r.platform}: ${r.state}`)} />
      <span className="text-cap text-g-muted" data-testid="run-state">
        {p?.state ?? 'queued'}
      </span>
      {finished ? (
        <Button size="sm" variant="ghost" onClick={() => setRun(null)}>
          Dismiss
        </Button>
      ) : (
        <Button
          size="sm"
          variant="outline"
          data-testid="run-stop"
          onClick={async () => {
            await stopRun(run.id).catch(() => undefined);
            void q.refetch();
          }}
        >
          Stop
        </Button>
      )}
    </div>
  );
}

function RunDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const { setRun, writesOff } = useLab();
  // The frame remounts this dialog on every open, so each open gets a fresh idempotency key.
  const [key] = useState(newKey);
  const planQ = useQuery({ queryKey: [...labKeys.all, 'plan', 'sync', key], queryFn: (): Promise<Plan> => planRun('sync'), enabled: open, retry: false, staleTime: Infinity });
  const plan = planQ.data ?? null;
  const [failed, setError] = useState<string | null>(null);
  const error = failed ?? (planQ.isError ? (planQ.error as LabError).message : null);
  const [busy, setBusy] = useState(false);
  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      // The person's confirm here is the 412's answer (M11 rule 6): one click, one run.
      const r = await startRun('sync', true, key);
      setRun({ id: r.run_id, startedAt: Date.now() });
      onOpenChange(false);
    } catch (e) {
      setError((e as LabError).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent data-testid="run-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>Run now</AlertDialogTitle>
          <AlertDialogDescription data-testid="run-statement">{plan ? plan.statement : (writesOff ?? 'Planning the run.')}</AlertDialogDescription>
        </AlertDialogHeader>
        {plan ? (
          <div className="flex flex-col gap-3">
            <Stat label="Posts to read" value={plan.items} source={plan.price_source} />
            <Ruler label={plan.line} value={plan.line_used_cents} max={Math.max(1, plan.line_cap_cents)} limit={plan.line_cap_cents} format={() => plan.month_use_text} />
          </div>
        ) : null}
        {error ? <ErrorLine live>{error}</ErrorLine> : null}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <Button data-testid="run-confirm" disabled={!plan || busy || Boolean(writesOff)} onClick={confirm}>
            Confirm
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** The setup menu's sheets (M03 §3.11). */
const SETUP_ITEMS = [
  { id: 'checklist', label: 'First-run checklist' },
  { id: 'sources', label: 'Sources' },
  { id: 'schedule', label: 'Schedule' },
  { id: 'spend', label: 'Spend lines' },
  { id: 'keys', label: 'Keys' },
] as const;

/**
 * Not configured (W10-21): the page keeps its layout and each card says so;
 * the frame names what's missing once, with a Set up link for each (the
 * service, and the Apify key it reads posts through).
 */
function NotConfiguredBanner({ frame, sample }: { frame: Frame | null; sample: boolean }) {
  const m = frame?.mode;
  const service = m?.provider === 'contentlab' || (m?.setup ?? '').endsWith('#contentlab');
  const status = useQuery({ ...statusQuery, enabled: !sample && Boolean(m && m.state === 'not_configured' && service) });
  if (!m || m.state !== 'not_configured') return null;
  const slug = slugOf(m.setup);
  const apifyToo = service && status.data?.capabilities.apify === 'not_set_up';
  return (
    <Alert data-testid="lab-not-configured" data-mode="not_configured" data-depends={slug}>
      <AlertTitle>{m.banner ?? (slug === APIFY_SLUG ? 'Content Lab needs an Apify key' : 'Content Lab is not set up')}</AlertTitle>
      <AlertDescription className="flex flex-col gap-2">
        <span>{m.body}</span>
        <span className="flex flex-wrap items-center gap-2">
          <span className="text-cap text-g-muted">Not configured.</span>
          <SetupLink slug={slug} />
          {apifyToo ? (
            <span data-depends={APIFY_SLUG} className="flex flex-wrap items-center gap-2">
              <span className="text-cap text-g-muted">It also reads posts through an Apify key: Not set up.</span>
              <SetupLink slug={APIFY_SLUG} />
            </span>
          ) : null}
        </span>
      </AlertDescription>
    </Alert>
  );
}

/**
 * The Lab frame (W10-01) around every Lab route, in the kit's look on the
 * kit's ground: one title row ("Content Lab", the pill nav with counts where
 * a source gives them, Synced, the Ask the Lab pill, the setup menu), then the
 * actions row (Add source, New idea, Log a test, Run now or Stop, the create
 * menu) with the Sample, Fakes on and Dry chips at its right. The mode banner,
 * run progress and the run dialog keep 2.0's behaviour (M03 §3.3).
 */
export function LabLayout({ children }: { children: React.ReactNode }) {
  const { search, go } = useLabNav();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [frame, setFrameState] = useState<Frame | null>(null);
  const [started, setRunState] = useState<ActiveRun | null>(null);
  // A run already going when the page loads shows from the frame; its start comes from the run itself.
  const pendingId = frame?.active_run?.run_id ?? null;
  const run = useMemo<ActiveRun | null>(() => started ?? (pendingId ? { id: pendingId, startedAt: null } : null), [started, pendingId]);
  const [dialogSeq, setDialogSeq] = useState(0);
  const [dialog, setDialog] = useState(false);
  const askRef = useRef<HTMLInputElement>(null);
  const scoped = useScopedKeys();
  const sample = search.sample === 1;
  const status = useQuery({ ...statusQuery, enabled: !sample });
  const setFrame = useCallback((f: Frame | null) => setFrameState(f), []);
  const setRun = useCallback((r: ActiveRun | null) => setRunState(r), []);
  const openRunDialog = useCallback(() => {
    setDialogSeq((n) => n + 1);
    setDialog(true);
  }, []);
  useEffect(() => {
    // `/` focuses the Ask the Lab pill on Lab routes; Cmd K stays global (M07).
    const onKey = scoped((e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key === '/' && !e.metaKey && !e.ctrlKey && !(t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable))) {
        e.preventDefault();
        askRef.current?.focus();
      }
    });
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [scoped]);
  const writesOff = sample ? READ_ONLY : frame?.mode.state === 'not_configured' ? NEEDS_APIFY : null;
  const ctx = useMemo<LabCtx>(() => ({ frame, setFrame, sample, writesOff, run, setRun, openRunDialog }), [frame, setFrame, sample, writesOff, run, setRun, openRunDialog]);
  const open = (patch: Partial<LabSearch>) => go(patch, { closeSheets: true });
  const toPage = (to: string, patch: Partial<LabSearch> = {}) => go(patch, { to, closeSheets: true });
  const tab = tabFor(pathname);
  // Counts ride the frame only when a source gives them (null otherwise), and show from 1.
  const counts: Record<string, number | null | undefined> = { radar: frame?.open_windows, ideas: frame?.open_ideas, ledger: frame?.graded_month };
  const items = LAB_TABS.map((t) => {
    const n = counts[t.id];
    return { id: t.id, label: t.label, href: sample ? `${t.to}?sample=1` : t.to, badge: n != null && n > 0 ? <span data-testid={`${t.id}-badge`}>{String(n)}</span> : undefined };
  });
  return (
    <Ctx.Provider value={ctx}>
      <Page data-module="lab" data-testid="lab-frame">
        <div data-slot="page-header" data-layout="lab-frame.header" className="flex min-w-0 flex-col gap-4">
          <div className="lab-frame-title" data-testid="lab-title-row">
            <h1 className="text-g-ink">Content Lab</h1>
            <PillNav
              className="lab-frame-nav"
              label="Content Lab"
              items={items}
              activeId={tab}
              onSelect={(id) => {
                const t = LAB_TABS.find((x) => x.id === id);
                // A tab keeps only the sample flag; filters and sheets belong to the page they were set on.
                if (t) void navigate({ to: t.to as never, search: (sample ? { sample: 1 } : {}) as never });
              }}
            />
            <div className="lab-frame-end">
              {frame ? (
                <span className="text-cap text-g-muted" data-testid="lab-synced">
                  {frame.synced_text}
                </span>
              ) : null}
              <InputGroup className="w-52">
                <InputGroupAddon>
                  <Search className="size-4" />
                </InputGroupAddon>
                <InputGroupInput
                  ref={askRef}
                  data-testid="lab-ask"
                  placeholder="Ask the Lab"
                  aria-label="Ask the Lab"
                  onKeyDown={(e) => {
                    const v = (e.target as HTMLInputElement).value.trim();
                    if (e.key === 'Enter' && v.length >= 3) open({ ask: v });
                  }}
                />
                <InputGroupAddon align="inline-end">
                  <Kbd>/</Kbd>
                </InputGroupAddon>
              </InputGroup>
              <DropdownMenu>
                <DropdownMenuTrigger render={<Button variant="ghost" size="sm" aria-label="Setup" data-testid="lab-setup" />}>
                  <Settings2 className="size-4" />
                </DropdownMenuTrigger>
                <DropdownMenuContent>
                  {SETUP_ITEMS.map((it) => (
                    <DropdownMenuItem key={it.id} data-testid={`lab-setup-${it.id}`} onClick={() => open({ setup: it.id })}>
                      {it.label}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3" data-testid="lab-actions-row">
            <div className="lab-frame-actions">
              <Button variant="outline" size="sm" className="max-[960px]:hidden" disabled={sample} title={sample ? READ_ONLY : undefined} onClick={() => open({ setup: 'sources' })}>
                <Plus className="size-3.5" />
                Add source
              </Button>
              <Button variant="outline" size="sm" className="max-[960px]:hidden" disabled={Boolean(writesOff)} title={writesOff ?? undefined} onClick={() => toPage('/lab/ideas', { new: 1 })}>
                New idea
              </Button>
              <Button variant="outline" size="sm" className="max-[960px]:hidden" disabled={Boolean(writesOff)} title={writesOff ?? undefined} onClick={() => open({ test: 'new' })}>
                Log a test
              </Button>
              {run ? null : (
                <Button size="sm" variant="primary" data-testid="run-now" disabled={Boolean(writesOff)} title={writesOff ?? undefined} onClick={openRunDialog}>
                  Run now
                </Button>
              )}
              <DropdownMenu>
                <DropdownMenuTrigger render={<Button variant="ghost" size="sm" aria-label="Create" data-testid="toolbar-more" />}>
                  <Plus className="size-4" />
                  <ChevronDown className="size-3" />
                </DropdownMenuTrigger>
                <DropdownMenuContent>
                  <DropdownMenuItem disabled={sample} onClick={() => open({ setup: 'sources' })}>
                    Add source
                  </DropdownMenuItem>
                  <DropdownMenuItem disabled={Boolean(writesOff)} onClick={() => toPage('/lab/ideas', { new: 1 })}>
                    New idea
                  </DropdownMenuItem>
                  <DropdownMenuItem disabled={Boolean(writesOff)} onClick={() => toPage('/lab/ideas')}>
                    Generate ideas
                  </DropdownMenuItem>
                  <DropdownMenuItem disabled={Boolean(writesOff)} onClick={() => open({ test: 'new' })}>
                    Log a test
                  </DropdownMenuItem>
                  <DropdownMenuItem disabled={Boolean(writesOff)} onClick={() => toPage('/lab/ledger')}>
                    Log an outside score
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
            <div className="lab-frame-chips" data-testid="lab-chips">
              {sample ? <SampleBadge /> : null}
              {!sample && status.data?.fakes ? (
                <Badge variant="outline" data-testid="lab-fakes">
                  Fakes on
                </Badge>
              ) : null}
              {frame?.dry ? (
                <Badge tone="warn" data-testid="lab-dry">
                  Dry
                </Badge>
              ) : null}
            </div>
          </div>
        </div>
        <PageBody className="flex flex-col gap-4">
          <NotConfiguredBanner frame={frame} sample={sample} />
          <ModeBanner frame={frame} />
          <RunStrip />
          <div data-layout-content="" className="lab-body">
            {children}
          </div>
        </PageBody>
        <RunDialog key={dialogSeq} open={dialog} onOpenChange={setDialog} />
        <LabSheets />
      </Page>
    </Ctx.Provider>
  );
}
