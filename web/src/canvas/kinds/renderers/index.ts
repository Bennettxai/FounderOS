import './renderers.css';
import { registerRenderer, registerWidget } from '../registry';
import type { KindRenderer } from '../contract';
import { boardRenderer } from './board';
import { browserLocalRenderer, registerClearLocalBrowserData } from './browser-local';
import { browserCloudRenderer, browserEmbedRenderer, computerRenderer } from './browsers';
import { agentChatRenderer, conductorRenderer, videoRenderer } from './interim';
import { notesRenderer } from './notes';
import { tableRenderer } from './table';
import { SpaceActivity, widgetRenderer } from './widget';

/**
 * C's own renderers (C §3.9): notes, table, canvas_board, computer, the
 * browser tiers (browser_local's Electron host is desktop/src/main/
 * browser-view/), the widget frame and Space activity, plus the P1
 * interim chat and video bodies. T, A, B, V and P register theirs.
 */
export const C_RENDERERS: KindRenderer<object>[] = [
  notesRenderer as unknown as KindRenderer<object>,
  tableRenderer as unknown as KindRenderer<object>,
  boardRenderer as unknown as KindRenderer<object>,
  browserEmbedRenderer as unknown as KindRenderer<object>,
  browserLocalRenderer as unknown as KindRenderer<object>,
  browserCloudRenderer as unknown as KindRenderer<object>,
  computerRenderer as unknown as KindRenderer<object>,
  widgetRenderer as unknown as KindRenderer<object>,
  agentChatRenderer as unknown as KindRenderer<object>,
  conductorRenderer as unknown as KindRenderer<object>,
  videoRenderer as unknown as KindRenderer<object>,
];

let done = false;

/** Register C's renderers once (the Work page calls it before mounting a space). */
export function registerCRenderers(): void {
  if (done) return;
  done = true;
  for (const r of C_RENDERERS) registerRenderer(r);
  registerWidget('canvas.activity', SpaceActivity);
  registerClearLocalBrowserData();
}
