import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ErrorLine } from '@/components/ui/error-line';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { toast } from '@/components/ui/toast';
import { Muted } from '@/components/ui/typography';
import { ComputerPickerField } from '@/modules/compute/picker';
import { approvalOf, doAction, studioKeys, stylesQuery, workersQuery, type Worker } from './api';
import { LIMITS, firstError, markPostedForm, revisionForm } from './forms';
import { PLATFORM_LABEL, PLATFORMS, costLine } from './model';
import { atLeast, messageOf, useConfirmGate, useStudioRole } from './states';

type Via = 'card' | 'command' | 'watch';

/** M06's picker gives computer ids; Studio jobs take its worker profile ids (R1). */
export function useWorkerFor(computerId: string | null): { worker: Worker | null; workerId: string | null } {
  const workers = useQuery(workersQuery);
  const w = computerId && computerId !== 'any' ? (workers.data?.items.find((x) => x.computer_id === computerId || x.id === computerId) ?? null) : null;
  return { worker: w, workerId: w?.id ?? null };
}

/**
 * Request a revision (§3.11 request bar, the /revise form, the card's
 * Revise): an optional ask, the machine, a style for this revision (admin+),
 * and the cost line. It runs as the user's own action with a receipt; the
 * spend gate's 412 shows the cost once, then it runs.
 */
export function RevisionDialog({
  open,
  onOpenChange,
  editId,
  version,
  openNotes,
  via,
  threadId,
  shots,
  styleId,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  editId: string;
  version: number | null;
  openNotes: number;
  via: Via;
  threadId?: string | null;
  shots?: { shot_id: string; at_ms?: number | null }[];
  styleId?: string | null;
}) {
  const qc = useQueryClient();
  const { role } = useStudioRole();
  const gate = useConfirmGate();
  const [ask, setAsk] = React.useState('');
  const [machine, setMachine] = React.useState<string | null>('any');
  const [style, setStyle] = React.useState<string>('__same');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const styles = useQuery({ ...stylesQuery('ready'), enabled: open && atLeast(role, 'admin') });
  const { worker, workerId } = useWorkerFor(machine);
  const styleChange = style !== '__same' && style !== (styleId ?? '');
  const submit = async () => {
    const form = { version, ask: ask.trim() || undefined, shots, worker_id: workerId, style_id: styleChange ? style : undefined };
    const err = firstError(revisionForm.safeParse(form));
    if (err) return setError(err);
    if (!openNotes && !ask.trim() && !shots?.length) return setError('There are no open notes or ask to send');
    setBusy(true);
    setError(null);
    try {
      const out = await gate.run((confirm) =>
        doAction({ tool: 'studio_request_revision', args: { edit: editId, version, ask: form.ask, shots, worker: workerId, style: form.style_id }, via, thread_id: threadId ?? null, confirm }),
      );
      if (out) {
        toast({ title: approvalOf(out) ? 'Waiting for approval' : `Revision requested (${openNotes} open ${openNotes === 1 ? 'note' : 'notes'})`, tone: 'ok' });
        onOpenChange(false);
        setAsk('');
      }
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: studioKeys.all });
    }
  };
  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent data-testid="revision-dialog">
          <DialogHeader>
            <DialogTitle>Request revision ({openNotes} open {openNotes === 1 ? 'note' : 'notes'})</DialogTitle>
            <DialogDescription>The open notes on v{version ?? '?'} go to the editor with your ask.</DialogDescription>
          </DialogHeader>
          <DialogBody className="flex flex-col gap-4">
            <Field>
              <FieldLabel>Ask (optional)</FieldLabel>
              <Textarea value={ask} onChange={(e) => setAsk(e.target.value)} maxLength={LIMITS.ask} autosize placeholder="Tighten the hook, cut the first pause" aria-label="Ask" />
              <FieldDescription>
                {ask.length} / {LIMITS.ask.toLocaleString('en-US')}
              </FieldDescription>
            </Field>
            {shots?.length ? <Muted>Brings in {shots.length} {shots.length === 1 ? 'shot' : 'shots'} from Footage.</Muted> : null}
            <ComputerPickerField label="Machine" value={machine} onValueChange={setMachine} params={{ for: 'studio', needs: 'edit' }} />
            {atLeast(role, 'admin') ? (
              <Field>
                <FieldLabel>Style for this revision</FieldLabel>
                <Select value={style} onValueChange={(v) => setStyle(String(v))} items={[{ value: '__same', label: 'Keep the style' }, ...(styles.data?.items ?? []).map((x) => ({ value: x.id, label: x.name }))]}>
                  <SelectTrigger aria-label="Style for this revision">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__same">Keep the style</SelectItem>
                    {(styles.data?.items ?? []).map((s) => (
                      <SelectItem key={s.id} value={s.id}>
                        {s.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {styleChange ? <FieldDescription>This revision changes the style.</FieldDescription> : null}
              </Field>
            ) : null}
            <Muted data-testid="cost-line">{costLine(worker)}</Muted>
            {error ? <ErrorLine live>{error}</ErrorLine> : null}
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button variant="primary" busy={busy} onClick={() => void submit()} data-testid="revision-submit">
              Request revision
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {gate.dialog}
    </>
  );
}

/** Mark posted (§3.11): platform, URL, account main or trial, the day. A T1 write with Undo. */
export function MarkPostedDialog({ open, onOpenChange, editId, via, threadId }: { open: boolean; onOpenChange: (o: boolean) => void; editId: string; via: Via; threadId?: string | null }) {
  const qc = useQueryClient();
  const [platform, setPlatform] = React.useState('instagram');
  const [url, setUrl] = React.useState('');
  const [account, setAccount] = React.useState<'main' | 'trial'>('main');
  const [day, setDay] = React.useState<Date | undefined>(() => new Date());
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const submit = async () => {
    const posted_on = day ? `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}` : '';
    const form = { platform, url: url.trim(), account, post_type: account, posted_on };
    const err = firstError(markPostedForm.safeParse(form));
    if (err) return setError(err);
    setBusy(true);
    setError(null);
    try {
      await doAction({ tool: 'studio_mark_posted', args: { edit: editId, ...form }, via, thread_id: threadId ?? null });
      toast({ title: 'Marked posted', tone: 'ok' });
      onOpenChange(false);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: studioKeys.all });
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="mark-posted-dialog">
        <DialogHeader>
          <DialogTitle>Mark posted</DialogTitle>
          <DialogDescription>Record a post you made by hand.</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-4">
          <Field>
            <FieldLabel>Platform</FieldLabel>
            <Select value={platform} onValueChange={(v) => setPlatform(String(v))} items={PLATFORMS.map((x) => ({ value: x, label: PLATFORM_LABEL[x]! }))}>
              <SelectTrigger aria-label="Platform">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PLATFORMS.map((p) => (
                  <SelectItem key={p} value={p}>
                    {PLATFORM_LABEL[p]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field>
            <FieldLabel>Post link</FieldLabel>
            <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" aria-label="Post link" />
          </Field>
          <Field>
            <FieldLabel>Account</FieldLabel>
            <ToggleGroup size="sm" value={[account]} onValueChange={(v) => v[0] && setAccount(v[0] as 'main' | 'trial')} aria-label="Account">
              <ToggleGroupItem value="main">Main</ToggleGroupItem>
              <ToggleGroupItem value="trial">Trial</ToggleGroupItem>
            </ToggleGroup>
          </Field>
          <Field>
            <FieldLabel>Day</FieldLabel>
            <DatePicker value={day} onValueChange={setDay} aria-label="Day posted" />
          </Field>
          {error ? <ErrorLine live>{error}</ErrorLine> : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="primary" busy={busy} onClick={() => void submit()}>
            Mark posted
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
