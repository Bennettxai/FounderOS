import * as React from 'react';
import { useWindowEnv } from './environment';

/**
 * Module keyboard shortcuts only while focus is inside their window
 * (P-apps.md §6.4, P-14, CR75). Module screens listen for keys on `window`;
 * with two module windows on the canvas, both would hear every key. Wrap a
 * screen's keydown handler with the function this returns: on a page it
 * always runs, inside a module window it runs only while that window has
 * focus. The wrapper is stable and reads the latest focus, so a listener
 * registered once (an effect with no deps) still follows focus changes.
 */
export function useScopedKeys(): <E extends Event>(handler: (e: E) => void) => (e: E) => void {
  const env = useWindowEnv();
  const ref = React.useRef(env);
  React.useLayoutEffect(() => {
    ref.current = env;
  });
  return React.useCallback(
    <E extends Event>(handler: (e: E) => void) =>
      (e: E) => {
        if (ref.current && !ref.current.focused) return;
        handler(e);
      },
    [],
  );
}
