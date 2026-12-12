import { Link, useLocation, useNavigate, useSearch } from '@tanstack/react-router';
import { useCallback } from 'react';
import { labSearchSchema, withoutSheets, type LabSearch } from './search';

function compact(next: Record<string, unknown>): Record<string, unknown> {
  for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
  return next;
}

/** Lab navigation over the typed router: merge a patch into the Lab search (sheets push history). */
export function useLabNav() {
  const search = useSearch({ strict: false }) as LabSearch;
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const go = useCallback(
    (patch: Partial<LabSearch>, opts: { to?: string; replace?: boolean; closeSheets?: boolean } = {}) => {
      const base = opts.closeSheets ? withoutSheets(search) : search;
      void navigate({ to: (opts.to ?? pathname) as never, search: compact({ ...base, ...patch }) as never, replace: opts.replace });
    },
    [navigate, pathname, search],
  );
  return { search, pathname, go };
}

/** A link that opens a sheet or sets filters on the current Lab route. */
export function LabLink({
  patch,
  to,
  className,
  children,
  ...rest
}: { patch: Partial<LabSearch>; to?: string; className?: string; children: React.ReactNode } & React.HTMLAttributes<HTMLAnchorElement> & Record<`data-${string}`, string>) {
  const search = useSearch({ strict: false }) as LabSearch;
  const { pathname } = useLocation();
  return (
    <Link to={(to ?? pathname) as never} search={compact({ ...search, ...patch }) as never} className={className} {...rest}>
      {children}
    </Link>
  );
}

/**
 * Where a view model's href goes (the fork writes them: "?post=<id>",
 * "?setup=sources", "/lab/breakouts?creator=<id>&days=30", "#lab-brief"):
 * a patch on this route, another Lab route with its own search, or an anchor.
 */
export type HrefTarget = { kind: 'patch'; patch: Partial<LabSearch> } | { kind: 'route'; to: string; search: Partial<LabSearch> } | { kind: 'anchor'; href: string };

export function hrefTarget(href: string): HrefTarget {
  if (href.startsWith('#')) return { kind: 'anchor', href };
  const [path, query = ''] = href.split('?');
  const search = labSearchSchema.parse(Object.fromEntries(new URLSearchParams(query))) as Partial<LabSearch>;
  for (const k of Object.keys(search) as (keyof LabSearch)[]) if (search[k] === undefined) delete search[k];
  return path ? { kind: 'route', to: path, search } : { kind: 'patch', patch: search };
}

/** A link from a view model's href (keeps the sample flag on a route change). */
export function LabHref({ href, className, children, ...rest }: { href: string; className?: string; children: React.ReactNode } & React.HTMLAttributes<HTMLAnchorElement> & Record<`data-${string}`, string>) {
  const search = useSearch({ strict: false }) as LabSearch;
  const t = hrefTarget(href);
  if (t.kind === 'anchor')
    return (
      <a href={t.href} className={className} {...rest}>
        {children}
      </a>
    );
  if (t.kind === 'patch')
    return (
      <LabLink patch={t.patch} className={className} {...rest}>
        {children}
      </LabLink>
    );
  return (
    <Link to={t.to as never} search={compact({ ...t.search, ...(search.sample === 1 ? { sample: 1 } : {}) }) as never} className={className} {...rest}>
      {children}
    </Link>
  );
}

/** Follow a view model's href in code (Enter on a widget). */
export function useOpenHref() {
  const { go, search } = useLabNav();
  const navigate = useNavigate();
  return useCallback(
    (href: string) => {
      const t = hrefTarget(href);
      if (t.kind === 'anchor') document.getElementById(t.href.slice(1))?.scrollIntoView({ block: 'start' });
      else if (t.kind === 'patch') go(t.patch);
      else void navigate({ to: t.to as never, search: compact({ ...t.search, ...(search.sample === 1 ? { sample: 1 } : {}) }) as never });
    },
    [go, navigate, search.sample],
  );
}
