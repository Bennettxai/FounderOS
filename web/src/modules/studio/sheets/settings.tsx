import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { ErrorLine } from '@/components/ui/error-line';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { NumberField } from '@/components/ui/number-field';
import { SheetBody, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/components/ui/toast';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { patchSettings, settingsQuery, studioKeys, type Settings } from '../api';
import { StudioErrorLine, messageOf } from '../states';

/**
 * Studio settings (§3.16, admin): auto-wake, index footage (off keeps every
 * source at level 1), member link hosts and limits, default platforms, the
 * timezone and an export folder. There are no auto-approve switches: Studio's
 * tiers are fixed (§7.1).
 */
export function SettingsSheet() {
  const q = useQuery(settingsQuery);
  return (
    <>
      <SheetHeader>
        <SheetTitle>Studio settings</SheetTitle>
        <SheetDescription>How Studio runs for this workspace.</SheetDescription>
      </SheetHeader>
      {q.isPending ? <Skeleton lines={6} /> : q.error ? <StudioErrorLine error={q.error} onRetry={() => void q.refetch()} /> : <Form key={q.data.updated_at ?? 'new'} s={q.data} />}
    </>
  );
}

function Form({ s }: { s: Settings }) {
  const qc = useQueryClient();
  const [f, setF] = React.useState(s);
  const [host, setHost] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setF((x) => ({ ...x, [k]: v }));
  const dirty = JSON.stringify(f) !== JSON.stringify(s);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await patchSettings({
        auto_wake: f.auto_wake,
        index_footage: f.index_footage,
        member_link_hosts: f.member_link_hosts,
        member_posts_per_hour: f.member_posts_per_hour,
        member_posts_per_day: f.member_posts_per_day,
        default_platforms: f.default_platforms,
        timezone: f.timezone,
        export_drive_folder_id: f.export_drive_folder_id || null,
      });
      toast({ title: 'Studio settings saved', tone: 'ok' });
      void qc.invalidateQueries({ queryKey: studioKeys.all });
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <SheetBody className="flex flex-col gap-5" data-testid="studio-settings">
        <Switch checked={f.auto_wake} onCheckedChange={(c) => set('auto_wake', c)} data-testid="auto-wake">
          Wake cloud workers when work is waiting
        </Switch>
        <Field>
          <Switch checked={f.index_footage} onCheckedChange={(c) => set('index_footage', c)} data-testid="index-footage">
            Index footage
          </Switch>
          <FieldDescription>Off keeps every source at level 1: footage lists by shoot, date and file name only.</FieldDescription>
        </Field>
        <Field>
          <FieldLabel>Links members may put in captions</FieldLabel>
          <div className="flex flex-wrap gap-1.5" data-testid="link-hosts">
            {f.member_link_hosts.map((h) => (
              <Chip key={h} size="compact" pressed onRemove={() => set('member_link_hosts', f.member_link_hosts.filter((x) => x !== h))} removeLabel={`Remove ${h}`}>
                {h}
              </Chip>
            ))}
          </div>
          <div className="flex gap-2">
            <Input value={host} onChange={(e) => setHost(e.target.value)} placeholder="yourbrand.com" aria-label="Add a link host" className="max-w-60" />
            <Button
              size="sm"
              variant="outline"
              disabled={!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(host.trim()) || f.member_link_hosts.length >= 30}
              onClick={() => {
                set('member_link_hosts', [...new Set([...f.member_link_hosts, host.trim().toLowerCase()])]);
                setHost('');
              }}
            >
              Add
            </Button>
          </div>
        </Field>
        <div className="flex flex-wrap gap-4">
          <Field>
            <FieldLabel>Member posts an hour</FieldLabel>
            <NumberField min={1} max={60} value={f.member_posts_per_hour} onValueChange={(n) => set('member_posts_per_hour', n ?? 6)} aria-label="Member posts an hour" />
          </Field>
          <Field>
            <FieldLabel>Member posts a day</FieldLabel>
            <NumberField min={1} max={200} value={f.member_posts_per_day} onValueChange={(n) => set('member_posts_per_day', n ?? 20)} aria-label="Member posts a day" />
          </Field>
        </div>
        <Field>
          <FieldLabel>Default platforms</FieldLabel>
          <ToggleGroup multiple size="sm" value={f.default_platforms} onValueChange={(v) => set('default_platforms', (v as string[]).length ? (v as string[]) : ['instagram'])} aria-label="Default platforms">
            <ToggleGroupItem value="instagram">Instagram</ToggleGroupItem>
            <ToggleGroupItem value="facebook">Facebook</ToggleGroupItem>
          </ToggleGroup>
        </Field>
        <Field>
          <FieldLabel>Timezone</FieldLabel>
          <Input value={f.timezone} onChange={(e) => set('timezone', e.target.value)} aria-label="Timezone" className="max-w-60" />
        </Field>
        <Field>
          <FieldLabel>Export finals to a Drive folder (optional)</FieldLabel>
          <Input value={f.export_drive_folder_id ?? ''} onChange={(e) => set('export_drive_folder_id', e.target.value || null)} aria-label="Export Drive folder id" className="max-w-80" />
        </Field>
        <Link to="/usage" className="text-cap">
          Budgets live in Usage
        </Link>
        {error ? <ErrorLine live>{error}</ErrorLine> : null}
      </SheetBody>
      <SheetFooter>
        <Button variant="primary" busy={busy} disabled={!dirty} onClick={() => void save()} data-testid="settings-save">
          Save
        </Button>
      </SheetFooter>
    </>
  );
}
