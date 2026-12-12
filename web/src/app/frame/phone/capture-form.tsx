import * as React from 'react';
import { Link } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { getWorkspaceId } from '@/api/workspace';
import { sendIdea } from '@/pwa/ideas';
import { newIdempotencyKey, outbox } from '@/pwa/outbox';

/**
 * Idea capture (W14-13; W14 §4.3 "Capture"): title (required), note and day
 * (optional). Dictation is the keyboard's own. The Idempotency-Key is made
 * when the form opens, so a double tap or a retry is one idea. Offline, the
 * idea goes to the outbox and sends when the phone is back online (W14-21).
 */

type Outcome =
  | { kind: 'saved' }
  | { kind: 'queued' }
  | { kind: 'exists'; id: string | null }
  | { kind: 'error'; message: string };

export const CAPTURE_LINES = {
  saved: 'Saved to your ideas.',
  queued: "Saved on this phone. It sends when you're back online.",
  exists: 'You already have this one',
} as const;

export function CaptureForm({ userId, day: initialDay, onDone, autoFocus = true }: { userId: string; day?: string; onDone?: () => void; autoFocus?: boolean }) {
  const qc = useQueryClient();
  const [key, setKey] = React.useState(newIdempotencyKey);
  const [capturedAt, setCapturedAt] = React.useState(() => new Date().toISOString());
  const [title, setTitle] = React.useState('');
  const [note, setNote] = React.useState('');
  const [day, setDay] = React.useState(initialDay ?? '');
  const [busy, setBusy] = React.useState(false);
  const [outcome, setOutcome] = React.useState<Outcome | null>(null);

  const reset = () => {
    setKey(newIdempotencyKey());
    setCapturedAt(new Date().toISOString());
    setTitle('');
    setNote('');
    setDay(initialDay ?? '');
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const ws = getWorkspaceId();
    if (!title.trim() || !ws || busy) return;
    setBusy(true);
    const item = { key, user_id: userId, workspace_id: ws, body: { title: title.trim(), body: note.trim() || null, day: day || null }, captured_at: capturedAt };
    try {
      const r = await sendIdea({ ...item, tries: 0, last_error: null });
      if (r.kind === 'created') {
        setOutcome({ kind: 'saved' });
        void qc.invalidateQueries({ queryKey: ['studio'] });
        reset();
      } else if (r.kind === 'exists') {
        setOutcome({ kind: 'exists', id: r.id });
        reset();
      } else if (r.kind === 'offline' || r.kind === 'retry') {
        await outbox().add(item);
        setOutcome({ kind: 'queued' });
        reset();
      } else {
        setOutcome({ kind: 'error', message: r.message });
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={save} className="flex flex-col gap-4" data-testid="capture-form" aria-label="New idea">
      <Field>
        <FieldLabel required>Title</FieldLabel>
        <Input name="title" value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={200} autoFocus={autoFocus} autoComplete="off" enterKeyHint="next" />
      </Field>
      <Field>
        <FieldLabel>Note</FieldLabel>
        <Textarea name="note" value={note} onChange={(e) => setNote(e.target.value)} minRows={3} maxRows={8} maxLength={4000} />
      </Field>
      <Field>
        <FieldLabel>Day</FieldLabel>
        <Input name="day" type="date" value={day} onChange={(e) => setDay(e.target.value)} />
      </Field>
      <Button type="submit" size="lg" className="min-h-12 w-full" disabled={!title.trim() || busy}>
        Save idea
      </Button>
      <div aria-live="polite" className="min-h-6 text-body" data-testid="capture-outcome">
        {outcome?.kind === 'saved' ? <p className="m-0 text-g-ink">{CAPTURE_LINES.saved}</p> : null}
        {outcome?.kind === 'queued' ? <p className="m-0 text-g-ink">{CAPTURE_LINES.queued}</p> : null}
        {outcome?.kind === 'exists' ? (
          <p className="m-0 flex flex-wrap items-center gap-2 text-g-ink">
            {CAPTURE_LINES.exists}
            {outcome.id ? (
              <Button variant="outline" size="sm" className="min-h-11" render={<Link to="/studio/calendar" search={{ idea: outcome.id }} onClick={onDone} />}>
                Open
              </Button>
            ) : null}
          </p>
        ) : null}
        {outcome?.kind === 'error' ? <p className="m-0 text-g-err">{outcome.message}</p> : null}
      </div>
    </form>
  );
}
