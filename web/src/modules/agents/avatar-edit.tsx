import * as React from 'react';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { AgentAvatar, AvatarPicker, defaultAvatar, type AvatarPick, type AvatarState } from '@/avatars';
import { toast } from '@/components/ui/toast';
import { agentsQuery, keys, openDirect, resetAgentAvatar, setAgentAvatar, type Agent, type AgentAvatarBody, type AgentSummary } from './api';

/**
 * W05 §3.4 and §3.5 in the agents module: the avatar a manager can click to
 * choose a new one (optimistic, rolled back with a toast on failure), and the
 * Message action that opens /chat on the agent's direct thread.
 */
type Snapshot = [readonly unknown[], unknown][];

function patchCaches(qc: QueryClient, agentId: string, avatar: AgentAvatarBody): Snapshot {
  const snap = qc.getQueriesData({ queryKey: ['agents'] }) as Snapshot;
  qc.setQueryData<AgentSummary[]>(keys.agents, (list) => list?.map((a) => (a.id === agentId ? { ...a, avatar } : a)));
  qc.setQueryData<Agent>(keys.agent(agentId), (a) => (a ? { ...a, avatar } : a));
  return snap;
}

export function useAvatarSave(agent: { id: string; name: string; builtin_key?: string | null }) {
  const qc = useQueryClient();
  const run = React.useCallback(
    async (next: AgentAvatarBody, send: () => Promise<AgentAvatarBody>) => {
      await qc.cancelQueries({ queryKey: ['agents'] });
      const snap = patchCaches(qc, agent.id, next);
      try {
        const saved = await send();
        patchCaches(qc, agent.id, saved);
      } catch (e) {
        for (const [key, data] of snap) qc.setQueryData(key, data);
        toast.error(`${agent.name}'s avatar wasn't saved`, { description: e instanceof Error ? e.message : String(e) });
      } finally {
        void qc.invalidateQueries({ queryKey: keys.agents });
        void qc.invalidateQueries({ queryKey: keys.agent(agent.id) });
      }
    },
    [qc, agent.id, agent.name],
  );
  const save = (p: AvatarPick) => run({ ...p, chosen: true, catalog_version: 1 }, () => setAgentAvatar(agent.id, p));
  const reset = () => {
    const d = defaultAvatar(agent.id, agent.builtin_key);
    return run(d, () => resetAgentAvatar(agent.id));
  };
  return { save, reset };
}

/**
 * The agent's avatar, as a button that opens the picker when the viewer can
 * edit agents (manager and up); members see the avatar alone.
 */
export function EditableAvatar({
  agent,
  canEdit,
  size = 'lg',
  state,
  showStatus,
}: {
  agent: { id: string; name: string; avatar?: AgentAvatarBody | null; builtin_key?: string | null };
  canEdit: boolean;
  size?: 'md' | 'lg' | 'xl';
  state: AvatarState;
  showStatus?: boolean;
}) {
  const [open, setOpen] = React.useState(false);
  const { save, reset } = useAvatarSave(agent);
  const face = <AgentAvatar agent={agent} size={size} state={state} showStatus={showStatus} decorative={canEdit} />;
  if (!canEdit) return face;
  return (
    <>
      <button
        type="button"
        className="rounded-full outline-none glass-transition focus-visible:glass-focus"
        aria-label={`Change ${agent.name}'s avatar`}
        title="Change avatar"
        onClick={() => setOpen(true)}
        data-testid="avatar-edit"
      >
        {face}
      </button>
      <AvatarPicker agent={agent} open={open} onOpenChange={setOpen} onSave={(p) => void save(p)} onReset={() => void reset()} />
    </>
  );
}

/** Message (§3.5): open /chat on the agent's direct thread, made if it doesn't exist yet. */
export function useMessageAgent() {
  const qc = useQueryClient();
  const router = useRouter();
  const [busy, setBusy] = React.useState<string | null>(null);
  const message = React.useCallback(
    async (agentId: string) => {
      setBusy(agentId);
      try {
        const t = await openDirect(agentId, null);
        await qc.invalidateQueries({ queryKey: keys.list });
        await router.navigate({ to: '/chat', search: { thread: t.id } });
      } catch (e) {
        toast.error("The chat didn't open", { description: e instanceof Error ? e.message : String(e) });
      } finally {
        setBusy(null);
      }
    },
    [qc, router],
  );
  return { message, busy };
}

/**
 * Join an agent reference (a thread's agent, a deliverable's, an activity
 * row's) to its avatar from the agents query the screen already holds (§6:
 * clients join avatars by agent id). Unknown agents get their default.
 */
export function useAvatarAgents(enabled = true) {
  const agents = useQuery({ ...agentsQuery, enabled });
  const byId = React.useMemo(() => new Map((agents.data ?? []).map((a) => [a.id, a])), [agents.data]);
  return React.useCallback(
    (ref: { id: string; name?: string | null; builtin_key?: string | null }) => {
      const a = byId.get(ref.id);
      return { id: ref.id, name: ref.name ?? a?.name ?? 'Agent', avatar: a?.avatar ?? null, builtin_key: ref.builtin_key ?? null };
    },
    [byId],
  );
}

/**
 * The Avatar field in the Add and Edit agent dialogs (§3.4). Editing saves the
 * choice at once, like the sheet header; adding keeps the pick and the dialog
 * saves it right after the agent is created.
 */
export function AvatarField({
  agent,
  name,
  pick,
  onPick,
}: {
  agent?: { id: string; name: string; avatar?: AgentAvatarBody | null; builtin_key?: string | null } | null;
  name: string;
  pick: AvatarPick | null;
  onPick: (p: AvatarPick | null) => void;
}) {
  const [open, setOpen] = React.useState(false);
  if (agent) {
    return (
      <div className="flex items-center gap-3" data-testid="agent-form-avatar">
        <EditableAvatar agent={agent} canEdit size="md" state="idle" />
        <span className="text-cap text-g-muted">Click the avatar to choose another one.</span>
      </div>
    );
  }
  const draft = { id: 'new-agent', name: name.trim() || 'New agent', avatar: pick ? { ...pick, chosen: true, catalog_version: 1 } : null };
  return (
    <div className="flex items-center gap-3" data-testid="agent-form-avatar">
      {pick ? <AgentAvatar agent={draft} size="md" state="idle" decorative /> : null}
      <span className="flex-1 text-cap text-g-muted">{pick ? 'Saved when the agent is added.' : 'Picked from its id when it is added, or choose one now.'}</span>
      <button type="button" className="text-cap text-g-accent-ink underline-offset-[3px] outline-none hover:underline focus-visible:glass-focus" onClick={() => setOpen(true)} data-testid="agent-form-avatar-choose">
        {pick ? 'Change' : 'Choose avatar'}
      </button>
      <AvatarPicker agent={draft} open={open} onOpenChange={setOpen} onSave={(p) => onPick(p)} onReset={() => onPick(null)} />
    </div>
  );
}
