import * as React from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Drawer, DrawerContent, DrawerDescription, DrawerFooter, DrawerHeader, DrawerTitle } from '@/components/ui/drawer';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { SwatchGroup } from '@/components/ui/swatch';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { AgentAvatar, type AvatarAgent } from './agent-avatar';
import { ACCESSORIES, CHARACTERS, PALETTES, character as findCharacter, fits, type AccessoryKey, type CharacterKey } from './catalog';
import { defaultAvatar, resolveAvatar } from './default';
import type { AvatarState } from './state';
import { instrumentOn } from '@/creatures/flag';
import { SwatchPicker } from '@/creatures/picker';

/**
 * The avatar picker (W05 §3.4): the twelve characters, each previewing live
 * in the chosen palette; the palette swatches; the accessories that fit the
 * chosen character; a preview cycling idle, talking and working; Reset to
 * default and Save. A dialog, or a bottom drawer on a phone. The caller saves
 * (optimistically, with rollback and a toast on failure).
 */
export type AvatarPick = { character: CharacterKey; palette: string; accessory: AccessoryKey | null };

export type AvatarPickerProps = {
  agent: AvatarAgent & { builtin_key?: string | null };
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (pick: AvatarPick) => void;
  onReset: () => void;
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

const CYCLE: AvatarState[] = ['idle', 'talking', 'working'];

/** The preview cycles states on its own clock, so only it re-renders. */
function Preview({ agent, pick }: { agent: AvatarAgent; pick: AvatarPick }) {
  const [i, setI] = React.useState(0);
  React.useEffect(() => {
    const t = window.setInterval(() => setI((n) => (n + 1) % CYCLE.length), 2400);
    return () => window.clearInterval(t);
  }, []);
  return (
    <div className="flex flex-col items-center gap-2" data-testid="avatar-preview" data-preview-state={CYCLE[i]}>
      <AgentAvatar agent={agent} choice={pick} size="preview" state={CYCLE[i]} />
      <span className="text-cap text-g-muted">{findCharacter(pick.character)?.name}</span>
    </div>
  );
}

function Fields({ agent, pick, setPick }: { agent: AvatarAgent; pick: AvatarPick; setPick: (p: AvatarPick) => void }) {
  const c = findCharacter(pick.character);
  return (
    <div className="flex flex-col gap-5">
      <Preview agent={agent} pick={pick} />
      <div className="flex flex-col gap-2">
        <span className="text-cap text-g-muted" id="avatar-character-label">
          Character
        </span>
        <RadioGroup
          variant="cards"
          aria-labelledby="avatar-character-label"
          value={pick.character}
          onValueChange={(v) => {
            const key = v as CharacterKey;
            setPick({ ...pick, character: key, accessory: fits(key, pick.accessory) ? pick.accessory : null });
          }}
          className="grid grid-cols-3 gap-2 sm:grid-cols-4"
          data-testid="avatar-characters"
        >
          {CHARACTERS.map((ch) => (
            <RadioGroupItem key={ch.key} value={ch.key} aria-label={ch.name} className="items-center p-3 pe-8" data-character={ch.key}>
              <AgentAvatar agent={{ id: `${agent.id}:${ch.key}`, name: ch.name }} choice={{ character: ch.key, palette: pick.palette, accessory: null }} size="md" decorative />
              <span className="text-cap">{ch.name}</span>
            </RadioGroupItem>
          ))}
        </RadioGroup>
      </div>
      <div className="flex flex-col gap-2">
        <span className="text-cap text-g-muted" id="avatar-palette-label">
          Colour
        </span>
        <SwatchGroup
          aria-labelledby="avatar-palette-label"
          value={pick.palette}
          onValueChange={(v) => setPick({ ...pick, palette: String(v) })}
          options={PALETTES.map((p) => ({ value: p.key, color: `var(${p.token})`, label: p.name }))}
          data-testid="avatar-palettes"
        />
      </div>
      <div className="flex flex-col gap-2">
        <span className="text-cap text-g-muted" id="avatar-accessory-label">
          Accessory
        </span>
        <ToggleGroup
          variant="chips"
          size="sm"
          aria-labelledby="avatar-accessory-label"
          value={[pick.accessory ?? 'none']}
          onValueChange={(v) => {
            const next = (v as string[])[0];
            if (next) setPick({ ...pick, accessory: next === 'none' ? null : (next as AccessoryKey) });
          }}
          data-testid="avatar-accessories"
        >
          <ToggleGroupItem value="none">None</ToggleGroupItem>
          {ACCESSORIES.filter((a) => c?.accessories.includes(a.key)).map((a) => (
            <ToggleGroupItem key={a.key} value={a.key}>
              {a.name}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
    </div>
  );
}

/**
 * The shim (B-53, CR83): with FOS_INSTRUMENT on, the picker is the creature
 * swatch picker, which saves through the creature route itself (the 2.1
 * avatar routes are A-33's 410); with it off, 2.1's character picker.
 */
export function AvatarPicker(props: AvatarPickerProps) {
  if (instrumentOn()) return <SwatchPicker agent={props.agent} open={props.open} onOpenChange={props.onOpenChange} />;
  return <CharacterPicker {...props} />;
}

function CharacterPicker({ agent, open, onOpenChange, onSave, onReset }: AvatarPickerProps) {
  const phone = usePhone();
  const current = resolveAvatar(agent);
  const [pick, setPick] = React.useState<AvatarPick>({ character: current.character, palette: current.palette, accessory: current.accessory });
  // Each opening starts from what the agent has now.
  const [wasOpen, setWasOpen] = React.useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setPick({ character: current.character, palette: current.palette, accessory: current.accessory });
  }
  const fallback = defaultAvatar(agent.id, agent.builtin_key);
  const isDefault = !current.chosen;
  const title = `${agent.name}'s avatar`;
  const description = 'Pick a character, a colour and an accessory. It shows wherever this agent appears.';
  const actions = (
    <>
      <Button
        variant="ghost"
        data-testid="avatar-reset"
        disabled={isDefault}
        onClick={() => {
          setPick({ character: fallback.character, palette: fallback.palette, accessory: null });
          onReset();
          onOpenChange(false);
        }}
      >
        Reset to default
      </Button>
      <Button
        variant="primary"
        data-testid="avatar-save"
        onClick={() => {
          onSave(pick);
          onOpenChange(false);
        }}
      >
        Save
      </Button>
    </>
  );
  if (phone) {
    return (
      <Drawer open={open} onOpenChange={onOpenChange}>
        <DrawerContent data-testid="avatar-picker" data-variant="drawer">
          <DrawerHeader>
            <DrawerTitle>{title}</DrawerTitle>
            <DrawerDescription>{description}</DrawerDescription>
          </DrawerHeader>
          <div className="max-h-[60vh] overflow-y-auto px-4 pb-2">{open ? <Fields agent={agent} pick={pick} setPick={setPick} /> : null}</div>
          <DrawerFooter className="flex-row justify-end gap-2">{actions}</DrawerFooter>
        </DrawerContent>
      </Drawer>
    );
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg" data-testid="avatar-picker" data-variant="dialog">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogBody>{open ? <Fields agent={agent} pick={pick} setPick={setPick} /> : null}</DialogBody>
        <DialogFooter>{actions}</DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
