import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AtSign, SquareSlash } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Field, FieldLabel } from '@/components/ui/field';
import { SearchInput } from '@/components/ui/input-group';
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { toast } from '@/components/ui/toast';
import { Muted } from '@/components/ui/typography';
import { doAction, editQuery, mentionsQuery, setSubject, studioKeys, type Mention, type Ref } from './api';
import { StudioCard } from './cards';
import { insertComposerRef } from '@/modules/agents/public';
import { useCardHost, type CardJson } from './cards/shared';
import { STAGES } from './model';
import { StudioErrorLine, messageOf } from './states';

type Cmd = 'find' | 'footage' | 'files' | 'notes' | 'compare' | 'queue' | 'revise' | 'approve' | 'posted' | 'rule';
const COMMANDS: { id: Cmd; label: string; needsSubject?: boolean; write?: boolean }[] = [
  { id: 'find', label: '/find  Find videos' },
  { id: 'footage', label: '/footage  Search footage' },
  { id: 'files', label: '/files  Files of the subject', needsSubject: true },
  { id: 'notes', label: '/notes  Notes on the subject', needsSubject: true },
  { id: 'compare', label: '/compare  Compare two versions', needsSubject: true },
  { id: 'queue', label: "/queue  What's rendering" },
  { id: 'revise', label: '/revise  Request a revision', needsSubject: true, write: true },
  { id: 'approve', label: '/approve  Approve the subject', needsSubject: true, write: true },
  { id: 'posted', label: '/posted  Mark the subject posted', needsSubject: true, write: true },
  { id: 'rule', label: '/rule  Draft a rule', write: true },
];

/**
 * The composer's @ picker and / commands (§3.8). Each command fills a
 * structured form, so it works without the model reading the sentence. A
 * read command posts its card into the thread (no model call) and shows it
 * here; a write command is the user's own action (via=command) with a receipt.
 */
export function StudioCommands({ threadId, subject, onRevise, onPosted }: { threadId: string; subject: Ref | null; onRevise: (editId: string, version: number | null) => void; onPosted: (editId: string) => void }) {
  const qc = useQueryClient();
  const [cmd, setCmd] = React.useState<Cmd | null>(null);
  const subjectEdit = subject?.kind === 'edit' ? subject : null;
  const run = async (c: Cmd) => {
    if (c === 'revise' && subjectEdit) return onRevise(subjectEdit.id, subjectEdit.version ?? null);
    if (c === 'posted' && subjectEdit) return onPosted(subjectEdit.id);
    if (c === 'approve' && subjectEdit) {
      try {
        await doAction({ tool: 'studio_approve', args: { edit: subjectEdit.id, version: subjectEdit.version ?? undefined }, via: 'command', thread_id: threadId });
        toast({ title: 'Approved', tone: 'ok' });
      } catch (e) {
        toast({ title: messageOf(e), tone: 'err' });
      } finally {
        void qc.invalidateQueries({ queryKey: studioKeys.all });
      }
      return;
    }
    setCmd(c);
  };
  return (
    <div className="flex items-center gap-1" data-testid="studio-commands">
      <MentionPicker threadId={threadId} />
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button size="sm" variant="ghost" data-testid="commands-open" />}>
          <SquareSlash /> Commands
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          {COMMANDS.map((c, i) => (
            <React.Fragment key={c.id}>
              {i > 0 && c.write && !COMMANDS[i - 1]!.write ? <DropdownMenuSeparator /> : null}
              <DropdownMenuItem
                disabled={c.needsSubject && !subjectEdit}
                disabledReason={c.needsSubject && !subjectEdit ? 'Pin a video first: @ or a card’s Play' : undefined}
                onClick={() => void run(c.id)}
                data-testid={`cmd-${c.id}`}
              >
                {c.label}
              </DropdownMenuItem>
            </React.Fragment>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {subjectEdit ? null : <Muted className="ms-1">Pin a video with @ to use the video commands.</Muted>}
      <Dialog open={!!cmd} onOpenChange={(o) => (!o ? setCmd(null) : undefined)}>
        <DialogContent size="lg" data-testid={`command-${cmd ?? ''}`}>
          <DialogHeader>
            <DialogTitle>{COMMANDS.find((c) => c.id === cmd)?.label.split('  ')[0]}</DialogTitle>
            <DialogDescription>{COMMANDS.find((c) => c.id === cmd)?.label.split('  ')[1]}</DialogDescription>
          </DialogHeader>
          <DialogBody className="flex flex-col gap-3">{cmd ? <CommandBody cmd={cmd} subject={subjectEdit} threadId={threadId} /> : null}</DialogBody>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function CommandBody({ cmd, subject, threadId }: { cmd: Cmd; subject: Ref | null; threadId: string }) {
  switch (cmd) {
    case 'find':
      return <FindForm threadId={threadId} />;
    case 'footage':
      return <FootageForm threadId={threadId} />;
    case 'files':
      return subject ? <ReadCommand threadId={threadId} tool="studio_list_files" args={{ edit: subject.id }} auto /> : null;
    case 'notes':
      return subject ? <ReadCommand threadId={threadId} tool="studio_list_notes" args={{ edit: subject.id, version: subject.version ?? undefined, status: 'all' }} auto /> : null;
    case 'compare':
      return subject ? <CompareForm id={subject.id} threadId={threadId} /> : null;
    case 'queue':
      return <ReadCommand threadId={threadId} tool="studio_list_runs" args={{ open: true }} auto />;
    case 'rule':
      return <StudioCard card={{ kind: 'rule_draft', text: '', scope: subject ? 'edit' : 'global', edit: subject?.id ?? null, hard: false }} />;
    default:
      return null;
  }
}

/**
 * A read command (C07): POST /studio/actions with the T0 tool and
 * via=command. No model call; the server posts the card into the thread as
 * a system message and returns it, so it shows here at once too.
 */
function ReadCommand({ threadId, tool, args, auto, label = 'Run' }: { threadId: string; tool: string; args: Record<string, unknown>; auto?: boolean; label?: string }) {
  const [card, setCard] = React.useState<CardJson | null>(null);
  const [error, setError] = React.useState<unknown>(null);
  const [busy, setBusy] = React.useState(false);
  const key = JSON.stringify(args);
  const run = React.useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const out = await doAction({ tool, args, via: 'command', thread_id: threadId });
      setCard(out.card && typeof (out.card as { kind?: unknown }).kind === 'string' ? (out.card as CardJson) : null);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
    // args are compared by their JSON.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadId, tool, key]);
  React.useEffect(() => {
    if (!auto) return;
    const t = setTimeout(() => void run(), 0);
    return () => clearTimeout(t);
  }, [auto, run]);
  return (
    <div className="flex flex-col gap-3" data-testid="read-command" data-tool={tool}>
      {!auto ? (
        <Button size="sm" variant="primary" className="self-start" busy={busy} onClick={() => void run()} data-testid="command-run">
          {label}
        </Button>
      ) : null}
      {busy && auto ? <Skeleton lines={2} /> : null}
      {error ? <StudioErrorLine error={error} onRetry={() => void run()} /> : null}
      {card ? <StudioCard card={card} /> : null}
    </div>
  );
}

function FindForm({ threadId }: { threadId: string }) {
  const [q, setQ] = React.useState('');
  const [stage, setStage] = React.useState('review');
  return (
    <>
      <div className="flex flex-wrap gap-2">
        <SearchInput value={q} onValueChange={setQ} placeholder="Name" className="max-w-64" aria-label="Video name" />
        <Select value={stage} onValueChange={(v) => setStage(String(v))} items={[{ value: 'any', label: 'Any stage' }, ...STAGES.map((x) => ({ value: x.key, label: x.label }))]}>
          <SelectTrigger size="sm" aria-label="Stage">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="any">Any stage</SelectItem>
            {STAGES.map((s) => (
              <SelectItem key={s.key} value={s.key}>
                {s.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <ReadCommand threadId={threadId} tool="studio_search_edits" args={{ q: q.trim() || undefined, stage: stage === 'any' ? undefined : [stage], limit: 12 }} label="Find" />
    </>
  );
}

function FootageForm({ threadId }: { threadId: string }) {
  const [q, setQ] = React.useState('');
  return (
    <>
      <SearchInput value={q} onValueChange={setQ} placeholder="night, walking, wide" aria-label="Footage search" />
      <ReadCommand threadId={threadId} tool="studio_search_footage" args={{ q: q.trim() || undefined, limit: 24 }} label="Search" />
    </>
  );
}

function CompareForm({ id, threadId }: { id: string; threadId: string }) {
  const edit = useQuery(editQuery(id));
  const nums = (edit.data?.versions ?? []).map((v) => v.number);
  const [a, setA] = React.useState<number | null>(null);
  const [b, setB] = React.useState<number | null>(null);
  const aa = a ?? nums[nums.length - 2] ?? null;
  const bb = b ?? nums[nums.length - 1] ?? null;
  if (edit.isPending) return <Skeleton lines={2} />;
  if (nums.length < 2) return <Muted>This video has one version, so there is nothing to compare.</Muted>;
  return (
    <>
      <div className="flex gap-2">
        {(
          [
            ['A', aa, setA],
            ['B', bb, setB],
          ] as const
        ).map(([label, val, set]) => (
          <Field key={label}>
            <FieldLabel>{label}</FieldLabel>
            <Select value={String(val)} onValueChange={(v) => set(Number(v))} items={nums.map((n) => ({ value: String(n), label: `v${n}` }))}>
              <SelectTrigger size="sm" aria-label={`Version ${label}`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {nums.map((n) => (
                  <SelectItem key={n} value={String(n)}>
                    v{n}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        ))}
      </div>
      <ReadCommand threadId={threadId} tool="studio_compare_versions" args={{ edit: id, a: aa, b: bb }} label="Compare" />
    </>
  );
}

/**
 * The @ picker (§3.8) over edits, shoots, styles and shots: recent and
 * Review-stage edits first; Enter or a click picks. The pick is a chip in
 * the composer (M05's insertComposerRef: Backspace takes it whole, the send
 * carries its fos-ref link); an edit also becomes the pinned subject at once
 * (with its system note), and a shot also attaches. People are absent
 * (SPEC Q7).
 */
function MentionPicker({ threadId }: { threadId: string }) {
  const qc = useQueryClient();
  const host = useCardHost();
  const [open, setOpen] = React.useState(false);
  const [q, setQ] = React.useState('');
  const res = useQuery({ ...mentionsQuery(q), enabled: open });
  const pick = async (m: Mention) => {
    setOpen(false);
    setQ('');
    insertComposerRef(threadId, { kind: m.ref.kind, id: m.ref.id, label: m.name, version: m.ref.version ?? null });
    // Back to the text, after the popover hands focus back to its trigger.
    setTimeout(() => document.querySelector<HTMLTextAreaElement>(`[data-slot="agent-thread"][data-thread="${threadId}"] textarea`)?.focus(), 0);
    if (m.ref.kind === 'edit') {
      try {
        await setSubject(threadId, m.ref, 'mention');
        void qc.invalidateQueries({ queryKey: studioKeys.threads() });
      } catch (e) {
        toast({ title: messageOf(e), tone: 'err' });
      }
    } else if (m.ref.kind === 'shot') host.attach?.({ ref: m.ref, label: m.name });
  };
  const items = res.data?.items ?? [];
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button size="sm" variant="ghost" data-testid="mention-open" />}>
        <AtSign /> Mention
      </PopoverTrigger>
      <PopoverContent className="w-80 p-2" data-testid="mention-picker">
        <SearchInput
          autoFocus
          value={q}
          onValueChange={setQ}
          placeholder="A video, shoot, style or shot"
          aria-label="Mention"
          onKeyDown={(e) => {
            if (e.key === 'Enter' && items[0]) {
              e.preventDefault();
              void pick(items[0]);
            }
          }}
        />
        <ItemGroup className="mt-2 max-h-72 overflow-auto">
          {res.isPending ? (
            <Skeleton lines={2} />
          ) : items.length ? (
            items.map((m) => (
              <Item key={`${m.ref.kind}:${m.ref.id}`} size="sm" onClick={() => void pick(m)} data-testid="mention-row" data-kind={m.ref.kind}>
                {m.poster_url ? <img src={m.poster_url} alt="" className="h-8 w-5 rounded-[3px] object-cover" /> : null}
                <ItemContent>
                  <ItemTitle>{m.name}</ItemTitle>
                  <ItemDescription>
                    {m.ref.kind}
                    {m.stage ? (
                      <Badge size="xs" variant="outline" className="ms-1">
                        {STAGES.find((s) => s.key === m.stage)?.label ?? m.stage}
                      </Badge>
                    ) : null}
                  </ItemDescription>
                </ItemContent>
              </Item>
            ))
          ) : (
            <Muted>Nothing matches.</Muted>
          )}
        </ItemGroup>
      </PopoverContent>
    </Popover>
  );
}
