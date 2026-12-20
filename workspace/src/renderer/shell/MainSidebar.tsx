/**
 * Build, Terminal and Apps can fold their own lists. Agents, Memory and Computers use the full panel.
 */
import { Blocks, Brain, LayoutGrid, Monitor, Settings, SquareTerminal } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { AppConfig, TabId } from '../../shared/channels';
import { isMac } from '../api';
import mark from '../assets/founderos-mark.png';
import { hostOf } from '../format';
import { GlassAgent } from '../space/GlassAgent';
import type { ReactNode } from 'react';
import { hasLayer, type Nav } from './nav';
import { MiosaMeter } from '../machines/ComputersTab';
import { useSidebarEdge } from './SidebarEdge';
import { UsageCenter } from './UsageCenter';

const TABS: ReadonlyArray<{ id: TabId; label: string; key: string; icon: React.ReactNode }> = [
  { id: 'build', label: 'Build', key: '1', icon: <LayoutGrid /> },
  { id: 'terminal', label: 'Terminal', key: '2', icon: <SquareTerminal /> },
  { id: 'apps', label: 'Apps', key: '3', icon: <Blocks /> },
  { id: 'agents', label: 'Agents', key: '4', icon: <GlassAgent id="conductor" size={16} /> },
  { id: 'memory', label: 'Memory', key: '6', icon: <Brain /> },
  { id: 'computers', label: 'Computers', key: '5', icon: <Monitor /> },
];

const DRAG = '[-webkit-app-region:drag]';
const ROW =
  'glass-transition flex h-[34px] w-full flex-none items-center gap-2.5 rounded-input px-2.5 text-start text-body outline-none focus-visible:glass-focus [&_svg]:size-4 [&_svg]:flex-none';

export function MainSidebar({ nav, onPress, onSettings, config, children }: {
  children?: ReactNode; nav: Nav; onPress(tab: TabId): void; onSettings(): void; config: AppConfig | null;
}) {
  const rail = useSidebarEdge('navigation', 0);
  const build = nav.tab === 'build';
  const compact = build && !rail.open;
  return (
    <nav
      data-main-nav
      data-compact={compact || undefined}
      style={build ? { width: rail.width } : undefined}
      data-layer={nav.layer ? 'shown' : 'folded'}
      aria-label="Screens"
      className="relative flex w-[156px] flex-none flex-col px-2 pb-3 shadow-[var(--gl-sidebar-edge),1px_0_0_var(--gl-groove)]"
    >
      {build && rail.handle}
      {/* Room for the traffic lights. */}
      <div className={cn('flex-none', DRAG, isMac ? 'h-11' : 'h-2')} />
      <div className={cn('flex h-9 flex-none items-center gap-2 px-2.5 text-body font-medium tracking-[0.01em] text-g-ink', DRAG, compact && 'justify-center')}>
        <img src={mark} alt="" className="founderos-mark size-4 opacity-90" draggable={false} />
        {!compact && 'FounderOS'}
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto [scrollbar-width:none]">
        <div className="mt-2 flex flex-none flex-col gap-0.5">
          {TABS.map((t) => {
            const on = nav.tab === t.id;
            const expandable = on && hasLayer(t.id);
            return (
              <button
                key={t.id}
                type="button"
                data-tab={t.id}
                aria-label={compact ? t.label : undefined}
                data-tab-selected={on || undefined}
                aria-current={on ? 'page' : undefined}
                aria-expanded={expandable ? nav.layer : undefined}
                title={expandable ? (nav.layer ? `Fold ${t.label}'s list away` : `Show ${t.label}'s list`) : `Open ${t.label}`}
                onClick={() => onPress(t.id)}
                className={cn(
                  ROW,
                  compact ? 'justify-center' : 'gap-0 pe-2 [&_svg]:me-2',
                  on ? 'glass-convex glass-current text-g-ink' : 'glass-row text-g-muted hover:glass-row-hover hover:text-g-ink',
                )}
              >
                {t.icon}
                <span hidden={compact} className="min-w-0 flex-1 truncate">{t.label}</span>
                <kbd hidden={compact} className="ms-0.5 font-sans text-faint text-g-dim">
                  {isMac ? '⌘' : 'Ctrl+'}
                  {t.key}
                </kbd>
              </button>
            );
          })}
        </div>

        <div className="flex-none">{children}</div>
        <span data-nav-gap className={cn('min-h-4 flex-1', DRAG)} />
        {config && <MiosaMeter compact={compact} onOpen={() => onPress('computers')} />}
        {config && <UsageCenter compact={compact} />}
        {config && (
          <button type="button" data-settings-trigger onClick={onSettings} aria-haspopup="dialog" aria-label="Settings" title="Settings"
            className={cn(ROW, 'glass-row mb-2 text-g-muted hover:glass-row-hover hover:text-g-ink', compact && 'justify-center')}>
            <Settings />{!compact && <>Settings<kbd className="ms-auto font-sans text-faint text-g-dim">{isMac ? '⌘,' : 'Ctrl+,'}</kbd></>}
          </button>
        )}
        {config?.smoke ? <span className="px-2.5 pb-1 text-cap text-g-warn">Smoke run</span> : null}
        {config && !compact ? (
          <span className="flex flex-col px-2.5 text-faint" title={`FounderOS: ${config.baseUrl}`} data-nav-host>
            <span className="text-g-dim">FounderOS</span>
            <span className="truncate text-g-muted">{hostOf(config.baseUrl)}</span>
          </span>
        ) : null}
      </div>
    </nav>
  );
}
