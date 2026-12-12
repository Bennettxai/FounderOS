import { useQuery } from '@tanstack/react-query';
import { Empty } from '@/components/ui/empty';
import { ErrorLine } from '@/components/ui/error-line';
import { Notifications } from '@/components/notifications';
import { Sheet, SheetBody, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Spinner } from '@/components/ui/spinner';
import { notificationsQuery, type Notification } from '@/lib/notifications';
import { AgentAvatar, type AvatarAgent } from '@/avatars';
import { useAvatarAgents } from '@/modules/agents/avatar-edit';

/**
 * A notice from an agent (a chat reply) names it in `metadata.agent_id` (W14), and the row shows that
 * agent's character in the kit's avatar slot (W05-15, L-W05-3). Other notices have no avatar.
 */
const toInbox = (n: Notification, look: (ref: { id: string }) => AvatarAgent) => {
  const agentId = n.metadata?.agent_id;
  return {
    id: n.id,
    title: n.title,
    body: n.body || undefined,
    time: n.created_at,
    read: n.is_read,
    avatar: agentId ? <AgentAvatar agent={look({ id: agentId })} size="sm" decorative /> : undefined,
  };
};

/** The bell opens this: the user's upstream notifications, newest first, in the library inbox. */
export function NotificationsInbox({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const list = useQuery({ ...notificationsQuery, enabled: open });
  const look = useAvatarAgents(open && !!list.data?.some((n) => n.metadata?.agent_id));
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" size={400} data-testid="notifications-inbox">
        <SheetHeader>
          <SheetTitle>Notifications</SheetTitle>
        </SheetHeader>
        <SheetBody>
          {list.isPending ? (
            <Empty inline>
              <Spinner size="md" />
            </Empty>
          ) : list.error ? (
            <ErrorLine live>{list.error.message}</ErrorLine>
          ) : (
            <Notifications inline notifications={list.data.map((n) => toInbox(n, look))} />
          )}
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}
