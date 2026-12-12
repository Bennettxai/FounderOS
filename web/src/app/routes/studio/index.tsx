import { createFileRoute } from '@tanstack/react-router';
import { briefQuery, threadsQuery } from '@/modules/studio/api';
import { StudioLanding } from '@/modules/studio/landing';
import { PhoneStudio } from '@/modules/studio/phone/frame';
import { usePhone } from '@/app/frame/phone/use-phone';

/** /studio: the chat landing (M02 §3.5); ?about=edit:<id> pins a subject, ?about=shot:<id> attaches a shot. */
export const Route = createFileRoute('/studio/')({
  staticData: { connections: ['llm'] },
  loader: ({ context }) => {
    void context.queryClient.prefetchQuery(briefQuery);
    void context.queryClient.prefetchQuery(threadsQuery());
  },
  component: StudioIndex,
});

/** W14-12: on a phone, To review leads, then the chat. */
function StudioIndex() {
  return usePhone() ? <PhoneStudio /> : <StudioLanding />;
}
