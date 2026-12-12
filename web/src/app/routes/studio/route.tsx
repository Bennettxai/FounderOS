import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { statusQuery } from '@/modules/studio/api';
import { StudioFrame } from '@/modules/studio/frame';
import { PhoneStudioFrame } from '@/modules/studio/phone/frame';
import { usePhone } from '@/app/frame/phone/use-phone';

/**
 * /studio and its routes (M02 §3.1): the header's tabs and overflow menu, and
 * the sheets that open over any Studio route from ?sheet= (deep-linkable;
 * Back and Escape close).
 */
export const Route = createFileRoute('/studio')({
  validateSearch: z.object({
    sheet: z.string().max(200).optional().catch(undefined),
    tab: z.string().max(20).optional().catch(undefined),
    about: z.string().max(200).optional().catch(undefined),
  }),
  staticData: { connections: ['llm', 'miosa', 'zernio', 'apify', 'optimalengine'] },
  loader: ({ context }) => void context.queryClient.prefetchQuery(statusQuery),
  component: StudioRoute,
});

/** W14: on a phone the frame gives way to the phone's top bar and a pill row. */
function StudioRoute() {
  return usePhone() ? <PhoneStudioFrame /> : <StudioFrame />;
}
