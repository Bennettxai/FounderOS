import * as React from 'react';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable';
import type { LayoutNode, SplitPath } from '../panes/core/types';

/**
 * The pane tree (T-16): a binary split tree drawn with the kit's resizable
 * groups, nested. Each split's first panel takes its splitPercentage;
 * dragging a divider reports the new percentage for that split's path.
 */
export function PaneTree({
  node,
  renderPane,
  onResize,
  path = [],
}: {
  node: LayoutNode;
  renderPane: (paneId: string) => React.ReactNode;
  onResize: (path: SplitPath, percentage: number) => void;
  path?: SplitPath;
}) {
  if (node.type === 'pane') {
    return (
      <div data-pane-id={node.paneId} className="size-full min-h-0 min-w-0">
        {renderPane(node.paneId)}
      </div>
    );
  }
  const first = node.splitPercentage ?? 50;
  return (
    <ResizablePanelGroup
      direction={node.direction}
      data-split={node.direction}
      onLayout={(sizes: number[]) => {
        const s = sizes[0];
        if (typeof s === 'number' && Math.abs(s - first) > 0.5) onResize(path, s);
      }}
    >
      <ResizablePanel defaultSize={first} minSize={10}>
        <PaneTree node={node.first} renderPane={renderPane} onResize={onResize} path={[...path, 'first']} />
      </ResizablePanel>
      <ResizableHandle />
      <ResizablePanel defaultSize={100 - first} minSize={10}>
        <PaneTree node={node.second} renderPane={renderPane} onResize={onResize} path={[...path, 'second']} />
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}
