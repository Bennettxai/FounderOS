import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { SettingsCard } from '@/components/settings';
import { Badge } from '@/components/ui/badge';
import { Field, FieldContent, FieldDescription, FieldLabel, FieldTitle } from '@/components/ui/field';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { notificationPrefsQuery, pushQuery, putNotificationPrefs, type NotificationPrefs } from '../api';
import { defineSaver, useDraft } from '../drafts';
import { browserTimezone, timezones } from '../model';
import { DocsSetupLink, TabError, TabLoading } from '../shared';
import { PUSH_KINDS, PushThisDevice } from '@/pwa/push-settings';

type Form = {
  email: boolean;
  inApp: boolean;
  push: boolean;
  quiet: boolean;
  quietStart: string;
  quietEnd: string;
  quietTz: string;
  /** W14-25: push on or off per notification type (upstream's type_settings). */
  kinds: Record<string, boolean>;
  /** The stored type_settings, so types without a switch here keep theirs. */
  typeSettings: Record<string, { in_app?: boolean; push?: boolean; email?: boolean }>;
};

/** Upstream returns times as "HH:MM:SS" or a pgtype object; the form uses "HH:MM". */
export function hhmm(v: unknown): string {
  if (typeof v === 'string') return /^\d{2}:\d{2}/.test(v) ? v.slice(0, 5) : '';
  if (v && typeof v === 'object') {
    const o = v as { Microseconds?: unknown; Valid?: unknown };
    if (o.Valid === true && typeof o.Microseconds === 'number') {
      const mins = Math.floor(o.Microseconds / 60_000_000);
      return `${String(Math.floor(mins / 60) % 24).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
    }
  }
  return '';
}

const toForm = (p: NotificationPrefs): Form => ({
  email: p.email_enabled !== false,
  inApp: p.in_app_enabled !== false,
  push: p.push_enabled !== false,
  quiet: p.quiet_hours_enabled === true,
  quietStart: hhmm(p.quiet_hours_start) || '22:00',
  quietEnd: hhmm(p.quiet_hours_end) || '07:00',
  quietTz: p.quiet_hours_timezone || browserTimezone(),
  kinds: Object.fromEntries(PUSH_KINDS.map((k) => [k.id, k.types.every((t) => p.type_settings?.[t]?.push !== false)])),
  typeSettings: p.type_settings ?? {},
});

defineSaver<Form>('notifications', async (f) => {
  await putNotificationPrefs({
    email_enabled: f.email,
    in_app_enabled: f.inApp,
    push_enabled: f.push,
    quiet_hours_enabled: f.quiet,
    quiet_hours_start: f.quietStart,
    quiet_hours_end: f.quietEnd,
    quiet_hours_timezone: f.quietTz,
    type_settings: { ...f.typeSettings, ...Object.fromEntries(PUSH_KINDS.flatMap((k) => k.types.map((t) => [t, { ...f.typeSettings[t], push: f.kinds[k.id] !== false }]))) },
  });
});

const HALF_HOURS = Array.from({ length: 48 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`);

export function NotificationsTab() {
  const q = useQuery(notificationPrefsQuery);
  const push = useQuery(pushQuery);
  const server = React.useMemo(() => (q.data ? toForm(q.data) : undefined), [q.data]);
  const [form, setForm] = useDraft<Form>('notifications', server);
  const zones = React.useMemo(() => timezones(), []);
  if (q.isPending) return <TabLoading title="Notifications" />;
  if (q.error || !q.data || !form) return <TabError title="Notifications" error={q.error} onRetry={() => void q.refetch()} />;
  const pushReady = push.data === true;
  return (
    <>
      <SettingsCard title="Channels" description="Where your notifications reach you. These are your own; others keep theirs.">
        <Field orientation="horizontal">
          <FieldContent>
            <FieldTitle>In the app</FieldTitle>
            <FieldDescription>The bell and the inbox.</FieldDescription>
          </FieldContent>
          <Switch checked={form.inApp} onCheckedChange={(v) => setForm({ ...form, inApp: v })} aria-label="In-app notifications" />
        </Field>
        <Field orientation="horizontal">
          <FieldContent>
            <FieldTitle>Email</FieldTitle>
            <FieldDescription>Sent to your sign-in address.</FieldDescription>
          </FieldContent>
          <Switch checked={form.email} onCheckedChange={(v) => setForm({ ...form, email: v })} aria-label="Email notifications" />
        </Field>
        <Field orientation="horizontal" data-testid="push-row">
          <FieldContent>
            <FieldTitle>Push</FieldTitle>
            <FieldDescription>{pushReady ? 'Browser and desktop push.' : 'Needs web push (VAPID keys) set up on this install.'}</FieldDescription>
          </FieldContent>
          {pushReady ? (
            <Switch checked={form.push} onCheckedChange={(v) => setForm({ ...form, push: v })} aria-label="Push notifications" />
          ) : (
            <span className="inline-flex items-center gap-2">
              <Badge>Not configured</Badge>
              <DocsSetupLink hint="Run make fos-push-keys on the Mac that serves FounderOS, then restart it (docs/founderos/PHONE.md#push-keys)." />
            </span>
          )}
        </Field>
        {pushReady ? <PushThisDevice /> : null}
      </SettingsCard>
      {pushReady ? (
        <SettingsCard title="Push for each kind" description="Which notifications reach this phone and your other devices as a push. The app's inbox keeps them all." data-testid="push-kinds">
          {PUSH_KINDS.map((k) => (
            <Field key={k.id} orientation="horizontal">
              <FieldContent>
                <FieldTitle>{k.label}</FieldTitle>
                <FieldDescription>{k.description}</FieldDescription>
              </FieldContent>
              <Switch
                checked={form.kinds[k.id] !== false}
                disabled={!form.push}
                onCheckedChange={(v) => setForm({ ...form, kinds: { ...form.kinds, [k.id]: v } })}
                aria-label={`Push: ${k.label}`}
                data-testid={`push-kind-${k.id}`}
              />
            </Field>
          ))}
        </SettingsCard>
      ) : null}
      <SettingsCard title="Quiet hours" description="Hold notifications overnight. They wait in the inbox.">
        <Field orientation="horizontal">
          <FieldContent>
            <FieldTitle>Quiet hours</FieldTitle>
          </FieldContent>
          <Switch checked={form.quiet} onCheckedChange={(v) => setForm({ ...form, quiet: v })} aria-label="Quiet hours" />
        </Field>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field disabled={!form.quiet}>
            <FieldLabel>From</FieldLabel>
            <Select value={form.quietStart} onValueChange={(v) => setForm({ ...form, quietStart: String(v) })} disabled={!form.quiet}>
              <SelectTrigger aria-label="Quiet from">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {HALF_HOURS.map((h) => (
                  <SelectItem key={h} value={h}>
                    {h}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field disabled={!form.quiet}>
            <FieldLabel>Until</FieldLabel>
            <Select value={form.quietEnd} onValueChange={(v) => setForm({ ...form, quietEnd: String(v) })} disabled={!form.quiet}>
              <SelectTrigger aria-label="Quiet until">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {HALF_HOURS.map((h) => (
                  <SelectItem key={h} value={h}>
                    {h}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field disabled={!form.quiet}>
            <FieldLabel>Timezone</FieldLabel>
            <Select value={form.quietTz} onValueChange={(v) => setForm({ ...form, quietTz: String(v) })} disabled={!form.quiet}>
              <SelectTrigger aria-label="Quiet hours timezone">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {zones.map((z) => (
                  <SelectItem key={z} value={z}>
                    {z}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        </div>
      </SettingsCard>
    </>
  );
}
