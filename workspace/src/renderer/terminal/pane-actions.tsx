/**
 * The buttons in a pane's header (split, close) and the pane's right-click
 * menu. Paradev's engine draws neither by default; its app supplies them, and
 * these follow that app's useDefaultPaneActions and
 * useDefaultContextMenuActions (apps/desktop/src/renderer/routes/
 * _authenticated/_dashboard/workspace/$workspaceId/hooks/, MIT, see
 * THIRD_PARTY_NOTICES.md): same entries, same order, same wording, minus the
 * browser and desktop panes this app does not have. A split always adds a
 * plain shell, in the folder of the pane it splits.
 */
import {
  resolveTabTitle,
  type ContextMenuActionConfig,
  type PaneActionConfig,
  type PaneRegistry,
  type RendererContext,
} from '@superset/panes';
import { Columns2, Equal, MoveRight, Plus, Rows2, X } from 'lucide-react';
import type { PtyCwd } from '../../shared/ipc-schemas';
import { KEYS, type ShortcutLabels } from './keys';
import { isTerminalPane, terminalPane, type PaneData } from './pane-data';

type Context = RendererContext<PaneData>;

/** The shell a split adds: in the split pane's folder, else the workspace's. */
const shellBeside = (ctx: Context, cwd: PtyCwd) => terminalPane('shell', isTerminalPane(ctx.pane) ? ctx.pane.data.cwd : cwd);

export function paneHeaderActions(cwd: PtyCwd): PaneActionConfig<PaneData>[] {
  return [
    {
      key: 'split',
      // Like Paradev's: beside a pane that already has a neighbour to its side, split downwards.
      icon: (ctx) => (ctx.pane.parentDirection === 'horizontal' ? <Rows2 className="size-3.5" /> : <Columns2 className="size-3.5" />),
      label: 'Split pane',
      tooltip: 'Split pane',
      onClick: (ctx) => ctx.actions.split(ctx.pane.parentDirection === 'horizontal' ? 'down' : 'right', shellBeside(ctx, cwd)),
    },
    {
      key: 'close',
      label: 'Close pane',
      icon: <X className="size-3.5" />,
      onClick: (ctx) => ctx.actions.close(),
    },
  ];
}

export function paneContextMenuActions(
  cwd: PtyCwd,
  registry: PaneRegistry<PaneData>,
  keys: ShortcutLabels = KEYS,
): ContextMenuActionConfig<PaneData>[] {
  return [
    {
      key: 'split-horizontal',
      label: 'Split Horizontally',
      icon: <Rows2 />,
      shortcut: keys.splitDown,
      onSelect: (ctx) => ctx.actions.split('down', shellBeside(ctx, cwd)),
    },
    {
      key: 'split-vertical',
      label: 'Split Vertically',
      icon: <Columns2 />,
      shortcut: keys.splitRight,
      onSelect: (ctx) => ctx.actions.split('right', shellBeside(ctx, cwd)),
    },
    {
      key: 'equalize-splits',
      label: 'Equalize Pane Splits',
      icon: <Equal />,
      onSelect: (ctx) => ctx.store.getState().equalizeTab({ tabId: ctx.tab.id }),
    },
    { key: 'sep-move', type: 'separator' },
    {
      key: 'move-to-tab',
      label: 'Move to Tab',
      icon: <MoveRight />,
      children: (ctx) => {
        const tabs = ctx.store.getState().tabs;
        const others = tabs.filter((t) => t.id !== ctx.tab.id);
        const items: ContextMenuActionConfig<PaneData>[] = others.map((tab) => ({
          key: `move-to-${tab.id}`,
          label: resolveTabTitle(tab, tabs, registry, (number) => `Tab ${number}`),
          onSelect: () => ctx.store.getState().movePaneToTab({ paneId: ctx.pane.id, targetTabId: tab.id }),
        }));
        if (others.length > 0) items.push({ key: 'sep-new-tab', type: 'separator' });
        items.push({
          key: 'move-to-new-tab',
          label: 'New Tab',
          icon: <Plus />,
          onSelect: () => ctx.store.getState().movePaneToNewTab({ paneId: ctx.pane.id }),
        });
        return items;
      },
    },
    { key: 'sep-close', type: 'separator' },
    {
      key: 'close-pane',
      label: 'Close Pane',
      icon: <X />,
      variant: 'destructive',
      shortcut: keys.closePane,
      onSelect: (ctx) => ctx.actions.close(),
    },
  ];
}
