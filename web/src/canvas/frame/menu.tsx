import { useState, useSyncExternalStore, type ReactNode } from 'react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { CanvasEngine } from '../engine';
import { menuItemsStore, windowMenuItems } from '../kinds/registry';
import type { CanvasWindow } from '../types';

/**
 * The frame's `···` menu (C §3.2): Rename, Lock, Group, Content zoom,
 * Delete window (with a confirm), then the items other workstreams add
 * through `registerWindowMenuItem` (M's "Share this window", A's Acts on).
 */
export const CONTENT_ZOOMS = [0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 2] as const;

export function FrameMenu({ engine, win, trigger, onRename }: { engine: CanvasEngine; win: CanvasWindow; trigger: ReactNode; onRename: () => void }) {
  useSyncExternalStore(menuItemsStore.subscribe, menuItemsStore.snapshot);
  const [confirm, setConfirm] = useState(false);
  const extra = windowMenuItems(win);
  const cz = typeof win.props.content_zoom === 'number' ? win.props.content_zoom : 1;
  const sel = engine.getUi().selection;
  const groupIds = sel.has(win.id) && sel.size > 1 ? [...sel] : null;
  const title = win.title || engine.kind(win.kind)?.label || 'Window';

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger className="cv-btn" aria-label={`More for ${title}`} title="More" data-window-action="menu">
          {trigger}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" data-window-menu={win.id}>
          <DropdownMenuItem onClick={onRename} disabled={win.locked} disabledReason="Unlock the window to rename it">
            Rename
          </DropdownMenuItem>
          <DropdownMenuItem data-menu="lock" onClick={() => void engine.setLocked([win.id], !win.locked)}>
            {win.locked ? 'Unlock' : 'Lock'}
            <DropdownMenuShortcut>⌘⇧L</DropdownMenuShortcut>
          </DropdownMenuItem>
          {win.group_id ? (
            <DropdownMenuItem data-menu="ungroup" onClick={() => engine.ungroup([win.group_id!])}>
              Ungroup
              <DropdownMenuShortcut>⌘⇧G</DropdownMenuShortcut>
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem data-menu="group" disabled={!groupIds} disabledReason="Select two or more windows to group them" onClick={() => groupIds && engine.groupWindows(groupIds)}>
              Group selected
              <DropdownMenuShortcut>⌘G</DropdownMenuShortcut>
            </DropdownMenuItem>
          )}
          <DropdownMenuSub>
            <DropdownMenuSubTrigger data-menu="content-zoom">Content zoom</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuRadioGroup value={String(cz)} onValueChange={(v: unknown) => void engine.setProps(win.id, { content_zoom: Number(v) }, 'Content zoom')}>
                {CONTENT_ZOOMS.map((z) => (
                  <DropdownMenuRadioItem key={z} value={String(z)} data-content-zoom={z}>
                    {Math.round(z * 100)}%
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          {extra.length ? <DropdownMenuSeparator /> : null}
          {extra.map((item) => {
            const reason = item.disabledReason?.(win) ?? null;
            return (
              <DropdownMenuItem key={item.id} data-menu={item.id} variant={item.variant} disabled={!!reason} disabledReason={reason ?? undefined} onClick={() => item.onSelect(win)}>
                {item.label}
              </DropdownMenuItem>
            );
          })}
          <DropdownMenuSeparator />
          <DropdownMenuItem data-menu="delete" variant="danger" disabled={win.locked} disabledReason="Unlock the window to delete it" onClick={() => setConfirm(true)}>
            Delete window
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog open={confirm} onOpenChange={(o) => !o && setConfirm(false)} tone="danger">
        <AlertDialogContent data-window-delete-confirm={win.id}>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {title}?</AlertDialogTitle>
            <AlertDialogDescription>The window goes to the space&apos;s Trash, where you can restore it for 30 days. What it shows isn&apos;t deleted.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onAction={async () => {
                const r = await engine.deleteWindows([win.id]);
                if (r.t === 'reject') throw new Error(r.message);
              }}
            >
              Delete window
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
