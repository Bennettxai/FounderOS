import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Field, FieldContent, FieldDescription, FieldTitle } from '@/components/ui/field';
import { toast } from '@/components/ui/toast';
import { PUSH_LINES, currentPushState, turnOffPush, turnOnPush, vapidKeyQuery, type PushState } from './push';

/**
 * Settings, Notifications: "Turn on for this phone" (W14-25). Permission is
 * asked only when this button is tapped. In a Safari tab on iPhone it says
 * how to add the app to the Home Screen first (iOS pushes only to Home
 * Screen apps).
 */

/** FounderOS's notification types and the switch each group gets (W14 §4.5; the types notify.Service sends). */
export const PUSH_KINDS: { id: string; types: string[]; label: string; description: string }[] = [
  { id: 'approvals', types: ['fos.approval.requested'], label: 'Approvals', description: 'When an agent or a person asks you to approve something.' },
  { id: 'chat', types: ['fos.chat.reply'], label: 'Chat replies', description: "When an agent answers in a chat you started and you aren't looking." },
  { id: 'review', types: ['fos.studio.review_ready'], label: 'Ready for review', description: 'When an edit is waiting for your review.' },
  {
    id: 'usage',
    types: ['fos.budget.alert', 'fos.budget.cap', 'fos.credits.low', 'fos.credits.expiring', 'fos.compute.hard_stop', 'fos.compute.hard_stopped', 'fos.compute.ttl'],
    label: 'Usage alerts',
    description: 'When a budget or credits run low, or a machine is about to stop.',
  },
];

export function PushThisDevice() {
  const key = useQuery(vapidKeyQuery);
  const [state, setState] = React.useState<PushState | null>(null);
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => {
    let live = true;
    void currentPushState().then((s) => live && setState(s));
    return () => {
      live = false;
    };
  }, []);
  if (!key.data) return null;
  const s = state ?? 'off';
  return (
    <Field orientation="horizontal" data-testid="push-device" data-state={s}>
      <FieldContent>
        <FieldTitle>This phone</FieldTitle>
        <FieldDescription data-testid="push-device-line">{PUSH_LINES[s]}</FieldDescription>
      </FieldContent>
      {s === 'off' || s === 'denied' ? (
        <Button
          variant="primary"
          size="sm"
          className="min-h-11 flex-none"
          disabled={busy || s === 'denied'}
          data-testid="push-turn-on"
          onClick={async () => {
            setBusy(true);
            try {
              const next = await turnOnPush(key.data as string);
              setState(next);
              if (next === 'on') toast.success(PUSH_LINES.on);
            } catch (err) {
              toast.error("Couldn't turn notifications on", { description: err instanceof Error ? err.message : String(err) });
            } finally {
              setBusy(false);
            }
          }}
        >
          Turn on for this phone
        </Button>
      ) : s === 'on' ? (
        <Button
          variant="outline"
          size="sm"
          className="min-h-11 flex-none"
          disabled={busy}
          data-testid="push-turn-off"
          onClick={async () => {
            setBusy(true);
            try {
              setState(await turnOffPush());
            } catch (err) {
              toast.error("Couldn't turn notifications off", { description: err instanceof Error ? err.message : String(err) });
            } finally {
              setBusy(false);
            }
          }}
        >
          Turn off
        </Button>
      ) : null}
    </Field>
  );
}
