import { getWorkspaceId, useWorkspaceId } from '@/api/workspace';
import type { KindRenderer } from '@/canvas';
import { WindowState } from '@/canvas/kinds/renderers/shared';
import { TeamMap } from '@/modules/home/team-map';

export const agentsRenderer: KindRenderer = {
  kind: 'agents',
  create: async () => {
    const id = getWorkspaceId();
    if (!id) throw new Error('Choose a workspace to open its team map.');
    return { ref: { type: 'agents', id }, props: {}, title: 'Agents' };
  },
  Live({ win }) {
    const id = useWorkspaceId();
    if (!id || win.ref?.type !== 'agents' || win.ref.id !== id) {
      return <WindowState state="empty" title="Agents" line="This map is unavailable in this workspace." />;
    }
    return <div className="h-full overflow-auto p-4"><TeamMap /></div>;
  },
  Snapshot: () => <WindowState state="cold" title="Agents" line="Zoom in to see the team map." />,
};
