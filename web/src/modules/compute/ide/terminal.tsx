import * as React from 'react';
import { Plus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ErrorLine } from '@/components/ui/error-line';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { TerminalSession, type TerminalSessionHandle } from '@/components/ui/terminal-session';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { MAX_TABS, SCROLLBACK, type SessionEvents, type TermSession, type TermStatus } from './term';

/** Opens one shell; the view owns the screen and the size. */
export type OpenSession = (ev: SessionEvents, size: { cols: number; rows: number }) => TermSession;

const HEIGHT = 420;

type Pane = { key: number; title: string };

/**
 * The IDE terminal (W13-13, W13-18): up to five shells per person on one
 * target, each kept alive while another is showing. The view is the kit's
 * TerminalSession (L-W13-1, xterm.js): raw keystrokes and paste, copy, resize
 * from the box, 5,000 lines of scrollback and full-screen programs.
 */
export function TerminalTabs({ title, open, testId = 'ide-terminal' }: { title: string; open: OpenSession; testId?: string }) {
  const seq = React.useRef(1);
  const [panes, setPanes] = React.useState<Pane[]>([{ key: 1, title: 'Shell 1' }]);
  const [active, setActive] = React.useState(1);
  const add = () => {
    if (panes.length >= MAX_TABS) return;
    const key = ++seq.current;
    setPanes((p) => [...p, { key, title: `Shell ${key}` }]);
    setActive(key);
  };
  const close = (key: number) => {
    setPanes((p) => {
      const next = p.filter((x) => x.key !== key);
      if (active === key && next.length) setActive(next[next.length - 1]!.key);
      return next;
    });
  };
  const full = panes.length >= MAX_TABS;
  return (
    // contain-inline-size: xterm's screen has a fixed pixel width, which would otherwise hold the page at that width
    // and stop the terminal from ever fitting a narrower box.
    <div className="flex min-w-0 flex-col gap-2 contain-inline-size" data-testid={testId}>
      <div className="flex flex-wrap items-center gap-2">
        {panes.length ? (
          <Tabs value={active} onValueChange={(v) => setActive(Number(v))} variant="line">
            <TabsList aria-label="Terminals">
              {panes.map((p) => (
                <TabsTrigger key={p.key} value={p.key} data-testid="ide-terminal-tab">
                  {p.title}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        ) : null}
        <Tooltip>
          <TooltipTrigger render={<span className="inline-flex" />}>
            <Button size="sm" variant="ghost" disabled={full} onClick={add} data-testid="ide-terminal-new" aria-label="New terminal">
              <Plus /> New terminal
            </Button>
          </TooltipTrigger>
          {full ? <TooltipContent>Five terminals is the most at once. Close one first.</TooltipContent> : null}
        </Tooltip>
        {panes.length ? (
          <Button size="sm" variant="ghost" onClick={() => close(active)} data-testid="ide-terminal-close" aria-label="Close this terminal">
            <X /> Close
          </Button>
        ) : null}
      </div>
      {panes.length === 0 ? (
        <div>
          <Button size="sm" variant="outline" onClick={add}>
            Open a terminal
          </Button>
        </div>
      ) : null}
      {panes.map((p) => (
        <div key={p.key} hidden={p.key !== active} data-testid="ide-terminal-pane" data-active={p.key === active || undefined}>
          <TerminalPane title={`${title}: ${p.title}`} open={open} visible={p.key === active} />
        </div>
      ))}
    </div>
  );
}

/**
 * One shell: the kit's TerminalSession, fed the session's bytes as they
 * arrive. The shell opens once the terminal has loaded and fitted its box, so
 * the first resize frame carries the real grid.
 */
export function TerminalPane({ title, open, visible = true }: { title: string; open: OpenSession; visible?: boolean }) {
  const view = React.useRef<TerminalSessionHandle>(null);
  const session = React.useRef<TermSession | null>(null);
  const size = React.useRef({ cols: 80, rows: 24 });
  const [cells, setCells] = React.useState({ cols: 80, rows: 24 });
  const [ready, setReady] = React.useState(false);
  const [status, setStatus] = React.useState<TermStatus>('connecting');
  const [why, setWhy] = React.useState<string | null>(null);
  const [gen, setGen] = React.useState(0);

  React.useEffect(() => {
    if (!ready) return;
    const s = open(
      {
        output: (data) => view.current?.write(data),
        status: (st, reason) => {
          setStatus(st);
          if (reason) setWhy(reason);
        },
        exit: (code) => view.current?.write(`\r\n\x1b[2mThe shell exited (${code}).\x1b[22m\r\n`),
      },
      size.current,
    );
    session.current = s;
    return () => {
      s.close();
      session.current = null;
    };
  }, [open, gen, ready]);

  React.useEffect(() => {
    if (visible && ready) view.current?.focus();
  }, [visible, ready]);

  const live = status === 'connected' || status === 'connecting';
  return (
    <div className="flex flex-col gap-2">
      <div data-testid="ide-terminal-screen" data-cols={cells.cols} data-rows={cells.rows}>
        <TerminalSession
          key={gen}
          ref={view}
          title={title}
          status={status}
          height={HEIGHT}
          scrollback={SCROLLBACK}
          onData={(data) => {
            if (live) session.current?.send(data);
          }}
          onResize={(next) => {
            if (next.cols === size.current.cols && next.rows === size.current.rows) return;
            size.current = next;
            setCells(next);
            session.current?.resize(next.cols, next.rows);
          }}
          onReady={(xterm) => {
            // xterm's own input: named for this shell, and the hook the e2e specs type into.
            xterm.textarea?.setAttribute('aria-label', `${title} input`);
            xterm.textarea?.setAttribute('data-testid', 'ide-terminal-input');
            setReady(true);
          }}
        />
      </div>
      {status === 'error' && why ? <ErrorLine align="start">{why}</ErrorLine> : null}
      {status === 'closed' || status === 'error' ? (
        <div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setReady(false);
              setStatus('connecting');
              setWhy(null);
              setGen((g) => g + 1);
            }}
            data-testid="ide-terminal-reconnect"
          >
            Reconnect
          </Button>
        </div>
      ) : null}
    </div>
  );
}
