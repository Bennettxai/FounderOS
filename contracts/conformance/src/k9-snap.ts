// K9 snapping, the reference rules (V-video.md §3.4). The golden file
// contracts/video/fixtures/snap-cases.json is checked against this module, and
// V's Go snap.go and web snap.ts read the same file (V-24).
//
// - Words (a cut on a timeline with words): a word is in the cut when at least
//   half its length lies inside the asked range. The range becomes
//   [t0(i0), t0(i1+1)), or [t0(i0), t1(i1)) at the last word, so the gap before
//   the cut stays and the gap after it goes. If no word qualifies, the cut takes
//   the one word nearest the range's centre (distance to the word's span, then
//   to its midpoint, then the lower index).
// - Shots (a cut with no words): each edge moves to the nearest shot boundary
//   (ties go to the earlier boundary). If both land on the same boundary, the cut
//   takes the shot that holds the range's centre (else the nearest shot). The
//   shot track is the first camera track with items, else the first clip track.
//   The anchor names the shot that holds the snapped start.
// - Items (a trim): both edges move to the nearest frame at fps, keeping at
//   least one frame. The anchor is the item.
// - Frame (anything else): both edges round to the nearest frame, keeping at
//   least one frame.
// Times convert as ms = round(seconds * 1000) and ms = round(frame * 1000 / fps),
// halves rounding up. The snapped range is clamped to [0, the film's length].
// far is true when either edge moved more than 2,000 ms.

export type Range = { from_ms: number; to_ms: number };
export type Anchor =
  | { type: 'words'; i0: number; i1: number }
  | { type: 'shot'; shot_id: string }
  | { type: 'item'; item_id: string }
  | { type: 'frame' };
export type Word = { id?: number; w: string; t0: number; t1: number };
export type Item = { id: string; start: number; end: number };
export type Track = { id: string; kind: string; items: Item[] };
export type Timeline = { fps: number; duration_frames: number; words?: Word[]; tracks: Track[] };
export type OpKind = 'cut' | 'trim' | 'move' | 'retime' | 'swap_clip';
export type SnapResult = { snapped: Range; anchor: Anchor; far: boolean };

export const FAR_MS = 2000;

const sec = (t: number): number => Math.round(t * 1000);

export function frameToMs(frame: number, fps: number): number {
  return Math.round((frame * 1000) / fps);
}

export function msToFrame(ms: number, fps: number): number {
  return Math.round((ms * fps) / 1000);
}

function snapWords(words: Word[], asked: Range): { range: Range; anchor: Anchor } {
  const picked: number[] = [];
  words.forEach((w, i) => {
    const t0 = sec(w.t0);
    const t1 = sec(w.t1);
    const len = t1 - t0;
    const overlap = Math.max(0, Math.min(asked.to_ms, t1) - Math.max(asked.from_ms, t0));
    const inside = len > 0 ? overlap * 2 >= len : t0 >= asked.from_ms && t0 < asked.to_ms;
    if (inside) picked.push(i);
  });
  let i0: number;
  let i1: number;
  if (picked.length > 0) {
    i0 = Math.min(...picked);
    i1 = Math.max(...picked);
  } else {
    const c = (asked.from_ms + asked.to_ms) / 2;
    let best = 0;
    let bestKey: [number, number] = [Infinity, Infinity];
    words.forEach((w, i) => {
      const t0 = sec(w.t0);
      const t1 = sec(w.t1);
      const span = c < t0 ? t0 - c : c > t1 ? c - t1 : 0;
      const mid = Math.abs((t0 + t1) / 2 - c);
      if (span < bestKey[0] || (span === bestKey[0] && mid < bestKey[1])) {
        best = i;
        bestKey = [span, mid];
      }
    });
    i0 = i1 = best;
  }
  const from = sec(words[i0].t0);
  const to = i1 + 1 < words.length ? sec(words[i1 + 1].t0) : sec(words[i1].t1);
  return { range: { from_ms: from, to_ms: to }, anchor: { type: 'words', i0, i1 } };
}

function shotTrack(tl: Timeline): Track | undefined {
  return tl.tracks.find((t) => t.kind === 'camera' && t.items.length > 0) ?? tl.tracks.find((t) => t.kind === 'clip' && t.items.length > 0);
}

function nearest(points: number[], x: number): number {
  let best = points[0];
  for (const p of points) if (Math.abs(p - x) < Math.abs(best - x)) best = p;
  return best;
}

function snapShots(track: Track, fps: number, asked: Range): { range: Range; anchor: Anchor } {
  const shots = track.items.map((it) => ({ id: it.id, from: frameToMs(it.start, fps), to: frameToMs(it.end, fps) }));
  const bounds = [...new Set(shots.flatMap((s) => [s.from, s.to]))].sort((a, b) => a - b);
  let from = nearest(bounds, asked.from_ms);
  let to = nearest(bounds, asked.to_ms);
  if (to <= from) {
    const c = (asked.from_ms + asked.to_ms) / 2;
    const holder =
      shots.find((s) => s.from <= c && c < s.to) ??
      shots.reduce((a, b) => (Math.min(Math.abs(a.from - c), Math.abs(a.to - c)) <= Math.min(Math.abs(b.from - c), Math.abs(b.to - c)) ? a : b));
    from = holder.from;
    to = holder.to;
  }
  const at = shots.find((s) => s.from <= from && from < s.to) ?? shots.find((s) => s.to > from) ?? shots[shots.length - 1];
  return { range: { from_ms: from, to_ms: to }, anchor: { type: 'shot', shot_id: at.id } };
}

function snapFrames(fps: number, asked: Range): Range {
  const f0 = msToFrame(asked.from_ms, fps);
  let f1 = msToFrame(asked.to_ms, fps);
  if (f1 <= f0) f1 = f0 + 1;
  return { from_ms: frameToMs(f0, fps), to_ms: frameToMs(f1, fps) };
}

export function snap(tl: Timeline, kind: OpKind, asked: Range, itemId?: string): SnapResult {
  if (!(asked.from_ms < asked.to_ms)) throw new Error('asked range must have from_ms < to_ms');
  let range: Range;
  let anchor: Anchor;
  const words = tl.words ?? [];
  const shots = shotTrack(tl);
  if (kind === 'trim') {
    if (!itemId || !tl.tracks.some((t) => t.items.some((i) => i.id === itemId))) throw new Error(`trim needs an item id in the timeline, got ${itemId}`);
    range = snapFrames(tl.fps, asked);
    anchor = { type: 'item', item_id: itemId };
  } else if (kind === 'cut' && words.length > 0) {
    ({ range, anchor } = snapWords(words, asked));
  } else if (kind === 'cut' && shots) {
    ({ range, anchor } = snapShots(shots, tl.fps, asked));
  } else {
    range = snapFrames(tl.fps, asked);
    anchor = { type: 'frame' };
  }
  const end = frameToMs(tl.duration_frames, tl.fps);
  range = { from_ms: Math.max(0, Math.min(range.from_ms, end)), to_ms: Math.max(0, Math.min(range.to_ms, end)) };
  if (!(range.from_ms < range.to_ms)) throw new Error(`asked range ${asked.from_ms}..${asked.to_ms} snaps to nothing inside the film`);
  const far = Math.abs(range.from_ms - asked.from_ms) > FAR_MS || Math.abs(range.to_ms - asked.to_ms) > FAR_MS;
  return { snapped: range, anchor, far };
}
