import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Terminal, type TerminalLine } from '@/components/ui/terminal';
import { scriptedQuery, type Scripted } from './api';

/**
 * The demo workspace's terminal (T-48, T §3.5): Go's scripted terminal
 * (terminal.Scripted, served by GET /terminals/scripted). It answers lines
 * from a fixed transcript and runs nothing: no daemon session, no bridge
 * call, no process anywhere.
 */

/** terminal.Scripted.Run: the transcript's answer, or the shell's "command not found". */
export function scriptedAnswer(s: Scripted, line: string): string {
  const l = line.trim().split(/\s+/).filter(Boolean).join(' ');
  if (!l) return '';
  const hit = s.lines.find((x) => x.line === l);
  if (hit) return hit.output;
  return s.unknown.replace('{command}', l.split(' ')[0]!);
}

export function ScriptedPane() {
  const q = useQuery(scriptedQuery);
  const [lines, setLines] = React.useState<TerminalLine[]>([]);
  const n = React.useRef(0);
  const s = q.data;
  if (!s) {
    return (
      <div data-slot="terminal-scripted" data-state={q.isPending ? 'loading' : 'unavailable'} className="flex size-full items-center justify-center p-6 text-body text-g-muted">
        {q.isPending ? 'Loading the demo terminal.' : "The demo terminal isn't available."}
      </div>
    );
  }
  return (
    <div data-slot="terminal-scripted" data-state="ready" className="flex size-full flex-col gap-2 p-1">
      <p className="px-2 pt-1 text-faint text-g-muted">The demo workspace's terminal is scripted: it answers a few commands and runs nothing.</p>
      <Terminal
        title="Demo terminal"
        status="connected"
        prompt={s.prompt.trimEnd()}
        height="100%"
        className="min-h-0 flex-1"
        lines={lines}
        onSubmit={(cmd) => {
          const out = scriptedAnswer(s, cmd);
          setLines((ls) => [
            ...ls,
            { id: ++n.current, kind: 'input', text: cmd },
            ...(out ? out.split('\n') : []).map((t) => ({
              id: ++n.current,
              kind: 'stdout' as const,
              text: t,
            })),
          ]);
        }}
      />
    </div>
  );
}
