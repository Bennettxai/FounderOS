import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { agentsQuery, threadsQuery } from '@/modules/agents/api';
import { ChatsScreen } from '@/modules/agents/chats';
import { PhoneChats } from '@/modules/chat/phone/chats';
import { usePhone } from '@/app/frame/phone/use-phone';

/** /chat (M05 §3.3, U04): ?thread= picks a direct chat; none is the team thread. */
const searchSchema = z.object({
  thread: z.string().max(64).optional().catch(undefined),
  agent: z.string().optional().catch(undefined),
  sheet_tab: z.string().optional().catch(undefined),
});

export const Route = createFileRoute('/chat/')({
  validateSearch: searchSchema,
  staticData: { connections: ['llm'] },
  loader: ({ context }) => {
    void context.queryClient.prefetchQuery(threadsQuery);
    void context.queryClient.prefetchQuery(agentsQuery);
  },
  component: ChatRoute,
});

function ChatRoute() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  // W14-09: on a phone, the list fills the column and a thread opens full screen.
  if (usePhone()) return <PhoneChats threadId={search.thread ?? null} onThread={(id) => void navigate({ search: (s) => ({ ...s, thread: id ?? undefined }) })} />;
  return <ChatsScreen threadId={search.thread ?? null} onThread={(id) => void navigate({ search: (s) => ({ ...s, thread: id ?? undefined }) })} />;
}
