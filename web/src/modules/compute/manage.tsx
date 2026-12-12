import { useState } from 'react';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/api/client';
import { getWorkspaceId } from '@/api/workspace';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Combobox, ComboboxContent, ComboboxInput, ComboboxItem } from '@/components/ui/combobox';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ErrorLine } from '@/components/ui/error-line';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Muted } from '@/components/ui/typography';
import { membersQuery } from '@/modules/settings/api';
import { assignComputer, computeKeys, type AssignBody, type ComputeSize, type Computer } from './api';
import { useCatalog } from './hooks';

/** The workspace's agents, for the assignment picker (GET /fos/agents). */
const agentsQuery = queryOptions({
  queryKey: ['compute', 'assign-agents'],
  queryFn: async () => {
    const r = await api.GET('/api/v1/fos/agents', { params: { header: { 'X-Workspace-ID': getWorkspaceId() ?? '' } } });
    const items = (r.data as { items?: { id: string; name: string }[] } | undefined)?.items ?? [];
    return items.map((a) => ({ id: a.id, name: a.name }));
  },
});

type Option = { value: string; label: string };

/** Who a machine works for (§4.3): nobody, an agent, Studio or a person. */
export function AssignPicker({ value, onChange, cloud }: { value: AssignBody; onChange: (v: AssignBody) => void; cloud: boolean }) {
  const members = useQuery(membersQuery);
  const agents = useQuery({ ...agentsQuery, enabled: cloud });
  const people: Option[] = (members.data ?? []).map((m) => ({ value: `person:${m.user_id}`, label: m.name || m.email || m.user_id }));
  const bots: Option[] = cloud ? (agents.data ?? []).map((a) => ({ value: `agent:${a.id}`, label: a.name })) : [];
  const options: Option[] = [{ value: 'none:', label: 'No one' }, { value: 'studio:', label: 'Studio' }, ...bots, ...people];
  const current = `${value.kind}:${value.id ?? ''}`;
  return (
    <Combobox
      items={options.map((o) => o.value)}
      value={current}
      itemToStringLabel={(v: string) => options.find((o) => o.value === v)?.label ?? v}
      onValueChange={(v) => {
        if (!v) return;
        const [kind, id] = String(v).split(':');
        onChange({ kind: kind as AssignBody['kind'], id: id || null });
      }}
    >
      <ComboboxInput placeholder="No one" aria-label="Assign to" />
      <ComboboxContent>
        {(v: string) => (
          <ComboboxItem key={v} value={v}>
            {options.find((o) => o.value === v)?.label ?? v}
          </ComboboxItem>
        )}
      </ComboboxContent>
    </Combobox>
  );
}

/** Assign (§3.1 row menu, manager and up). */
export function AssignDialog({ c, onOpenChange }: { c: Computer | null; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const [value, setValue] = useState<AssignBody | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const current: AssignBody = value ?? (c?.assigned ? { kind: c.assigned.kind, id: c.assigned.id } : { kind: 'none' });
  return (
    <Dialog
      open={!!c}
      onOpenChange={(o) => {
        if (!o) {
          setValue(null);
          setErr(null);
        }
        onOpenChange(o);
      }}
    >
      <DialogContent data-testid="assign-dialog">
        <DialogHeader>
          <DialogTitle>Assign {c?.name}</DialogTitle>
          <DialogDescription>An agent acts only on machines assigned to it. Studio's machines take Studio work.</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <AssignPicker value={current} onChange={setValue} cloud={c?.kind !== 'own_machine'} />
          {err ? <ErrorLine live>{err}</ErrorLine> : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={busy || !c}
            data-testid="assign-save"
            onClick={async () => {
              if (!c) return;
              setBusy(true);
              setErr(null);
              try {
                await assignComputer(c.id, current.kind === 'none' || current.kind === 'studio' ? { kind: current.kind } : current);
                await qc.invalidateQueries({ queryKey: computeKeys.all });
                onOpenChange(false);
                setValue(null);
              } catch (e) {
                setErr(e instanceof Error ? e.message : 'Assigning failed.');
              } finally {
                setBusy(false);
              }
            }}
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Resize (§3.1 row menu, admin and up): pick a size; for a machine that
 * can't change size live, allow a new copy (the old one stays, asleep, until
 * deleted). The 412 statement comes next, from the server.
 */
export function ResizeDialog({ c, onOpenChange, onAsk }: { c: Computer | null; onOpenChange: (o: boolean) => void; onAsk: (size: ComputeSize, allowRecreate: boolean) => void }) {
  const cat = useCatalog(!!c);
  const [size, setSize] = useState<ComputeSize | null>(null);
  const [recreate, setRecreate] = useState(false);
  const chosen = size ?? ((c?.size as ComputeSize | null) === 'small' ? 'medium' : 'small');
  const kind = c?.kind === 'miosa_computer' ? 'miosa_computer' : 'miosa_sandbox';
  return (
    <Dialog
      open={!!c}
      onOpenChange={(o) => {
        if (!o) {
          setSize(null);
          setRecreate(false);
        }
        onOpenChange(o);
      }}
    >
      <DialogContent data-testid="resize-dialog">
        <DialogHeader>
          <DialogTitle>Resize {c?.name}</DialogTitle>
          <DialogDescription>It's {c?.size ?? 'an unknown size'} now. The new size's rate shows before anything changes.</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div className="flex flex-col gap-3">
            <Select value={chosen} onValueChange={(v) => setSize(v as ComputeSize)}>
              <SelectTrigger aria-label="New size">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(cat.data?.sizes ?? []).map((s) => (
                  <SelectItem key={s.id} value={s.id} disabled={s.id === c?.size}>
                    {s.id} · {cat.data?.rate_texts[kind][s.id] ?? 'Rate not given'}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Checkbox checked={recreate} onCheckedChange={(v) => setRecreate(!!v)} data-testid="resize-recreate">
              If it can't change size live, make a new copy
            </Checkbox>
            <Muted>A new copy gets a new id. The old copy stays asleep and bills storage until you delete it.</Muted>
          </div>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            data-testid="resize-submit"
            disabled={!c || chosen === c.size}
            onClick={() => {
              onAsk(chosen, recreate);
              onOpenChange(false);
            }}
          >
            Continue
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
