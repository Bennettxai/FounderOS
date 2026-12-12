import * as React from 'react';
import { QueryClientContext } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Drawer, DrawerContent, DrawerDescription, DrawerFooter, DrawerHeader, DrawerTitle } from '@/components/ui/drawer';
import { SwatchGroup } from '@/components/ui/swatch';
import { toast } from '@/components/ui/toast';
import { creatureKey, putCreature, type AgentCreature } from './api';
import { Creature } from './creature';
import { resolveCreature, type CreatureAgentInput } from './defaults';
import { bodyCss, SWATCH_COUNT } from './palette';
import type { AgentState } from './rig';
import { useServerCreature } from './use-creature';

/**
 * The swatch picker (B-53, replacing 2.1's AvatarPicker; SPEC CR44, CR73):
 * the agent's creature previewed live at 128 px cycling idle, talking and
 * working, the six swatches of its department's family, Reset to default
 * and Save. Manager and up write (the server enforces it); members never
 * see this. A dialog, or a bottom drawer on a 390 px phone. The Conductor
 * is always pearl, so it has no swatches.
 */
export type SwatchPickerProps = {
  agent: CreatureAgentInput & { name: string };
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called with the saved creature. */
  onSaved?: (c: AgentCreature) => void;
};

const PHONE = '(max-width: 640px)';
function usePhone(): boolean {
  return React.useSyncExternalStore(
    (cb) => {
      const mq = window.matchMedia?.(PHONE);
      mq?.addEventListener('change', cb);
      return () => mq?.removeEventListener('change', cb);
    },
    () => Boolean(window.matchMedia?.(PHONE).matches),
    () => false,
  );
}

const CYCLE: AgentState[] = ['idle', 'talking', 'working'];

function Preview({ agent, swatch }: { agent: SwatchPickerProps['agent']; swatch: number | null }) {
  const [i, setI] = React.useState(0);
  React.useEffect(() => {
    const t = window.setInterval(() => setI((n) => (n + 1) % CYCLE.length), 2400);
    return () => window.clearInterval(t);
  }, []);
  return (
    <div className="flex flex-col items-center gap-2" data-testid="creature-preview" data-preview-state={CYCLE[i]}>
      <Creature agent={agent} swatch={swatch} size="preview" state={CYCLE[i]} decorative />
    </div>
  );
}

const NONE = 'default';

export function SwatchPicker({ agent, open, onOpenChange, onSaved }: SwatchPickerProps) {
  const phone = usePhone();
  const client = React.useContext(QueryClientContext);
  const server = useServerCreature(agent.id, !!agent.creature);
  const current = resolveCreature({ ...agent, creature: agent.creature ?? server });
  const [swatch, setSwatch] = React.useState<number | null>(current.swatch);
  const [busy, setBusy] = React.useState(false);
  const [wasOpen, setWasOpen] = React.useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setSwatch(current.swatch);
  }
  const pearl = current.hue_family === 'conductor';
  const unsaved = agent.id === 'new-agent';
  const save = async (next: number | null) => {
    setBusy(true);
    try {
      const c = await putCreature(agent.id, next);
      client?.setQueryData(creatureKey(agent.id), c);
      void client?.invalidateQueries({ queryKey: ['agents'] });
      onSaved?.(c);
      onOpenChange(false);
    } catch (e) {
      toast.error(`${agent.name}'s creature wasn't saved`, { description: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };
  const title = `${agent.name}'s creature`;
  const description = pearl
    ? 'The Conductor is always pearl, with a tick for every department around it.'
    : unsaved
      ? 'Its colour comes from its department. You can pick one of six shades once the agent is added.'
      : "Pick one of six shades from its department's colour. It shows wherever this agent appears.";
  const fields = (
    <div className="flex flex-col gap-5">
      <Preview agent={{ ...agent, creature: { ...current } }} swatch={swatch} />
      {pearl || unsaved ? null : (
        <div className="flex flex-col gap-2">
          <span className="text-cap text-g-muted" id="creature-swatch-label">
            Shade
          </span>
          <SwatchGroup
            aria-labelledby="creature-swatch-label"
            value={swatch === null ? NONE : String(swatch)}
            onValueChange={(v) => setSwatch(v === NONE ? null : Number(v))}
            options={[
              { value: NONE, color: bodyCss(current.hue_family, current.seed, null), label: 'Default' },
              ...Array.from({ length: SWATCH_COUNT }, (_, i) => ({ value: String(i), color: bodyCss(current.hue_family, current.seed, i), label: `Shade ${i + 1}` })),
            ]}
            data-testid="creature-swatches"
          />
        </div>
      )}
    </div>
  );
  const actions = (
    <>
      <Button variant="ghost" data-testid="creature-reset" disabled={busy || pearl || unsaved || current.source === 'default'} onClick={() => void save(null)}>
        Reset to default
      </Button>
      <Button variant="primary" data-testid="creature-save" disabled={busy || pearl || unsaved || swatch === current.swatch} onClick={() => void save(swatch)}>
        Save
      </Button>
    </>
  );
  if (phone) {
    return (
      <Drawer open={open} onOpenChange={onOpenChange}>
        <DrawerContent data-testid="creature-picker" data-variant="drawer">
          <DrawerHeader>
            <DrawerTitle>{title}</DrawerTitle>
            <DrawerDescription>{description}</DrawerDescription>
          </DrawerHeader>
          <div className="max-h-[60vh] overflow-y-auto px-4 pb-2">{open ? fields : null}</div>
          <DrawerFooter className="flex-row justify-end gap-2">{actions}</DrawerFooter>
        </DrawerContent>
      </Drawer>
    );
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md" data-testid="creature-picker" data-variant="dialog">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogBody>{open ? fields : null}</DialogBody>
        <DialogFooter>{actions}</DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
