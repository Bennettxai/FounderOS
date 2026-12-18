/**
 * What the centre shows when a workspace has no tab open: one row per preset,
 * each opening it. Modelled on Paradev's WorkspaceEmptyState and its
 * EmptyTabActionButton (apps/desktop/src/renderer/routes/_authenticated/
 * _dashboard/workspace/$workspaceId/components/WorkspaceEmptyState and
 * renderer/screens/main/components/WorkspaceView/ContentView/TabsContent/
 * components/EmptyTabActionButton, MIT, see THIRD_PARTY_NOTICES.md), without
 * its wordmark and with our presets in place of its pane kinds.
 */
import { Button } from '@superset/ui/button';
import { PresetIcon } from './PresetIcon';
import { TERMINAL_PRESETS, type PresetId } from '../../shared/presets';
import { KEYS } from './keys';
import { presetName } from './pane-data';

type Props = { onOpen(preset: PresetId): void; disabled?: (preset: PresetId) => boolean };

export function WorkspaceEmptyState({ onOpen, disabled }: Props) {
  return (
    <div className="flex h-full flex-1 items-center justify-center px-6 py-10" data-workspace-empty="">
      <div className="mx-auto grid w-full max-w-md gap-0.5">
        {TERMINAL_PRESETS.map((preset) => {
          return (
            <Button
              key={preset.id}
              type="button"
              variant="ghost"
              className="group h-9 w-full justify-between rounded-[6px] px-3 text-sm text-muted-foreground/80 transition-colors hover:bg-tertiary/60 hover:text-foreground"
              disabled={disabled?.(preset.id) ?? false}
              onClick={() => onOpen(preset.id)}
            >
              <span className="flex items-center gap-2">
                <span className="rounded p-1 text-muted-foreground/90 transition-colors group-hover:text-foreground">
                  <PresetIcon id={preset.id} className="size-4" />
                </span>
                <span>{preset.command ? `Open ${presetName(preset.id)}` : 'Open Terminal'}</span>
              </span>
              {preset.command === null && (
                <kbd className="ml-2 shrink-0 rounded bg-muted px-1.5 py-0.5 font-sans text-[11px] text-muted-foreground transition-colors group-hover:bg-accent/80 group-hover:text-foreground">
                  {KEYS.newTab}
                </kbd>
              )}
            </Button>
          );
        })}
      </div>
    </div>
  );
}
