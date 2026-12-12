import * as React from 'react';
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { departmentOf } from '@/graph/layout/knowledge';
import { pageDepartment } from '@/graph/layout/brain-radial';
import type { GraphNode, GraphPayload } from '@/graph/types';
import { agentIdOf, characterOf, type KnownAgent } from '../stage/avatars';

const KIND_LABEL: Record<string, string> = {
  core: 'Brain',
  department: 'Department',
  agent: 'Agent',
  skill: 'Skill',
  knowledge_folder: 'Folder',
  knowledge_page: 'File',
};
const STATUS_LABEL: Record<string, string> = { running: 'Running', idle: 'Idle', needs_setup: 'Needs setup', error: 'Error', live: 'Live', draft: 'Draft' };

/** The department a node belongs to, by node id (department:<uuid>), or null. */
function deptOf(n: GraphNode): string | null {
  if (n.kind === 'department') return n.id;
  if (n.kind === 'knowledge_page') return pageDepartment(n);
  if (n.kind === 'knowledge_folder') {
    const d = typeof n.data?.department_id === 'string' ? n.data.department_id : '';
    return d ? (d.startsWith('department:') ? d : `department:${d}`) : null;
  }
  return departmentOf(n);
}

type Row = { id: string; kind: string; label: string; department: string; deptId: string | null; status: string; links: number; agent: { id: string; character: string } | null };

const SrRow = React.memo(function SrRow({ r }: { r: Row }) {
  return (
    // An agent row names its avatar (W05-15): the canvas draws the same character from the atlas.
    <TableRow data-sr-node={r.id} data-dept={r.deptId ?? undefined} data-agent-id={r.agent?.id} data-agent-avatar={r.agent?.character}>
      <TableCell>{r.kind}</TableCell>
      <TableCell>{r.label}</TableCell>
      <TableCell>{r.department}</TableCell>
      <TableCell>{r.status}</TableCell>
      <TableCell>{r.links}</TableCell>
    </TableRow>
  );
});

/**
 * The screen-reader table (W06-30, M07 §3.2.12): every node the stage draws,
 * with its kind, label, department, status and connection count. Visually
 * hidden. It follows the focus in its caption, which names the focused
 * department (the canvas's live region announces each node the keys reach).
 * The rows are built once per payload and never render again on a focus, so
 * a focus costs the page one text change here.
 */
export const ScreenReaderTable = React.memo(function ScreenReaderTable({
  payload,
  focusedDeptId,
  agents,
}: {
  payload: Pick<GraphPayload, 'nodes' | 'edges'> | undefined;
  focusedDeptId: string | null;
  agents?: readonly KnownAgent[];
}) {
  const rows = React.useMemo((): Row[] => {
    if (!payload) return [];
    const known = agents ? new Map(agents.map((a) => [a.id, a])) : null;
    const byId = new Map(payload.nodes.map((n) => [n.id, n]));
    const degree = new Map<string, number>();
    for (const e of payload.edges) {
      degree.set(e.source, (degree.get(e.source) ?? 0) + 1);
      degree.set(e.target, (degree.get(e.target) ?? 0) + 1);
    }
    return payload.nodes
      .filter((n) => n.kind in KIND_LABEL)
      .map((n) => {
        const d = deptOf(n);
        return {
          id: n.id,
          kind: KIND_LABEL[n.kind] ?? n.kind,
          label: n.kind === 'knowledge_page' ? String(n.data?.title ?? n.label) : n.label,
          department: d && d !== n.id ? (byId.get(d)?.label ?? 'A department') : n.kind === 'department' ? n.label : 'None',
          deptId: d,
          status: STATUS_LABEL[n.status] ?? n.status,
          links: degree.get(n.id) ?? 0,
          agent: n.kind === 'agent' ? { id: agentIdOf(n.id), character: characterOf(n, known) } : null,
        };
      });
  }, [payload, agents]);
  const focusName = focusedDeptId ? rows.find((r) => r.id === focusedDeptId)?.label : null;
  return (
    // Visually hidden in a 1 px clipped box, so it never adds to the page's scroll height. Inside,
    // content-visibility skips its rendering work (a focus on the graph never restyles 500 rows)
    // while it stays in the accessibility tree; a fixed width keeps its table from scrolling, and
    // the bare table has no glass face, so nothing off screen is frosted.
    <div className="pointer-events-none absolute -left-[99999px] top-0 size-px overflow-hidden" data-testid="kg-sr-table" id="brain-sr-table">
      <div className="w-[1400px] [contain-intrinsic-size:1400px_20000px] [content-visibility:auto]">
        <Table bare>
          <TableCaption>Every node drawn in the Brain graph{focusName ? `. Focused: ${focusName}; its rows name it as their department` : ''}</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead>Kind</TableHead>
              <TableHead>Label</TableHead>
              <TableHead>Department</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Connections</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <SrRow key={r.id} r={r} />
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
});
