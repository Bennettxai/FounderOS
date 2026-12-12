import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { MessageSquare } from 'lucide-react';
import { MediaLibrary } from '@/components/media-library';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { SheetBody, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/ui/toast';
import { Muted } from '@/components/ui/typography';
import { membersQuery } from '@/modules/settings/api';
import { StudioError, ideasQuery, linkIdeaShoot, passShoot, patchShoot, shootQuery, studioKeys } from '../api';
import { BeginEditDialog } from '../begin-edit';
import { LIMITS } from '../forms';
import { clock } from '../model';
import { NotSetUp, StudioErrorLine, atLeast, messageOf, useStudioRole, useStudioStatus } from '../states';

const INDEX_LABEL: Record<string, string> = { pending: 'Not indexed yet', probing: 'Indexing', indexed: 'Indexed', tagged: 'Tagged', failed: 'Index failed' };

/** The Shoot sheet (§3.16): its header fields, its clips, Begin edit, Link to idea, Pass to member, Ignore, Talk about this. */
export function ShootSheet({ id, onGone }: { id: string; onGone: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const q = useQuery(shootQuery(id));
  const status = useStudioStatus();
  const { role } = useStudioRole();
  const manager = atLeast(role, 'manager');
  const members = useQuery({ ...membersQuery, enabled: manager });
  const ideas = useQuery({ ...ideasQuery, enabled: manager });
  const [begin, setBegin] = React.useState(false);
  const warned = React.useRef(false);
  React.useEffect(() => {
    if (q.error instanceof StudioError && q.error.status === 404) {
      if (!warned.current) toast({ title: 'That no longer exists', tone: 'warn' });
      warned.current = true;
      onGone();
    }
  }, [q.error, onGone]);
  const save = async (fn: () => Promise<unknown>, done?: string) => {
    try {
      await fn();
      if (done) toast({ title: done, tone: 'ok' });
    } catch (e) {
      toast({ title: messageOf(e), tone: 'err' });
    } finally {
      void qc.invalidateQueries({ queryKey: studioKeys.all });
    }
  };
  if (q.isPending) return <Skeleton lines={5} />;
  if (q.error) return <StudioErrorLine error={q.error} onRetry={() => void q.refetch()} />;
  const s = q.data;
  const clips = s.clips ?? [];
  const driveClips = clips.some((c) => c.origin === 'drive');
  return (
    <>
      <SheetHeader>
        <SheetTitle>{s.title}</SheetTitle>
        <SheetDescription>
          {s.shot_on ?? 'No date'} · {s.camera ?? 'Camera not known'} · {clips.length} clips
        </SheetDescription>
      </SheetHeader>
      <SheetBody className="flex flex-col gap-4" data-testid="shoot-sheet">
        <Field>
          <FieldLabel>Title</FieldLabel>
          <Input defaultValue={s.title} maxLength={160} disabled={!manager} onBlur={(e) => e.target.value.trim() && e.target.value !== s.title && void save(() => patchShoot(s.id, { title: e.target.value.trim() }))} aria-label="Shoot title" />
        </Field>
        <div className="flex flex-wrap items-center gap-4">
          <Switch checked={s.graded === true} disabled={!manager} onCheckedChange={(c) => void save(() => patchShoot(s.id, { graded: c }))}>
            Graded
          </Switch>
          <Input defaultValue={s.pillar ?? ''} maxLength={80} placeholder="Pillar" className="max-w-40" disabled={!manager} onBlur={(e) => e.target.value !== (s.pillar ?? '') && void save(() => patchShoot(s.id, { pillar: e.target.value || null }))} aria-label="Pillar" />
        </div>
        <Field>
          <FieldLabel>Brief</FieldLabel>
          <Textarea defaultValue={s.brief ?? ''} maxLength={LIMITS.beginNotes} autosize disabled={!manager} onBlur={(e) => e.target.value !== (s.brief ?? '') && void save(() => patchShoot(s.id, { brief: e.target.value || null }))} aria-label="Brief" />
        </Field>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="primary" onClick={() => setBegin(true)} data-testid="shoot-begin">
            Begin edit
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void navigate({ to: '/studio', search: { about: `shoot:${s.id}` } })}>
            <MessageSquare /> Talk about this
          </Button>
          {manager ? (
            <AlertDialog>
              <AlertDialogTrigger render={<Button size="sm" variant="ghost" />}>{s.ignored ? 'Stop ignoring' : 'Ignore'}</AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>{s.ignored ? 'Bring this shoot back?' : 'Ignore this shoot?'}</AlertDialogTitle>
                  <AlertDialogDescription>{s.ignored ? 'It shows in searches and the brief again.' : 'It leaves searches and the brief. Its files stay where they are.'}</AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction onAction={() => save(() => patchShoot(s.id, { ignored: !s.ignored }))}>{s.ignored ? 'Bring back' : 'Ignore'}</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          ) : null}
        </div>
        {manager ? (
          <div className="flex flex-wrap gap-3">
            <Select value={s.assignee_user_id ?? '__none'} onValueChange={(v) => void save(() => passShoot(s.id, v === '__none' ? null : String(v)), 'Passed')} items={[{ value: '__none', label: 'Not passed' }, ...(members.data ?? []).filter((m) => m.role === 'member').map((m) => ({ value: m.user_id, label: m.name }))]}>
              <SelectTrigger size="sm" aria-label="Pass to member">
                <SelectValue placeholder="Pass to member" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__none">Not passed</SelectItem>
                {(members.data ?? [])
                  .filter((m) => m.role === 'member')
                  .map((m) => (
                    <SelectItem key={m.user_id} value={m.user_id}>
                      {m.name}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
            <Select value="__none" onValueChange={(v) => v !== '__none' && void save(() => linkIdeaShoot(String(v), s.id), 'Linked')} items={[{ value: '__none', label: 'Link to idea' }, ...(ideas.data?.items ?? []).map((i) => ({ value: i.id, label: i.title }))]}>
              <SelectTrigger size="sm" aria-label="Link to idea">
                <SelectValue placeholder="Link to idea" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__none">Link to idea</SelectItem>
                {(ideas.data?.items ?? []).map((i) => (
                  <SelectItem key={i.id} value={i.id}>
                    {i.title}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}
        {driveClips && !status.ready('google_drive') && !status.isPending ? <NotSetUp dep="google_drive" /> : null}
        <MediaLibrary
          label="Clips in this shoot"
          items={clips.map((c) => ({
            id: c.id,
            kind: c.media === 'photo' ? 'photo' : 'video',
            title: c.filename,
            duration: c.duration_ms != null ? clock(c.duration_ms) : undefined,
            caption: c.index_error ? `Media error: ${c.index_error}` : undefined,
            badge: { label: INDEX_LABEL[c.index_state] ?? c.index_state, tone: c.index_state === 'failed' ? 'err' : c.index_state === 'pending' ? 'neutral' : 'ok' },
          }))}
          columns={3}
          emptyText="No clips in this shoot yet."
        />
        {!clips.length ? <Muted>Assign files from the Dump tab in Footage.</Muted> : null}
      </SheetBody>
      {begin ? <BeginEditDialog open onOpenChange={(o) => (!o ? setBegin(false) : undefined)} shootIds={[s.id]} /> : null}
    </>
  );
}
