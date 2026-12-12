import { windowIdsOf } from './model';
import type { Op } from './types';

/**
 * Undo and redo (C §3.5, C-24): a per-user stack of inverse op batches, at
 * most 100 entries, covering create, move, resize, z, state, group, lock,
 * title and props. Camera moves, views and Focus are never here (they're
 * never ops). An undo applies an entry's ops as one new batch; the engine
 * hands back that batch's inverse, which becomes the redo entry, so redo
 * of an undone create is a restore, never a second create.
 *
 * An entry that names a window someone else deleted is skipped (and
 * dropped): undoing a move of a window that is gone would resurrect
 * nothing and confuse everyone.
 */
export const HISTORY_CAP = 100;

export type HistoryEntry = { ops: Op[]; label: string };

export class History {
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];

  /** A new user action: its inverse goes on the undo stack, and redo is cleared. */
  record(inverse: Op[], label: string): void {
    if (inverse.length === 0) return;
    this.undoStack.push({ ops: inverse, label });
    if (this.undoStack.length > HISTORY_CAP) this.undoStack.shift();
    this.redoStack = [];
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }
  canRedo(): boolean {
    return this.redoStack.length > 0;
  }
  get sizes(): { undo: number; redo: number } {
    return { undo: this.undoStack.length, redo: this.redoStack.length };
  }

  /**
   * Take the next entry to undo, skipping entries that name a window
   * `goneByOthers` says someone else deleted. `apply` commits the ops and
   * returns their inverse, which becomes the redo entry.
   */
  undo(goneByOthers: (id: string) => boolean, apply: (ops: Op[], label: string) => Op[]): HistoryEntry | null {
    return this.step(this.undoStack, this.redoStack, goneByOthers, apply);
  }

  redo(goneByOthers: (id: string) => boolean, apply: (ops: Op[], label: string) => Op[]): HistoryEntry | null {
    return this.step(this.redoStack, this.undoStack, goneByOthers, apply);
  }

  /** A rejected undo or redo: the entry goes back where it was. */
  restore(which: 'undo' | 'redo', entry: HistoryEntry): void {
    (which === 'undo' ? this.undoStack : this.redoStack).push(entry);
  }
  /** Drop the newest entry on a stack (its batch was rejected and rolled back). */
  dropLast(which: 'undo' | 'redo'): void {
    (which === 'undo' ? this.undoStack : this.redoStack).pop();
  }

  clear(): void {
    this.undoStack = [];
    this.redoStack = [];
  }

  private step(from: HistoryEntry[], to: HistoryEntry[], gone: (id: string) => boolean, apply: (ops: Op[], label: string) => Op[]): HistoryEntry | null {
    while (from.length) {
      const e = from.pop()!;
      if (e.ops.some((op) => windowIdsOf(op).some(gone))) continue;
      const inverse = apply(e.ops, e.label);
      if (inverse.length) {
        to.push({ ops: inverse, label: e.label });
        if (to.length > HISTORY_CAP) to.shift();
      }
      return e;
    }
    return null;
  }
}
