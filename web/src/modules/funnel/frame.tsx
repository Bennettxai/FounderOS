import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Outlet, useLocation, useNavigate, useSearch } from '@tanstack/react-router';
import { Check, Link2, RefreshCw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { Page, PageBody } from '@/components/ui/page';
import { PillNav } from '@/components/ui/pill-nav';
import { SampleBadge } from '@/components/ui/sample-badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Display, Small } from '@/components/ui/typography';
import { SetupLink, StateBadge, type ConnectionState } from '@/modules/connections/public';
import { membersQuery } from '@/modules/settings/api';
import { useSession } from '@/lib/session';
import { funnelKeys, refreshFunnel, statusQuery, type SourceStatus } from './api';
import { HEADER_TABS, PERIOD_PILL, PERIODS, activeFunnelTab, activeHeaderTab, compactSearch, compareRangeLabel, funnelParams, funnelSearchSchema, type FunnelSearch } from './model';
import { PreviewButton, SampleBanner } from './states';

/** The typed params of the current tab, with defaults, and a setter (§3.1). */
export function useFunnelParams() {
  const raw = useSearch({ strict: false }) as Record<string, unknown>;
  const search = React.useMemo(() => funnelSearchSchema.parse(raw), [raw]);
  const { pathname } = useLocation();
  const tab = activeFunnelTab(pathname);
  const navigate = useNavigate();
  const params = funnelParams(search, tab);
  const set = React.useCallback(
    (patch: Partial<FunnelSearch>, opts: { replace?: boolean } = {}) =>
      void navigate({ to: '.', search: ((s: Record<string, unknown>) => compactSearch({ ...s, ...patch } as FunnelSearch)) as never, replace: opts.replace ?? true }),
    [navigate],
  );
  return { params, search, tab, set };
}

/**
 * Whether a view's sources can be read (GET /funnel/status, always 200), so
 * a view with no key renders Not set up without asking the API for a 503.
 * The sample world never needs a key.
 */
export function useSourceGate(kind: 'crm' | 'trakyo', sample: boolean): { pending: boolean; usable: boolean } {
  const status = useQuery(statusQuery(false));
  if (sample) return { pending: false, usable: true };
  if (status.isPending) return { pending: true, usable: false };
  const slugs = kind === 'crm' ? ['attio', 'gohighlevel'] : ['trakyo'];
  // A failed status read doesn't hide the view: the view's own read then answers honestly.
  if (!status.data) return { pending: false, usable: true };
  return { pending: false, usable: status.data.sources.some((s) => slugs.includes(s.slug) && s.usable) };
}

/** Manager and up can refresh (POST /funnel/refresh). */
function useCanRefresh(): boolean {
  const session = useSession();
  const members = useQuery(membersQuery);
  const role = members.data?.find((m) => m.user_id === session.data?.user.id)?.role;
  return role === 'owner' || role === 'admin' || role === 'manager';
}

/** The chips the views report (a read failure turns a chip to Error). */
const SourcesContext = React.createContext<(s: SourceStatus[] | undefined) => void>(() => {});
export const useReportSources = () => React.useContext(SourcesContext);

/** A view reports the chips its read answered (Error with the real message when it failed). */
export function useSources(sources: SourceStatus[] | undefined) {
  const report = useReportSources();
  React.useEffect(() => {
    report(sources);
  }, [report, sources]);
}

function SourceChips({ sample, reported }: { sample: boolean; reported: SourceStatus[] | undefined }) {
  const status = useQuery(statusQuery(false));
  const navigate = useNavigate();
  const base = status.data?.sources ?? [];
  const merged = base.map((s) => reported?.find((r) => r.slug === s.slug && r.state === 'error') ?? s);
  if (status.isPending) return null;
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="funnel-sources" aria-label="Sources">
      {merged.map((s) => (
        <span key={s.slug} className="inline-flex items-center gap-1.5" data-testid={`funnel-source-${s.slug}`} data-state={s.state} data-depends={s.slug}>
          <Tooltip>
            <TooltipTrigger
              render={
                <Chip
                  size="compact"
                  pressed={false}
                  onPressedChange={() => void navigate({ to: s.slug === 'trakyo' ? '/funnel/attribution' : '/funnel/journeys', search: s.slug === 'trakyo' ? {} : { source: s.slug as 'attio' | 'gohighlevel' } })}
                  aria-label={`${s.name}: ${s.state}`}
                />
              }
            >
              {s.name}
              <StateBadge state={s.state as ConnectionState} fake={s.fake} />
            </TooltipTrigger>
            <TooltipContent>{s.error ?? (s.truncated ? `${s.name}: the pull hit its cap; more records were not read.` : `${s.name} for the funnel`)}</TooltipContent>
          </Tooltip>
        </span>
      ))}
      {sample ? <SampleBadge data-testid="funnel-sample-badge" /> : null}
    </div>
  );
}

/** W11-01: the Overview's period pill, "compared to", and the compare range pill. */
function OverviewControls() {
  const { params, set } = useFunnelParams();
  const compareItems = [
    { value: 'previous', label: compareRangeLabel(params.period, 'previous') },
    { value: 'year', label: compareRangeLabel(params.period, 'year') },
    { value: 'none', label: 'No comparison' },
  ];
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="funnel-period-controls">
      <Select value={params.period} onValueChange={(v) => set({ period: v as FunnelSearch['period'] })} items={PERIODS.map((p) => ({ value: p, label: PERIOD_PILL[p] ?? p }))}>
        <SelectTrigger size="sm" aria-label="Period" className="w-auto rounded-pill" data-testid="funnel-period">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {PERIODS.map((p) => (
            <SelectItem key={p} value={p}>
              {PERIOD_PILL[p]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Small>compared to</Small>
      <Select value={params.compare} onValueChange={(v) => set({ compare: v as FunnelSearch['compare'] })} items={compareItems}>
        <SelectTrigger size="sm" aria-label="Compare" className="w-auto rounded-pill" data-testid="funnel-compare">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {compareItems.map((c) => (
            <SelectItem key={c.value} value={c.value}>
              {c.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

/** Copy the view's link (Row 2's icon button). */
function CopyLink() {
  const [copied, setCopied] = React.useState(false);
  React.useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={copied ? 'Link copied' : 'Copy link'}
            data-testid="funnel-copy-link"
            onClick={() => {
              void navigator.clipboard?.writeText(window.location.href).then(() => setCopied(true), () => undefined);
            }}
          />
        }
      >
        {copied ? <Check /> : <Link2 />}
      </TooltipTrigger>
      <TooltipContent>{copied ? 'Link copied' : 'Copy link'}</TooltipContent>
    </Tooltip>
  );
}

const CRM = ['attio', 'gohighlevel'];

/** The source line in the footer: which CRMs are read live, or that none is keyed. */
function sourceLine(sources: SourceStatus[], sample: boolean): string {
  if (sample) return 'Sample data, read only';
  const live = sources.filter((s) => CRM.includes(s.slug) && s.usable).map((s) => s.name);
  if (live.length === 0) return 'CRM not keyed';
  return `${live.join(' and ')}, read live`;
}

/**
 * The Funnel module frame (W11-01, W11-05): row 1 is the pill row with the
 * tabs' counts (only while a CRM is live), Refresh and Connect a CRM; row 2
 * is the title with Copy link and, on the Overview, the period and compare
 * pills; then the tab; then the footer chip row (the source line, Set up,
 * Preview with sample data and each connector's chip).
 */
export function FunnelFrame() {
  const { params, tab } = useFunnelParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const canRefresh = useCanRefresh();
  const status = useQuery(statusQuery(params.sample));
  const [reportedState, setReportedState] = React.useState<{ tab: string; sources: SourceStatus[] | undefined }>({ tab, sources: undefined });
  const reported = reportedState.tab === tab ? reportedState.sources : undefined;
  const setReported = React.useCallback((sources: SourceStatus[] | undefined) => setReportedState({ tab, sources }), [tab]);
  const [busy, setBusy] = React.useState(false);
  const refresh = async () => {
    setBusy(true);
    try {
      await refreshFunnel();
      await qc.invalidateQueries({ queryKey: funnelKeys.all });
    } finally {
      setBusy(false);
    }
  };
  const sources = status.data?.sources ?? [];
  const crmLive = sources.some((s) => CRM.includes(s.slug) && s.usable);
  const counts = status.data?.counts;
  const active = activeHeaderTab(tab, params.focus);
  const items = HEADER_TABS.map((t) => {
    const n = 'count' in t && counts ? counts[t.count] : null;
    return { id: t.id, label: t.label, badge: n == null ? undefined : n, href: 'focus' in t ? `${t.href}?focus=${t.focus}` : t.href };
  });
  return (
    <SourcesContext.Provider value={setReported}>
      <Page data-module="funnel" data-funnel-tab={tab}>
        <PageBody className="gap-5 [&>*]:min-w-0" data-layout-content="">
          <div className="flex flex-wrap items-center justify-between gap-3" data-layout="funnel.tabs" data-testid="funnel-header-tabs" data-depends="attio gohighlevel">
            <PillNav
              label="Funnel views"
              className="min-w-0 max-w-full"
              items={items}
              activeId={active}
              onSelect={(id) => {
                const t = HEADER_TABS.find((x) => x.id === id);
                if (!t) return;
                const keep = params.sample ? { sample: 1 as const } : {};
                void navigate({ to: t.href, search: 'focus' in t ? { ...keep, focus: t.focus } : keep });
              }}
            />
            <div className="flex flex-none items-center gap-2">
              {canRefresh && !params.sample ? (
                <Button size="icon-sm" variant="outline" className="rounded-full" aria-label="Refresh" busy={busy} onClick={() => void refresh()} data-testid="funnel-refresh">
                  <RefreshCw />
                </Button>
              ) : null}
              {!crmLive && !params.sample && !status.isPending ? <SetupLink slug="attio" label="Connect a CRM" /> : null}
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3" data-layout="funnel.title" data-testid="funnel-title-row">
            <div className="flex items-center gap-2">
              <Display as="h1" className="text-[48px] font-light leading-none">
                Funnel
              </Display>
              <CopyLink />
            </div>
            {tab === 'overview' && !params.focus ? <OverviewControls /> : null}
          </div>
          {/* display: contents keeps the grid as it was; a later mount inside it doesn't replay PageBody's arrival (W03-05). */}
          <div className="contents">{params.sample ? <SampleBanner /> : null}</div>
          <Outlet />
          <footer className="flex flex-wrap items-center gap-2" data-layout="funnel.sources" data-testid="funnel-footer" aria-label="Sources">
            <Badge variant="outline" data-testid="funnel-source-line">
              {status.isPending ? 'Reading sources' : sourceLine(sources, params.sample)}
            </Badge>
            {!crmLive && !params.sample && !status.isPending ? <SetupLink slug="attio" /> : null}
            {params.sample || status.data?.sample_available === false ? null : <PreviewButton />}
            <SourceChips sample={params.sample} reported={reported} />
          </footer>
        </PageBody>
      </Page>
    </SourcesContext.Provider>
  );
}
