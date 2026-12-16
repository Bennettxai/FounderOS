import type { ComponentType } from 'react';
import type { CanvasWindow, Ref, WindowKind } from '../types';

/**
 * The renderer slot every window kind plugs into (C §3.9). C draws the
 * frame; T, A, B, V, P and C itself register the body through
 * `registerRenderer`. The engine decides each window's level (§3.7) and
 * mounts `Live` (hot or warm) or `Snapshot` (cold or frozen).
 */
export type Level = 'hot' | 'warm' | 'cold' | 'frozen';

/**
 * What a cold or frozen window shows (§3.7, "snapshots are honest"):
 * a terminal's last screen as text, a video's or stream's current frame,
 * `browser_local`'s capturePage image, or, for anything that can't be
 * pictured (a cross-origin embed), a card. Kept in memory only (C §6).
 */
export type SnapshotData =
  | { type: 'text'; text: string }
  | { type: 'image'; url: string; w: number; h: number }
  | { type: 'card'; title: string; host?: string; favicon?: string; line?: string };

/** A live body hands the engine a way to picture itself, called on demotion. */
export type CaptureFn = () => SnapshotData | null | Promise<SnapshotData | null>;

export type LiveProps<P extends object = Record<string, unknown>> = {
  win: CanvasWindow<P>;
  /** hot: run live. warm: drop WebGL (DOM renderer), pause video, keep an iframe mounted with pointer events off. */
  level: 'hot' | 'warm';
  /** The window is focused and its content has input (Enter); otherwise an inert layer covers it. */
  active: boolean;
  /** Register the function the engine calls on demotion to keep an honest snapshot. Returns an unregister. */
  provideSnapshot: (fn: CaptureFn) => () => void;
  /** A user-connected shell may need its DOM renderer to survive hiding or docking until disconnect. */
  setKeepAlive?: (connected: boolean) => void;
};

export type SnapshotProps<P extends object = Record<string, unknown>> = {
  win: CanvasWindow<P>;
  /** The last captured picture, if the live body provided one. */
  snapshot: SnapshotData | null;
  /** `frozen`: an iframe past the mount cap (show Reload; page state is lost). */
  level: 'cold' | 'frozen';
  /** Ask the engine to mount the window live again (the frozen card's Reload). */
  reload: () => void;
};

export type Badge = { label: string; tone: 'neutral' | 'ok' | 'warn' | 'err' };

export type KindRenderer<P extends object = Record<string, unknown>> = {
  kind: WindowKind;
  Live: ComponentType<LiveProps<P>>;
  /** No timers, at most one fetch. */
  Snapshot: ComponentType<SnapshotProps<P>>;
  /** A fixed aspect (w / h), e.g. a computer's 16:9. Resize keeps it. */
  aspect?: (win: CanvasWindow<P>) => number | null;
  badge?: (win: CanvasWindow<P>) => Badge | null;
  /** Called on demotion when the live body registered nothing (C §3.9 names it without arguments; the engine passes the window). */
  capture?: (win: CanvasWindow<P>) => Promise<SnapshotData | null>;
  /** Every level change, e.g. T pauses the stream server-side. */
  onLevel?: (from: Level, to: Level, win: CanvasWindow<P>) => void;
  /** For the Add menu: make the resource and return the window's ref, props and title. */
  create?: (params: unknown) => Promise<{ ref: Ref | null; props: P; title: string }>;
};
