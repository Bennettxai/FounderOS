import { useQuery } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { canvasJSON } from '@/modules/work/http';
import type { KindRenderer, LiveProps, SnapshotProps } from '../contract';
import { widgetFor, widgetsStore, type WidgetBodyProps } from '../registry';
import { WindowState } from './shared';

/**
 * widget (C §3.9, C-43): C draws the frame; the body is whatever is
 * registered for `props.widget` (P's Home widgets, CR42; C's Space
 * activity). A key nobody registered says so.
 */
export type WidgetProps = { widget: string; settings?: Record<string, unknown> };

function WidgetLive({ win, level }: LiveProps<WidgetProps>) {
  useSyncExternalStore(widgetsStore.subscribe, widgetsStore.snapshot);
  const Body = widgetFor(win.props.widget);
  if (!Body) return <WindowState title={win.title || 'Widget'} line="Not available yet" state="unavailable" />;
  // A registered body, looked up by key: the registry holds one stable component per key.
  // eslint-disable-next-line react-hooks/static-components
  return <Body win={win} level={level} />;
}

function WidgetSnapshot({ win }: SnapshotProps<WidgetProps>) {
  return <WindowState title={win.title || 'Widget'} line="Zoom in to see it live" state="cold" />;
}

export const widgetRenderer: KindRenderer<WidgetProps> = { kind: 'widget', Live: WidgetLive, Snapshot: WidgetSnapshot };

// ---- C's own widget: Space activity, from the op journal ----

type Entry = { seq: number; op_id: string; actor: { kind: string; id: string }; ops: Array<{ k: string }>; at: string };
const VERB: Record<string, string> = {
  'win.create': 'opened a window',
  'win.set': 'changed a window',
  'win.delete': 'deleted a window',
  'win.restore': 'restored a window',
  'group.create': 'made a group',
  'group.set': 'changed a group',
  'group.delete': 'removed a group',
  'space.set': 'changed the space',
};

export function describe(e: Entry): string {
  const k = e.ops[0]?.k ?? '';
  const who = e.actor.kind === 'member' ? 'A member' : e.actor.kind === 'agent' ? 'An agent' : e.actor.kind === 'guest' ? 'A guest' : 'FounderOS';
  return `${who} ${VERB[k] ?? 'made a change'}${e.ops.length > 1 ? ` (${e.ops.length} changes)` : ''}`;
}

export function SpaceActivity({ win }: WidgetBodyProps) {
  const space = win.space_id;
  const q = useQuery({
    queryKey: ['canvas', 'space', space, 'activity'],
    queryFn: async () => {
      const st = await canvasJSON<{ seq: number }>(`/${space}/state`);
      const r = await canvasJSON<{ ops: Entry[] }>(`/${space}/ops?after=${Math.max(0, st.seq - 30)}`);
      return r.ops.reverse();
    },
  });
  if (q.isError) return <WindowState title="Space activity" line="The activity couldn't be loaded." state="error" />;
  if (!q.data) return <WindowState title="Space activity" line="Loading" state="loading" />;
  if (q.data.length === 0) return <WindowState title="Space activity" line="No changes yet" state="empty" />;
  return (
    <ol className="cv-activity" aria-label="Space activity, newest first">
      {q.data.map((e) => (
        <li key={e.seq}>
          <span>{describe(e)}</span>
          <time dateTime={e.at}>{new Date(e.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
        </li>
      ))}
    </ol>
  );
}
