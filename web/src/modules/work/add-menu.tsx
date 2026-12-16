import { useState, useSyncExternalStore } from 'react';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { SPACE_FULL_MESSAGE, type CanvasEngine, type KindSpec, type WindowKind } from '@/canvas';
import { rendererFor, renderersStore } from '@/canvas/kinds/registry';
import { EmbedAddressForm } from '@/canvas/kinds/renderers/browsers';
import { uuidv7 } from '@/canvas/util/id';
import { useQuery } from '@tanstack/react-query';
import { useModuleStates } from '@/lib/modules';
import { offeredWidgets } from '@/modules/apps/widgets/map';
import { homeQuery, type HomeSections } from '@/modules/home/api';
import { useTableSources, useWidgets } from './api';

/**
 * The Add window menu (C-40): tabs Chats, Terminals, Browser, Widgets, Apps.
 * It offers only kinds with a registered renderer, and shows the reserved
 * kinds disabled. A full space says so instead of adding.
 */

const TABS: { id: string; label: string; kinds: WindowKind[] }[] = [
  { id: 'chats', label: 'Chats', kinds: ['agent_chat', 'whatsapp'] },
  { id: 'terminals', label: 'Terminals', kinds: ['terminal_local', 'terminal_cloud'] },
  { id: 'browser', label: 'Browser', kinds: ['browser_embed', 'browser_local', 'browser_cloud', 'computer'] },
  { id: 'widgets', label: 'Widgets', kinds: ['widget', 'notes', 'canvas_board', 'table', 'video', 'brain', 'agents'] },
  { id: 'apps', label: 'Apps', kinds: ['module', 'user_module'] },
];

export function AddWindowMenu({ engine, open, onOpenChange }: { engine: CanvasEngine; open: boolean; onOpenChange: (o: boolean) => void }) {
  useSyncExternalStore(renderersStore.subscribe, renderersStore.snapshot);
  const modules = useModuleStates();
  const [error, setError] = useState<string | null>(null);
  const full = engine.isFull();
  const add = async (kind: WindowKind, make?: () => Promise<{ ref: { type: string; id: string } | null; props: object; title: string }>) => {
    setError(null);
    try {
      const r = rendererFor(kind);
      const made = make ? await make() : r?.create ? await r.create(undefined) : null;
      if (!made) return;
      await engine.openWindow({ kind, ref: made.ref, props: made.props as Record<string, unknown>, title: made.title });
      onOpenChange(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The window could not be added.');
    }
  };
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger render={<Button variant="secondary" aria-label="Add window" data-add-window />}>Add window</PopoverTrigger>
      <PopoverContent side="top" align="end" className="w-[380px]" data-add-menu>
        {full ? (
          <p role="status" data-space-full>
            {SPACE_FULL_MESSAGE}
          </p>
        ) : (
          <Tabs defaultValue="chats">
            <TabsList>
              {TABS.map((t) => (
                <TabsTrigger key={t.id} value={t.id}>
                  {t.label}
                </TabsTrigger>
              ))}
            </TabsList>
            {TABS.map((t) => (
              <TabsContent key={t.id} value={t.id} className="flex flex-col gap-2 pt-2">
                {t.kinds.map((k) => k === 'agents' && (modules.isPending || modules.isError || modules.data?.agents === false) ? null : (
                  <KindRow key={k} spec={engine.kind(k)} engine={engine} onAdd={add} />
                ))}
              </TabsContent>
            ))}
          </Tabs>
        )}
        {error ? (
          <p role="alert" className="text-g-danger-ink">
            {error}
          </p>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

function KindRow({ spec, engine, onAdd }: { spec: KindSpec | undefined; engine: CanvasEngine; onAdd: (k: WindowKind, make?: () => Promise<{ ref: { type: string; id: string } | null; props: object; title: string }>) => void }) {
  if (!spec) return null;
  const r = rendererFor(spec.kind);
  if (spec.available === 'reserved')
    return (
      <Button variant="ghost" disabled data-add-kind={spec.kind}>
        {spec.label}, not available yet
      </Button>
    );
  if (!r) return null;
  if (spec.available === 'operator_only' && !engine.operator) return null;
  if (spec.kind === 'browser_embed') return <EmbedAddressForm onOpen={(url) => onAdd('browser_embed', async () => ({ ref: null, props: { url }, title: new URL(url).host }))} />;
  // The local browser (C-52) opens a page by address too; operator only, so offered only on the owner's Mac (above).
  // K2's ref for it is `webcontents`: a handle of its own (main keys the native view by the window id).
  if (spec.kind === 'browser_local') return <EmbedAddressForm label="Local browser address" action="Open locally" onOpen={(url) => onAdd('browser_local', async () => ({ ref: { type: 'webcontents', id: uuidv7() }, props: { url }, title: new URL(url).host }))} />;
  if (spec.kind === 'widget') return <WidgetRows onAdd={onAdd} />;
  if (spec.kind === 'table') return <TableRows onAdd={onAdd} />;
  if (!r.create) return null;
  return (
    <Button variant="ghost" onClick={() => onAdd(spec.kind)} data-add-kind={spec.kind}>
      {spec.label}
    </Button>
  );
}

/**
 * The widget catalog, less the Home widgets this member can't see (P-19):
 * a Home widget is offered only when the member's Home payload carries its
 * section (offeredWidgets), so a role the server leaves revenue out for is
 * never offered home.revenue. Other widgets (Space activity) are always
 * offered; Home widgets wait for the payload.
 */
function WidgetRows({ onAdd }: { onAdd: (k: WindowKind, make: () => Promise<{ ref: { type: string; id: string }; props: object; title: string }>) => void }) {
  const q = useWidgets();
  const home = useQuery(homeQuery(false));
  const sections = home.isError ? null : ((home.data as { sections?: Partial<HomeSections> } | undefined)?.sections ?? undefined);
  const offered = sections === undefined ? new Set<string>() : new Set(offeredWidgets(sections).map((w) => w.key));
  const visible = (q.data?.widgets ?? []).filter((w) => !w.key.startsWith('home.') || offered.has(w.key));
  return (
    <>
      {visible.map((w) => (
        <Button key={w.key} variant="ghost" data-add-widget={w.key} onClick={() => onAdd('widget', async () => ({ ref: { type: 'widget', id: w.key }, props: { widget: w.key }, title: w.label }))}>
          {w.label}
        </Button>
      ))}
    </>
  );
}

function TableRows({ onAdd }: { onAdd: (k: WindowKind, make: () => Promise<{ ref: { type: string; id: string }; props: object; title: string }>) => void }) {
  const q = useTableSources();
  return (
    <>
      {(q.data?.sources ?? []).map((s) => (
        <Button key={s.key} variant="ghost" data-add-table={s.key} onClick={() => onAdd('table', async () => ({ ref: { type: 'table_view', id: s.key }, props: { source: s.key }, title: s.label }))}>
          {s.label}
        </Button>
      ))}
    </>
  );
}
