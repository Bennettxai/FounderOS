import * as React from 'react';
import { getCreatureLayer, type CreatureAgent, type MountHandle, type MountOptions } from './layer';

/**
 * A live creature from the page layer inside a React host (B-brain.md
 * §6.9): the Agents hero, the bench, the conductor bar's creature. The host
 * span holds the place and the proxy button; the layer draws the creature
 * over it. Props changes update the mount in place, with no remount.
 */
export function useCreatureMount<T extends HTMLElement = HTMLSpanElement>(agent: CreatureAgent, size: number, opts: MountOptions = {}): React.RefCallback<T> {
  const handle = React.useRef<MountHandle | null>(null);
  const latest = React.useRef({ agent, size, opts });
  React.useLayoutEffect(() => {
    latest.current = { agent, size, opts };
  });
  const ref = React.useCallback((el: T | null) => {
    handle.current?.unmount();
    handle.current = null;
    if (el) {
      const l = latest.current;
      handle.current = getCreatureLayer().mount(el, l.agent, l.size, l.opts);
    }
  }, []);
  const { state, reason, label, decorative, conductor } = opts;
  React.useEffect(() => {
    handle.current?.update({ agent, size, state, reason, label, decorative, conductor });
  }, [agent, size, state, reason, label, decorative, conductor]);
  React.useEffect(() => () => handle.current?.unmount(), []);
  return ref;
}

export type CreatureHostProps = Omit<React.ComponentProps<'span'>, 'children' | 'ref'> &
  MountOptions & {
    agent: CreatureAgent;
    /** Body diameter in CSS px. The host reserves room for the ring below it. */
    size: number;
  };

/** A host element for a layer-drawn creature. */
export function CreatureHost({ agent, size, state, reason, label, decorative, conductor, style, ...rest }: CreatureHostProps) {
  const ref = useCreatureMount<HTMLSpanElement>(agent, size, { state, reason, label, decorative, conductor });
  return (
    <span
      ref={ref}
      data-creature-host=""
      data-agent-id={agent.id}
      style={{ display: 'inline-block', position: 'relative', width: size * 1.6, height: size * 1.6, ...style }}
      {...rest}
    />
  );
}
