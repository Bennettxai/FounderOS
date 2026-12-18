/**
 * What the "+" at the end of the tab bar offers: a terminal, the agent
 * presets, and the switch for the presets bar. Modelled on Paradev's
 * AddTabMenu (apps/desktop/src/renderer/routes/_authenticated/_dashboard/
 * workspace/$workspaceId/components/AddTabMenu, MIT, see
 * THIRD_PARTY_NOTICES.md), minus the chat, browser and changes tabs this app
 * does not have.
 *
 * A new tab takes the keyboard, so it is opened once the menu has closed
 * (`runAfterClose`): a menu that is still closing would take the focus back.
 */
import { DropdownMenuCheckboxItem, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut } from '@superset/ui/dropdown-menu';
import { useStore } from 'zustand';
import type { PresetId } from '../../shared/presets';
import { KEYS } from './keys';
import { presetName } from './pane-data';
import { PresetIcon } from './PresetIcon';
import { presetPrefs } from './preset-prefs';

type Props = {
  runAfterClose(action: () => void): void;
  onOpen(preset: PresetId): void;
  disabled?: (preset: PresetId) => boolean;
};

export function AddTabMenu({ runAfterClose, onOpen, disabled }: Props) {
  const { shown, order } = useStore(presetPrefs);
  return (
    <>
      {order.map(id => (
        <DropdownMenuItem key={id} className="gap-2" data-add-tab={id}
          disabled={disabled?.(id) ?? false}
          onClick={() => runAfterClose(() => onOpen(id))}>
          <PresetIcon id={id} className="size-4" />
          <span>{id === 'shell' ? 'Terminal' : presetName(id)}</span>
          {id === 'shell' && <DropdownMenuShortcut>{KEYS.newTab}</DropdownMenuShortcut>}
        </DropdownMenuItem>
      ))}
      <DropdownMenuSeparator />
      <DropdownMenuCheckboxItem data-toggle-presets checked={shown}
        onCheckedChange={(checked) => presetPrefs.setState({ shown: checked === true })}
        onSelect={(event) => event.preventDefault()}>
        Show Presets Bar
      </DropdownMenuCheckboxItem>
    </>
  );
}
