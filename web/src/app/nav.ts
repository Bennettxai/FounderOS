import {
  Bot,
  Brain,
  Clapperboard,
  Cpu,
  DraftingCompass,
  FlaskConical,
  Funnel,
  Gauge,
  House,
  LayoutGrid,
  Monitor,
  MessagesSquare,
  Plug,
  Settings,
  Shapes,
  Sparkles,
  SquareTerminal,
  TreeDeciduous,
  type LucideIcon,
} from 'lucide-react';

/**
 * The 2.1 modules (SPEC §7.3): labels, routes and groups, in order. In 2.2 the
 * rail (RAIL below) replaces the grouped sidebar (C §3.11, CR80), and these
 * modules are reached from P's Apps drawer, which keeps this order (D49).
 * The breadcrumb, the module switches and the palette still read them. The shape
 * matches the library AppShell `nav` prop ({ label?, items: { id, label, icon, href }[] }[])
 * so P1 can pass it straight in. Digits 1 to 9 jump to items in this order (§6.6).
 */
export type ModuleId =
  | 'home'
  | 'chat'
  | 'studio'
  | 'lab'
  | 'funnel'
  | 'agents'
  | 'skills'
  | 'compute'
  | 'brain'
  | 'connections'
  | 'usage'
  | 'blueprint'
  | 'settings';

export type NavItem = {
  id: ModuleId;
  label: string;
  icon: LucideIcon;
  href: string;
  /** Module spec id (spec/modules). */
  module: `M${string}`;
  /** Settings can switch it off (§7.3). Home, Settings and Connections never are. */
  switchable: boolean;
};

/**
 * A launcher (W13 §4.5): a sidebar entry that opens a window instead of
 * routing (BusinessOS's own desktop, Canopy). It isn't a route, so it is not
 * in NAV_ITEMS, takes no 1 to 9 digit shortcut (existing shortcuts don't
 * move) and is never the active item. Settings can switch each off.
 */
export type LauncherId = 'desktop' | 'canopy';
export type NavLauncher = {
  kind: 'launch';
  id: LauncherId;
  label: string;
  icon: LucideIcon;
  /** fos_modules id (Settings switch). */
  moduleKey: LauncherId;
  switchable: true;
};

export type NavSection = { label?: string; items: NavItem[]; launchers?: NavLauncher[] };

export const NAV: NavSection[] = [
  {
    items: [
      { id: 'home', label: 'Home', icon: House, href: '/', module: 'M01', switchable: false },
      { id: 'chat', label: 'Chat', icon: MessagesSquare, href: '/chat', module: 'M05', switchable: true },
    ],
  },
  {
    label: 'Make',
    items: [
      { id: 'studio', label: 'Studio', icon: Clapperboard, href: '/studio', module: 'M02', switchable: true },
      { id: 'lab', label: 'Content Lab', icon: FlaskConical, href: '/lab', module: 'M03', switchable: true },
      { id: 'funnel', label: 'Funnel', icon: Funnel, href: '/funnel', module: 'M04', switchable: true },
    ],
  },
  {
    label: 'Workforce',
    items: [
      { id: 'agents', label: 'Agents', icon: Bot, href: '/agents', module: 'M05', switchable: true },
      { id: 'skills', label: 'Skills', icon: Sparkles, href: '/skills', module: 'M08', switchable: true },
      { id: 'compute', label: 'Compute', icon: Cpu, href: '/compute', module: 'M06', switchable: true },
    ],
    launchers: [
      { kind: 'launch', id: 'desktop', label: 'Desktop', icon: Monitor, moduleKey: 'desktop', switchable: true },
      { kind: 'launch', id: 'canopy', label: 'Canopy', icon: TreeDeciduous, moduleKey: 'canopy', switchable: true },
    ],
  },
  {
    label: 'Knowledge',
    items: [{ id: 'brain', label: 'Brain', icon: Brain, href: '/brain', module: 'M07', switchable: true }],
  },
  {
    label: 'System',
    items: [
      { id: 'connections', label: 'Connections', icon: Plug, href: '/connections', module: 'M10', switchable: false },
      { id: 'usage', label: 'Usage', icon: Gauge, href: '/usage', module: 'M11', switchable: true },
      { id: 'blueprint', label: 'Blueprint', icon: DraftingCompass, href: '/blueprint', module: 'M09', switchable: true },
      { id: 'settings', label: 'Settings', icon: Settings, href: '/settings', module: 'M12', switchable: false },
    ],
  },
];

export const NAV_ITEMS: NavItem[] = NAV.flatMap((s) => s.items);

/** Every launcher, in sidebar order (not routes; see NavLauncher). */
export const NAV_LAUNCHERS: NavLauncher[] = NAV.flatMap((s) => s.launchers ?? []);

/** The AppShell id of a launcher entry; never a route id. */
export const launchId = (id: LauncherId) => `launch:${id}` as const;

/** The launcher an AppShell id names, if any. */
export function launcherFor(shellId: string): NavLauncher | null {
  return NAV_LAUNCHERS.find((l) => launchId(l.id) === shellId) ?? null;
}

export function navItem(id: ModuleId): NavItem {
  const item = NAV_ITEMS.find((i) => i.id === id);
  if (!item) throw new Error(`no nav item ${id}`);
  return item;
}

/** The sidebar item a path belongs to: `/` only exactly, others by their prefix (`/brain/files` is Brain). */
export function activeNavItem(pathname: string): NavItem | null {
  const p = pathname.replace(/\/+$/, '') || '/';
  if (p === '/') return navItem('home');
  return NAV_ITEMS.find((i) => i.href !== '/' && (p === i.href || p.startsWith(`${i.href}/`))) ?? null;
}


/**
 * The rail (C §3.11, C-64, CR80): Work, Terminals, Brain, Agents, Apps (P's
 * drawer; the member's pins sit under it), then Settings pinned at the
 * bottom. It replaces the 2.1 grouped sidebar on every page. `Cmd 1` to
 * `Cmd 6` in the desktop app, `Alt 1` to `Alt 6` in a browser tab, go to the
 * items top to bottom (a browser keeps `Cmd 1` to `Cmd 8` for its tabs).
 */
export type RailId = 'work' | 'terminals' | 'brain' | 'agents' | 'apps' | 'settings';
export type RailItem = {
  id: RailId;
  label: string;
  icon: LucideIcon;
  /** No href: the item opens something (Apps opens the drawer). */
  href?: string;
  /** The fos_modules switch that can hide it (Brain, Agents); the others always show. */
  module?: ModuleId;
};

export const RAIL: RailItem[] = [
  { id: 'work', label: 'Work', icon: LayoutGrid, href: '/work' },
  { id: 'terminals', label: 'Terminals', icon: SquareTerminal, href: '/terminals' },
  { id: 'brain', label: 'Brain', icon: Brain, href: '/brain', module: 'brain' },
  { id: 'agents', label: 'Agents', icon: Bot, href: '/agents', module: 'agents' },
  { id: 'apps', label: 'Apps', icon: Shapes },
  { id: 'settings', label: 'Settings', icon: Settings, href: '/settings' },
];

/** The rail item a path belongs to, by prefix (`/brain/files` is Brain); null for a page reached from Apps. */
export function activeRailItem(pathname: string): RailItem | null {
  const p = pathname.replace(/\/+$/, '') || '/';
  return RAIL.find((i) => i.href && (p === i.href || p.startsWith(`${i.href}/`))) ?? null;
}

/**
 * The rail key a press names, 1 to 6, or null: `Cmd` digit in the desktop app,
 * `Alt` digit in a browser tab. Read from `code`, since `Alt 1` types `¡` on a Mac.
 */
export function railDigit(e: KeyboardEvent, desktop: boolean): number | null {
  if (e.defaultPrevented || e.repeat || e.ctrlKey || e.shiftKey) return null;
  if (desktop ? !(e.metaKey && !e.altKey) : !(e.altKey && !e.metaKey)) return null;
  const m = /^Digit([1-6])$/.exec(e.code);
  return m ? Number(m[1]) : null;
}
