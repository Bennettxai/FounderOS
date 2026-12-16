import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CanvasEngine } from '../engine';
import { MemoryTransport } from '../sync/memory';
import { KINDS } from '../testing/kinds';
import type { CanvasWindow } from '../types';
import { CanvasStage } from './stage';

function mount(windows: CanvasWindow[] = []) {
  const transport = new MemoryTransport({ kinds: KINDS, windows });
  const engine = new CanvasEngine({ spaceId: 'space', transport, kinds: KINDS, windows });
  const stage = render(<CanvasStage engine={engine} />);
  engine.camera.setViewport(1200, 800);
  return { ...stage, engine, transport };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  delete document.documentElement.dataset.motion;
});

describe('canvas zoom controls', () => {
  it('scrubs about the viewport centre, tracks canvas zoom and resets to 100%', () => {
    document.documentElement.dataset.motion = 'reduced';
    const { engine } = mount();
    const slider = screen.getByRole('slider', { name: 'Canvas zoom' }) as HTMLInputElement;
    fireEvent.change(slider, { target: { value: '80' } });
    expect(engine.camera.get()).toEqual({ zoom: 0.8, x: 120, y: 80 });
    expect(screen.getByText('80%')).toBeTruthy();
    act(() => engine.camera.step(1));
    expect(slider.value).toBe('100');
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(slider.value).toBe('125');
    fireEvent.click(screen.getByRole('button', { name: 'Zoom to 100%' }));
    expect(engine.camera.get()).toEqual({ zoom: 1, x: 0, y: 0 });
    engine.dispose();
  });

  it('repeats zoom while held and stops on pointer cancel or unmount', () => {
    vi.useFakeTimers();
    const { engine, unmount } = mount();
    const out = screen.getByRole('button', { name: 'Zoom out' });
    fireEvent.pointerDown(out, { button: 0, pointerId: 1 });
    act(() => vi.advanceTimersByTime(550));
    const held = engine.camera.get().zoom;
    expect(held).toBeLessThan(0.75);
    fireEvent.pointerCancel(out, { pointerId: 1 });
    act(() => vi.advanceTimersByTime(500));
    expect(engine.camera.get().zoom).toBe(held);
    fireEvent.pointerDown(out, { button: 0, pointerId: 2 });
    unmount();
    const before = engine.camera.get().zoom;
    act(() => vi.advanceTimersByTime(500));
    expect(engine.camera.get().zoom).toBe(before);
    engine.dispose();
  });
});

const win = (id: string, kind: CanvasWindow['kind'], x: number): CanvasWindow => ({
  id, kind, title: id, space_id: 'space', state: 'normal', group_id: null, locked: false, version: 1,
  ref: null, z: id, props: {}, rect: { x, y: 30, w: 720, h: 440 },
});
const local = win('Local', 'terminal_local', 800);
const cloud = win('Cloud', 'terminal_cloud', -900);
const notes = win('Notes', 'notes', 0);
const windows: CanvasWindow[] = [local, cloud, notes, { ...win('Closed', 'terminal_local', 10), state: 'docked' }];

describe('personal terminal stack', () => {
  it('returns with Escape while the keyboard is on the toolbar', () => {
    const { engine } = mount(windows);
    fireEvent.click(screen.getByRole('button', { name: 'Stack terminals' }));
    const back = screen.getByRole('button', { name: 'Back to canvas' });
    back.focus();
    fireEvent.keyDown(back, { key: 'Escape' });
    expect(engine.hasScreenLayout()).toBe(false);
    expect(document.activeElement).toBe(engine.stage);
    engine.dispose();
  });

  it('tiles open terminals, isolates keyboard selection and restores the latest remote layout with no writes', () => {
    const { engine, transport } = mount(windows);
    const frame = engine.element(local.id)!;
    act(() => {
      engine.camera.set({ x: 120, y: 160, zoom: 0.5 });
      engine.setFocus(notes.id);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Stack terminals' }));
    const a = engine.screenRectOf(cloud)!;
    const b = engine.screenRectOf(local)!;
    expect(a.x + a.w).toBeLessThan(b.x);
    expect(a.y).toBe(b.y);
    expect(a.w).toBeGreaterThan(500);
    expect(frame.style.width).toBe(b.w + 'px');
    expect(engine.element(notes.id)!.hidden).toBe(true);
    expect(engine.getWindowScreenRect(notes.id)).toBeNull();
    expect(engine.getUi().focusedId).not.toBe(notes.id);
    fireEvent.keyDown(engine.stage!, { key: 'a', ctrlKey: true });
    expect(engine.selectedIds().sort()).toEqual(['Cloud', 'Local']);
    fireEvent.keyDown(engine.stage!, { key: 'Tab' });
    fireEvent.keyDown(engine.stage!, { key: 'Tab' });
    expect(engine.getUi().focusedId).not.toBe(notes.id);
    const rect = { x: 500, y: 420, w: 900, h: 300 };
    act(() => { transport.remote([{ k: 'win.set', id: local.id, p: { rect } }]); });
    fireEvent.click(screen.getByRole('button', { name: 'Back to canvas' }));
    expect(engine.hasScreenLayout()).toBe(false);
    expect(engine.element(local.id)).toBe(frame);
    expect(frame.style.width).toBe('900px');
    expect(engine.getWindow(local.id)?.rect).toEqual(rect);
    expect(engine.element(notes.id)!.hidden).toBe(false);
    expect(engine.element('Closed')!.hidden).toBe(true);
    expect(engine.camera.get()).toEqual({ x: 120, y: 160, zoom: 0.5 });
    expect(transport.sent).toHaveLength(0);
    engine.dispose();
  });

  it('focuses a terminal from its title bar and returns to the stack, then exits when no terminal is left', async () => {
    const { engine, transport } = mount(windows);
    fireEvent.click(screen.getByRole('button', { name: 'Stack terminals' }));
    fireEvent.doubleClick(engine.element(local.id)!.querySelector('[data-window-titlebar]')!);
    expect(engine.getUi().focusedId).toBe(local.id);
    expect(engine.element(cloud.id)!.hidden).toBe(true);
    expect(engine.screenRectOf(local)!.w).toBeGreaterThan(1100);
    fireEvent.click(screen.getByRole('button', { name: 'Back to stack' }));
    expect(engine.element(cloud.id)!.hidden).toBe(false);
    act(() => { transport.remote([
      { k: 'win.set', id: local.id, p: { state: 'minimized' } },
      { k: 'win.delete', id: cloud.id },
    ]); });
    await waitFor(() => expect(engine.hasScreenLayout()).toBe(false));
    expect(engine.element(notes.id)!.hidden).toBe(false);
    expect(transport.sent).toHaveLength(0);
    engine.dispose();
  });
});

it('focuses the clicked frame and leaves double-click on its title available for rename', () => {
  const { engine, rerender, transport } = mount(windows);
  act(() => engine.setFocus(cloud.id));
  const onFocusView = (id: string) => rerender(<CanvasStage engine={engine} view="focus" label={id} />);
  rerender(<CanvasStage engine={engine} onFocusView={onFocusView} />);
  fireEvent.click(screen.getByRole('button', { name: 'Focus Local' }));
  expect(engine.getUi().focusedId).toBe(local.id);
  expect(engine.element(cloud.id)!.hidden).toBe(true);
  fireEvent.doubleClick(engine.element(local.id)!.querySelector('[data-window-title]')!);
  expect(screen.getByRole('textbox', { name: 'Window title' })).toBeTruthy();
  expect(transport.sent).toHaveLength(0);
  engine.dispose();
});

it('returns from full focus, and switching to Grid clears the local stack', () => {
  const { engine, rerender } = mount(windows);
  const showSpace = () => rerender(<CanvasStage engine={engine} />);
  fireEvent.click(screen.getByRole('button', { name: 'Stack terminals' }));
  rerender(<CanvasStage engine={engine} view="grid" />);
  expect(engine.element(notes.id)!.hidden).toBe(false);
  showSpace();
  expect(engine.hasScreenLayout()).toBe(false);
  rerender(<CanvasStage engine={engine} view="focus" onExitFocus={showSpace} />);
  fireEvent.click(screen.getByRole('button', { name: 'Back to canvas' }));
  expect(engine.hasScreenLayout()).toBe(false);
  engine.dispose();
});

it('keeps destructive shortcuts scoped to the visible pane when Focus starts with several windows selected', () => {
  const { engine, rerender, transport } = mount(windows);
  act(() => {
    engine.setFocus(local.id);
    engine.select([notes.id], 'add');
  });
  rerender(<CanvasStage engine={engine} view="focus" />);
  fireEvent.keyDown(engine.stage!, { key: 'Delete' });
  expect(engine.getWindow(notes.id)?.state).toBe('normal');
  expect(engine.getWindow(local.id)?.state).toBe('docked');
  expect(transport.sent[0]?.ops).toHaveLength(1);
  engine.dispose();
});

it('handles a newly focused nonterminal without restoring stale coordinates or committing z-order', () => {
  const { engine, transport } = mount(windows);
  fireEvent.click(screen.getByRole('button', { name: 'Stack terminals' }));
  act(() => { engine.focusWindow(notes.id); });
  expect(engine.hasScreenLayout()).toBe(false);
  expect(engine.element(notes.id)!.hidden).toBe(false);
  expect(engine.getUi().focusedId).toBe(notes.id);
  expect(transport.sent).toHaveLength(0);
  engine.dispose();
});

it('fits complete terminal frames in narrow stages and keeps the keyboard and pointer zoom controls in sync', () => {
  const { engine } = mount(windows);
  engine.camera.setViewport(600, 520);
  fireEvent.click(screen.getByRole('button', { name: 'Stack terminals' }));
  const rect = engine.screenRectOf(local)!;
  expect(rect.x + rect.w).toBeLessThanOrEqual(600);
  expect(parseFloat(engine.element(local.id)!.style.width)).toBeGreaterThanOrEqual(360);
  fireEvent.keyDown(engine.stage!, { key: 'Escape' });
  const slider = screen.getByRole('slider', { name: 'Canvas zoom' });
  fireEvent.keyDown(slider, { key: 'ArrowRight' });
  expect(engine.camera.get().zoom).toBe(1.01);
  expect(engine.getWindow(local.id)?.rect).toEqual(local.rect);
  const button = screen.getByRole('button', { name: 'Zoom in' });
  fireEvent.pointerDown(button, { button: 0, pointerId: 1 });
  fireEvent.pointerUp(button, { pointerId: 1 });
  fireEvent.click(button, { detail: 1 });
  expect(engine.camera.get().zoom).toBe(1.25);
  engine.dispose();
});

it('keeps keyboard focus on the stage when the toolbar changes and Escape returns', () => {
  const { engine } = mount(windows);
  const stack = screen.getByRole('button', { name: 'Stack terminals' });
  stack.focus();
  fireEvent.click(stack);
  expect(document.activeElement === engine.stage).toBe(true);
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(engine.hasScreenLayout()).toBe(false);
  expect(document.activeElement === engine.stage).toBe(true);
  engine.dispose();
});

it('honours a marquee selection with no active window when entering Focus', () => {
  const { engine, rerender } = mount(windows);
  act(() => engine.select([local.id]));
  rerender(<CanvasStage engine={engine} view="focus" />);
  expect(engine.element(local.id)!.hidden).toBe(false);
  expect(engine.element(cloud.id)!.hidden).toBe(true);
  engine.dispose();
});

it('keeps a focused window on screen when its margin is clicked', () => {
  const { engine, rerender } = mount(windows);
  act(() => engine.setFocus(local.id));
  rerender(<CanvasStage engine={engine} view="focus" />);
  fireEvent.pointerDown(engine.stage!, { button: 0, pointerId: 2 });
  expect(engine.element(local.id)!.hidden).toBe(false);
  engine.dispose();
});
