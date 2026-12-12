import { DotNumber } from '@/components/ui/dot-number';
import { Muted, Small } from '@/components/ui/typography';
import { setupHrefFor } from '@/modules/connections/public';
import { YearGrid } from '@/modules/burn/heatmap';
import { short } from '@/modules/burn/model';
import type { HomePayload } from './api';
import { dollars } from './model';
import { SectionCard } from './section-card';

/**
 * Home's usage card (W04 §3.5, W04-25): the year grid at 10 px with the
 * newest week in view, "Last year" in dot digits in the header, and a strip
 * under it with FounderOS's metered models and MIOSA compute this month.
 * With no history it keeps its size: the grid's Not configured with a Set up
 * link to Raw reading, and the strip's own states. Owners and admins only.
 */
export function HomeUsageCard({ section }: { section: HomePayload['sections']['usage'] | undefined }) {
  const d = section?.data;
  const year = d?.year;
  const last = year && year.state !== 'not_configured' && year.stats.last_year_tokens !== null ? short(year.stats.last_year_tokens) : null;
  const models = d?.models_month;
  const compute = d?.compute_month;
  return (
    <SectionCard
      name="usage"
      title="Claude Code and Codex usage"
      section={section}
      description="Token burn per day, last 12 months. Input, output and cache writes."
      action={
        <div className="flex flex-col items-end gap-1" data-testid="home-usage-last-year">
          <Small className="text-g-muted">Last year</Small>
          <DotNumber value={last} size={3} label="Last year" />
        </div>
      }
      className="fos-home-usage"
      data-layout="home.usage"
      data-region="home.usage"
      data-testid="home-usage"
    >
      <YearGrid year={year} cell={10} setupHref={section?.setup?.href ?? '/usage?raw=sources'} label="Claude Code and Codex burn per day, last 12 months" />
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1" data-testid="home-usage-strip">
        <span className="flex items-baseline gap-1.5" data-strip="models" title="FounderOS's metered model tokens and cost this month, from the ledger">
          <Small className="text-g-muted">Models</Small>
          {models?.tokens == null ? (
            <Muted className="text-cap">Not reported</Muted>
          ) : (
            <span className="text-cap tabular-nums text-g-ink">
              {short(models.tokens)} tokens{models.cents != null ? ` · ${dollars(models.cents)}` : ''}
            </span>
          )}
        </span>
        <span className="flex items-baseline gap-1.5" data-strip="compute" data-depends={compute?.state === 'not_configured' ? 'miosa' : undefined} title="MIOSA credits used this month">
          <Small className="text-g-muted">Compute</Small>
          {compute?.state === 'not_configured' ? (
            <>
              <Muted className="text-cap">Not configured</Muted>
              <a href={setupHrefFor('miosa')} className="text-cap text-g-accent-ink underline underline-offset-2">
                Set up
              </a>
            </>
          ) : compute?.state === 'error' ? (
            <Muted className="text-cap">Could not load</Muted>
          ) : compute?.credits == null ? (
            <Muted className="text-cap">Not reported</Muted>
          ) : (
            <span className="text-cap tabular-nums text-g-ink">{Math.round(compute.credits).toLocaleString('en-US')} credits</span>
          )}
        </span>
      </div>
    </SectionCard>
  );
}
