/**
 * One answer from main for a pane: asked for when the pane's subject changes
 * (`identity`), asked for again when `refresh` changes or `retry()` is called.
 * A new subject starts from nothing; a refresh keeps what is shown until the
 * new answer lands. An answer to a question that is no longer the latest is
 * dropped.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

type Loaded<T> = { identity: string; result: T | null; error: string | null };

export function useLoaded<T>(identity: string, refresh: string, load: () => Promise<T>): { result: T | null; error: string | null; retry(): void } {
  const [state, setState] = useState<Loaded<T>>({ identity, result: null, error: null });
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(0);
  const loader = useRef(load);
  loader.current = load;

  // biome-ignore lint: `refresh` and `attempt` are the reasons to ask again
  useEffect(() => {
    const ask = ++latest.current;
    loader
      .current()
      .then((result) => {
        if (latest.current === ask) setState({ identity, result, error: null });
      })
      .catch((err: unknown) => {
        if (latest.current !== ask) return;
        const message = err instanceof Error ? err.message : String(err);
        // Keep what was shown for this subject; say why the new answer did not come.
        setState((before) => ({ identity, result: before.identity === identity ? before.result : null, error: message }));
      });
    return () => {
      latest.current++;
    };
  }, [identity, refresh, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const current = state.identity === identity ? state : { identity, result: null, error: null };
  return { result: current.result, error: current.error, retry };
}
