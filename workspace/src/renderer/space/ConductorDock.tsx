/**
 * The bar at the bottom of the Space: talk to Claude from anywhere on the
 * canvas. It drives the same conversation as the Agent chat card (use-chat.ts);
 * above it sit your newest message and the answer so far, and beside it the
 * + button that adds a card.
 *
 * Selected screens are one-time snapshots. Claude runs its own tools in the chosen folder.
 */
import { ArrowUp, Orbit, Folder, Home, MessageSquare, Plus, ScreenShare, Square, SquareTerminal, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useStore } from 'zustand';
import { buildPrefs } from '../build/build-prefs';
import { Button } from '@/components/ui/button';
import { Dock } from '@/components/ui/dock';
import { Orb } from '@/components/ui/orb';
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { TERMINAL_PRESETS, type PresetId } from '../../shared/presets';
import mark from '../assets/founderos-mark.png';
import { copyText, openLink } from '../build/ChatPanel';
import { Markdown } from '../build/Markdown';
import type { ChatController } from '../build/use-chat';
import { tildify } from '../format';
import { sessionLabel, type BuildSession } from './sessions';
import { lastExchange } from './dock-exchange';
import { MAX_TILES, type TileSpec } from './space-model';

const CHIP =
  'glass-convex glass-transition inline-flex h-7 flex-none items-center gap-1.5 rounded-pill bg-g-card-2 px-3 text-cap text-g-muted outline-none hover:text-g-ink hover:glass-hl focus-visible:glass-focus disabled:opacity-40 [&_svg]:size-3.5';

export function ConductorDock(props: {
  chat: ChatController;
  deviceName?: string;
  home: string;
  cards: number;
  onNewTerminal(preset: PresetId): void;
  sessions: BuildSession[];
  onShare(session: BuildSession): void;
  onJump(id: string): void;
  onAdd(spec: TileSpec): void;
  /** Bring the Agent chat card forward (adding it if it was closed). */
  onOpenChat(): void;
}) {
  const { chat, sessions } = props;
  const orbit = useStore(buildPrefs, p => p.orbit);
  const { screens, setScreens } = chat;
  const [value, setValue] = useState('');
  // The exchange shows after a message is sent from here, until × hides it.
  const [peek, setPeek] = useState(false);
  const [menu, setMenu] = useState(false);
  const add = (spec: TileSpec) => {
    setMenu(false);
    props.onAdd(spec);
  };
  const exchange = lastExchange(chat.state.items);
  const running = chat.state.running;

  const send = (text: string) => {
    if (!text.trim() || running || chat.blocked) return;
    setValue('');
    setPeek(true);
    chat.send(text, screens);
  };

  const full = props.cards >= MAX_TILES;

  useEffect(() => {
    if (screens.length) {
      setPeek(false);
      field.current?.focus();
    }
  }, [screens]);

  // The field grows with what is typed, up to its max height.
  const field = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [value]);

  return (
    <div
      data-space-ui
      data-dock
      data-dock-running={running}
      className="absolute inset-x-0 bottom-4 z-20 flex flex-col items-center gap-2 px-4 pointer-events-none"
    >
      {peek && exchange.user !== null ? (
        <div data-dock-exchange className="pointer-events-auto flex w-[min(720px,100%)] flex-col gap-2">
          <div className="flex justify-end">
            <div
              data-dock-user
              className="glass-float max-w-[80%] truncate rounded-[18px] rounded-ee-[8px] px-3.5 py-2 text-body text-g-ink"
              data-glass="float"
            >
              {exchange.user}
            </div>
          </div>
          <div
            data-dock-answer
            data-glass="float"
            className="glass-float flex max-h-[30vh] flex-col gap-2 overflow-y-auto rounded-[18px] rounded-es-[8px] px-3.5 py-2.5 text-body text-g-ink select-text"
          >
            <div className="flex flex-wrap items-center gap-1.5 text-cap text-g-muted">
              <span className="dot" data-tone={running ? 'ok' : undefined} />
              FounderOS · Claude
              {exchange.screens?.map(screen => (
                <button key={screen.paneId} type="button" className={cn(CHIP, 'max-w-full')} data-shared-screen
                  title={`Go to ${screen.label}`} onClick={() => { props.onJump(screen.paneId); setPeek(false); }}>
                  <SquareTerminal /><span className="max-w-48 truncate">{screen.label}</span>
                </button>
              ))}
            </div>
            {exchange.commands && (
              <details className="text-cap text-g-muted">
                <summary className="cursor-pointer">Claude shell · {exchange.commands.length} {exchange.commands.length === 1 ? 'command' : 'commands'}</summary>
                {exchange.commands.map((command, i) => <pre key={i} className="mt-1 whitespace-pre-wrap break-all">{command}</pre>)}
              </details>
            )}
            {exchange.answer ? <Markdown text={exchange.answer} streaming={running} onOpenLink={openLink} onCopy={copyText} /> : null}
            {running && exchange.working ? (
              <div className="truncate font-mono text-cap text-g-dim">{exchange.working}</div>
            ) : null}
            {running && !exchange.answer && !exchange.working ? <div className="text-g-muted">Working…</div> : null}
            {exchange.failed ? <div className="text-g-err">{exchange.failed}</div> : null}
            {!running && !exchange.answer && !exchange.failed ? (
              <div className="text-g-muted">Finished without a written answer.</div>
            ) : null}
          </div>
          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              className={CHIP}
              disabled={running}
              onClick={() => {
                chat.reset();
                setPeek(false);
              }}
              data-dock-new
            >
              New chat
            </button>
            <button type="button" className={CHIP} onClick={props.onOpenChat} data-dock-open>
              Open chat
            </button>
            <button
              type="button"
              className={cn(CHIP, 'w-7 justify-center px-0')}
              aria-label="Hide"
              onClick={() => setPeek(false)}
              data-dock-hide
            >
              <X />
            </button>
          </div>
        </div>
      ) : null}

      {!!screens.length && (
        <div className="glass-float pointer-events-auto flex w-fit max-w-full items-center gap-1.5 rounded-nested p-1.5 text-cap">
          <span className="shrink-0 ps-2 text-g-muted">Next prompt</span>
          {screens.map(screen => (
            <div key={screen.paneId} data-dock-screen className="flex min-w-0 items-center rounded-pill bg-g-card-2">
              <Popover>
                <PopoverTrigger render={<button type="button" className="flex min-w-0 items-center gap-1 py-1 ps-2 text-g-ink" title="Preview what Claude will receive" />}>
                  <ScreenShare className="size-3.5 shrink-0" /><span className="max-w-36 truncate">{screen.label}</span>
                </PopoverTrigger>
                <PopoverContent side="top" className="w-[min(480px,85vw)] p-3">
                  <div className="mb-1 break-words text-body text-g-ink">{screen.label}</div>
                  <div className="text-cap text-g-muted">This snapshot will be sent with your next prompt. Check for sensitive information.</div>
                  <pre className="mt-2 max-h-[36vh] overflow-auto whitespace-pre-wrap break-all text-cap text-g-ink select-text">{screen.text}</pre>
                </PopoverContent>
              </Popover>
              <button type="button" className="p-1.5 text-g-muted hover:text-g-ink" aria-label={`Remove ${screen.label} from prompt`} data-remove-screen
                onClick={() => setScreens(screens.filter(s => s !== screen))}><X className="size-3.5" /></button>
            </div>
          ))}
        </div>
      )}
      <div className="pointer-events-auto flex w-full items-end justify-center gap-2.5">
        <Dock position="static" label="Talk to Claude" className={cn('chat-prompt min-w-0 items-center bg-g-layer-2/95', orbit && 'chat-orbit')} data-running={running}>
          <div className="flex items-end gap-2">
            <button type="button" aria-label="FounderOS agent" title={exchange.user ? 'Toggle latest Claude activity' : 'Open FounderOS agent chat'}
              onClick={() => exchange.user ? setPeek(!peek) : props.onOpenChat()} className="mb-0.5 ms-0.5 flex-none rounded-full focus-visible:glass-focus">
              <Orb size={38} breathe={running ? 'loop' : false} aria-hidden>
                <img src={mark} alt="" className="founderos-mark size-[18px] opacity-90" draggable={false} />
              </Orb>
            </button>
            <textarea
              ref={field}
              data-dock-input
              aria-label="Message for Claude"
              rows={1}
              value={value}
              disabled={!!chat.blocked}
              title={chat.blocked ?? undefined}
              placeholder={chat.blocked ?? (props.deviceName ? 'Talk to Claude on this Mac' : 'Talk to Claude')}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => {
                // Enter that confirms an IME candidate is not a send; Shift+Enter is a new line.
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  send(value);
                }
              }}
              className="max-h-40 min-h-9 min-w-0 flex-1 resize-none border-0 bg-transparent py-2 ps-1 text-[14px] leading-5 text-g-ink outline-none disabled:cursor-not-allowed select-text"
            />
            <div className="flex flex-none items-center gap-1.5 pb-1 pe-0.5">
              <Popover>
                <PopoverTrigger render={<button type="button" data-dock-terminals aria-label="Choose terminal screens"
                  title="Jump to a terminal or attach a snapshot" className={cn(CHIP, 'gap-1 px-2')} />}>
                  <SquareTerminal /> {sessions.length}
                </PopoverTrigger>
                <PopoverContent side="top" align="end" className="flex max-h-[55vh] w-80 flex-col gap-1 overflow-auto p-3">
                  <div className="text-body font-medium text-g-ink">FounderOS · Talk to Claude</div>
                  <p className="mb-1 text-cap text-g-muted">Jump to a terminal or attach a snapshot for one prompt. Claude runs commands on this Mac in {chat.cwd === 'repo' ? 'the repo' : 'Home'}.</p>
                  {!sessions.length && <div className="text-cap text-g-muted">Open a session from the sidebar to share its screen.</div>}
                  {sessions.map(session => {
                    const attached = screens.some(s => s.paneId === session.paneId);
                    return (
                      <div key={session.paneId} className="flex items-center gap-1 text-cap">
                        <PopoverClose className="flex min-w-0 flex-1 items-center gap-1.5 rounded-input p-1.5 text-start hover:bg-g-card-2"
                          title={sessionLabel(session)} onClick={() => props.onJump(session.paneId)}>
                          <SquareTerminal className="size-3.5 shrink-0" /><span className="truncate">{sessionLabel(session)}</span>
                        </PopoverClose>
                        <button type="button" className={CHIP} aria-pressed={attached} onClick={() => props.onShare(session)}>{attached ? 'Remove' : 'Attach'}</button>
                      </div>
                    );
                  })}
                </PopoverContent>
              </Popover>
              <button
                type="button"
                className={CHIP}
                disabled={running}
                title={`Claude works on this Mac in ${tildify(chat.cwdPath, props.home)}. Click to switch; a conversation stays in the folder it started in.`}
                onClick={() => chat.choose(chat.cwd === 'repo' ? 'home' : 'repo')}
                data-dock-cwd={chat.cwd}
              >
                {chat.cwd === 'repo' ? <Folder /> : <Home />}
                {chat.cwd === 'repo' ? 'Repo' : 'Home'}
              </button>
              {running ? (
                <Button variant="secondary" size="icon" aria-label="Stop" onClick={chat.cancel} data-dock-stop>
                  <Square />
                </Button>
              ) : (
                <Button
                  variant="primary"
                  size="icon"
                  aria-label="Send"
                  disabled={!value.trim() || !!chat.blocked}
                  disabledReason={chat.blocked ?? (!value.trim() ? 'Type a message first' : undefined)}
                  onClick={() => send(value)}
                  data-dock-send
                >
                  <ArrowUp />
                </Button>
              )}
            </div>
          </div>
        </Dock>

        <Popover open={menu} onOpenChange={setMenu}>
          <PopoverTrigger
            render={
              <button
                type="button"
                aria-label="Add a card"
                data-dock-add
                data-glass="float"
                className="glass-float glass-transition mb-1 inline-flex size-12 flex-none items-center justify-center rounded-full text-g-ink outline-none hover:glass-hl focus-visible:glass-focus [&_svg]:size-5"
              />
            }
          >
            <Plus />
          </PopoverTrigger>
          <PopoverContent
            side="top"
            align="end"
            className="flex max-h-[min(560px,70vh)] w-64 flex-col gap-0.5 overflow-y-auto p-2"
            data-dock-menu
          >
            {full ? (
              <div className="px-2.5 py-1.5 text-cap text-g-warn">
                The Space holds {MAX_TILES} cards. Close one to add another.
              </div>
            ) : null}
            <MenuLabel>Agents</MenuLabel>
            <MenuRow icon={<MessageSquare />} onClick={() => add({ kind: 'chat' })} disabled={full}>
              Agent chat
            </MenuRow>
            <MenuRow icon={<Orbit />} onClick={() => add({ kind: 'agents' })} disabled={full}>
              Agent map
            </MenuRow>
            <MenuLabel>{props.deviceName ? 'Terminal on ' + props.deviceName : 'Terminal in the repo'}</MenuLabel>
            {TERMINAL_PRESETS.map((p) => (
              <MenuRow
                key={p.id}
                icon={<SquareTerminal />}
                onClick={() => { setMenu(false); props.onNewTerminal(p.id); }}
                disabled={full}
                data-add-terminal={p.id}
              >
                {p.label}
              </MenuRow>
            ))}
          </PopoverContent>
        </Popover>
      </div>
    </div>
  );
}

function MenuLabel({ children }: { children: ReactNode }) {
  return <div className="eyebrow px-2.5 pb-1 pt-2.5">{children}</div>;
}

function MenuRow({
  icon,
  children,
  ...props
}: { icon: ReactNode; children: ReactNode } & Omit<React.ComponentProps<'button'>, 'children'>) {
  return (
    <button
      type="button"
      className="glass-row glass-transition flex h-8 flex-none items-center gap-2.5 rounded-input px-2.5 text-start text-body text-g-muted outline-none hover:glass-row-hover hover:text-g-ink focus-visible:glass-focus disabled:opacity-40 [&_svg]:size-4"
      {...props}
    >
      {icon}
      <span className="min-w-0 truncate">{children}</span>
    </button>
  );
}
