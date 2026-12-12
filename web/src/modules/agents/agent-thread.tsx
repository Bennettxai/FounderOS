import { useQuery } from '@tanstack/react-query';
import { MessagesSquare } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { ErrorLine } from '@/components/ui/error-line';
import { Skeleton } from '@/components/ui/skeleton';
import { directThreadQuery, teamThreadQuery, threadsQuery, type Thread } from './api';
import type { ProseRefs } from './prose';
import { ThreadView } from './thread-view';

type Common = {
  className?: string;
  autoFocus?: boolean;
  /** How the module's prose links back: fos-ref chips and timestamp chips (M02 §6). Absent, prose stays plain. */
  refs?: ProseRefs;
};
export type AgentThreadProps =
  | ({ threadId: string; agentId?: never; contextKey?: never } & Common)
  | ({ agentId: string; contextKey?: string | null; threadId?: never } & Common)
  | ({ threadId?: undefined; agentId?: undefined; contextKey?: undefined } & Common);

/**
 * <AgentThread> (M05-U03): the thread view, embeddable anywhere.
 * - threadId: that thread (team or one of the caller's direct threads);
 * - agentId (+ contextKey): the caller's direct thread with that agent for
 *   that context, opened once and reused (M02: contextKey "studio:t:<uuid>");
 * - neither: the workspace team thread.
 */
export function AgentThread(props: AgentThreadProps) {
  const byAgent = useQuery({ ...directThreadQuery(props.agentId ?? '', props.contextKey ?? null), enabled: !!props.agentId });
  const team = useQuery({ ...teamThreadQuery, enabled: !props.agentId && !props.threadId });
  const list = useQuery({ ...threadsQuery, enabled: !!props.threadId });
  const q = props.agentId ? byAgent : props.threadId ? list : team;
  const thread: Thread | undefined = props.agentId ? byAgent.data : props.threadId ? list.data?.find((t) => t.id === props.threadId) : team.data;

  if (q.isPending) {
    return (
      <div className="flex flex-col gap-3 p-4" data-testid="agent-thread-loading">
        <Skeleton lines={3} />
      </div>
    );
  }
  if (q.error) {
    return (
      <div className="p-4">
        <ErrorLine
          action={
            <Button size="sm" variant="ghost" onClick={() => void q.refetch()}>
              Retry
            </Button>
          }
        >
          {q.error instanceof Error ? q.error.message : 'The chat could not be opened.'}
        </ErrorLine>
      </div>
    );
  }
  if (!thread) {
    return (
      <Empty inline data-testid="agent-thread-missing">
        <EmptyHeader>
          <EmptyMedia>
            <MessagesSquare />
          </EmptyMedia>
          <EmptyTitle>This chat isn't available</EmptyTitle>
          <EmptyDescription>It was deleted, or it belongs to someone else.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  return <ThreadView thread={thread} className={props.className} autoFocus={props.autoFocus} refs={props.refs} />;
}
