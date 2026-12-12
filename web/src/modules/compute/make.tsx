import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ErrorLine } from '@/components/ui/error-line';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { NumberField } from '@/components/ui/number-field';
import { Progress } from '@/components/ui/progress';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Muted } from '@/components/ui/typography';
import { computerQuery, type AssignBody, type ComputeSize, type Computer, type CreateBody } from './api';
import { AssignPicker } from './manage';
import { ConfirmActionDialog } from './confirm';
import { useCatalog, useCreateComputer } from './hooks';

type Kind = 'miosa_computer' | 'miosa_sandbox';
type Preset = 'light' | 'standard' | 'heavy';

const TTL_LABEL: Record<number, string> = { 3600: '1 hour', 14400: '4 hours', 86400: '1 day' };
const TAG = /^[a-z0-9][a-z0-9-]{0,31}$/;

function resourcesText(r: { cpu_count: number; memory_mb: number; disk_gb: number } | null | undefined): string | null {
  if (!r) return null;
  return `${r.cpu_count} vCPU, ${Math.round(r.memory_mb / 1024)} GB memory, ${r.disk_gb} GB disk`;
}

/**
 * Make a computer (M06 §3.3, admin and up): the form from GET /catalog, the
 * 412 statement in the confirm dialog, then "Making it" until the machine is
 * running, then its page. A rate only shows when the catalog has one.
 */
export function MakeComputerDialog({ open, onOpenChange, onMade }: { open: boolean; onOpenChange: (o: boolean) => void; onMade: (c: Computer) => void }) {
  const cat = useCatalog(open);
  const make = useCreateComputer();
  const [kind, setKind] = useState<Kind>('miosa_sandbox');
  const [name, setName] = useState('');
  const [template, setTemplate] = useState('');
  const [size, setSize] = useState<ComputeSize>('small');
  const [preset, setPreset] = useState<Preset | ''>('');
  const [ttl, setTtl] = useState(14400);
  const [idle, setIdle] = useState<number | null>(null);
  const [assign, setAssign] = useState<AssignBody>({ kind: 'none' });
  const [tags, setTags] = useState<string[]>([]);
  const [tagDraft, setTagDraft] = useState('');
  const [made, setMade] = useState<Computer | null>(null);
  const live = useQuery({ ...computerQuery(made?.id ?? ''), enabled: !!made, refetchInterval: (q) => (q.state.data?.status === 'making' || q.state.data?.status === 'starting' ? 2000 : false) });
  const now = live.data ?? made;
  useEffect(() => {
    if (now && made && now.status !== 'making' && now.status !== 'starting') onMade(now);
  }, [now, made, onMade]);
  const reset = () => {
    setName('');
    setTemplate('');
    setPreset('');
    setTags([]);
    setTagDraft('');
    setAssign({ kind: 'none' });
    setMade(null);
    make.clearError();
  };
  const templates = kind === 'miosa_computer' ? (cat.data?.templates.computer ?? []) : (cat.data?.templates.sandbox ?? []);
  const chosenTemplate = template && templates.includes(template) ? template : (templates[0] ?? '');
  const sizeOf = preset ? (cat.data?.presets.find((p) => p.id === preset)?.size as ComputeSize | undefined) ?? size : size;
  const tagValid = tagDraft === '' || TAG.test(tagDraft);
  const body: CreateBody = {
    kind,
    name: name.trim(),
    size: sizeOf,
    template: chosenTemplate || undefined,
    ...(kind === 'miosa_sandbox' ? { ttl_sec: ttl } : {}),
    ...(idle ? { idle_stop_min: idle } : {}),
    ...(preset ? { preset } : {}),
    ...(assign.kind !== 'none' ? { assign } : {}),
    ...(tags.length ? { tags } : {}),
  };
  const submit = async () => {
    const c = await make.ask(body);
    if (c) setMade(c);
  };
  const budget = make.error?.code === 'budget_exceeded';
  return (
    <>
      <Dialog
        open={open && !make.pending}
        onOpenChange={(o) => {
          if (!o) reset();
          onOpenChange(o);
        }}
      >
        <DialogContent data-testid="make-computer">
          <DialogHeader>
            <DialogTitle>Make a computer</DialogTitle>
            <DialogDescription>A cloud computer is a full Linux desktop; a cloud sandbox is a headless machine with a time to live. Both bill by the hour while they run.</DialogDescription>
          </DialogHeader>
          <DialogBody>
            {made ? (
              <div className="flex flex-col gap-3" data-testid="make-progress">
                <Progress value={null} label={`Making ${made.name}`} />
                <Muted>Making it, about 30 to 50 s. Its page opens when it's up.</Muted>
              </div>
            ) : cat.isLoading ? (
              <div className="flex flex-col gap-3">
                <Skeleton shape="input" />
                <Skeleton shape="input" />
              </div>
            ) : cat.isError ? (
              <ErrorLine align="start">{cat.error.message}</ErrorLine>
            ) : (
              <div className="flex flex-col gap-4">
                <ToggleGroup aria-label="Kind" value={[kind]} onValueChange={(v: unknown[]) => v[0] && setKind(v[0] as Kind)}>
                  <ToggleGroupItem value="miosa_sandbox">Cloud sandbox</ToggleGroupItem>
                  <ToggleGroupItem value="miosa_computer">Cloud computer</ToggleGroupItem>
                </ToggleGroup>
                <Field>
                  <FieldLabel>Name</FieldLabel>
                  <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="Render box" aria-label="Name" />
                </Field>
                <Field>
                  <FieldLabel>Template</FieldLabel>
                  <Select value={chosenTemplate} onValueChange={(v) => setTemplate(String(v))}>
                    <SelectTrigger aria-label="Template">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {templates.map((t) => (
                        <SelectItem key={t} value={t}>
                          {t}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
                <div className="flex flex-col gap-2">
                  <Muted>Studio worker preset</Muted>
                  <ToggleGroup aria-label="Studio worker preset" value={[preset || 'none']} onValueChange={(v: unknown[]) => setPreset(v[0] === 'none' || !v[0] ? '' : (v[0] as Preset))}>
                    <ToggleGroupItem value="none">None</ToggleGroupItem>
                    {(cat.data?.presets ?? []).map((p) => (
                      <ToggleGroupItem key={p.id} value={p.id}>
                        {p.label}
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                </div>
                {preset ? null : (
                  <RadioGroup variant="cards" value={size} onValueChange={(v) => setSize(v as ComputeSize)} aria-label="Size">
                    {(cat.data?.sizes ?? []).map((s) => {
                      const res = kind === 'miosa_sandbox' ? resourcesText(s.sandbox) : resourcesText(s.computer);
                      const rate = cat.data?.rates[kind][s.id] ?? null;
                      return (
                        <RadioGroupItem key={s.id} value={s.id} description={[res, rate === null ? 'Rate not given' : cat.data?.rate_texts[kind][s.id]].filter(Boolean).join(' · ')}>
                          {s.id}
                        </RadioGroupItem>
                      );
                    })}
                  </RadioGroup>
                )}
                {kind === 'miosa_sandbox' ? (
                  <div className="flex flex-col gap-2">
                    <Muted>Time to live</Muted>
                    <ToggleGroup aria-label="Time to live" value={[String(ttl)]} onValueChange={(v: unknown[]) => v[0] && setTtl(Number(v[0]))}>
                      {(cat.data?.ttl_choices ?? [3600, 14400, 86400]).map((t) => (
                        <ToggleGroupItem key={t} value={String(t)}>
                          {TTL_LABEL[t] ?? `${t / 3600} hours`}
                        </ToggleGroupItem>
                      ))}
                    </ToggleGroup>
                  </div>
                ) : null}
                <Field>
                  <FieldLabel>Idle minutes before it sleeps</FieldLabel>
                  <NumberField aria-label="Idle minutes before it sleeps" min={5} max={1440} value={idle} onValueChange={(v) => setIdle(v)} />
                </Field>
                <div className="flex flex-col gap-2">
                  <Muted>Assign to</Muted>
                  <AssignPicker value={assign} onChange={setAssign} cloud />
                </div>
                <div className="flex flex-col gap-2">
                  <Muted>Tags</Muted>
                  <div className="flex flex-wrap items-center gap-2">
                    {tags.map((t) => (
                      <Chip key={t} size="compact" onRemove={() => setTags(tags.filter((x) => x !== t))} removeLabel={`Remove ${t}`}>
                        {t}
                      </Chip>
                    ))}
                    <Input
                      value={tagDraft}
                      onChange={(e) => setTagDraft(e.target.value.toLowerCase())}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && tagDraft && TAG.test(tagDraft) && !tags.includes(tagDraft) && tags.length < 20) {
                          e.preventDefault();
                          setTags([...tags, tagDraft]);
                          setTagDraft('');
                        }
                      }}
                      placeholder="Add a tag"
                      aria-label="Add a tag"
                      aria-invalid={!tagValid || undefined}
                      className="w-40"
                    />
                  </div>
                </div>
                {budget ? (
                  <Alert tone="warn" data-testid="make-budget">
                    <AlertTitle>A budget stops this</AlertTitle>
                    <AlertDescription>
                      {make.error?.message} <Link to="/usage/budgets">Budgets</Link>
                    </AlertDescription>
                  </Alert>
                ) : make.error ? (
                  <ErrorLine align="start" data-testid="make-error">
                    {make.error.message}
                  </ErrorLine>
                ) : null}
              </div>
            )}
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              {made ? 'Close' : 'Cancel'}
            </Button>
            {made ? null : (
              <Button onClick={() => void submit()} disabled={!name.trim() || make.busy || !cat.data} data-testid="make-submit">
                Make it
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmActionDialog
        pending={make.pending ? { id: 'new', action: 'create', detail: make.pending.detail } : null}
        onConfirm={async () => {
          const c = await make.confirm();
          if (c) setMade(c);
        }}
        onDismiss={make.dismiss}
      />
    </>
  );
}
