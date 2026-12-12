/**
 * The canvas model as the engine holds it (spec/v3/CONTRACTS.md K1, K2, K3;
 * spec/v3/workstreams/C-canvas.md §3). These are the wire shapes, so a
 * window or an op here is exactly what `contracts/canvas/*.json` and
 * `contracts/ws/canvas-*.json` describe.
 */

/** K2: every window kind of 2.2. */
export const WINDOW_KINDS = [
  'agent_chat',
  'conductor',
  'terminal_local',
  'terminal_cloud',
  'browser_embed',
  'browser_local',
  'browser_cloud',
  'computer',
  'canvas_board',
  'video',
  'notes',
  'table',
  'module',
  'widget',
  'brain',
  'agents',
  'whatsapp',
  'user_module',
] as const;
export type WindowKind = (typeof WINDOW_KINDS)[number];

export type Point = { x: number; y: number };
/** World units (1 unit = 1 CSS px at zoom 1), or screen px where a name says so. */
export type Rect = { x: number; y: number; w: number; h: number };
export type Size = { w: number; h: number };

/** K1: `docked` means closed on the wire (CP-C-8); the UI's dock strip shows `minimized`. */
export type WindowState = 'normal' | 'minimized' | 'docked';

/** K1 ActorRef. */
export type ActorRef = { kind: 'member' | 'guest' | 'agent' | 'system'; id: string };

/** K1: the resource a window shows. Set at create, never changed. */
export type Ref = { type: string; id: string };

/** K1 props base (CP-C-6): every kind's props extend it. */
export type BaseProps = { content_zoom?: number };

/** K1 window. */
export type CanvasWindow<P extends object = Record<string, unknown>> = {
  id: string;
  space_id: string;
  kind: WindowKind;
  ref: Ref | null;
  rect: Rect;
  z: string;
  state: WindowState;
  group_id: string | null;
  title: string;
  locked: boolean;
  props: P & BaseProps;
  version: number;
  created_by?: ActorRef;
  origin?: { dispatch_id: string; agent_id: string };
  updated_by?: ActorRef;
  updated_at?: string | number;
  /** Set on a soft-deleted window the Trash lists (not part of the live space). */
  deleted_at?: string | null;
};

/** K1 group. */
export type CanvasGroup = { id: string; space_id: string; name: string; z: string; version: number };

/** K1 space settings. */
export type SpaceSettings = { grid: number; snap: boolean; background: 'dots' | 'plain' | 'grid' };

/** The fields a `win.set` may change (K3). `ref` and `kind` never change. */
export type WindowPatch = Partial<Pick<CanvasWindow, 'rect' | 'z' | 'state' | 'title' | 'locked' | 'group_id' | 'props'>>;
export type GroupPatch = Partial<Pick<CanvasGroup, 'name' | 'z'>>;

/** K3 ops. */
export type Op =
  | { k: 'win.create'; window: CanvasWindow }
  | { k: 'win.set'; id: string; p: WindowPatch }
  | { k: 'win.delete'; id: string }
  | { k: 'win.restore'; id: string }
  | { k: 'group.create'; group: CanvasGroup }
  | { k: 'group.set'; id: string; p: GroupPatch }
  | { k: 'group.delete'; id: string }
  | { k: 'space.set'; p: { name?: string; settings?: Partial<SpaceSettings> } };

/** K3: a batch is atomic and gets one seq. At most 100 ops (the client splits larger ones). */
export type OpBatch = { op_id: string; base_seq: number; ops: Op[] };
export const MAX_OPS_PER_BATCH = 100;

/** K3 `ack`: the batch is committed (durable). */
export type Ack = { t: 'ack'; op_id: string; seq: number };
/** K3 `reject`: the batch was not applied; the client rolls back. */
export type Reject = { t: 'reject'; op_id: string; code: ErrorCode; message: string; reason?: string };
/** CONTRACTS error codes. */
export type ErrorCode = 'not_found' | 'forbidden' | 'unauthenticated' | 'conflict' | 'invalid' | 'rate_limited' | 'gone' | 'unavailable';

/** K3 `ops`: a committed batch from anyone, in server order. */
export type RemoteOps = { t: 'ops'; seq: number; op_id: string; actor: ActorRef; ops: Op[] };
/** K3 `welcome` snapshot (or a resume that fell outside the journal). */
export type RemoteSnapshot = { t: 'snapshot'; seq: number; windows: CanvasWindow[]; groups: CanvasGroup[] };
export type RemoteEvent = RemoteOps | RemoteSnapshot;

/** K1 limits: 250 windows a space, closed ones included, deleted ones not (CR52). */
export const MAX_WINDOWS = 250;
/** K1: zoom range and the world clamp. */
export const ZOOM_MIN = 0.1;
export const ZOOM_MAX = 2;
export const WORLD_LIMIT = 1_000_000;

/** K2 entry (contracts/canvas/kinds.json). */
export type LiveCost = 'none' | 'iframe' | 'webgl' | 'video' | 'stream' | 'native';
export type Purpose = 'talk' | 'build' | 'make' | 'see';
export type Availability = 'yes' | 'needs_setup' | 'operator_only' | 'reserved';
export type KindSpec = {
  kind: WindowKind;
  label: string;
  ref_type: string | null;
  min: Size;
  max: Size;
  default: Size;
  aspect?: number | null;
  purpose?: Purpose;
  shareable: boolean;
  guest: { view: boolean; comment: boolean; edit: string[] };
  guest_props: string[];
  live_cost: LiveCost;
  available: Availability;
  props_schema: string;
};
export type KindsRegistry = { v: number; kinds: KindSpec[] };

/** An error the engine hands back (a rejected op batch, or a call the engine can't make). */
export class CanvasError extends Error {
  readonly code: ErrorCode;
  readonly reason?: string;
  constructor(code: ErrorCode, message: string, reason?: string) {
    super(message);
    this.name = 'CanvasError';
    this.code = code;
    this.reason = reason;
  }
}

/** The Add menu's words when a space is full (C §3.2, CR52). */
export const SPACE_FULL_MESSAGE = 'This space holds 250 windows. Close or delete some to add more.';
