import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { useRouter, useRouterState } from '@tanstack/react-router';
import { MessageSquare, MoreHorizontal, Pencil, Play, Plus, X } from 'lucide-react';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { AgentAvatar, deriveState, type AvatarState } from '@/avatars';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { Combobox, ComboboxContent, ComboboxInput, ComboboxItem } from '@/components/ui/combobox';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { ErrorLine } from '@/components/ui/error-line';
import { Field, FieldLabel } from '@/components/ui/field';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle, KeyValue } from '@/components/ui/item';
import { ModelSelector } from '@/components/ui/model-selector';
import { Sheet, SheetBack, SheetBody, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { TickStrip, type TickRun } from '@/components/ui/tick-strip';
import { toast } from '@/components/ui/toast';
import { Tool, type ToolStatus } from '@/components/ui/tool';
import { Muted, Small } from '@/components/ui/typography';
import { SetupLink } from '@/modules/connections/public';
import { AgentSkills, agentSkillItems } from '@/modules/skills/public';
import {
  agentQuery,
  connectedQuery,
  departmentsQuery,
  modelsQuery,
  runQuery,
  runsQuery,
  schedulesQuery,
  setGrants,
  sheetHref,
  tasksQuery,
  toolsQuery,
  updateAgent,
  updateSchedule,
  worksWithQuery,
  type Agent,
  type Run,
} from './api';
import { AgentThread } from './agent-thread';
import { EditableAvatar, useMessageAgent } from './avatar-edit';
import { AgentFormDialog, RunDialog, ScheduleDialog, TaskDialog, useRefresh } from './dialogs';
import { CONN_LABEL, STATUS_LABEL, TIER_LABEL, ago, autoApproveShown, connTone, cost, duration, popStack, pushStack, statusTone, when } from './model';
import { atLeast, reasonFor, useRole } from './role';
import { useScreenContext } from './screen-context';

/**
 * The agent sheet (M05 §3.5, U06): a 560 px sheet over any page, opened by
 * ?agent=<id>&sheet_tab=. Tabs: Chat, Work, What it does, Connected to,
 * Works with, Run feed. Works with pushes an agent onto a stack (Back pops,
 * at most 10 deep).
 */
export const SHEET_TABS = [
  { id: 'chat', label: 'Chat' },
  { id: 'work', label: 'Work' },
  { id: 'what', label: 'What it does' },
  { id: 'connected', label: 'Connected to' },
  { id: 'works_with', label: 'Works with' },
  { id: 'runs', label: 'Run feed' },
] as const;
export type SheetTab = (typeof SHEET_TABS)[number]['id'];

function isTab(v: unknown): v is SheetTab {
  return SHEET_TABS.some((t) => t.id === v);
}

/** Open (or point) the sheet from anywhere. */
export function useOpenAgentSheet() {
  const router = useRouter();
  return React.useCallback(
    (agentId: string, tab?: SheetTab) => {
      const loc = router.state.location;
      void router.navigate({ href: sheetHref(loc.pathname, loc.searchStr ?? '', agentId, tab) });
    },
    [router],
  );
}

/** Mounted once in the frame: shows the sheet while ?agent= is set. */
export function AgentSheetHost() {
  const router = useRouter();
  const search = useRouterState({ select: (s) => s.location.search as Record<string, unknown> });
  const agentId = typeof search.agent === 'string' && search.agent ? search.agent : null;
  const tab: SheetTab = isTab(search.sheet_tab) ? search.sheet_tab : 'chat';
  const close = () => {
    const loc = router.state.location;
    const q = new URLSearchParams(loc.searchStr ?? '');
    q.delete('agent');
    q.delete('sheet_tab');
    q.delete('run');
    const s = q.toString();
    void router.navigate({ href: `${loc.pathname}${s ? `?${s}` : ''}`, replace: true });
  };
  const setTab = (t: SheetTab) => {
    const loc = router.state.location;
    const q = new URLSearchParams(loc.searchStr ?? '');
    q.set('sheet_tab', t);
    void router.navigate({ href: `${loc.pathname}?${q.toString()}`, replace: true });
  };
  return (
    <Sheet open={!!agentId} onOpenChange={(o) => (!o ? close() : undefined)}>
      <SheetContent side="right" size={560} closeLabel="Close the agent sheet" data-testid="agent-sheet" className="max-w-full">
        {agentId ? <AgentSheetBody key={agentId} rootId={agentId} tab={tab} onTab={setTab} /> : null}
      </SheetContent>
    </Sheet>
  );
}

function AgentSheetBody({ rootId, tab, onTab }: { rootId: string; tab: SheetTab; onTab: (t: SheetTab) => void }) {
  const [stack, setStack] = React.useState<string[]>([rootId]);
  const id = stack[stack.length - 1]!;
  const q = useQuery(agentQuery(id));
  const a = q.data;
  return (
    <>
      <SheetHeader className="gap-2">
        {stack.length > 1 ? (
          <SheetBack data-testid="sheet-back" onClick={() => setStack(popStack)}>
            Back
          </SheetBack>
        ) : null}
        <SheetTitle data-testid="sheet-title">{a ? a.name : 'Agent'}</SheetTitle>
        <SheetDescription>{a ? [a.role, TIER_LABEL[a.tier]].filter(Boolean).join(' · ') : ' '}</SheetDescription>
      </SheetHeader>
      <SheetBody className="flex min-h-0 flex-1 flex-col gap-4" data-depth={stack.length}>
        {q.isPending ? (
          <Skeleton lines={4} />
        ) : q.error ? (
          <ErrorLine
            action={
              <Button size="sm" variant="ghost" onClick={() => void q.refetch()}>
                Retry
              </Button>
            }
          >
            {q.error.message}
          </ErrorLine>
        ) : a ? (
          <AgentFacts agent={a} tab={tab} onTab={onTab} onOpen={(other) => setStack((s) => pushStack(s, other))} />
        ) : null}
      </SheetBody>
    </>
  );
}

function AgentFacts({ agent: a, tab, onTab, onOpen }: { agent: Agent; tab: SheetTab; onTab: (t: SheetTab) => void; onOpen: (id: string) => void }) {
  const refresh = useRefresh();
  const { role } = useRole();
  const departments = useQuery(departmentsQuery);
  const runs = useQuery(runsQuery(a.id));
  const [edit, setEdit] = React.useState(false);
  const [run, setRun] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const archived = a.state === 'archived';
  const dept = departments.data?.find((d) => d.id === a.department_id)?.name;
  const missing = a.tools.filter((g) => g.known && !g.configured);
  const lastRuns = (runs.data ?? []).slice(0, 5);
  const computer = a.computer as { name?: string; status?: string } | null;
  useScreenContext({
    title: a.name,
    selectedIds: [a.id],
    summary: [
      `Agent ${a.name} (${a.slug}), ${a.role || 'no role'}. Status: ${STATUS_LABEL[a.status]}.`,
      a.charter ? `Charter: ${a.charter}` : '',
      `Tools: ${a.tools.map((g) => `${g.tool_name} (${g.class}${g.configured ? '' : ', not set up'})`).join(', ') || 'none'}.`,
      `Skills: ${agentSkillItems(a.skills).map((sk) => sk.slug).join(', ') || 'none linked'}.`,
      lastRuns.length ? `Last runs: ${lastRuns.map((r) => `${r.trigger} ${r.status}`).join('; ')}.` : 'No runs yet.',
    ]
      .filter(Boolean)
      .join('\n'),
    quickActions: [
      { label: `What did ${a.name} do today?`, prompt: `What did @${a.slug} do today?` },
      { label: `Give ${a.name} a task`, prompt: `/dispatch @${a.slug} ` },
    ],
  });
  const setState = async (state: 'active' | 'paused' | 'archived') => {
    setBusy(true);
    try {
      await updateAgent(a.id, { state });
      toast.success(state === 'archived' ? `${a.name} is archived` : state === 'paused' ? `${a.name} is paused` : `${a.name} is active`);
      refresh();
    } catch (e) {
      toast.error("That didn't save", { description: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };
  const manager = atLeast(role, 'manager');
  const { message, busy: messaging } = useMessageAgent();
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4" data-testid="agent-facts" data-agent={a.id} data-state={a.state}>
      <div className="flex items-start gap-3" data-testid="sheet-header">
        <EditableAvatar agent={a} canEdit={manager && !archived} size="lg" state={deriveState({ status: a.status })} showStatus />
        <KeyValue
          className="min-w-0 flex-1"
          items={[
            { label: 'Status', value: <Badge tone={statusTone(a.status)} data-testid="sheet-status">{STATUS_LABEL[a.status]}</Badge> },
            { label: 'Department', value: dept ?? 'Support' },
            { label: 'Reports to', value: a.reports_to ? <ReportsTo id={a.reports_to} onOpen={onOpen} /> : 'Nobody' },
            { label: 'Computer', value: computer?.name ? `${computer.name} (${computer.status ?? 'unknown'})` : 'None' },
            { label: 'Owner', value: a.owner_user_id ? 'A member' : 'The workspace' },
          ]}
        />
        {!archived ? (
          <Button size="sm" variant="outline" busy={messaging === a.id} onClick={() => void message(a.id)} data-testid="sheet-message" aria-label={`Message ${a.name}`}>
            <MessageSquare /> Message
          </Button>
        ) : null}
        {!archived ? (
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button size="icon-sm" variant="ghost" aria-label="Agent actions" data-testid="agent-actions" />}>
              <MoreHorizontal />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => setEdit(true)} disabled={!manager}>
                <Pencil /> Edit
              </DropdownMenuItem>
              {a.state === 'active' ? (
                <DropdownMenuItem onClick={() => void setState('paused')} disabled={!manager || busy}>
                  Pause
                </DropdownMenuItem>
              ) : (
                <DropdownMenuItem onClick={() => void setState('active')} disabled={!manager || busy}>
                  Resume
                </DropdownMenuItem>
              )}
              {!a.builtin ? (
                <DropdownMenuItem onClick={() => void setState('archived')} disabled={!atLeast(role, 'admin') || busy}>
                  Archive
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
      <ModelRow agent={a} canEdit={manager && !archived} />
      {archived ? (
        <Alert data-testid="sheet-archived">
          <AlertTitle>Archived</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center gap-2">
            Read only. Nothing runs.
            <Button size="sm" variant="outline" disabled={!manager || busy} disabledReason={manager ? undefined : reasonFor('manager')} onClick={() => void setState('active')}>
              Restore
            </Button>
          </AlertDescription>
        </Alert>
      ) : a.status === 'needs_setup' ? (
        <NeedsSetup agent={a} missing={missing} />
      ) : null}
      <Tabs value={tab} onValueChange={(v) => onTab(v as SheetTab)} variant="line" className="min-h-0 flex-1">
        <TabsList aria-label="Agent sheet">
          {SHEET_TABS.map((t) => (
            <TabsTrigger key={t.id} value={t.id} data-testid={`sheet-tab-${t.id}`}>
              {t.label}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="chat" className="min-h-0 flex-1">
          <div className="h-[min(560px,calc(100dvh-24rem))] min-h-[320px] overflow-hidden rounded-nested">
            {archived ? <Muted>An archived agent has no chat.</Muted> : <AgentThread agentId={a.id} />}
          </div>
        </TabsContent>
        <TabsContent value="work">
          <WorkTab agent={a} canEdit={manager && !archived} onRun={() => setRun(true)} />
        </TabsContent>
        <TabsContent value="what">
          <WhatTab agent={a} canEdit={manager && !archived} canAutoApprove={atLeast(role, 'admin')} />
        </TabsContent>
        <TabsContent value="connected">
          <ConnectedTab agentId={a.id} />
        </TabsContent>
        <TabsContent value="works_with">
          <WorksWithTab agentId={a.id} onOpen={onOpen} />
        </TabsContent>
        <TabsContent value="runs">
          <RunFeed agent={a} />
        </TabsContent>
      </Tabs>
      {edit ? <AgentFormDialog open={edit} onOpenChange={setEdit} agent={a} /> : null}
      {run ? <RunDialog open={run} onOpenChange={setRun} agent={a} onRan={() => onTab('runs')} /> : null}
    </div>
  );
}

function ReportsTo({ id, onOpen }: { id: string; onOpen: (id: string) => void }) {
  const q = useQuery(agentQuery(id));
  return (
    <Button size="sm" variant="link" onClick={() => onOpen(id)}>
      {q.data?.name ?? 'Its lead'}
    </Button>
  );
}

function NeedsSetup({ agent, missing }: { agent: Agent; missing: Agent['tools'] }) {
  const slugs = Array.from(new Set(missing.map((g) => (g.setup_href ?? '').split('#')[1]).filter(Boolean))) as string[];
  return (
    <Alert tone="warn" data-testid="sheet-needs-setup">
      <AlertTitle>Needs setup</AlertTitle>
      <AlertDescription className="flex flex-col gap-2">
        {missing.length === 0 ? <span>Agent runs need a model key.</span> : <span>{missing.map((g) => g.tool_name).join(', ')} can't run yet; the agent works without them.</span>}
        <span className="flex flex-wrap gap-2">
          {missing.length === 0 ? <SetupLink slug="llm" /> : slugs.map((s) => <SetupLink key={s} slug={s} label={`Set up ${s}`} />)}
        </span>
      </AlertDescription>
      <span className="sr-only">{agent.name}</span>
    </Alert>
  );
}

function ModelRow({ agent, canEdit }: { agent: Agent; canEdit: boolean }) {
  const refresh = useRefresh();
  const models = useQuery(modelsQuery);
  const roleModel = models.data?.roles[agent.model_role] ?? null;
  const list = (models.data?.items ?? []).map((m) => ({
    id: m.id,
    name: m.id,
    provider: m.provider,
    cost: m.input_per_m !== null && m.output_per_m !== null ? `$${m.input_per_m}/$${m.output_per_m} per M tokens` : null,
  }));
  if (!models.data) return null;
  return (
    <Field orientation="horizontal" data-testid="sheet-model">
      <FieldLabel>Model</FieldLabel>
      <ModelSelector
        models={list}
        value={agent.model_override ?? null}
        role={agent.model_role}
        roleModel={roleModel}
        size="sm"
        aria-label="Model"
        onValueChange={(id) => {
          if (!canEdit) return;
          void updateAgent(agent.id, { model_override: id })
            .then(refresh)
            .catch((e) => toast.error("The model didn't change", { description: e instanceof Error ? e.message : String(e) }));
        }}
      />
      {models.data.fake ? <Badge tone="warn" variant="outline">Stub model</Badge> : null}
    </Field>
  );
}

// ---- Work ----

function WorkTab({ agent, canEdit, onRun }: { agent: Agent; canEdit: boolean; onRun: () => void }) {
  const tasks = useQuery(tasksQuery(agent.id));
  const schedules = useQuery(schedulesQuery(agent.id));
  const refresh = useRefresh();
  const [addTask, setAddTask] = React.useState(false);
  const [addSchedule, setAddSchedule] = React.useState(false);
  const open = (tasks.data ?? []).filter((t) => t.status !== 'done');
  return (
    <div className="flex flex-col gap-4" data-testid="sheet-work">
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={onRun} disabled={agent.state !== 'active'} disabledReason={agent.state === 'active' ? undefined : `${agent.name} is ${agent.state}`}>
          <Play /> Run now
        </Button>
        <Button size="sm" variant="outline" onClick={() => setAddTask(true)} disabled={!canEdit} disabledReason={canEdit ? undefined : reasonFor('manager')}>
          <Plus /> Add task
        </Button>
        <Button size="sm" variant="outline" onClick={() => setAddSchedule(true)} disabled={!canEdit} disabledReason={canEdit ? undefined : reasonFor('manager')} data-testid="sheet-add-schedule">
          <Plus /> Add schedule
        </Button>
      </div>
      <section className="flex flex-col gap-2">
        <Small>Open tasks</Small>
        {tasks.isPending ? (
          <Skeleton lines={2} />
        ) : tasks.error ? (
          <ErrorLine>{tasks.error.message}</ErrorLine>
        ) : open.length === 0 ? (
          <Muted>No open tasks.</Muted>
        ) : (
          <ItemGroup divided>
            {open.map((t) => (
              <Item key={t.id} size="sm">
                <ItemContent>
                  <ItemTitle>{t.title}</ItemTitle>
                  <ItemDescription>
                    {t.status} · {t.priority}
                    {t.due_at ? ` · due ${when(t.due_at)}` : ''}
                  </ItemDescription>
                </ItemContent>
              </Item>
            ))}
          </ItemGroup>
        )}
      </section>
      <section className="flex flex-col gap-2">
        <Small>Schedules</Small>
        {schedules.isPending ? (
          <Skeleton lines={2} />
        ) : schedules.error ? (
          <ErrorLine>{schedules.error.message}</ErrorLine>
        ) : (schedules.data?.items ?? []).length === 0 ? (
          <Muted>No schedules.</Muted>
        ) : (
          <ItemGroup divided>
            {schedules.data!.items.map((s) => (
              <Item key={s.id} size="sm">
                <ItemContent>
                  <ItemTitle>{s.cron_text}</ItemTitle>
                  <ItemDescription>{s.prompt || 'Runs its task'}</ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Switch
                    aria-label={`Schedule ${s.cron_text} on`}
                    checked={s.enabled}
                    disabled={!canEdit}
                    disabledReason={canEdit ? undefined : reasonFor('manager')}
                    onCheckedChange={(on) => void updateSchedule(s.id, { enabled: on }).then(refresh)}
                  />
                </ItemActions>
              </Item>
            ))}
          </ItemGroup>
        )}
      </section>
      {addTask ? <TaskDialog open={addTask} onOpenChange={setAddTask} agentId={agent.id} /> : null}
      {addSchedule ? <ScheduleDialog open={addSchedule} onOpenChange={setAddSchedule} agentId={agent.id} /> : null}
    </div>
  );
}

// ---- What it does ----

function WhatTab({ agent, canEdit, canAutoApprove }: { agent: Agent; canEdit: boolean; canAutoApprove: boolean }) {
  const refresh = useRefresh();
  const tools = useQuery(toolsQuery);
  const [charter, setCharter] = React.useState(agent.charter);
  const [instructions, setInstructions] = React.useState(agent.instructions);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const dirty = charter !== agent.charter || instructions !== agent.instructions;
  const grants = agent.tools;
  const granted = new Set(grants.map((g) => g.tool_name));
  const addable = (tools.data ?? []).filter((t) => !granted.has(t.name));
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await updateAgent(agent.id, { charter, instructions });
      toast.success('Saved');
      refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const putGrants = async (next: { tool_name: string; auto_approve: boolean }[]) => {
    setError(null);
    try {
      await setGrants(agent.id, next);
      refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const current = grants.map((g) => ({ tool_name: g.tool_name, auto_approve: g.auto_approve }));
  return (
    <div className="flex flex-col gap-4" data-testid="sheet-what">
      <Field>
        <FieldLabel>Charter</FieldLabel>
        <Textarea value={charter} onChange={(e) => setCharter(e.target.value)} autosize maxLength={2000} disabled={!canEdit} aria-label="Charter" />
      </Field>
      <Field>
        <FieldLabel>Instructions</FieldLabel>
        <Textarea value={instructions} onChange={(e) => setInstructions(e.target.value)} autosize maxLength={20000} disabled={!canEdit} aria-label="Instructions" />
      </Field>
      {canEdit ? (
        <Button size="sm" variant="primary" className="self-start" busy={busy} disabled={!dirty} disabledReason={dirty ? undefined : 'Nothing changed'} onClick={() => void save()}>
          Save
        </Button>
      ) : null}
      <AgentSkills agentId={agent.id} skills={agent.skills} canManage={canEdit} />
      <section className="flex flex-col gap-2">
        <Small>Tools</Small>
        <ItemGroup divided data-testid="sheet-tools">
          {grants.map((g) => {
            const shown = autoApproveShown(g.class ?? "");
            const needsAdmin = (g.class === 'write' || g.class === 'spend') && !g.auto_approve && !canAutoApprove;
            return (
              <Item key={g.tool_name} size="sm" data-testid="tool-grant" data-tool={g.tool_name} data-class={g.class}>
                <ItemContent>
                  <ItemTitle className="font-mono text-cap">{g.tool_name}</ItemTitle>
                  <ItemDescription className="flex flex-wrap items-center gap-1.5">
                    <Badge size="xs" variant="outline">
                      {g.class || 'unknown'}
                    </Badge>
                    {g.locked ? <Badge size="xs">Fixed by its module</Badge> : null}
                    {!g.known ? <Badge size="xs" tone="warn">Its module no longer has it</Badge> : !g.configured ? <Badge size="xs" variant="outline">Not set up</Badge> : null}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  {shown && g.class !== 'read' ? (
                    <Switch
                      size="sm"
                      aria-label={`Auto-approve ${g.tool_name}`}
                      data-testid="auto-approve"
                      checked={g.auto_approve}
                      disabled={!canEdit || g.locked || needsAdmin}
                      disabledReason={g.locked ? 'Fixed by its module' : needsAdmin ? reasonFor('admin') : !canEdit ? reasonFor('manager') : undefined}
                      onCheckedChange={(on) => void putGrants(current.map((x) => (x.tool_name === g.tool_name ? { ...x, auto_approve: on } : x)))}
                    />
                  ) : null}
                  {canEdit && !g.locked ? (
                    <Button size="icon-sm" variant="ghost" aria-label={`Remove ${g.tool_name}`} onClick={() => void putGrants(current.filter((x) => x.tool_name !== g.tool_name))}>
                      <X />
                    </Button>
                  ) : null}
                </ItemActions>
              </Item>
            );
          })}
        </ItemGroup>
        {canEdit && addable.length ? (
          <Combobox items={addable.map((t) => t.name)} onValueChange={(v) => (v ? void putGrants([...current, { tool_name: String(v), auto_approve: false }]) : undefined)}>
            <ComboboxInput placeholder="Grant a tool" aria-label="Grant a tool" />
            <ComboboxContent>
              {(name: string) => (
                <ComboboxItem key={name} value={name}>
                  {name}
                </ComboboxItem>
              )}
            </ComboboxContent>
          </Combobox>
        ) : null}
      </section>
      {error ? <ErrorLine live>{error}</ErrorLine> : null}
    </div>
  );
}

// ---- Connected to ----

function ConnectedTab({ agentId }: { agentId: string }) {
  const q = useQuery(connectedQuery(agentId));
  if (q.isPending) return <Skeleton lines={3} />;
  if (q.error) return <ErrorLine>{q.error.message}</ErrorLine>;
  const c = q.data;
  return (
    <div className="flex flex-col gap-4" data-testid="sheet-connected">
      <ItemGroup divided>
        <Item size="sm">
          <ItemContent>
            <ItemTitle>Model</ItemTitle>
            <ItemDescription>{c.model.fake ? 'Stub model (Fakes on)' : (c.model.model ?? 'No model provider')}</ItemDescription>
          </ItemContent>
          <ItemActions>
            {c.model.state === 'not_set_up' ? (
              <span className="flex items-center gap-2" data-depends="llm">
                <Badge variant="outline">Not set up</Badge>
                <SetupLink slug="llm" />
              </span>
            ) : (
              <Badge tone={c.model.fake ? 'warn' : connTone(c.model.state as 'live')}>{c.model.fake ? 'Fake' : (CONN_LABEL[c.model.state as 'live'] ?? c.model.state)}</Badge>
            )}
          </ItemActions>
        </Item>
        {c.tools.map((t) => (
          <Item key={t.name} size="sm" data-testid="connected-tool" data-tool={t.name} data-state={t.state}>
            <ItemContent>
              <ItemTitle className="font-mono text-cap">{t.name}</ItemTitle>
              <ItemDescription>{t.slug ? `Through ${t.slug}` : 'Built in'}</ItemDescription>
            </ItemContent>
            <ItemActions>
              {t.state === 'none' ? (
                <Muted>{CONN_LABEL.none}</Muted>
              ) : (
                <Badge tone={t.fake ? 'warn' : connTone(t.state)} variant={t.state === 'not_set_up' ? 'outline' : 'default'}>
                  {t.fake ? 'Fake' : CONN_LABEL[t.state]}
                </Badge>
              )}
              {(t.state === 'not_set_up' || t.state === 'error') && t.slug ? <SetupLink slug={t.slug} /> : null}
            </ItemActions>
          </Item>
        ))}
      </ItemGroup>
      <section className="flex flex-col gap-1">
        <Small>Computer</Small>
        {c.computer ? (
          <Muted>
            {c.computer.name} ({c.computer.status})
          </Muted>
        ) : (
          <Muted>No computer assigned. Assign one from Compute, or edit the agent.</Muted>
        )}
      </section>
    </div>
  );
}

// ---- Works with ----

const RELATION: Record<string, string> = { reports_to: 'Its lead', report: 'Reports to it', department: 'Same department', computer: 'Same computer', skill: 'Shares a skill' };

function WorksWithTab({ agentId, onOpen }: { agentId: string; onOpen: (id: string) => void }) {
  const q = useQuery(worksWithQuery(agentId, 1));
  if (q.isPending) return <Skeleton lines={3} />;
  if (q.error) return <ErrorLine>{q.error.message}</ErrorLine>;
  if (!q.data.length)
    return (
      <Empty inline data-testid="works-with-empty">
        <EmptyHeader>
          <EmptyTitle>Works alone</EmptyTitle>
          <EmptyDescription>No lead, reports, department or computer in common yet.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  return (
    <ItemGroup divided data-testid="sheet-works-with">
      {q.data.map((w) => (
        <Item key={w.agent.id} size="sm" interactive onClick={() => onOpen(w.agent.id)} data-testid="works-with-item" data-agent={w.agent.id} data-agent-id={w.agent.id}>
          <AgentAvatar agent={w.agent} size="sm" derive={{ status: w.agent.status }} decorative />
          <ItemContent>
            <ItemTitle>{w.agent.name}</ItemTitle>
            <ItemDescription>
              {RELATION[w.relation] ?? w.relation} · {STATUS_LABEL[w.agent.status]}
            </ItemDescription>
          </ItemContent>
        </Item>
      ))}
    </ItemGroup>
  );
}

// ---- Run feed ----

const RUN_TONE: Record<string, 'ok' | 'err' | 'accent' | 'neutral' | 'warn'> = {
  done: 'ok',
  failed: 'err',
  running: 'accent',
  queued: 'neutral',
  waiting_approval: 'warn',
  cancelled: 'neutral',
  interrupted: 'warn',
};

function tick(r: Run): TickRun {
  if (r.status === 'running' || r.status === 'queued') return 'running';
  if (r.ok === true) return 'ok';
  if (r.ok === false) return 'failed';
  return 'missing';
}

const RUN_AVATAR: Record<string, AvatarState> = { running: 'working', queued: 'working', waiting_approval: 'waiting', failed: 'error', interrupted: 'error' };

function RunFeed({ agent }: { agent: Agent }) {
  const q = useQuery(runsQuery(agent.id));
  if (q.isPending) return <Skeleton lines={3} />;
  if (q.error) return <ErrorLine>{q.error.message}</ErrorLine>;
  if (!q.data.length) return <Muted data-testid="runs-empty">No runs yet.</Muted>;
  const recent = [...q.data].slice(0, 30).reverse();
  return (
    <div className="flex flex-col gap-3" data-testid="sheet-runs">
      <TickStrip label="Recent runs, oldest first" runs={recent.map(tick)} titles={recent.map((r) => `${r.trigger} ${r.status}`)} />
      <Accordion>
        {q.data.map((r) => (
          <AccordionItem key={r.id} value={r.id} data-testid="run-row" data-status={r.status}>
            <AccordionTrigger>
              <span className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-start" data-agent-id={agent.id}>
                <AgentAvatar agent={agent} size="xs" state={RUN_AVATAR[r.status] ?? 'idle'} decorative />
                <Badge size="xs" tone={RUN_TONE[r.status] ?? 'neutral'}>
                  {r.status.replace('_', ' ')}
                </Badge>
                <span className="text-cap text-g-muted">{r.trigger}</span>
                <span className="min-w-0 flex-1 truncate">{r.summary || r.error_message || 'No summary'}</span>
                <span className="text-faint text-g-muted">{ago(r.created_at)}</span>
              </span>
            </AccordionTrigger>
            <AccordionContent>
              <RunSteps runId={r.id} run={r} />
            </AccordionContent>
          </AccordionItem>
        ))}
      </Accordion>
    </div>
  );
}

const STEP_STATUS: Record<string, ToolStatus> = { ok: 'done', error: 'error', pending_approval: 'queued', approved: 'running', rejected: 'error', expired: 'queued', cancelled: 'queued' };

function RunSteps({ runId, run }: { runId: string; run: Run }) {
  const q = useQuery(runQuery(runId));
  const c = cost(run.usage?.cost_cents);
  return (
    <div className="flex flex-col gap-2">
      <KeyValue
        items={[
          { label: 'Steps', value: String(run.steps) },
          ...(c !== null ? [{ label: 'Cost', value: c }] : []),
          ...(q.data && duration(q.data.duration_ms) ? [{ label: 'Took', value: duration(q.data.duration_ms)! }] : []),
          ...(run.model ? [{ label: 'Model', value: run.model }] : []),
        ]}
      />
      {q.isPending ? (
        <Skeleton lines={2} />
      ) : q.error ? (
        <ErrorLine>{q.error.message}</ErrorLine>
      ) : (
        q.data.steps
          .filter((s) => s.kind === 'tool')
          .map((s) => <Tool key={s.id} name={s.tool_name ?? 'tool'} status={STEP_STATUS[s.status] ?? 'queued'} summary={s.result_summary} statusLabels={{ queued: s.status.replace('_', ' ') }} />)
      )}
    </div>
  );
}

/** A chip that opens the sheet (roster cards, chat badges, graph cards). */
export function AgentChip({ id, name }: { id: string; name: string }) {
  const open = useOpenAgentSheet();
  return (
    <Chip size="compact" pressed={false} onPressedChange={() => open(id)}>
      {name}
    </Chip>
  );
}
