import { useQuery } from '@tanstack/react-query';
import { AgentThread } from '@/modules/agents/public';
import { canvasFetch } from '@/modules/work/http';
import type { KindRenderer, LiveProps, SnapshotProps } from '../contract';
import { WindowState } from './shared';

/**
 * Interim renderers for P1 (C-42): chats through 2.1's thread view (CR54;
 * A replaces them in P3) and the video window's poster from the edit's
 * latest Studio version (V replaces it in P5). Module windows are P's
 * renderer (P-12).
 */

function ChatLive({ win }: LiveProps) {
  if (!win.ref?.id) return <WindowState title="Chat" line="This window has no thread." state="empty" />;
  return (
    <div className="cv-chat" data-chat-window>
      <AgentThread threadId={win.ref.id} />
    </div>
  );
}

function ChatSnapshot({ win }: SnapshotProps) {
  return <WindowState title={win.title || 'Chat'} line="Zoom in to see the conversation" state="cold" />;
}

export const agentChatRenderer: KindRenderer = { kind: 'agent_chat', Live: ChatLive, Snapshot: ChatSnapshot };
export const conductorRenderer: KindRenderer = { kind: 'conductor', Live: ChatLive, Snapshot: ChatSnapshot };

// ---- video: the poster only, until V's player (P5) ----

type EditDetail = { edit?: { name?: string; poster_url?: string | null } };

function usePoster(editId: string) {
  return useQuery({
    queryKey: ['studio', 'edits', editId, 'poster'],
    enabled: !!editId,
    queryFn: async () => {
      const res = await canvasFetch(`/api/v1/fos/studio/edits/${encodeURIComponent(editId)}`);
      if (!res.ok) return null;
      const d = (await res.json()) as EditDetail;
      return { name: d.edit?.name ?? '', url: d.edit?.poster_url ?? null };
    },
  });
}

function VideoPoster({ win }: { win: LiveProps['win'] }) {
  const q = usePoster(win.ref?.id ?? '');
  if (!q.data?.url) return <WindowState title={win.title || q.data?.name || 'Video'} line={q.isPending ? 'Loading' : 'No version yet'} state="poster" />;
  return <img className="cv-poster" src={q.data.url} alt={`${win.title || q.data.name}, latest version`} data-video-poster />;
}

export const videoRenderer: KindRenderer = {
  kind: 'video',
  Live: ({ win }: LiveProps) => <VideoPoster win={win} />,
  Snapshot: ({ win }: SnapshotProps) => <VideoPoster win={win} />,
};
