import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Ask } from '@/components/ui/ask';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Muted } from '@/components/ui/typography';
import { setChatDockOpen } from '@/lib/chat-dock';
import { setDockThread } from '@/modules/agents/public';
import { SetupLink, useConnection } from '@/modules/connections/public';
import { addTask, saveNote, tellTeam, type HomePayload } from './api';
import { useHome } from './section-card';

/**
 * The command input (W04 §3.5, W04-27): plain text goes to the team thread
 * and opens the dock on it; /task makes a task; /note saves to the brain.
 * A receipt line shows under it. With no model the input is Not configured
 * (the team thread needs one); /note without the brain says so.
 */

export type Command = { kind: 'team' | 'task' | 'note'; text: string };

/** "/task Call Dana" -> a task; "/note ..." -> a note; anything else -> the team. */
export function parseCommand(raw: string): Command | null {
  const t = raw.trim();
  if (!t) return null;
  const m = /^\/(task|note)\b\s*(.*)$/is.exec(t);
  if (m) {
    const text = m[2]!.trim();
    return text ? { kind: m[1]!.toLowerCase() as 'task' | 'note', text } : null;
  }
  return { kind: 'team', text: t };
}

type Receipt = {
  tone: 'ok' | 'err' | 'unconfigured';
  text: string;
  slug?: string;
};

export function CommandInput({ brain }: { brain: HomePayload['sections']['brain'] | undefined }) {
  const { sample } = useHome();
  const qc = useQueryClient();
  const llm = useConnection('llm');
  const [value, setValue] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [receipt, setReceipt] = React.useState<Receipt | null>(null);
  const noModel = !llm.isLoading && !llm.usable;
  const submit = async (raw: string) => {
    const c = parseCommand(raw);
    if (!c || sample) return;
    if (c.kind === 'note' && brain?.state === 'not_configured') {
      setReceipt({
        tone: 'unconfigured',
        text: 'Not configured: notes are saved to the brain, which needs OptimalEngine.',
        slug: brain.setup?.slug ?? 'optimalengine',
      });
      return;
    }
    if (c.kind === 'team' && noModel) {
      setReceipt({
        tone: 'unconfigured',
        text: 'Not configured: the team thread needs a model.',
        slug: 'llm',
      });
      return;
    }
    setBusy(true);
    try {
      if (c.kind === 'team') {
        const { threadId } = await tellTeam(c.text);
        setDockThread(threadId);
        setChatDockOpen(true);
        setReceipt({ tone: 'ok', text: 'Sent to the team thread.' });
      } else if (c.kind === 'task') {
        await addTask(c.text);
        void qc.invalidateQueries({ queryKey: ['agents'] });
        setReceipt({ tone: 'ok', text: `Task added: ${c.text}` });
      } else {
        await saveNote(c.text);
        setReceipt({ tone: 'ok', text: 'Note saved to the brain.' });
      }
      setValue('');
    } catch (e) {
      setReceipt({
        tone: 'err',
        text: e instanceof Error ? e.message : "That didn't go through.",
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex min-w-0 flex-col gap-2" data-layout="home.command" data-region="home.command" data-testid="home-command" data-depends={noModel ? 'llm' : undefined}>
      <div className="relative">
        <Button
          variant="ghost"
          size="icon-lg"
          aria-label="Open Conductor in team chat"
          title="Open Conductor in team chat"
          className="absolute start-3 top-1/2 z-10 size-12 -translate-y-1/2"
          disabled={sample}
          onClick={() => {
            setDockThread(null);
            setChatDockOpen(true);
          }}
        >
          <span className="fos-home-conductor" aria-hidden="true" />
          {busy && <span aria-hidden="true" className="glass-orbit absolute inset-0 rounded-full border-2 border-transparent border-t-g-accent" />}
        </Button>
        <Ask
          className="fos-home-query"
          label="Query the agent"
          placeholder="Ask it anything."
          attachments={<span className="text-sm font-semibold text-g-ink">Query the agent</span>}
          value={value}
          onValueChange={setValue}
          onSubmit={(v) => void submit(v)}
          busy={busy}
          disabled={sample}
          disabledReason={sample ? 'Sample data' : undefined}
          maxRows={3}
        />
      </div>
      <div className="flex flex-wrap items-center gap-2" aria-live="polite" data-testid="home-command-receipt">
        {receipt ? (
          <>
            {receipt.tone === 'unconfigured' ? <Badge variant="outline">Not configured</Badge> : null}
            <Muted className={receipt.tone === 'err' ? 'text-cap text-g-err' : 'text-cap'}>{receipt.text}</Muted>
            {receipt.slug ? <SetupLink slug={receipt.slug} /> : null}
          </>
        ) : noModel ? (
          <>
            <Badge variant="outline">Not configured</Badge>
            <Muted className="text-cap">The team thread needs a model. /task still adds a task.</Muted>
            <SetupLink slug="llm" />
          </>
        ) : (
          <Muted className="text-cap">Team chat · /task adds a task · /note saves a note</Muted>
        )}
      </div>
    </div>
  );
}
