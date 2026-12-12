import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { AspectRatio } from '@/components/ui/aspect-ratio';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Chip } from '@/components/ui/chip';
import { Combobox, ComboboxChips, ComboboxContent, ComboboxInput, ComboboxItem } from '@/components/ui/combobox';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ErrorLine } from '@/components/ui/error-line';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/ui/toast';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Muted } from '@/components/ui/typography';
import { ComputerPickerField } from '@/modules/compute/picker';
import { membersQuery } from '@/modules/settings/api';
import { approvalOf, beginEdit, ideasQuery, shootsQuery, studioKeys, stylesQuery, workersQuery, type Style } from './api';
import { useWorkerFor } from './dialogs';
import { FORMATS, LIMITS, beginEditForm, firstError } from './forms';
import { costLine } from './model';
import { atLeast, messageOf, useConfirmGate, useStudioRole } from './states';

export type BeginShot = { shot_id: string; label: string; at_ms?: number | null };

/**
 * Begin edit (§3.9), from the Shoot sheet and a Footage selection: 1 to 12
 * shoots, an idea, a ready style (each a card with its picker loop), the
 * format and grade (prefilled), skip the grade only when nothing here can
 * grade, attached shots, notes, the machine (computer-picker), the owner and
 * the cost line. 201 queues it, 412 shows the cost then re-sends, 202 waits
 * for approval.
 */
export function BeginEditDialog({ open, onOpenChange, shootIds, shots = [], ideaId }: { open: boolean; onOpenChange: (o: boolean) => void; shootIds: string[]; shots?: BeginShot[]; ideaId?: string | null }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { role, userId } = useStudioRole();
  const gate = useConfirmGate();
  const shoots = useQuery({ ...shootsQuery('all'), enabled: open });
  const styles = useQuery({ ...stylesQuery('ready'), enabled: open });
  const ideas = useQuery({ ...ideasQuery, enabled: open });
  const workers = useQuery({ ...workersQuery, enabled: open });
  const members = useQuery({ ...membersQuery, enabled: open && atLeast(role, 'manager') });
  const [picked, setPicked] = React.useState<string[]>(shootIds);
  const [idea, setIdea] = React.useState<string>(ideaId ?? '__none');
  const [style, setStyle] = React.useState<string>('__none');
  const [format, setFormat] = React.useState<(typeof FORMATS)[number]>('short-form');
  const [graded, setGraded] = React.useState<boolean | null>(null);
  const [skipGrade, setSkipGrade] = React.useState(false);
  const [chosenShots, setChosenShots] = React.useState<BeginShot[]>(shots);
  const [notes, setNotes] = React.useState('');
  const [machine, setMachine] = React.useState<string | null>('any');
  const [owner, setOwner] = React.useState<string>('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const { worker, workerId } = useWorkerFor(machine);

  const shootList = shoots.data?.items ?? [];
  const styleList = (styles.data?.items ?? []).filter((s) => s.status === 'ready');
  const chosenStyle: Style | undefined = styleList.find((s) => s.id === style);
  const shootGraded = picked.length ? picked.every((id) => shootList.find((s) => s.id === id)?.graded === true) : null;
  const isGraded = graded ?? (shootGraded || chosenStyle?.graded || false);
  const canGradeHere = (workers.data?.items ?? []).some((w) => w.kind === 'mac' && w.can_grade && w.enabled);
  const showSkip = !isGraded && !canGradeHere;

  const pickStyle = (id: string) => {
    setStyle(id);
    const s = styleList.find((x) => x.id === id);
    if (s && (FORMATS as readonly string[]).includes(s.format)) setFormat(s.format as (typeof FORMATS)[number]);
  };

  const submit = async () => {
    const body = {
      shoot_ids: picked,
      idea_id: idea === '__none' ? null : idea,
      style_id: style === '__none' ? null : style,
      format,
      graded: isGraded,
      skip_grade: showSkip ? skipGrade : undefined,
      shots: chosenShots.map((s) => ({ shot_id: s.shot_id, at_ms: s.at_ms ?? null })),
      notes: notes.trim() || undefined,
      worker_id: workerId,
      owner_user_id: owner || undefined,
    };
    const err = firstError(beginEditForm.safeParse(body));
    if (err) return setError(err);
    setBusy(true);
    setError(null);
    try {
      const out = await gate.run((confirm) => beginEdit({ ...body, confirm }));
      if (!out) return;
      if (approvalOf(out)) toast({ title: 'Waiting for approval', tone: 'accent' });
      else toast({ title: 'Queued', tone: 'ok', action: { label: 'Open the queue', onClick: () => void navigate({ to: '/studio/queue' }) } });
      onOpenChange(false);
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
        <DialogContent size="lg" data-testid="begin-edit">
          <DialogHeader>
            <DialogTitle>Begin edit</DialogTitle>
            <DialogDescription>Studio cuts the footage on a worker machine and posts v1 to Review.</DialogDescription>
          </DialogHeader>
          <DialogBody className="flex flex-col gap-4">
            <Field>
              <FieldLabel>Shoots</FieldLabel>
              <Combobox items={shootList.map((s) => s.id)} multiple value={picked} onValueChange={(v) => setPicked((v as string[]).slice(0, 13))}>
                <ComboboxInput placeholder="Add shoots" aria-label="Shoots" chips={<ComboboxChips<string>>{(id) => shootList.find((s) => s.id === id)?.title ?? id}</ComboboxChips>} />
                <ComboboxContent>
                  {(id: string) => (
                    <ComboboxItem key={id} value={id}>
                      {shootList.find((s) => s.id === id)?.title ?? id}
                    </ComboboxItem>
                  )}
                </ComboboxContent>
              </Combobox>
              <FieldDescription data-testid="shoot-count">
                {picked.length} of {LIMITS.shoots} shoots
              </FieldDescription>
            </Field>
            <Field>
              <FieldLabel>Idea (optional)</FieldLabel>
              <Select value={idea} onValueChange={(v) => setIdea(String(v))} items={[{ value: '__none', label: 'No idea' }, ...(ideas.data?.items ?? []).map((i) => ({ value: i.id, label: i.title }))]}>
                <SelectTrigger aria-label="Idea">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none">No idea</SelectItem>
                  {(ideas.data?.items ?? []).map((i) => (
                    <SelectItem key={i.id} value={i.id}>
                      {i.title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field>
              <FieldLabel>Style</FieldLabel>
              <RadioGroup value={style} onValueChange={(v) => pickStyle(String(v))} variant="cards" aria-label="Style" className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                <RadioGroupItem value="__none" description="The pipeline's own defaults apply.">
                  No style
                </RadioGroupItem>
                {styleList.map((s) => (
                  <RadioGroupItem key={s.id} value={s.id} description={s.format}>
                    <span className="flex flex-col gap-1.5">
                      {s.picker_url || s.loop_url ? (
                        <span className="block w-16 overflow-hidden rounded-[6px]">
                          <AspectRatio ratio={s.aspect === '9:16' ? 9 / 16 : 16 / 9}>
                            <video src={(s.picker_url || s.loop_url)!} muted autoPlay loop playsInline className="size-full object-cover" aria-label={`${s.name} loop`} />
                          </AspectRatio>
                        </span>
                      ) : null}
                      {s.name}
                    </span>
                  </RadioGroupItem>
                ))}
              </RadioGroup>
            </Field>
            <div className="flex flex-wrap items-center gap-4">
              <ToggleGroup size="sm" value={[format]} onValueChange={(v) => v[0] && setFormat(v[0] as (typeof FORMATS)[number])} aria-label="Format">
                {FORMATS.map((f) => (
                  <ToggleGroupItem key={f} value={f}>
                    {f}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
              <Switch checked={isGraded} onCheckedChange={(c) => setGraded(c)}>
                Graded
              </Switch>
            </div>
            {showSkip ? (
              <Alert tone="warn" data-testid="skip-grade-warning">
                <AlertDescription className="flex flex-col gap-2">
                  <span>Not graded, and no Mac here can grade. The edit will wait at the grade step unless you skip it.</span>
                  <Checkbox checked={skipGrade} onCheckedChange={(c) => setSkipGrade(!!c)}>
                    Skip the grade
                  </Checkbox>
                </AlertDescription>
              </Alert>
            ) : null}
            {chosenShots.length ? (
              <Field>
                <FieldLabel>Shots</FieldLabel>
                <div className="flex flex-wrap gap-1.5" data-testid="begin-shots">
                  {chosenShots.map((s) => (
                    <Chip key={s.shot_id} size="compact" pressed onRemove={() => setChosenShots((l) => l.filter((x) => x.shot_id !== s.shot_id))} removeLabel={`Remove ${s.label}`}>
                      {s.label}
                    </Chip>
                  ))}
                </div>
                <FieldDescription>
                  {chosenShots.length} of {LIMITS.shots} shots
                </FieldDescription>
              </Field>
            ) : null}
            <Field>
              <FieldLabel>Notes</FieldLabel>
              <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={LIMITS.beginNotes} autosize aria-label="Notes for the editor" />
              <FieldDescription>
                {notes.length} / {LIMITS.beginNotes.toLocaleString('en-US')}
              </FieldDescription>
            </Field>
            <ComputerPickerField label="Machine" value={machine} onValueChange={setMachine} params={{ for: 'studio', needs: 'edit' }} />
            {atLeast(role, 'manager') && (members.data?.length ?? 0) > 1 ? (
              <Field>
                <FieldLabel>Owner</FieldLabel>
                <Select value={owner || userId || ''} onValueChange={(v) => setOwner(String(v))} items={(members.data ?? []).map((m) => ({ value: m.user_id, label: m.user_id === userId ? 'Me' : m.name }))}>
                  <SelectTrigger aria-label="Owner">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(members.data ?? []).map((m) => (
                      <SelectItem key={m.user_id} value={m.user_id}>
                        {m.user_id === userId ? 'Me' : m.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            ) : null}
            <Muted data-testid="cost-line">{costLine(worker)}</Muted>
            {error ? (
              <ErrorLine live data-testid="begin-error">
                {error}
              </ErrorLine>
            ) : null}
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button variant="primary" busy={busy} onClick={() => void submit()} data-testid="begin-submit">
              Begin edit
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {gate.dialog}
    </>
  );
}
