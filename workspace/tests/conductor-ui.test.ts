import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { GlassAgent } from '../src/renderer/space/GlassAgent';
import { AgentViews } from '../src/renderer/space/AgentViews';
import { AgentSchema } from '../src/shared/org';

vi.mock('../src/renderer/api', () => ({ founderos: {}, isMac: true }));

test('the dark round Conductor tracks the pointer only on a large, moving map and Sales carries the drop', () => {
  const face = (id: string, size: number, moving: boolean, sales = false) =>
    renderToStaticMarkup(createElement(GlassAgent, { id, size, moving, sales }));
  expect(face('conductor', 62, true)).toContain('data-agent-shape="pebble"');
  expect(face('conductor', 62, true)).toContain('data-conductor-gaze');
  expect(face('conductor', 62, false)).not.toContain('data-conductor-gaze');
  expect(face('conductor', 18, true)).not.toContain('data-conductor-gaze');
  expect(face('rep', 62, true, true)).toContain('data-agent-shape="drop"');
  expect(face('rep', 62, true, true)).not.toContain('data-conductor-gaze');
});

test('the Orbit hub opens the existing chat where available, with Memory still on the toolbar', () => {
  const html = renderToStaticMarkup(createElement(AgentViews, {
    feed: { loading:false, error:null, refresh() {}, data: {
      ok:true, url:'https://example.test', ms:1, departments:[], activity:[], activityError:null,
      fetchedAt:'2026-12-01T04:18:00Z', agents:[AgentSchema.parse({ id:'conductor', name:'Conductor' })],
    } },
    active:true, sessions:[], onReveal() {}, chatPanel:createElement('div', null, 'Conversation'),
  }));
  expect(html).toContain('aria-label="Ask Conductor"');
  expect(html).toContain('data-agent-view="memory"');
  expect(html).not.toContain('role="dialog"');
});

test('the chat tether starts at the hub rim and ends at the glass edge even on a zoomed Build tile', async () => {
  const { connector } = await import('../src/renderer/space/ConductorBubble');
  const frame = { left: 50, top: 25, width: 500, height: 350 };
  const hub = { left: 280, top: 130, width: 40, height: 40 };
  const card = { left: 390, top: 90, width: 145, height: 130 };
  expect(connector(frame, 1000, hub, card)).toMatch(/^M540 250 .*680 250$/);
  expect(connector(frame, 1000, hub, { ...card, left: 245 })).toBeUndefined();
  expect(connector(frame, 0, hub, card)).toBeUndefined();
  expect(connector(frame, 1000, { ...hub, top: -50 }, card)).toBeUndefined();
  expect(connector(frame, 1000, { ...hub, left: 700 }, card)).toBeUndefined();
});

test('a working chat lights the connector only while motion is enabled', async () => {
  const { ConductorBubble } = await import('../src/renderer/space/ConductorBubble');
  const bubble = (busy: boolean, moving: boolean) => renderToStaticMarkup(createElement(ConductorBubble, {
    context: 'Orbit', busy, moving, close() {}, children: 'Build chat',
  }));
  expect(bubble(true, true)).toContain('data-chat-pulse');
  expect(bubble(true, false)).not.toContain('data-chat-pulse');
  expect(bubble(false, true)).not.toContain('data-chat-pulse');
});

test('the chat connector clears the Sales branch through the first open gap', async () => {
  const { connector } = await import('../src/renderer/space/ConductorBubble');
  const frame = { left: 0, top: 0, width: 1200, height: 620 };
  const hub = { left: 352, top: 252, width: 96, height: 96 };
  const card = { left: 860, top: 110, width: 320, height: 420 };
  const line = connector(frame, frame.width, hub, card, 6)!;
  const coords = line.match(/[\d.]+/g)!.map(Number);
  expect(Math.atan2(coords[1]! - 300, coords[0]! - 400)).toBeCloseTo(Math.PI / 6);
  expect(coords.at(-2)).toBe(card.left);
  expect(coords.at(-1)).toBeGreaterThan(400);
});

test('gaze is stationary at the center, points toward the pointer and stays inside the face', async () => {
  const { gaze } = await import('../src/renderer/space/GlassAgent');
  expect(gaze(0, 0, 40)).toEqual([0, 0]);
  expect(gaze(2000, 0, 40)).toEqual([12, 0]);
  expect(gaze(0, -2000, 40)).toEqual([0, -12]);
  expect(gaze(22, -8, 60)).toEqual(gaze(11, -4, 30));
});
