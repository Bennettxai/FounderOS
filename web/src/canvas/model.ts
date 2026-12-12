import type { CanvasGroup, CanvasWindow, GroupPatch, Op, WindowPatch } from './types';

/**
 * The space as the client holds it, and the one reducer that applies K3 ops
 * to it. `applyOp` returns the ops that undo what it did, computed against
 * the state just before it, so a batch's inverse is the inverses of its ops
 * in reverse order (`applyBatch`). The engine uses this for its own ops
 * (local-first, rollback on reject, undo and redo) and for remote ones.
 */
export type SpaceState = {
  windows: Map<string, CanvasWindow>;
  groups: Map<string, CanvasGroup>;
};

export const emptyState = (): SpaceState => ({ windows: new Map(), groups: new Map() });

const WINDOW_FIELDS = ['rect', 'z', 'state', 'title', 'locked', 'group_id', 'props'] as const;

function pick(w: CanvasWindow, p: WindowPatch): WindowPatch {
  const out: Record<string, unknown> = {};
  for (const f of WINDOW_FIELDS) if (f in p) out[f] = structuredClone(w[f]);
  return out as WindowPatch;
}

/** Apply one op in place; return its inverse (empty when it changed nothing). */
export function applyOp(s: SpaceState, op: Op, version?: number): Op[] {
  switch (op.k) {
    case 'win.create': {
      const prev = s.windows.get(op.window.id);
      s.windows.set(op.window.id, { ...structuredClone(op.window), deleted_at: null, ...(version !== undefined ? { version } : {}) });
      // A re-create of a soft-deleted window (redo of a create) is a restore in effect.
      return prev ? [{ k: 'win.delete', id: op.window.id }] : [{ k: 'win.delete', id: op.window.id }];
    }
    case 'win.set': {
      const w = s.windows.get(op.id);
      if (!w) return [];
      const before = pick(w, op.p);
      s.windows.set(op.id, { ...w, ...structuredClone(op.p), ...(version !== undefined ? { version } : {}) });
      return [{ k: 'win.set', id: op.id, p: before }];
    }
    case 'win.delete': {
      const w = s.windows.get(op.id);
      if (!w || w.deleted_at) return [];
      s.windows.set(op.id, { ...w, deleted_at: new Date().toISOString(), ...(version !== undefined ? { version } : {}) });
      return [{ k: 'win.restore', id: op.id }];
    }
    case 'win.restore': {
      const w = s.windows.get(op.id);
      if (!w || !w.deleted_at) return [];
      s.windows.set(op.id, { ...w, deleted_at: null, ...(version !== undefined ? { version } : {}) });
      return [{ k: 'win.delete', id: op.id }];
    }
    case 'group.create': {
      s.groups.set(op.group.id, { ...structuredClone(op.group), ...(version !== undefined ? { version } : {}) });
      return [{ k: 'group.delete', id: op.group.id }];
    }
    case 'group.set': {
      const g = s.groups.get(op.id);
      if (!g) return [];
      const before: GroupPatch = {};
      if ('name' in op.p) before.name = g.name;
      if ('z' in op.p) before.z = g.z;
      s.groups.set(op.id, { ...g, ...op.p, ...(version !== undefined ? { version } : {}) });
      return [{ k: 'group.set', id: op.id, p: before }];
    }
    case 'group.delete': {
      const g = s.groups.get(op.id);
      if (!g) return [];
      s.groups.delete(op.id);
      const inv: Op[] = [{ k: 'group.create', group: structuredClone(g) }];
      // Members leave the group (the server does the same: group_id set null).
      for (const w of s.windows.values())
        if (w.group_id === op.id) {
          s.windows.set(w.id, { ...w, group_id: null });
          inv.push({ k: 'win.set', id: w.id, p: { group_id: op.id } });
        }
      return inv;
    }
    case 'space.set':
      return [];
  }
}

/** Apply ops in order; return the batch's inverse (already in the order to apply it). */
export function applyBatch(s: SpaceState, ops: readonly Op[], version?: number): Op[] {
  const inv: Op[][] = [];
  for (const op of ops) inv.push(applyOp(s, op, version));
  return inv.reverse().flat();
}

/** Every window id an op names. */
export function windowIdsOf(op: Op): string[] {
  switch (op.k) {
    case 'win.create':
      return [op.window.id];
    case 'win.set':
    case 'win.delete':
    case 'win.restore':
      return [op.id];
    default:
      return [];
  }
}

/** Windows a space counts toward its cap: everything not deleted, closed ones included (CR52). */
export const countsTowardCap = (w: CanvasWindow): boolean => !w.deleted_at;
/** On the plane: not deleted, not closed, not minimized. */
export const onPlane = (w: CanvasWindow): boolean => !w.deleted_at && w.state === 'normal';
