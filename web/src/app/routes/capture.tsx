import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { Page, PageHeader } from '@/components/ui/page';
import { CaptureForm } from '@/app/frame/phone/capture-form';
import { useSession } from '@/lib/session';

/** /capture (W14-13): the manifest's New idea shortcut and "Add an idea for this day" (?day=YYYY-MM-DD). */
export const Route = createFileRoute('/capture')({
  staticData: { connections: [] },
  validateSearch: z.object({ day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().catch(undefined) }),
  component: CaptureRoute,
});

function CaptureRoute() {
  const { day } = Route.useSearch();
  const { data: session } = useSession();
  if (!session) return null;
  return (
    <Page data-testid="capture-page" className="max-w-[640px]">
      <PageHeader title="New idea" caption="It goes to your Studio ideas. Offline, it waits on this device and sends when you're back." />
      <CaptureForm key={day ?? ''} userId={session.user.id} day={day} autoFocus={false} />
    </Page>
  );
}
