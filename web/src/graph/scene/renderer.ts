/**
 * The interface both renderers implement (W06-04 WebGL2, W06-08 Canvas 2D),
 * so the engine can swap one for the other without losing the scene, the
 * hover, the focus or the selection.
 */
import type { EasingLut } from './easing';
import type { SceneModel } from './model';
import type { Palette } from './palette';

export type RendererKind = 'webgl2' | '2d';

/** Per-frame values: the only thing written every frame. */
export type FrameValues = {
  /** Idle clock, seconds. */
  time: number;
  /** Transition clock, ms. */
  transitionT: number;
  /** ms since the hover last changed. */
  dim: number;
  /** Constellation rotation, radians. */
  rot: number;
  width: number;
  height: number;
  dpr: number;
};

/** Values that change only with the scene, the palette or a transition. */
export type SceneValues = {
  turn: number;
  particlesStart: number;
  idleMotion: boolean;
  durColour: number;
  durLift: number;
};

/** `skipped`: nothing drawn yet (the GPU programs are still compiling); the engine tries again next frame. */
export type FrameReport = { drawCalls: number; instances: number; uniformWrites: number; skipped?: boolean };

export interface SceneRenderer {
  readonly kind: RendererKind;
  readonly canvas: HTMLCanvasElement;
  setScene(model: SceneModel): void;
  setPalette(p: Palette): void;
  setEasing(lut: EasingLut): void;
  setSceneValues(v: SceneValues): void;
  /** Backing store size: CSS size times the capped pixel ratio. */
  resize(cssW: number, cssH: number, dpr: number): void;
  draw(model: SceneModel, f: FrameValues): FrameReport;
  /** GPU ms of finished frames since the last call (timer queries; test builds only). */
  takeGpuTimes?(): number[];
  /** WebGL2: the context is lost (checked before each frame, so the swap never waits on the browser's event). */
  lost?(): boolean;
  destroy(): void;
}

/** The device pixel ratio the engine draws at: capped at 2 (W06-04). */
export const MAX_DPR = 2;
export function cappedDpr(dpr: number): number {
  return Math.min(MAX_DPR, Math.max(1, dpr || 1));
}
