import type { ComponentType } from 'react';
import type { CanvasWindow, WindowKind } from '../types';
import type { KindRenderer } from './contract';

/**
 * The client-side registries other workstreams plug into (C §3.9):
 * renderers per kind, widget bodies per key, `···` menu items, and
 * screen-space overlays. Module-level, because there is one canvas plane in
 * the app; each registry is an observable map so a frame that is already
 * mounted picks up a renderer registered later.
 */

type Listener = () => void;

class Registry<K, V> {
  private map = new Map<K, V>();
  private listeners = new Set<Listener>();
  private version = 0;
  set(key: K, value: V): () => void {
    this.map.set(key, value);
    this.bump();
    return () => {
      if (this.map.get(key) === value) {
        this.map.delete(key);
        this.bump();
      }
    };
  }
  get(key: K): V | undefined {
    return this.map.get(key);
  }
  values(): V[] {
    return [...this.map.values()];
  }
  keys(): K[] {
    return [...this.map.keys()];
  }
  subscribe = (l: Listener): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
  /** A number that changes on every change, for useSyncExternalStore. */
  snapshot = (): number => this.version;
  private bump() {
    this.version++;
    for (const l of this.listeners) l();
  }
}

// ---------------------------------------------------------------- renderers

const renderers = new Registry<WindowKind, KindRenderer<object>>();

/** Plug a kind's body into every frame of that kind. Returns an unregister. */
export function registerRenderer<P extends object>(renderer: KindRenderer<P>): () => void {
  return renderers.set(renderer.kind, renderer as unknown as KindRenderer<object>);
}
export const rendererFor = (kind: WindowKind): KindRenderer<object> | undefined => renderers.get(kind);
export const registeredKinds = (): WindowKind[] => renderers.keys();
export const renderersStore = renderers;

// ---------------------------------------------------------------- widgets

/** A widget body, drawn by C's `widget` renderer inside its frame (P's Home widgets, C's Space activity). */
export type WidgetBodyProps = { win: CanvasWindow<{ widget: string; settings?: Record<string, unknown> }>; level: 'hot' | 'warm' };
const widgets = new Registry<string, ComponentType<WidgetBodyProps>>();

export function registerWidget(key: string, Body: ComponentType<WidgetBodyProps>): () => void {
  return widgets.set(key, Body);
}
export const widgetFor = (key: string): ComponentType<WidgetBodyProps> | undefined => widgets.get(key);
export const registeredWidgets = (): string[] => widgets.keys();
export const widgetsStore = widgets;

// ---------------------------------------------------------------- window menu

/** An item another workstream adds to every frame's `···` menu (M's "Share this window", A's Acts on grants). */
export type WindowMenuItem = {
  id: string;
  label: string;
  /** Shown only for windows this accepts (default: every window). */
  when?: (win: CanvasWindow) => boolean;
  onSelect: (win: CanvasWindow) => void;
  variant?: 'default' | 'danger';
  /** Why the item is disabled for this window, or null when it's enabled. */
  disabledReason?: (win: CanvasWindow) => string | null;
};
const menuItems = new Registry<string, WindowMenuItem>();

export function registerWindowMenuItem(item: WindowMenuItem): () => void {
  return menuItems.set(item.id, item);
}
export const windowMenuItems = (win: CanvasWindow): WindowMenuItem[] => menuItems.values().filter((i) => !i.when || i.when(win));
export const menuItemsStore = menuItems;

// ---------------------------------------------------------------- overlays

/**
 * A screen-space overlay above the plane (M's remote cursors). It reads the
 * camera itself (`useCamera`, or the store for per-frame work) and maps
 * world points with `toScreen`.
 */
export type OverlayProps = {
  toScreen: (world: { x: number; y: number }) => { x: number; y: number };
  toWorld: (screen: { x: number; y: number }) => { x: number; y: number };
};
const overlays = new Registry<ComponentType<OverlayProps>, ComponentType<OverlayProps>>();

export function registerOverlay(Component: ComponentType<OverlayProps>): () => void {
  return overlays.set(Component, Component);
}
export const registeredOverlays = (): ComponentType<OverlayProps>[] => overlays.values();
export const overlaysStore = overlays;
