import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useState, type ReactNode } from 'react';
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
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { useSession } from '@/lib/session';
import { atLeast, useRole } from '@/modules/agents/role';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useQuery } from '@tanstack/react-query';
import { Sheet, SheetBody, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { uuidv7 } from '@/canvas/util/id';
import { WindowsList, useWindowIds, useUi, type CanvasEngine, type CanvasWindow } from '@/canvas';
import type { Mode } from './mode';
import { applyLayout, canvasKeys, createSpace, deleteLayout, deleteSpace, renameSpace, saveLayout, trashQuery, useLayouts, useSpaces, type Space, type View } from './api';
import { forgetLastSpace } from './last-space';

/**
 * The top bar (C §3.11, C-63), 48 px: the space menu, the view switcher,
 * Simple and Pro, Layouts, the saving state; on the right, search or ask,
 * notifications and the Share slot. The Share slot renders nothing until M
 * fills it (a Share button that doesn't share would be dishonest).
 */

export { MODE_KEY, readMode, writeMode, type Mode } from './mode';

/** M fills this in P4 (share.yaml); until then it is empty. */
let shareSlot: (() => ReactNode) | null = null;
export function registerShareSlot(render: (() => ReactNode) | null): void {
  shareSlot = render;
}

const VIEWS: { id: View; label: string }[] = [
  { id: 'space', label: 'Space' },
  { id: 'grid', label: 'Grid' },
  { id: 'focus', label: 'Focus' },
  { id: 'chat', label: 'Chat' },
];

/** `phone`: below 600 px there is no canvas (C-69), so no views, Simple and Pro, or layouts. */
export function TopBar({ engine, space, view, onView, mode, onMode, right, phone = false }: { engine: CanvasEngine | null; space: Space; view: View; onView: (v: View) => void; mode: Mode; onMode: (m: Mode) => void; right?: ReactNode; phone?: boolean }) {
  return (
    <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-2 px-3 py-1" data-work-topbar>
      <SpaceMenu space={space} engine={engine} />
      {mode === 'pro' && !phone ? (
        <ToggleGroup aria-label="View" value={[view]} onValueChange={(v: string[]) => v[0] && onView(v[0] as View)} data-views>
          {VIEWS.map((v) => (
            // No aria-label: the name is what shows ("Space 3"), so axe's label-content-name-mismatch holds (C-26).
            <ToggleGroupItem key={v.id} value={v.id}>
              {v.label}
              {v.id === 'space' && engine ? <WindowCount engine={engine} /> : null}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      ) : null}
      {phone ? null : (
        <ToggleGroup aria-label="Simple or Pro" value={[mode]} onValueChange={(v: string[]) => v[0] && onMode(v[0] as Mode)} data-mode>
          <ToggleGroupItem value="simple">Simple</ToggleGroupItem>
          <ToggleGroupItem value="pro">Pro</ToggleGroupItem>
        </ToggleGroup>
      )}
      {mode === 'pro' && !phone && engine ? <LayoutsMenu engine={engine} spaceId={space.id} /> : null}
      {engine ? <Saving engine={engine} /> : null}
      <div className="ml-auto flex items-center gap-2">
        {right}
        <div data-share-slot>{shareSlot?.() ?? null}</div>
      </div>
    </header>
  );
}

function WindowCount({ engine }: { engine: CanvasEngine }) {
  useUi(engine, (u) => u.selection);
  return <Badge className="ml-1">{engine.windowCount()}</Badge>;
}

/** "Saving", then "Not saved, retrying" while the transport retries (C §3.12). */
function Saving({ engine }: { engine: CanvasEngine }) {
  const s = useUi(engine, (u) => u.saving);
  if (!s || (s.pending === 0 && !s.retrying)) return null;
  return (
    <span role="status" className="text-g-ink-2 text-sm" data-saving={s.retrying ? 'retrying' : 'saving'}>
      {s.retrying ? 'Not saved, retrying' : 'Saving'}
    </span>
  );
}

/**
 * The space menu (C §3.11, C-70, C-23, C-26): switch, new, rename and delete;
 * Closed windows (each reopens at its last rect); Trash (GET /trash, restore
 * within 30 days); and the Windows list (every window by name, kind, state
 * and level). Delete is offered to the space's owner and to admins, never for
 * a member's default Work space (the server refuses both otherwise).
 */
function SpaceMenu({ space, engine }: { space: Space; engine: CanvasEngine | null }) {
  const spaces = useSpaces();
  const nav = useNavigate();
  const qc = useQueryClient();
  const session = useSession();
  const { role } = useRole();
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [sheet, setSheet] = useState<'trash' | 'windows' | null>(null);
  const mine = session.data?.user.id === space.owner_user_id;
  const canDelete = !space.default && (mine || atLeast(role, 'admin'));
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: canvasKeys.spaces }), qc.invalidateQueries({ queryKey: canvasKeys.defaultSpace })]);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" data-space-menu title={space.name} />}>
          <span className="max-w-44 truncate">{space.name}</span>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuGroup>
            <DropdownMenuLabel>Spaces</DropdownMenuLabel>
            {(spaces.data?.spaces ?? []).map((s) => (
              <DropdownMenuItem key={s.id} data-space-item={s.id} onClick={() => void nav({ to: '/work/$spaceId', params: { spaceId: s.id } })}>
                {s.name}
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onClick={async () => {
              const s = await createSpace('New space');
              await qc.invalidateQueries({ queryKey: canvasKeys.spaces });
              void nav({ to: '/work/$spaceId', params: { spaceId: s.id } });
            }}
          >
            New space
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => setRenaming(true)}>Rename space</DropdownMenuItem>
          {engine ? <ClosedWindows engine={engine} /> : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={!engine} onClick={() => setSheet('windows')}>
            Windows
          </DropdownMenuItem>
          <DropdownMenuItem disabled={!engine} onClick={() => setSheet('trash')}>
            Trash
          </DropdownMenuItem>
          {canDelete ? (
            <DropdownMenuItem variant="danger" onClick={() => setDeleting(true)}>
              Delete space
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {engine ? (
        <Sheet open={sheet !== null} onOpenChange={(o) => !o && setSheet(null)}>
          <SheetContent side="right" data-space-sheet={sheet ?? ''}>
            <SheetHeader>
              <SheetTitle>{sheet === 'trash' ? 'Trash' : 'Windows'}</SheetTitle>
            </SheetHeader>
            <SheetBody>{sheet === 'trash' ? <Trash engine={engine} spaceId={space.id} /> : <WindowsList engine={engine} />}</SheetBody>
          </SheetContent>
        </Sheet>
      ) : null}
      <RenameSpace
        open={renaming}
        onOpenChange={setRenaming}
        name={space.name}
        onSave={async (name) => {
          await renameSpace(space.id, name);
          await refresh();
        }}
      />
      <AlertDialog open={deleting} onOpenChange={setDeleting} tone="danger">
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {space.name}?</AlertDialogTitle>
            <AlertDialogDescription>Its windows go with it. The terminals, chats and pages they showed are kept.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel />
            <AlertDialogAction
              onAction={async () => {
                await deleteSpace(space.id);
                forgetLastSpace(space.id);
                await refresh();
                void nav({ to: '/work' });
              }}
            >
              Delete space
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** Closed windows (state docked, C §3.5): each reopens at its last rect, its session untouched. */
function ClosedWindows({ engine }: { engine: CanvasEngine }) {
  useWindowIds(engine);
  useUi(engine, (u) => u.saving);
  const closed = engine.windows().filter((w) => w.state === 'docked');
  return (
    <DropdownMenuGroup data-closed-windows="">
      <DropdownMenuLabel>Closed windows</DropdownMenuLabel>
      {closed.length === 0 ? (
        <DropdownMenuItem disabled>None closed</DropdownMenuItem>
      ) : (
        closed.map((w) => (
          <DropdownMenuItem key={w.id} data-closed-window={w.id} onClick={() => void engine.focusWindow(w.id)}>
            {w.title || engine.kind(w.kind)?.label || 'Window'}
          </DropdownMenuItem>
        ))
      )}
    </DropdownMenuGroup>
  );
}

/** Trash (C §3.5): deleted windows from GET /trash, each restorable for 30 days (win.restore). */
function Trash({ engine, spaceId }: { engine: CanvasEngine; spaceId: string }) {
  const q = useQuery(trashQuery(spaceId));
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  if (q.isError) return <p role="alert">The trash couldn't be loaded.</p>;
  if (!q.data) return <p aria-busy="true">Loading</p>;
  const wins: CanvasWindow[] = q.data.windows;
  if (wins.length === 0) return <p className="text-g-muted">Nothing in the trash. Deleted windows stay here for 30 days.</p>;
  return (
    <ul className="flex flex-col gap-2" data-trash="">
      {wins.map((w) => (
        <li key={w.id} className="flex items-center justify-between gap-2" data-trash-window={w.id}>
          <span>
            {w.title || engine.kind(w.kind)?.label || 'Window'} <span className="text-g-muted">{engine.kind(w.kind)?.label}</span>
          </span>
          <Button
            size="sm"
            variant="secondary"
            onClick={async () => {
              setError(null);
              // Deleted this visit: the engine holds the row and restores it in place. Deleted before: the
              // engine never had it (state lists live windows only), so the op goes to Go and the space reloads.
              const known = engine.deletedWindows().some((d) => d.id === w.id);
              const r = known ? await engine.restoreWindow(w.id) : await engine.transport.send({ op_id: uuidv7(), base_seq: engine.getSeq(), ops: [{ k: 'win.restore', id: w.id }] });
              if (r.t === 'reject') {
                setError(r.message);
                return;
              }
              await qc.invalidateQueries({ queryKey: canvasKeys.trash(spaceId) });
              if (!known) window.location.reload();
            }}
          >
            Restore
          </Button>
        </li>
      ))}
      {error ? <li role="alert">{error}</li> : null}
    </ul>
  );
}

function RenameSpace({ open, onOpenChange, name, onSave }: { open: boolean; onOpenChange: (o: boolean) => void; name: string; onSave: (name: string) => Promise<void> }) {
  const [value, setValue] = useState(name);
  const [error, setError] = useState<string | null>(null);
  const v = value.trim();
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (o) setValue(name);
        setError(null);
        onOpenChange(o);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Rename space</DialogTitle>
        </DialogHeader>
        <form
          className="flex flex-col gap-3"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!v) return;
            try {
              await onSave(v);
              onOpenChange(false);
            } catch (err) {
              setError(err instanceof Error ? err.message : 'Not saved');
            }
          }}
        >
          <Input aria-label="Space name" value={value} maxLength={120} autoFocus onChange={(e) => setValue(e.target.value)} />
          {error ? (
            <p role="alert" className="text-g-danger-ink">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="submit" disabled={!v || v === name}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function LayoutsMenu({ engine, spaceId }: { engine: CanvasEngine; spaceId: string }) {
  const q = useLayouts(spaceId);
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: canvasKeys.layouts(spaceId) });
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" data-layouts-menu />}>Layouts</DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuItem
          onClick={async () => {
            setError(null);
            try {
              await saveLayout(spaceId, `Layout ${(q.data?.layouts.length ?? 0) + 1}`);
              await refresh();
            } catch (e) {
              setError(e instanceof Error ? e.message : 'Not saved');
            }
          }}
        >
          Save current layout
        </DropdownMenuItem>
        {(q.data?.layouts ?? []).length ? <DropdownMenuSeparator /> : null}
        {(q.data?.layouts ?? []).map((l) => (
          <DropdownMenuItem key={l.id} onClick={() => void applyLayout(spaceId, l.id).then(() => engine.transport.resume(engine.getSeq()))}>
            Apply {l.name}
          </DropdownMenuItem>
        ))}
        {(q.data?.layouts ?? []).map((l) => (
          <DropdownMenuItem key={`d-${l.id}`} variant="danger" onClick={() => void deleteLayout(spaceId, l.id).then(refresh)}>
            Delete {l.name}
          </DropdownMenuItem>
        ))}
        {error ? (
          <DropdownMenuGroup>
            <DropdownMenuLabel role="alert">{error}</DropdownMenuLabel>
          </DropdownMenuGroup>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
