import type { ComponentType } from 'react';
import { canvasApi, type LiveBodyProps, type SnapshotBodyProps, type WidgetBody } from './canvas-bridge';
import { UserModuleReserved, WhatsAppReserved } from './reserved';
import { HOME_WIDGETS } from './widgets/map';
import { HomeWidget } from './widgets/home-widgets';
import { ModuleWindowCover } from './window/cover';
import { ModuleWindowLive, type ModuleProps } from './window/module-window';
import { createElement } from 'react';

/**
 * P's plugs into C's canvas (C §3.9, P-apps.md §6.5): the `module` kind's
 * renderer (Live is the page in its own router, Snapshot the cover), the
 * reserved bodies for `whatsapp` and `user_module`, and the 12 Home widget
 * bodies. Idempotent; safe to call before C's API exists (it does nothing,
 * and the next call registers).
 */
let done = false;
const undo: Array<() => void> = [];

function homeWidgetBody(key: string): WidgetBody {
  function Body() {
    return createElement(HomeWidget, { widgetKey: key });
  }
  Body.displayName = `HomeWidget(${key})`;
  return Body;
}

export function registerApps(): boolean {
  if (done) return true;
  const api = canvasApi();
  if (!api.registerRenderer || !api.registerWidget) return false;
  undo.push(
    api.registerRenderer({
      kind: 'module',
      Live: ModuleWindowLive as unknown as ComponentType<LiveBodyProps<never>>,
      Snapshot: ModuleWindowCover as unknown as ComponentType<SnapshotBodyProps<never>>,
    }),
  );
  for (const [kind, Body] of [
    ['whatsapp', WhatsAppReserved],
    ['user_module', UserModuleReserved],
  ] as const) {
    undo.push(api.registerRenderer({ kind, Live: Body as unknown as ComponentType<LiveBodyProps<never>>, Snapshot: Body as unknown as ComponentType<SnapshotBodyProps<never>> }));
  }
  for (const w of HOME_WIDGETS) undo.push(api.registerWidget(w.key, homeWidgetBody(w.key)));
  done = true;
  return true;
}

/** Tests: unregister everything. */
export function unregisterApps(): void {
  while (undo.length) undo.pop()?.();
  done = false;
}

export type { ModuleProps };
