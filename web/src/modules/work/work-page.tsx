import {
  type QueryClient,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { defaultHomeWidgets } from "@/modules/apps/widgets/map";
import { homeQuery, prefsQuery } from "@/modules/home/api";
import type { HomeSections } from "@/modules/home/api";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useEffect, useState, useSyncExternalStore } from "react";
import { PanelLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { CanvasStage, useWindowIds, type CanvasEngine } from "@/canvas";
import { usePhone } from "@/app/frame/phone/use-phone";
import { AgentThread } from "@/modules/agents/public";
import { AddWindowMenu } from "./add-menu";
import { defaultSpaceQuery, spacesQuery, type Space, type View } from "./api";
import { ConductorFrame, focusConductorComposer } from "./conductor-frame";
import { useSpaceSession } from "./session";
import { readLastSpace, writeLastSpace } from "./last-space";
import { useWorkMode, writeMode } from "./mode";
import { SessionPane } from "./session-pane";
import { TopBar } from "./top-bar";
import { useConductorThread } from "@/modules/agents/conductor/thread";

/**
 * Work (C §3.11, /work): the top bar, the canvas stage, the conductor bar's
 * frame with the Add window button, and the Needs you tray. P owns `/` and
 * the landing redirect (CR42); /work is always Work. Views are personal render
 * modes in the URL (?view=), never ops, and the plane stays mounted across
 * them. Below 600 px Work is the Chat view plus a Windows list (C-69).
 */

export const EMPTY_LINE = "Talk to the conductor, or add a window";

export function WorkPage({ spaceId }: { spaceId?: string }) {
  // /work opens the space last opened on this device while it exists, else the default (made once, C-68, C-70).
  const [last] = useState(() => (spaceId ? null : readLastSpace()));
  const def = useQuery({ ...defaultSpaceQuery, enabled: !spaceId });
  const spaces = useQuery({ ...spacesQuery, enabled: !!spaceId || !!last });
  const remembered = last
    ? spaces.data?.spaces.find((s) => s.id === last)
    : undefined;
  const space: Space | undefined = spaceId
    ? spaces.data?.spaces.find((s) => s.id === spaceId)
    : last && !spaces.data && !spaces.isError
      ? undefined
      : (remembered ?? def.data);
  const notFound = !!spaceId && !!spaces.data && !space;
  useEffect(() => {
    if (space) writeLastSpace(space.id);
  }, [space]);
  if (def.isError || spaces.isError || notFound)
    return (
      <Empty data-work-error>
        <EmptyHeader>
          <EmptyTitle>
            {notFound ? "This space is not here" : "Work could not load"}
          </EmptyTitle>
          <EmptyDescription>
            {notFound
              ? "It may have been deleted, or it is in another workspace."
              : "Reload the page to try again."}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  if (!space)
    return <div className="h-full" data-work-loading aria-busy="true" />;
  return <WorkSpace key={space.id} space={space} />;
}

function WorkSpace({ space }: { space: Space }) {
  const session = useSpaceSession(space.id, space.settings);
  const search = useSearch({ strict: false }) as { view?: View };
  const nav = useNavigate();
  const phone = usePhone();
  // Per device; the app frame reads the same store to drop the rail in Simple (C-61, CR80).
  const mode = useWorkMode();
  const [sessionsOpen, setSessionsOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const view: View =
    phone || mode === "simple" ? "chat" : (search.view ?? "space");
  const setView = (v: View) =>
    void nav({
      to: ".",
      search: ((s: Record<string, unknown>) => ({
        ...s,
        view: v === "space" ? undefined : v,
      })) as never,
      replace: true,
    });
  const engine = session && "engine" in session ? session.engine : null;

  // `/` focuses the conductor composer from anywhere on Work that isn't typing (C-66).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        e.key !== "/" ||
        e.defaultPrevented ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey
      )
        return;
      const t = e.target as HTMLElement | null;
      if (
        t &&
        (t.isContentEditable ||
          /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) ||
          t.closest("[data-window-content]"))
      )
        return;
      if (focusConductorComposer()) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (session && "error" in session)
    return (
      <Empty data-work-error>
        <EmptyHeader>
          <EmptyTitle>Work could not load</EmptyTitle>
          <EmptyDescription>{session.error.message}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );

  const addMenu = engine ? (
    <AddWindowMenu engine={engine} open={addOpen} onOpenChange={setAddOpen} />
  ) : null;
  return (
    <div className="flex h-[calc(100dvh-4rem)] min-h-[520px]">
      <div
        className="relative flex min-w-0 flex-1 flex-col"
        data-region={engine ? "work" : undefined}
        data-work
        data-view={view}
        data-mode={mode}
      >
        <TopBar
          engine={engine}
          space={space}
          view={view}
          onView={setView}
          mode={mode}
          onMode={writeMode}
          phone={phone}
          right={
            engine && view !== "chat" ? (
              <Button
                size="sm"
                variant={sessionsOpen ? "secondary" : "ghost"}
                aria-label="Sessions and computers"
                aria-expanded={sessionsOpen}
                aria-controls={sessionsOpen ? "work-sessions" : undefined}
                title="Sessions and computers"
                onClick={() => setSessionsOpen(!sessionsOpen)}
              >
                <PanelLeft aria-hidden />
                <span className="hidden xl:inline">Sessions</span>
              </Button>
            ) : null
          }
        />
        <div className="relative flex min-h-0 flex-1 @container">
          {engine && sessionsOpen && view !== "chat" ? (
            <SessionPane engine={engine} workspaceId={space.workspace_id} />
          ) : null}
          <div className="relative min-w-0 flex-1" data-work-stage>
            {engine && !phone ? (
              <div
                className="absolute inset-0"
                style={view === "chat" ? { visibility: "hidden" } : undefined}
                aria-hidden={view === "chat" || undefined}
              >
                <CanvasStage
                  engine={engine}
                  view={view}
                  label={`${space.name} canvas`}
                  intents={{
                    onComposer: focusConductorComposer,
                    onAddMenu: () => setAddOpen(true),
                    onFocusView: () => setView("focus"),
                  }}
                  onFocusView={() => setView("focus")}
                  onExitFocus={() => setView("space")}
                />
                {/* Outside the stage, so the stage's pointer handling (pan, marquee) never eats its clicks. */}
                <EmptyState engine={engine} onAdd={() => setAddOpen(true)} />
              </div>
            ) : null}
            {view === "chat" ? (
              <div
                className="absolute inset-0 overflow-auto px-4 pb-28"
                data-chat-view
              >
                <ConductorThreadView spaceId={space.id} />
                {phone && engine ? <WindowsList engine={engine} /> : null}
              </div>
            ) : null}
            {!engine ? (
              <div
                className="absolute inset-0"
                aria-busy="true"
                data-work-loading
              />
            ) : null}
            <ConductorFrame
              spaceId={space.id}
              addMenu={phone ? null : addMenu}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

/** First visit and empty spaces (C-68): one line, the Add window menu, and "Add your Home widgets". */
function EmptyState({
  engine,
  onAdd,
}: {
  engine: CanvasEngine;
  onAdd: () => void;
}) {
  const ids = useWindowIds(engine);
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  if (ids.length > 0) return null;
  return (
    <div
      className="pointer-events-none absolute inset-0 z-10 grid place-items-center"
      data-work-empty
    >
      <Empty className="pointer-events-auto">
        <EmptyHeader>
          <EmptyTitle>{EMPTY_LINE}</EmptyTitle>
          <EmptyDescription>
            Windows you open stay where you put them.
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent className="flex gap-2">
          <Button onClick={onAdd}>Add window</Button>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await addHomeWidgets(engine, qc);
              } finally {
                setBusy(false);
              }
            }}
          >
            Add your Home widgets
          </Button>
        </EmptyContent>
      </Empty>
    </div>
  );
}

/**
 * The widgets P's defaultHomeWidgets returns for this member (P-20): the
 * Home sections they saw, minus the cards they hid, in Home's order, at
 * most 12, each in the first free slot from the viewport centre (C-68).
 */
async function addHomeWidgets(
  engine: CanvasEngine,
  qc: QueryClient,
): Promise<void> {
  const [prefs, home] = await Promise.all([
    qc.fetchQuery(prefsQuery).catch(() => null),
    qc.fetchQuery(homeQuery(false)).catch(() => null),
  ]);
  const seed = defaultHomeWidgets(
    prefs,
    (home as { sections?: Partial<HomeSections> } | null)?.sections ?? null,
  ).slice(0, 12);
  // One at a time through the free-slot rule (C §3.4), so none overlaps another or sits under the conductor bar.
  for (const w of seed) {
    await engine.openWindow({
      kind: "widget",
      ref: { type: "widget", id: w.key },
      props: { widget: w.key },
      title: w.title,
    });
  }
}

/** Phones (C-69): the windows by name, kind and state, instead of the canvas. */
function WindowsList({ engine }: { engine: CanvasEngine }) {
  useSyncExternalStore(
    (l) => engine.subscribeList(l),
    () => engine.windowIds(),
  );
  const wins = engine.windows();
  return (
    <section aria-label="Windows" className="mt-4" data-windows-list>
      <h2 className="text-g-ink-2 text-sm">Windows</h2>
      <ul>
        {wins.map((w) => (
          <li key={w.id} data-window-row={w.id}>
            {w.title || engine.kind(w.kind)?.label}{" "}
            <span className="text-g-ink-2">
              {engine.kind(w.kind)?.label},{" "}
              {w.state === "docked" ? "closed" : w.state}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The Chat view (C §3.11): the conductor's thread for this space, full width. */
function ConductorThreadView({ spaceId }: { spaceId: string }) {
  const c = useConductorThread(spaceId);
  if (c.missing)
    return (
      <p className="text-g-ink-2">
        There is no conductor in this workspace yet.
      </p>
    );
  if (!c.thread) return <div aria-busy="true" />;
  return <AgentThread threadId={c.thread.id} />;
}
