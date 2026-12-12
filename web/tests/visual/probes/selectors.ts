/**
 * The selectors every probe shares (W03 §4, §5.2). One list, so the frost
 * probe, the bounce probe and the pixel probe agree on what a popup, a
 * landmark and a widget are.
 */

/** A popup: whatever an overlay trigger opens (W03 §4's "overlay trigger"). */
export const POPUP = [
  '[role=dialog]',
  '[role=alertdialog]',
  '[role=menu]',
  '[role=listbox]',
  '[role=tooltip]',
  '[data-slot=popover-content]',
  '[data-slot=hover-card-content]',
  '[data-slot=sheet-content]',
  '[data-slot=dialog-content]',
  '[data-slot=alert-dialog-content]',
  '[data-slot=drawer-content]',
  '[data-slot=select-content]',
  '[data-slot=combobox-content]',
  '[data-slot=dropdown-menu-content]',
  '[data-slot=dropdown-menu-sub-content]',
  '[data-slot=context-menu-content]',
  '[data-slot=menubar-content]',
  '[data-slot=navigation-menu-content]',
  '[data-slot=tooltip-content]',
  '[data-slot=toast]',
  '.glass-scrim',
].join(', ');

/** Landmarks the bounce probe follows (W03-12), re-queried by selector every frame. */
export const LANDMARKS = [
  'main h1',
  '[data-slot=page-header]',
  '[data-slot=tabs-list]',
  '[role=tablist]',
  '[data-slot=breadcrumb]',
  '[data-slot=app-topbar]',
];

/** A widget: a glass face (the clip, fit and frost-scope probes' unit). */
export const WIDGETS = '.glass-face, .glass-hero';

/** What the frost-change probe compares before and after a click (W03-11). */
export const FROST_PROBED = '.glass-face, .glass-hero, [data-glass]';

/**
 * Surfaces that keep real backdrop-filter once L-W03-1 lands (W03-01): the
 * top bar, the dock, sticky chrome bars, the scrim, and faces with the kit's
 * opt-in. Everything inside a popup is allowed too (checked with POPUP).
 * `.glass-frost` and `[data-frost]` are the opt-in names L-W03-1 item 4
 * proposes; they get the kit's real name when v1.1.0 lands.
 */
export const FROST_ALLOWED = ['[data-slot=app-topbar]', '[data-slot=dock]', '.glass-scrim', '.glass-frost', '[data-frost]'];

/** Sticky or fixed chrome bars may keep frost; in-flow chrome may not (L-W03-1 item 1). */
export const CHROME = "[data-glass='chrome']";

/** The trigger crawler's selector (W03-10). */
export const TRIGGERS = 'button, [role=tab], [role=combobox], [role=switch], [aria-haspopup], summary, [data-slot$=trigger]';

/** Hover-only surfaces (W03-26): what opens on hover alone. */
export const HOVER_TRIGGERS = '[data-slot=tooltip-trigger], [data-slot=hover-card-trigger]';

/** A submenu trigger inside an open menu (W03-27). */
export const SUBMENU_TRIGGERS = '[role=menuitem][aria-haspopup]:not([aria-haspopup=false]), [data-slot$=sub-trigger]';

/**
 * What the drag probe drags (W03-29): native drags (calendar events, queue
 * rows), resizable panel handles, the sidebar's width handle, Blueprint's
 * stage, whose nodes don't move: a drag on its background pans the map, and
 * (C-88) a canvas window's title bar, which moves the window over the plane.
 */
export const DRAGGABLES = "[draggable=true], [data-slot=resizable-handle], [data-slot=sidebar-rail], [data-layout='blueprint.stage'], [data-window-titlebar]";

/** Trigger names the crawler never clicks (W03-10, Q-W03-6). */
export const DESTRUCTIVE = /delete|remove|revoke|disconnect|sign out|reset|archive|deactivate|cancel subscription/i;

/** Collapsible and accordion panels (W03-06). */
export const COLLAPSE_PANEL = '.glass-collapse';
