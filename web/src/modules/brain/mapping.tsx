import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { ErrorLine } from '@/components/ui/error-line';
import { ItemDescription } from '@/components/ui/item';
import { Skeleton } from '@/components/ui/skeleton';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Muted, Small } from '@/components/ui/typography';
import { SetupLink } from '@/modules/connections/public';
import { useViewerRole } from '@/modules/settings/shared';
import { OE_SLUG, clearMapping, mappingQuery, setMapping, stateQuery, type Mapping, type MappingItem } from './api';

/**
 * The department to OptimalEngine node mapping (D17, W06-17): automatic (a
 * name match, then a slug match), a node the owner picks, or never. The
 * owner edits; everyone else reads it. Mounted inline in Coverage (W06-33)
 * and in Settings, Workspace.
 */
const AUTO = '__auto';
const NONE = '__none';

export const MAPPING_SOURCE: Record<MappingItem['source'], string> = { owner: 'Set by the owner', name: 'Matched by name', slug: 'Matched by slug', none: 'Not mapped' };

export function useMappingEdit() {
  const qc = useQueryClient();
  const role = useViewerRole();
  const mapping = useQuery(mappingQuery);
  const save = useMutation({
    mutationFn: async ({ deptId, value }: { deptId: string; value: string }) => {
      if (value === AUTO) return clearMapping(deptId);
      if (value === NONE) return void (await setMapping(deptId, { mode: 'none' }));
      return void (await setMapping(deptId, { mode: 'node', oe_node: value }));
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['brain'] });
      void qc.invalidateQueries({ queryKey: ['graph'] });
    },
  });
  return { canEdit: role.role === 'owner', mapping, save };
}

function valueOf(m: MappingItem | undefined): string {
  if (!m || m.mode === 'auto') return AUTO;
  if (m.mode === 'none') return NONE;
  return m.oe_node ?? AUTO;
}

/** One department's mapping: a select for the owner, the words for everyone else. */
export function MappingCell({ deptId, deptName, mapping, canEdit, onSave, saving }: { deptId: string; deptName: string; mapping: Mapping | undefined; canEdit: boolean; onSave: (value: string) => void; saving: boolean }) {
  const row = mapping?.items.find((m) => m.department_id === deptId);
  const resolved = row?.resolved ?? null;
  if (!canEdit) {
    return (
      <span className="flex flex-col" data-testid="brain-mapping" data-dept={deptId} data-editable="false">
        <span>{resolved ?? 'Not mapped'}</span>
        {row ? <Small>{MAPPING_SOURCE[row.source]}</Small> : null}
      </span>
    );
  }
  const nodes = mapping?.nodes ?? [];
  return (
    <span className="flex min-w-0 flex-col gap-1" data-testid="brain-mapping" data-dept={deptId} data-editable="true">
      <Select value={valueOf(row)} onValueChange={(v) => typeof v === 'string' && v !== valueOf(row) && onSave(v)} disabled={saving || !mapping}>
        <SelectTrigger size="sm" aria-label={`Brain folder for ${deptName}`} className="min-w-0 max-w-56">
          <SelectValue>{(v: string) => (v === AUTO ? `Automatic${resolved ? `: ${resolved}` : ''}` : v === NONE ? 'Never map' : (nodes.find((n) => n.slug === v)?.name ?? v))}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={AUTO}>Automatic (name, then slug)</SelectItem>
          <SelectSeparator />
          <SelectGroup>
            <SelectLabel>Brain folders</SelectLabel>
            {nodes.map((n) => (
              <SelectItem key={n.slug} value={n.slug}>
                {n.name}
              </SelectItem>
            ))}
          </SelectGroup>
          <SelectSeparator />
          <SelectItem value={NONE}>Never map</SelectItem>
        </SelectContent>
      </Select>
      {row ? <Small>{MAPPING_SOURCE[row.source]}</Small> : null}
    </span>
  );
}

/** The editor as a list (Settings, Workspace): every department and its folder. */
export function BrainMappingEditor({ departments }: { departments: { id: string; name: string }[] }) {
  const { canEdit, mapping, save } = useMappingEdit();
  const [error, setError] = React.useState<string | null>(null);
  return (
    <div className="flex flex-col gap-3" data-testid="brain-mapping-editor">
      {departments.map((d) => (
        <div key={d.id} className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-body text-g-ink">{d.name}</span>
          <MappingCell
            deptId={d.id}
            deptName={d.name}
            mapping={mapping.data}
            canEdit={canEdit}
            saving={save.isPending}
            onSave={(value) => {
              setError(null);
              save.mutate({ deptId: d.id, value }, { onError: (e) => setError(e instanceof Error ? e.message : 'The mapping could not be saved.') });
            }}
          />
        </div>
      ))}
      {error ? <ErrorLine live>{error}</ErrorLine> : null}
    </div>
  );
}

/**
 * The editor as Settings, Workspace mounts it (W06-17): the brain's state first (Not set up with its
 * Set up link, never an empty list), then every department and its folder. The owner edits; an
 * admin and everyone else read it.
 */
export function BrainMappingSettings({ departments }: { departments: { id: string; name: string }[] | undefined }) {
  const st = useQuery(stateQuery);
  const { canEdit } = useMappingEdit();
  if (!st.data || !departments) return <Skeleton lines={3} />;
  if (st.data.state === 'none') {
    return (
      <div className="flex flex-wrap items-center gap-2" data-testid="brain-mapping-settings" data-state="none">
        <Badge variant="outline">Not set up</Badge>
        <ItemDescription>Departments map to brain folders once OptimalEngine is set up.</ItemDescription>
        <SetupLink slug={OE_SLUG} hint="The brain is OptimalEngine, read through FounderOS." />
      </div>
    );
  }
  if (!departments.length) return <Muted data-testid="brain-mapping-settings">No departments yet. Add one above to map it to a brain folder.</Muted>;
  return (
    <div className="flex flex-col gap-3" data-testid="brain-mapping-settings" data-editable={canEdit ? 'true' : 'false'}>
      {canEdit ? null : <Muted>Only the owner changes these.</Muted>}
      <BrainMappingEditor departments={departments} />
    </div>
  );
}
