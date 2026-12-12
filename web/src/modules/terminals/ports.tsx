import * as React from 'react';
import { Button } from '@/components/ui/button';
import type { FosTerm, TermPort } from './bridge';

/**
 * Ports and previews (T-29, T §3.8): what a session's process tree listens
 * on, from main's scanner. Each port can be previewed (a browser_embed
 * window on http://127.0.0.1:<port>, opened beside the terminal; a loopback
 * preview is never shown to a guest, P-T-3), or its process stopped, after
 * an inline confirm that names the command. While a strip is on screen the scan runs
 * every 2.5 s, otherwise every 10 s.
 */

export function previewUrl(port: number): string {
  return `http://127.0.0.1:${port}`;
}

/** The ports of one session (or all), kept current from the bridge. */
export function useSessionPorts(term: FosTerm | null, sessionId: string | null): TermPort[] {
  const [ports, setPorts] = React.useState<TermPort[]>([]);
  React.useEffect(() => {
    if (!term) return;
    let live = true;
    void term.ports.visible(true).catch(() => undefined);
    void term.ports.list().then((p) => live && setPorts(p), () => undefined);
    const off = term.onPorts((p) => setPorts(p));
    return () => {
      live = false;
      off();
      void term.ports.visible(false).catch(() => undefined);
    };
  }, [term]);
  return sessionId ? ports.filter((p) => p.sessionId === sessionId) : ports;
}

export function PortsStrip({ ports, term, onPreview }: { ports: TermPort[]; term: FosTerm; onPreview: (p: TermPort) => void }) {
  // The confirm is inline, in the strip: a window's content is its own
  // small world on the canvas, and the question sits beside the port.
  const [killing, setKilling] = React.useState<TermPort | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  if (ports.length === 0) return null;
  return (
    <div data-slot="terminal-ports" className="flex flex-wrap items-center gap-1.5 px-1 py-1 text-faint text-g-muted">
      {killing ? (
        <span role="alertdialog" aria-label={`Stop ${killing.processName}?`} className="inline-flex items-center gap-1.5 rounded-pill glass-track px-2 py-0.5">
          <span className="text-g-ink">
            Stop {killing.processName} (pid {killing.pid}) on port {killing.port}?
          </span>
          <Button
            size="compact"
            variant="danger"
            onClick={async () => {
              try {
                await term.ports.kill(killing.pid);
                setKilling(null);
              } catch (e) {
                setError(e instanceof Error ? e.message : "That didn't stop.");
              }
            }}
          >
            Stop it
          </Button>
          <Button size="compact" variant="ghost" onClick={() => setKilling(null)}>
            Cancel
          </Button>
        </span>
      ) : (
        ports.map((p) => (
          <span key={`${p.sessionId}:${p.port}`} data-port={p.port} className="inline-flex items-center gap-1 rounded-pill glass-track px-2 py-0.5">
            <span className="font-mono text-g-ink">{p.port}</span>
            {p.label ? <span>{p.label}</span> : <span>{p.processName}</span>}
            {p.preview ? (
              <Button size="compact" variant="ghost" onClick={() => onPreview(p)} aria-label={`Preview port ${p.port}`}>
                Preview
              </Button>
            ) : null}
            <Button size="compact" variant="ghost" onClick={() => setKilling(p)} aria-label={`Stop port ${p.port}`}>
              Stop
            </Button>
          </span>
        ))
      )}
      {error ? <span role="status">{error}</span> : null}
    </div>
  );
}
