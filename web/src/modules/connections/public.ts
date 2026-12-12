/**
 * The only import other modules use from Connections (spec M10 §5.6):
 *
 * - `setupHrefFor(slug, {returnTo?})`: /connections?return=<path>#<slug> after alias
 *   resolution; an unknown slug gives /connections (and warns in dev).
 * - `connectionStatus(state)`: {label, tone}, the only wording (Live, Key saved, Error, Not set up).
 * - `useConnection(slug)`: {state, usable, fake, detail, href, isLoading} from one cached query.
 * - `<SetupLink slug hint? label? returnTo?>`: the library outline button to setupHrefFor.
 * - `<ConnectionBadge slug>`: the state badge, plus "Fake" when faked.
 *
 * Rules: a view region that depends on a connection carries data-depends="<slug>";
 * library items with a setup slot get state="unconfigured" and setupHref={setupHrefFor(slug)};
 * every route declares staticData.connections; never write a /connections literal
 * (scripts/fos/no-raw-setup-href); Go handlers call connections.Require first.
 */
import type { ConnectionSlug } from '@/api/catalog.gen';

export type { ConnectionAlias, ConnectionSlug } from '@/api/catalog.gen';
export { CONNECTIONS_PATH, connectionStatus, resolveSlug, setupHrefFor, type ConnectionState, type ConnectionTone } from './model';
export { BoardSetupLink, ConnectionBadge, SetupLink, StateBadge, useConnection, type ConnectionInfo } from './setup-link';

declare module '@tanstack/react-router' {
  interface StaticDataRouteOption {
    /** The connections this route's views read (M10 §5.6); [] when none. The honesty test reads it. */
    connections?: ConnectionSlug[];
  }
}
