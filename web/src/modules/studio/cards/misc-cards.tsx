import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field, FieldLabel } from '@/components/ui/field';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Task, TaskList } from '@/components/ui/task';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/ui/toast';
import { Muted } from '@/components/ui/typography';
import { CONNECTIONS_PATH, SetupLink } from '@/modules/connections/public';
import { doAction, postThreadMessage, studioKeys, undoAction } from '../api';
import { LIMITS } from '../forms';
import { undoLeft } from '../model';
import { messageOf } from '../states';
import { StageChip, asArray, str, useCardHost, type CardJson } from './shared';

// ---- pick ----

type Candidate = { ref: { kind: string; id: string }; snapshot: Record<string, unknown> | null };

/** Up to 6 candidates for an ambiguous reference; Pick posts "Picked {chip}" as the user's message (§3.10). */
export function PickCard({ card }: { card: CardJson }) {
  const host = useCardHost();
  const candidates = asArray<Candidate>(card.candidates).slice(0, 6);
  const [value, setValue] = React.useState<string>('');
  const [sent, setSent] = React.useState<string | null>(null);
  const name = (c: Candidate) => str(c.snapshot?.name) || c.ref.id;
  const pick = async () => {
    const c = candidates.find((x) => x.ref.id === value);
    if (!c || !host.threadId) return;
    try {
      await postThreadMessage(host.threadId, `Picked [${name(c)}](fos-ref:${c.ref.kind}/${c.ref.id})`);
      setSent(name(c));
    } catch (e) {
      toast({ title: messageOf(e), tone: 'err' });
    }
  };
  return (
    <Card padding="sm" className="flex max-w-md flex-col gap-3" data-testid="pick-card">
      <span className="text-[13px] text-g-ink">More than one matches. Which one?</span>
      <RadioGroup value={value} onValueChange={(v) => setValue(String(v))} aria-label="Candidates">
        {candidates.map((c) => (
          <RadioGroupItem key={c.ref.id} value={c.ref.id} description={c.snapshot ? <StageChip edit={c.snapshot as { display_stage?: string }} /> : undefined}>
            {name(c)}
          </RadioGroupItem>
        ))}
      </RadioGroup>
      {sent ? <Muted>Picked {sent}</Muted> : null}
      <Button size="sm" className="self-start" disabled={!value || !!sent || !host.threadId} disabledReason={!host.threadId ? 'Open the chat to pick' : undefined} onClick={() => void pick()}>
        Pick one
      </Button>
    </Card>
  );
}

// ---- rule_draft ----

const SCOPES = [
  { value: 'edit', label: 'This edit' },
  { value: 'style', label: 'The style' },
  { value: 'skill', label: 'A skill' },
  { value: 'global', label: 'Every edit' },
];

/** A drafted rule (§3.10): the chat never saves it; Save on the card does, with a receipt. */
export function RuleDraftCard({ card }: { card: CardJson }) {
  const host = useCardHost();
  const qc = useQueryClient();
  // "This edit" is the edit the draft names, else the thread's pinned subject.
  const editId = str(card.edit) || (host.subject?.kind === 'edit' ? host.subject.id : '') || undefined;
  const scopes = SCOPES.filter((x) => x.value !== 'edit' || !!editId);
  const [text, setText] = React.useState(str(card.text));
  const [scope, setScope] = React.useState(() => (scopes.some((x) => x.value === card.scope) ? str(card.scope) : 'global'));
  const [hard, setHard] = React.useState(card.hard === true);
  const [state, setState] = React.useState<'draft' | 'saved' | 'dismissed'>('draft');
  const [busy, setBusy] = React.useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await doAction({
        tool: 'studio_save_rule',
        args: { text: text.trim(), why: card.why ?? undefined, scope, edit: scope === 'edit' ? editId : undefined, style: card.style ?? undefined, skill: card.skill ?? undefined, hard, category: card.category ?? 'other' },
        via: 'card',
        thread_id: host.threadId,
      });
      setState('saved');
      toast({ title: 'Rule saved', tone: 'ok' });
      void qc.invalidateQueries({ queryKey: studioKeys.all });
    } catch (e) {
      toast({ title: messageOf(e), tone: 'err' });
    } finally {
      setBusy(false);
    }
  };
  if (state === 'dismissed') return <Muted data-testid="rule-dismissed">Rule dismissed.</Muted>;
  return (
    <Card padding="sm" className="flex max-w-xl flex-col gap-3" data-testid="rule-draft-card" data-state={state}>
      <Field>
        <FieldLabel>Rule</FieldLabel>
        <Textarea value={text} onChange={(e) => setText(e.target.value)} maxLength={LIMITS.rule} autosize disabled={state === 'saved'} aria-label="Rule text" />
      </Field>
      {str(card.why) ? <Muted>Why: {str(card.why)}</Muted> : null}
      <div className="flex flex-wrap items-center gap-3">
        <Select value={scope} onValueChange={(v) => setScope(String(v))} disabled={state === 'saved'} items={scopes}>
          <SelectTrigger size="sm" aria-label="Scope">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {scopes.map((s) => (
              <SelectItem key={s.value} value={s.value}>
                {s.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Switch checked={hard} onCheckedChange={setHard} disabled={state === 'saved'}>
          Hard rule
        </Switch>
      </div>
      {state === 'saved' ? (
        <Badge tone="ok" className="self-start">
          Saved
        </Badge>
      ) : (
        <div className="flex gap-2">
          <Button size="sm" variant="primary" busy={busy} disabled={!text.trim()} onClick={() => void save()} data-testid="rule-save">
            Save rule
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setState('dismissed')}>
            Dismiss
          </Button>
        </div>
      )}
    </Card>
  );
}

// ---- not_configured ----

export function NotConfiguredCard({ card }: { card: CardJson }) {
  const setup = typeof card.setup === 'string' ? card.setup : null;
  const slug = setup?.startsWith(CONNECTIONS_PATH) ? (setup.split('#')[1] ?? null) : null;
  const name = { footage_index: 'Footage index', people: 'People' }[str(card.capability)] ?? str(card.capability);
  return (
    <Alert tone="warn" className="max-w-xl" data-testid="not-configured-card" data-capability={str(card.capability)}>
      <AlertTitle>{name} is not configured</AlertTitle>
      <AlertDescription>{str(card.message)}</AlertDescription>
      {setup ? (
        <AlertAction>
          {slug ? (
            <SetupLink slug={slug} />
          ) : (
            <Button size="sm" variant="outline" render={<Link to={setup.split('?')[0] as '/studio/footage'} search={Object.fromEntries(new URLSearchParams(setup.split('?')[1] ?? '')) as never} />}>
              Set up
            </Button>
          )}
        </AlertAction>
      ) : null}
    </Alert>
  );
}

// ---- receipt ----

export type ReceiptPart = { type: 'receipt'; action_id?: string; tool?: string; ok?: boolean; summary?: string; error?: string; undo_until?: string | null; undone_at?: string | null };

function useNow(ms: number, on: boolean) {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms, on]);
  return now;
}

/**
 * A server receipt (§3.3, §7.3): ok "{summary}" with "Undo · m:ss left" for
 * T1 while undo_until is ahead; failed "{error}"; undone "Undone {time}".
 */
export function Receipt({ part, fallback }: { part: ReceiptPart; fallback?: string }) {
  const qc = useQueryClient();
  const [undone, setUndone] = React.useState<string | null>(part.undone_at ?? null);
  const [busy, setBusy] = React.useState(false);
  const live = !!part.undo_until && !undone;
  const now = useNow(1000, live);
  const left = live ? undoLeft(part.undo_until, now) : null;
  const undo = async () => {
    if (!part.action_id) return;
    setBusy(true);
    try {
      await undoAction(part.action_id);
      setUndone(new Date().toISOString());
      void qc.invalidateQueries({ queryKey: studioKeys.all });
    } catch (e) {
      toast({ title: messageOf(e), tone: 'err' });
    } finally {
      setBusy(false);
    }
  };
  const failed = part.ok === false;
  return (
    <TaskList data-testid="studio-receipt" data-ok={failed ? 'false' : 'true'} data-undone={undone ? '' : undefined}>
      <Task
        status={failed ? 'error' : undone ? 'skipped' : 'done'}
        title={part.summary || fallback || 'Done'}
        detail={
          failed ? (
            part.error
          ) : undone ? (
            `Undone ${new Date(undone).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`
          ) : left ? (
            <Button size="sm" variant="link" busy={busy} onClick={() => void undo()} data-testid="receipt-undo">
              {left}
            </Button>
          ) : undefined
        }
      />
    </TaskList>
  );
}
