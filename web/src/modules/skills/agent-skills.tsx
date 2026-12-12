import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Chip } from '@/components/ui/chip';
import { Combobox, ComboboxContent, ComboboxInput, ComboboxItem } from '@/components/ui/combobox';
import { ErrorLine } from '@/components/ui/error-line';
import { Muted, Small } from '@/components/ui/typography';
import { linkAgent, skillsKeys, skillsQuery, unlinkAgent } from './api';
import { SkillsActions } from './frame';

/** One linked skill as GET /agents/:id carries it (M08 fills Agent.skills through M05's bridge). */
export type AgentSkillItem = { slug: string; name: string; status: string; version: string; pinned_sha: string | null };

export function agentSkillItems(skills: readonly unknown[] | undefined): AgentSkillItem[] {
  return (skills ?? []).flatMap((x) => {
    if (!x || typeof x !== 'object') return [];
    const o = x as Record<string, unknown>;
    if (typeof o.slug !== 'string') return [];
    return [{ slug: o.slug, name: typeof o.name === 'string' ? o.name : o.slug, status: typeof o.status === 'string' ? o.status : 'live', version: typeof o.version === 'string' ? o.version : '', pinned_sha: typeof o.pinned_sha === 'string' ? o.pinned_sha : null }];
  });
}

/**
 * The agent sheet's skills (§3.6): linked skills as chips with their pinned
 * version, a skill picker to link one, unlink on the chip. Manager only;
 * others see the list.
 */
export function AgentSkills({ agentId, skills, canManage }: { agentId: string; skills: readonly unknown[] | undefined; canManage: boolean }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  // The linked list comes from the registry; the agent's own skills array adds the pins.
  const pins = new Map(agentSkillItems(skills).map((s) => [s.slug, s.pinned_sha]));
  const mine = useQuery(skillsQuery({ agent_id: agentId }));
  const items: AgentSkillItem[] = (mine.data ?? []).map((s) => ({ slug: s.slug, name: s.name, status: s.status, version: s.version, pinned_sha: pins.get(s.slug) ?? null }));
  const all = useQuery(skillsQuery({}));
  const [error, setError] = React.useState<string | null>(null);
  const linked = new Set(items.map((s) => s.slug));
  const free = (all.data ?? []).filter((s) => !linked.has(s.slug)).map((s) => s.slug);
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ['agents'] }), qc.invalidateQueries({ queryKey: skillsKeys.all }), qc.invalidateQueries({ queryKey: skillsKeys.graph })]);
  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const empty = all.data !== undefined && all.data.length === 0;
  return (
    <section className="flex flex-col gap-2" data-testid="sheet-skills">
      <Small>Skills</Small>
      {empty ? (
        <div className="flex flex-col gap-2" data-testid="sheet-skills-empty">
          <Muted>There are no skills in this workspace yet.</Muted>
          <div className="flex flex-wrap gap-2">
            <SkillsActions />
          </div>
        </div>
      ) : (
        <>
          {items.length ? (
            <div className="flex flex-wrap gap-1.5">
              {items.map((s) => (
                <Chip
                  key={s.slug}
                  pressed={false}
                  onPressedChange={() => void navigate({ to: '/skills/$slug', params: { slug: s.slug } })}
                  onRemove={canManage ? () => void run(() => unlinkAgent(s.slug, agentId)) : undefined}
                  removeLabel={`Unlink ${s.slug}`}
                  data-testid="sheet-skill-chip"
                  data-slug={s.slug}
                >
                  {s.slug} · {s.pinned_sha ? s.pinned_sha.slice(0, 12) : 'latest'}
                  {s.status === 'draft' ? ' (draft)' : ''}
                </Chip>
              ))}
            </div>
          ) : (
            <Muted data-testid="sheet-skills-none">No skills linked.</Muted>
          )}
          {canManage ? (
            <Combobox items={free} onValueChange={(v) => (v ? void run(() => linkAgent(String(v), agentId)) : undefined)}>
              <ComboboxInput size="sm" placeholder="Link a skill" aria-label="Link a skill" />
              <ComboboxContent emptyText="Every skill is linked already.">
                {(slug: string) => (
                  <ComboboxItem key={slug} value={slug} data-testid="sheet-skill-option">
                    {slug}
                  </ComboboxItem>
                )}
              </ComboboxContent>
            </Combobox>
          ) : null}
        </>
      )}
      {error ? <ErrorLine live>{error}</ErrorLine> : null}
    </section>
  );
}
