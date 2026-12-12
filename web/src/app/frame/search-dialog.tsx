import { GlobalSearch } from '@/modules/brain/public';
import { LaunchCommands } from './launch-commands';

/**
 * Global search (`Cmd K`, SPEC §6.6, R8). The frame owns the open state (Cmd K
 * and the top bar's search field open it); Brain (M07 §3.6) draws the palette
 * on the library's command-palette block, which owns the query and the shortcut.
 */
export function SearchDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <>
      <GlobalSearch open={open} onOpenChange={onOpenChange} />
      {/* W13: Desktop, Canopy, This Mac and per-computer Terminal and Editor entries; the per-computer ones load only while it's open. */}
      <LaunchCommands paletteOpen={open} />
    </>
  );
}
