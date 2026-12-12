import { Badge } from '@/components/ui/badge';
import { SetupLink } from '@/modules/connections/public';
import { LAB_SLUG } from './api';

/**
 * W10-21: the page shell Go answers without the service or the Apify key
 * names every region in `sections` with state not_configured and its Set up
 * href. Each card then shows its own Not configured chip and Set up link in
 * its own box, so the page keeps its layout (SPEC §3.3).
 */
export type Sections = Record<string, { state: 'ready' | 'empty' | 'not_configured' | 'thin'; setup: string | null }> | undefined;

/** The connection slug a section's Set up href names (its hash: apify, contentlab). */
export function slugOf(setup: string | null | undefined): string {
  const s = setup?.split('#')[1];
  return s && /^[a-z0-9_-]+$/.test(s) ? s : LAB_SLUG;
}

/** The slug to set up when this region isn't configured, else null. */
export function notConfigured(v: { sections?: Sections }, id: string): string | null {
  const s = v.sections?.[id];
  return s && s.state === 'not_configured' ? slugOf(s.setup) : null;
}

/** A region's Not configured line: the chip and its Set up link, nothing numeric. */
export function NotConfiguredNote({ slug, className }: { slug: string; className?: string }) {
  return (
    <div data-testid="lab-section-nc" data-depends={slug} className={['flex flex-wrap items-center gap-2', className].filter(Boolean).join(' ')}>
      <Badge variant="outline" size="xs">
        Not configured
      </Badge>
      <SetupLink slug={slug} />
    </div>
  );
}
