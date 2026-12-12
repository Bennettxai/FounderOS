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
import { toast } from '@/components/ui/toast';
import { Muted, Small } from '@/components/ui/typography';
import { ComputerPickerField } from '@/modules/compute/picker';
import { api } from '@/api/client';
import { getWorkspaceId } from '@/api/workspace';
import {
  ChatError,
  agentsQuery,
  broadcast,
  createAgent,
  createSchedule,
  createTask,
  cronPreviewQuery,
  departmentsQuery,
  runAgent,
  setAgentAvatar,
  updateAgent,
  updateTask,
  type Agent,
  type Task,
} from './api';
import type { AvatarPick } from '@/avatars';
import { AvatarField } from './avatar-edit';
import { when } from './model';

/** Every M05 query starts with agents or threads: refresh both after a change. */
export function useRefresh() {
  const qc = useQueryClient();
  return React.useCallback(() => {
    void qc.invalidateQueries({ queryKey: ['agents'] });
    void qc.invalidateQueries({ queryKey: ['threads'] });
  }, [qc]);
}

function errorText(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}

/** A 412 from the spend gate: the plain sentence, and a confirmed retry. */
function isConfirm(e: unknown): e is ChatError {
  return e instanceof ChatError && e.status === 412;
}

const TIERS = [
  { value: 'lead', label: 'Lead' },
  { value: 'specialist', label: 'Specialist' },
  { value: 'worker', label: 'Worker' },
];
const MODEL_ROLES = [
  { value: 'agent', label: 'Agent (default)' },
  { value: 'deep', label: 'Deep (careful, slower)' },
  { value: 'cheap', label: 'Cheap (fast, simple work)' },
];
const NONE = '__none';

function SelectField({ label, value, onValueChange, items, testId, disabled }: { label: string; value: string; onValueChange: (v: string) => void; items: { value: string; label: string }[]; testId?: string; disabled?: boolean }) {
  return (
    <Field>
      <FieldLabel>{label}</FieldLabel>
      <Select items={items} value={value} onValueChange={(v) => onValueChange(String(v))} disabled={disabled}>
        <SelectTrigger aria-label={label} data-testid={testId}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {items.map((it) => (
            <SelectItem key={it.value} value={it.value}>
              {it.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );
}

/** Add or edit an agent (§3.6). Validation errors come back inline from the server. */
export function AgentFormDialog({ open, onOpenChange, agent, onSaved }: { open: boolean; onOpenChange: (o: boolean) => void; agent?: Agent | null; onSaved?: (a: Agent) => void }) {
  const refresh = useRefresh();
  const departments = useQuery({ ...departmentsQuery, enabled: open });
  const agents = useQuery({ ...agentsQuery, enabled: open });
  const [name, setName] = React.useState(agent?.name ?? '');
  const [role, setRole] = React.useState(agent?.role ?? '');
  const [dept, setDept] = React.useState(agent?.department_id ?? NONE);
  const [tier, setTier] = React.useState<string>(agent?.tier ?? 'worker');
  const [boss, setBoss] = React.useState(agent?.reports_to ?? NONE);
  const [modelRole, setModelRole] = React.useState<string>(agent?.model_role ?? 'agent');
  const [charter, setCharter] = React.useState(agent?.charter ?? '');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [avatarPick, setAvatarPick] = React.useState<AvatarPick | null>(null);
  const builtin = !!agent?.builtin;
  const deptItems = [{ value: NONE, label: 'No department (Support)' }, ...(departments.data ?? []).map((d) => ({ value: d.id, label: d.name }))];
  const bossItems = [{ value: NONE, label: 'Nobody' }, ...(agents.data ?? []).filter((a) => a.id !== agent?.id).map((a) => ({ value: a.id, label: a.name }))];
  const save = async () => {
    setBusy(true);
    setError(null);
    const body = {
      ...(builtin ? {} : { name: name.trim() }),
      role: role.trim(),
      department_id: dept === NONE ? null : dept,
      tier: tier as 'lead' | 'specialist' | 'worker',
      reports_to: boss === NONE ? null : boss,
      model_role: modelRole as 'agent' | 'deep' | 'cheap',
      charter,
    };
    try {
      const saved = agent ? await updateAgent(agent.id, body) : await createAgent({ ...body, name: name.trim() });
      if (!agent && avatarPick) {
        await setAgentAvatar(saved.id, avatarPick).catch((e: unknown) =>
          toast.error(`${saved.name}'s avatar wasn't saved`, { description: e instanceof Error ? e.message : String(e) }),
        );
      }
      toast.success(agent ? 'Agent saved' : `${saved.name} was added`);
      refresh();
      onSaved?.(saved);
      onOpenChange(false);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md" data-testid="agent-form">
        <DialogHeader>
          <DialogTitle>{agent ? `Edit ${agent.name}` : 'Add an agent'}</DialogTitle>
          <DialogDescription>{agent ? 'Changes apply to its next run.' : 'It starts active, with every read tool.'}</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-4">
          <Field>
            <FieldLabel required>Name</FieldLabel>
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} disabled={builtin} aria-label="Name" />
            {builtin ? <FieldDescription>A built-in agent keeps its name.</FieldDescription> : null}
          </Field>
          <Field>
            <FieldLabel>Avatar</FieldLabel>
            <AvatarField agent={agent} name={name} pick={avatarPick} onPick={setAvatarPick} />
          </Field>
          <Field>
            <FieldLabel>Role</FieldLabel>
            <Input value={role} onChange={(e) => setRole(e.target.value)} maxLength={120} placeholder="What it's for, in a few words" aria-label="Role" />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <SelectField label="Department" value={dept} onValueChange={setDept} items={deptItems} testId="agent-dept" />
            <SelectField label="Tier" value={tier} onValueChange={setTier} items={TIERS} />
            <SelectField label="Reports to" value={boss} onValueChange={setBoss} items={bossItems} />
            <SelectField label="Model role" value={modelRole} onValueChange={setModelRole} items={MODEL_ROLES} />
          </div>
          <Field>
            <FieldLabel>Charter</FieldLabel>
            <Textarea value={charter} onChange={(e) => setCharter(e.target.value)} maxLength={2000} autosize placeholder="What it owns and how it decides" aria-label="Charter" />
          </Field>
          {agent ? <AgentComputerField agent={agent} /> : <Muted>Pick its computer after it is added, from its sheet.</Muted>}
          {error ? <ErrorLine live>{error}</ErrorLine> : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="primary" busy={busy} disabled={!name.trim()} disabledReason={name.trim() ? undefined : 'Name it first'} onClick={() => void save()} data-testid="agent-form-save">
            {agent ? 'Save' : 'Add agent'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The computer field is M06's picker; the assignment is M06's action (§3.6). */
function AgentComputerField({ agent }: { agent: Agent }) {
  const refresh = useRefresh();
  const [error, setError] = React.useState<string | null>(null);
  const assign = async (id: string) => {
    setError(null);
    const target = id === 'any' ? agent.computer_id : id;
    if (!target) return;
    const { error: err, response } = await api.PUT('/api/v1/fos/compute/computers/{id}/assignment', {
      params: { header: { 'X-Workspace-ID': getWorkspaceId() ?? '' }, path: { id: target } },
      body: id === 'any' ? { kind: 'none' } : { kind: 'agent', id: agent.id },
    });
    if (!response.ok) {
      const m = (err as { error?: { message?: string } } | undefined)?.error?.message;
      setError(m ?? `The computer couldn't be assigned (HTTP ${response.status}).`);
      return;
    }
    refresh();
  };
  return (
    <div className="flex flex-col gap-2">
      <ComputerPickerField value={agent.computer_id ?? 'any'} onValueChange={(v) => void assign(v)} params={{ for: 'agent', agent_id: agent.id }} />
      {error ? <ErrorLine>{error}</ErrorLine> : null}
    </div>
  );
}

/** Add or edit a task: yours, or (manager) an agent's (§3.4 Tasks). */
export function TaskDialog({ open, onOpenChange, task, agentId }: { open: boolean; onOpenChange: (o: boolean) => void; task?: Task | null; agentId?: string | null }) {
  const refresh = useRefresh();
  const agents = useQuery({ ...agentsQuery, enabled: open });
  const [owner, setOwner] = React.useState<string>(task?.agent_id ?? agentId ?? NONE);
  const [title, setTitle] = React.useState(task?.title ?? '');
  const [detail, setDetail] = React.useState(task?.detail ?? '');
  const [priority, setPriority] = React.useState<string>(task?.priority ?? 'normal');
  const [horizon, setHorizon] = React.useState<string>(task?.horizon ?? NONE);
  const [due, setDue] = React.useState<Date | undefined>(task?.due_at ? new Date(task.due_at) : undefined);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const ownerItems = [{ value: NONE, label: 'Me' }, ...(agents.data ?? []).filter((a) => a.status !== 'archived').map((a) => ({ value: a.id, label: a.name }))];
  const save = async () => {
    setBusy(true);
    setError(null);
    const body = {
      title: title.trim(),
      detail,
      priority: priority as 'low' | 'normal' | 'high',
      horizon: horizon === NONE ? null : (horizon as 'week' | 'month' | 'quarter'),
      due_at: due ? due.toISOString() : null,
    };
    try {
      if (task) await updateTask(task.id, { ...body, ...(task.owner_kind === 'agent' && owner !== NONE ? { agent_id: owner } : {}) });
      else await createTask({ ...body, ...(owner === NONE ? { owner_kind: 'me' as const } : { owner_kind: 'agent' as const, agent_id: owner }) });
      toast.success(task ? 'Task saved' : 'Task added');
      refresh();
      onOpenChange(false);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md" data-testid="task-form">
        <DialogHeader>
          <DialogTitle>{task ? 'Edit task' : 'Add a task'}</DialogTitle>
          <DialogDescription>An agent's task runs when you press Run now, on a schedule, or when it's dispatched.</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-4">
          <Field>
            <FieldLabel required>Title</FieldLabel>
            <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} aria-label="Title" />
          </Field>
          <Field>
            <FieldLabel>Detail</FieldLabel>
            <Textarea value={detail} onChange={(e) => setDetail(e.target.value)} maxLength={4000} autosize aria-label="Detail" />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <SelectField label="For" value={owner} onValueChange={setOwner} items={ownerItems} testId="task-owner" disabled={!!task && task.owner_kind === 'me'} />
            <SelectField label="Priority" value={priority} onValueChange={setPriority} items={[{ value: 'low', label: 'Low' }, { value: 'normal', label: 'Normal' }, { value: 'high', label: 'High' }]} />
            <SelectField
              label="Horizon"
              value={horizon}
              onValueChange={setHorizon}
              items={[{ value: NONE, label: 'None' }, { value: 'week', label: 'This week' }, { value: 'month', label: 'This month' }, { value: 'quarter', label: 'This quarter' }]}
            />
            <Field>
              <FieldLabel>Due</FieldLabel>
              <DatePicker value={due} onValueChange={setDue} aria-label="Due date" placeholder="No due date" />
            </Field>
          </div>
          {error ? <ErrorLine live>{error}</ErrorLine> : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="primary" busy={busy} disabled={!title.trim()} disabledReason={title.trim() ? undefined : 'Give it a title'} onClick={() => void save()} data-testid="task-form-save">
            {task ? 'Save' : 'Add task'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Debounce a value (the cron preview reads as you type). */
function useDebounced<T>(v: T, ms = 300): T {
  const [out, setOut] = React.useState(v);
  React.useEffect(() => {
    const t = setTimeout(() => setOut(v), ms);
    return () => clearTimeout(t);
  }, [v, ms]);
  return out;
}

function browserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** Add a schedule: cron with its plain-English reading and the next 3 run times (§3.4 Schedules). */
export function ScheduleDialog({ open, onOpenChange, agentId }: { open: boolean; onOpenChange: (o: boolean) => void; agentId?: string | null }) {
  const refresh = useRefresh();
  const agents = useQuery({ ...agentsQuery, enabled: open });
  const [agent, setAgent] = React.useState<string>(agentId ?? '');
  const [prompt, setPrompt] = React.useState('');
  const [cron, setCron] = React.useState('0 9 * * 1-5');
  const [tz, setTz] = React.useState(browserTimezone);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const dc = useDebounced(cron);
  const dtz = useDebounced(tz);
  const preview = useQuery({ ...cronPreviewQuery(dc, dtz), enabled: open && dc.trim().length > 0 });
  const p = preview.data;
  const agentItems = (agents.data ?? []).filter((a) => a.status !== 'archived').map((a) => ({ value: a.id, label: a.name }));
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await createSchedule({ agent_id: agent, prompt: prompt.trim(), cron: cron.trim(), timezone: tz.trim() || 'UTC' });
      toast.success('Schedule added');
      refresh();
      onOpenChange(false);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const ready = agent && prompt.trim() && p?.valid;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md" data-testid="schedule-form">
        <DialogHeader>
          <DialogTitle>Add a schedule</DialogTitle>
          <DialogDescription>The agent runs the prompt on the cron, in the timezone. Its runs are reviewed like any task.</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-4">
          <SelectField label="Agent" value={agent} onValueChange={setAgent} items={agentItems} testId="schedule-agent" disabled={!!agentId} />
          <Field>
            <FieldLabel required>Prompt</FieldLabel>
            <Textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} maxLength={4000} autosize placeholder="What it does each time" aria-label="Prompt" />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel required>Cron</FieldLabel>
              <Input value={cron} onChange={(e) => setCron(e.target.value)} aria-label="Cron" className="font-mono" />
              <FieldDescription>minute hour day month weekday</FieldDescription>
            </Field>
            <Field>
              <FieldLabel>Timezone</FieldLabel>
              <Input value={tz} onChange={(e) => setTz(e.target.value)} aria-label="Timezone" placeholder="Europe/London" />
            </Field>
          </div>
          <div data-testid="cron-preview" className="flex flex-col gap-1">
            {p?.valid ? (
              <>
                <Small data-testid="cron-text">{p.text}</Small>
                <ol className="flex flex-col gap-0.5 text-cap text-g-muted" aria-label="Next runs">
                  {p.next_runs.map((t) => (
                    <li key={t} data-testid="cron-next">
                      {when(t)}
                    </li>
                  ))}
                </ol>
              </>
            ) : p?.error ? (
              <ErrorLine align="start">{p.error}</ErrorLine>
            ) : null}
          </div>
          {error ? <ErrorLine live>{error}</ErrorLine> : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="primary" busy={busy} disabled={!ready} disabledReason={ready ? undefined : 'Pick an agent, write a prompt and a valid cron'} onClick={() => void save()} data-testid="schedule-form-save">
            Add schedule
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Broadcast (§3.6): every active agent but the Conductor answers in the team thread. */
export function BroadcastDialog({ open, onOpenChange, onSent }: { open: boolean; onOpenChange: (o: boolean) => void; onSent?: () => void }) {
  const refresh = useRefresh();
  const agents = useQuery({ ...agentsQuery, enabled: open });
  const [text, setText] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [confirm, setConfirm] = React.useState<string | null>(null);
  const targets = (agents.data ?? []).filter((a) => !a.builtin || a.slug !== 'conductor').filter((a) => a.status !== 'paused' && a.status !== 'archived');
  const send = async (confirmed: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const r = await broadcast(text.trim(), confirmed);
      toast.success(`Sent to ${r.agent_count} agent${r.agent_count === 1 ? '' : 's'}`, { description: 'Their replies land in the team thread.' });
      setText('');
      setConfirm(null);
      refresh();
      onSent?.();
      onOpenChange(false);
    } catch (e) {
      if (isConfirm(e)) setConfirm(e.message);
      else setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md" data-testid="broadcast-dialog">
        <DialogHeader>
          <DialogTitle>Broadcast</DialogTitle>
          <DialogDescription>
            {agents.data ? `Goes to ${targets.length} active agent${targets.length === 1 ? '' : 's'}; they answer 4 at a time in the team thread.` : 'Goes to every active agent.'}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-4">
          <Field>
            <FieldLabel required>Message</FieldLabel>
            <Textarea value={text} onChange={(e) => setText(e.target.value)} autosize aria-label="Broadcast message" placeholder="What should every agent answer?" />
          </Field>
          <Muted data-testid="broadcast-estimate">Each agent's turn is held against the budget first; a broadcast over the auto-approve budget asks you to confirm the total.</Muted>
          {confirm ? (
            <ErrorLine align="start" data-testid="broadcast-confirm">
              {confirm}
            </ErrorLine>
          ) : null}
          {error ? <ErrorLine live>{error}</ErrorLine> : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          {confirm ? (
            <Button variant="primary" busy={busy} onClick={() => void send(true)}>
              Send anyway
            </Button>
          ) : (
            <Button variant="primary" busy={busy} disabled={!text.trim()} disabledReason={text.trim() ? undefined : 'Write the message first'} onClick={() => void send(false)} data-testid="broadcast-send">
              Send
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Run an agent now with a prompt (spend gate: a 412 asks to confirm). */
export function RunDialog({ open, onOpenChange, agent, onRan }: { open: boolean; onOpenChange: (o: boolean) => void; agent: { id: string; name: string }; onRan?: (runId: string) => void }) {
  const refresh = useRefresh();
  const [prompt, setPrompt] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [confirm, setConfirm] = React.useState<string | null>(null);
  const go = async (confirmed: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const r = await runAgent(agent.id, { prompt: prompt.trim(), confirm: confirmed });
      toast.success(r.receipt.text);
      setPrompt('');
      setConfirm(null);
      refresh();
      onRan?.(r.run_id);
      onOpenChange(false);
    } catch (e) {
      if (isConfirm(e)) setConfirm(e.message);
      else setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>Give {agent.name} a task now</DialogTitle>
          <DialogDescription>It runs once; the result shows in its Run feed.</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">
          <Textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} autosize aria-label="What to do" placeholder="What to do" />
          {confirm ? <ErrorLine align="start">{confirm}</ErrorLine> : null}
          {error ? <ErrorLine live>{error}</ErrorLine> : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="primary" busy={busy} disabled={!prompt.trim()} disabledReason={prompt.trim() ? undefined : 'Say what to do'} onClick={() => void go(!!confirm)}>
            {confirm ? 'Run anyway' : 'Run now'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

