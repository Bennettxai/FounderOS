'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Bell, ChevronsUpDown, LogOut, Settings, User } from 'lucide-react';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
} from '@/components/ui/sidebar';
import { TooltipProvider } from '@/components/ui/tooltip';
import { SearchInput } from '@/components/ui/input-group';
import { AppearancePopover } from '@/components/ui/appearance-picker';
import { Button } from '@/components/ui/button';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

/**
 * App shell block (SPEC §15.2.1): the glass sidebar, a chrome top bar
 * (breadcrumb, search, appearance, notifications, account) and the page.
 * Data comes in as props; nothing is invented here.
 */
export type ShellNavItem = {
  id: string;
  label: string;
  icon: React.ElementType;
  href?: string;
  badge?: number;
  /** Why the item is the way it is (a launcher that isn't ready): a tooltip in every sidebar state, and the button's description. */
  hint?: string;
  /** A small link at the item's end, e.g. { label: 'Set up', href: '/compute#canopy' }. Hidden when the sidebar is icons. */
  action?: { label: string; href: string };
};
export type ShellNavGroup = { label?: string; items: ShellNavItem[] };
export type ShellUser = { name: string; email?: string; initials: string };

export type AppShellProps = {
  brand: { name: string; mark?: React.ReactNode };
  nav: ShellNavGroup[];
  footerNav?: ShellNavItem[];
  activeId: string;
  onNavigate?: (id: string, href?: string) => void;
  user?: ShellUser;
  onSignOut?: () => void;
  /** Left of the top bar: usually a Breadcrumb. */
  topbarStart?: React.ReactNode;
  /**
   * Top-bar search. `shortcut` (default 'k') binds ⌘K / Ctrl K to focus it and shows the hint; pass `false`
   * when a Command Palette owns ⌘K.
   */
  search?: { value: string; onValueChange: (v: string) => void; placeholder?: string; shortcut?: string | false };
  /** A bell button. To show the Notifications popover instead, omit this and pass `<Notifications />` in `topbarEnd`. */
  notifications?: { count: number; onOpen?: () => void };
  /** Right of the top bar, before the appearance picker: the Notifications block, actions. */
  topbarEnd?: React.ReactNode;
  children: React.ReactNode;
  /** For framed previews: render the inset as a div. */
  insetAs?: 'main' | 'div';
  className?: string;
};

function NavButton({ item, active, onNavigate }: { item: ShellNavItem; active: boolean; onNavigate?: AppShellProps['onNavigate'] }) {
  const Icon = item.icon;
  const hintId = React.useId();
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        href={item.href}
        as={item.href ? 'a' : 'button'}
        isActive={active}
        tooltip={
          item.hint ? (
            <span className="flex max-w-60 flex-col gap-0.5">
              <span>{item.label}</span>
              <span className="text-g-muted">{item.hint}</span>
            </span>
          ) : (
            item.label
          )
        }
        tooltipAlways={Boolean(item.hint)}
        aria-describedby={item.hint ? hintId : undefined}
        className={item.action ? 'pe-16' : undefined}
        onClick={(e) => {
          if (!onNavigate) return;
          // let the browser open links in a new tab or window (⌘, Ctrl, Shift, Alt-click)
          if (item.href && (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0)) return;
          e.preventDefault();
          onNavigate(item.id, item.href);
        }}
      >
        <Icon />
        <span>{item.label}</span>
      </SidebarMenuButton>
      {item.hint ? (
        <span id={hintId} hidden>
          {item.hint}
        </span>
      ) : null}
      {item.action ? (
        <a
          data-slot="sidebar-menu-link"
          href={item.action.href}
          onClick={(e) => {
            if (!onNavigate || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
            e.preventDefault();
            onNavigate(item.id, item.action!.href);
          }}
          className="absolute end-1.5 top-1/2 z-[2] -translate-y-1/2 rounded-pill px-2 py-0.5 text-faint text-g-accent-ink no-underline outline-none hover:bg-[var(--gl-row-hover-bg)] focus-visible:glass-focus group-data-[collapsible=icon]:hidden"
        >
          {item.action.label}
        </a>
      ) : item.badge ? (
        <SidebarMenuBadge>{item.badge}</SidebarMenuBadge>
      ) : null}
    </SidebarMenuItem>
  );
}

function isEditable(el: EventTarget | null) {
  return el instanceof HTMLElement && (el.isContentEditable || Boolean(el.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')));
}

export function AppShell({ brand, nav, footerNav, activeId, onNavigate, user, onSignOut, topbarStart, search, notifications, topbarEnd, children, insetAs = 'main', className }: AppShellProps) {
  const searchBox = React.useRef<HTMLDivElement | null>(null);
  const searchKey = search ? (search.shortcut === undefined ? 'k' : search.shortcut) : false;
  React.useEffect(() => {
    if (!searchKey) return;
    const h = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== searchKey) return;
      if (isEditable(e.target)) return;
      const input = searchBox.current?.querySelector('input');
      if (!input || !input.getClientRects().length) return; // hidden below md
      e.preventDefault();
      input.focus();
      input.select();
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [searchKey]);
  return (
    <TooltipProvider>
      <SidebarProvider className={className}>
        <Sidebar label={`${brand.name} navigation`}>
          <SidebarHeader>
            <div className="flex items-center gap-2.5 px-2.5 py-1.5">
              {brand.mark ?? <span aria-hidden className="size-5 flex-none rounded-[6px] bg-g-accent shadow-[0_0_10px_var(--gl-glow)]" />}
              <span className="truncate text-card-title font-medium text-g-ink group-data-[collapsible=icon]:hidden">{brand.name}</span>
            </div>
          </SidebarHeader>
          <SidebarContent>
            {nav.map((g, i) => (
              <SidebarGroup key={g.label ?? i}>
                {g.label ? <SidebarGroupLabel>{g.label}</SidebarGroupLabel> : null}
                <SidebarGroupContent>
                  <SidebarMenu>
                    {g.items.map((item) => (
                      <NavButton key={item.id} item={item} active={item.id === activeId} onNavigate={onNavigate} />
                    ))}
                  </SidebarMenu>
                </SidebarGroupContent>
              </SidebarGroup>
            ))}
          </SidebarContent>
          {footerNav?.length || user ? (
            <SidebarFooter>
              {footerNav?.length ? (
                <SidebarMenu>
                  {footerNav.map((item) => (
                    <NavButton key={item.id} item={item} active={item.id === activeId} onNavigate={onNavigate} />
                  ))}
                </SidebarMenu>
              ) : null}
              {user ? (
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <button
                        type="button"
                        className="flex w-full items-center gap-2.5 rounded-input p-1.5 text-start outline-none glass-transition hover:bg-[var(--gl-row-hover-bg)] focus-visible:glass-focus group-data-[collapsible=icon]:justify-center"
                      />
                    }
                  >
                    <Avatar size="sm">
                      <AvatarFallback>{user.initials}</AvatarFallback>
                    </Avatar>
                    <span className="flex min-w-0 flex-1 flex-col group-data-[collapsible=icon]:hidden">
                      <span className="truncate text-[13px] text-g-ink">{user.name}</span>
                      {user.email ? <span className="truncate text-faint text-g-muted">{user.email}</span> : null}
                    </span>
                    <ChevronsUpDown className="size-3.5 text-g-muted group-data-[collapsible=icon]:hidden" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent side="top" align="start" className="w-56">
                    <DropdownMenuGroup>
                      <DropdownMenuLabel>{user.name}</DropdownMenuLabel>
                      <DropdownMenuItem onClick={() => onNavigate?.('profile')}>
                        <User /> Profile
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={() => onNavigate?.('settings')}>
                        <Settings /> Settings
                      </DropdownMenuItem>
                    </DropdownMenuGroup>
                    {onSignOut ? (
                      <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem onClick={onSignOut}>
                          <LogOut /> Sign out
                        </DropdownMenuItem>
                      </>
                    ) : null}
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : null}
            </SidebarFooter>
          ) : null}
        </Sidebar>
        <SidebarInset as={insetAs}>
          <header
            data-slot="app-topbar"
            aria-label="Top bar"
            data-glass="chrome"
            className="glass-chrome sticky top-0 z-[5] flex h-14 items-center gap-3 px-4 shadow-[var(--gl-chrome-edge),0_1px_0_var(--gl-groove)] md:px-6"
          >
            <SidebarTrigger />
            <div className="min-w-0 flex-1">{topbarStart}</div>
            {search ? (
              <div ref={searchBox} className="hidden md:flex">
                <SearchInput className="w-64" value={search.value} onValueChange={search.onValueChange} placeholder={search.placeholder ?? 'Search'} shortcut={searchKey ? `mod+${searchKey}` : undefined} />
              </div>
            ) : null}
            {notifications ? (
              <Button size="icon-sm" variant="ghost" aria-label={notifications.count ? `Notifications, ${notifications.count} unread` : 'Notifications'} onClick={notifications.onOpen} className="relative">
                <Bell />
                {notifications.count ? <span key={notifications.count} aria-hidden className="absolute end-1.5 top-1.5 size-1.5 rounded-full bg-g-accent shadow-[0_0_6px_var(--gl-glow)] glass-breathe-3" /> : null}
              </Button>
            ) : null}
            {topbarEnd}
            <AppearancePopover />
          </header>
          <div className="min-w-0 flex-1">{children}</div>
        </SidebarInset>
      </SidebarProvider>
    </TooltipProvider>
  );
}
