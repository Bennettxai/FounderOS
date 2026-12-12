import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { BookOpen, FileUp, MessageCircleQuestion, Settings2, TriangleAlert } from 'lucide-react';
import { CommandPalette, type PaletteEntry } from '@/components/command-palette';
import { BRAIN_LINKS } from './links';
import { readRecent, registerCommand, rememberRecent, useCommands, type RecentItem } from '@/lib/commands';
import { useModuleStates, visibleNav } from '@/lib/modules';
import { useSession } from '@/lib/session';
import { setupHrefFor } from '@/modules/connections/public';
import { OE_SLUG, searchBrain, stateQuery } from './api';
import { BrainPreviewSheet } from './preview';

/** Brain hits in the palette (§3.6): 6, after the block's 150 ms debounce, from 2 characters (as Ask). */
export const PALETTE_BRAIN_HITS = 6;
export const PALETTE_MIN_CHARS = 2;

registerCommand({ id: 'brain.upload', label: 'Upload to brain', keywords: ['add file', 'ingest', 'brain files', 'upload'], group: 'Brain', run: (go) => go('/brain/files') });

export type GlobalSearchProps = { open: boolean; onOpenChange: (open: boolean) => void };

/**
 * Global search, Cmd K (M07 §3.6, SPEC R8), on the library's command-palette
 * block: it owns the query, the Cmd K shortcut, the 150 ms debounce with
 * abort, the loading row and Escape giving focus back. The frame owns only
 * the open state (the top bar's search field opens it too).
 *
 * - Navigation: the sidebar (switched-off modules hidden) with digit shortcuts, and Brain's tabs.
 * - Actions: what modules registered with registerCommand.
 * - Brain: from 2 characters, live /brain/search hits (6); Enter opens the
 *   preview sheet; the last row asks the brain. Not set up or down: one row
 *   with the state and the Set up link or the reason, and no search is sent.
 *   A failed search is a row with its real error.
 * - Recent: the last 8 opened items, per user.
 */
export function GlobalSearch({ open, onOpenChange }: GlobalSearchProps) {
  const router = useRouter();
  const qc = useQueryClient();
  const user = useSession().data?.user.id ?? null;
  const modules = useModuleStates();
  const commands = useCommands();
  const [recentVersion, setRecentVersion] = React.useState(0);
  // Read when the palette opens (and after each pick); storage is per user.
  const recent = React.useMemo(() => (open && recentVersion >= 0 ? readRecent(user) : []), [open, user, recentVersion]);
  const [preview, setPreview] = React.useState<{ uri: string; title?: string } | null>(null);

  const go = React.useCallback((href: string) => void router.navigate({ href }), [router]);
  const remember = React.useCallback(
    (item: RecentItem) => {
      rememberRecent(user, item);
      setRecentVersion((v) => v + 1);
    },
    [user],
  );

  const nav = visibleNav(modules.data).flatMap((s) => s.items.map((i) => ({ ...i, group: s.label ?? '' })));
  const brainOn = nav.some((i) => i.id === 'brain');

  const navigation: PaletteEntry[] = [
    ...nav.map((i, n) => {
      const Icon = i.icon;
      return {
        id: `route:${i.href}`,
        label: i.label,
        icon: <Icon />,
        keywords: [i.group, i.id, i.href.slice(1)],
        shortcut: n < 9 ? String(n + 1) : undefined,
        onSelect: () => {
          remember({ id: `route:${i.href}`, label: i.label, kind: 'route', href: i.href });
          go(i.href);
        },
      };
    }),
    ...(brainOn
      ? BRAIN_LINKS.map((t) => ({
          id: `route:${t.href}`,
          label: `Brain: ${t.label}`,
          icon: <BookOpen />,
          keywords: [t.what, 'knowledge'],
          onSelect: () => {
            remember({ id: `route:${t.href}`, label: `Brain: ${t.label}`, kind: 'route', href: t.href });
            go(t.href);
          },
        }))
      : []),
  ];
  const actions: PaletteEntry[] = commands.map((c) => ({
    id: c.id,
    label: c.label,
    icon: c.id === 'brain.upload' ? <FileUp /> : <Settings2 />,
    keywords: [...(c.keywords ?? []), c.group ?? ''],
    onSelect: () => {
      remember({ id: c.id, label: c.label, kind: 'action' });
      c.run(go);
    },
  }));
  const recentEntries: PaletteEntry[] = recent.map((r) => ({
    id: `recent:${r.id}`,
    label: r.label,
    onSelect: () => {
      remember(r);
      if (r.kind === 'brain' && r.uri) setPreview({ uri: r.uri, title: r.label });
      else if (r.kind === 'action') commands.find((c) => c.id === r.id)?.run(go);
      else if (r.href) go(r.href);
    },
  }));

  const search = React.useCallback(
    async (query: string, signal: AbortSignal): Promise<PaletteEntry[]> => {
      const q = query.trim();
      if (q.length < PALETTE_MIN_CHARS) return [];
      const ask: PaletteEntry = { id: 'brain:ask', label: `Ask the brain: ${q}`, icon: <MessageCircleQuestion />, keywords: [q], onSelect: () => void router.navigate({ to: '/brain/ask', search: { q } }) };
      const state = await qc.fetchQuery(stateQuery);
      if (state.state === 'none') return [{ id: 'brain:setup', label: 'The brain is not set up. Set up OptimalEngine in Connections', icon: <TriangleAlert />, keywords: [q], shortcut: 'Set up', onSelect: () => go(setupHrefFor(OE_SLUG)) }];
      if (state.state !== 'live')
        return [{ id: 'brain:down', label: state.state === 'down' ? 'The brain is down' : 'The brain is unreachable; search needs a live brain', icon: <TriangleAlert />, keywords: [q], disabledReason: state.error || 'No reason given' }];
      try {
        const hits = (await searchBrain(q, PALETTE_BRAIN_HITS, signal)).results;
        return [
          ...hits.map((h) => ({
            id: `brain:${h.uri}`,
            label: h.title,
            icon: <BookOpen />,
            keywords: [q],
            onSelect: () => {
              remember({ id: `brain:${h.uri}`, label: h.title, kind: 'brain', uri: h.uri });
              setPreview({ uri: h.uri, title: h.title });
            },
          })),
          ask,
        ];
      } catch (e) {
        if (signal.aborted) throw e;
        return [{ id: 'brain:failed', label: 'Brain search failed', icon: <TriangleAlert />, keywords: [q], disabledReason: e instanceof Error ? e.message : String(e) }, ask];
      }
    },
    [qc, go, remember, router],
  );

  return (
    <>
      <CommandPalette
        open={open}
        onOpenChange={onOpenChange}
        navigation={navigation}
        actions={actions}
        recent={recentEntries}
        search={brainOn ? search : undefined}
        searchLabel="Brain"
        navigate={go}
      />
      <BrainPreviewSheet uri={preview?.uri ?? null} title={preview?.title} onClose={() => setPreview(null)} />
    </>
  );
}
