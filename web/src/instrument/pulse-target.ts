/**
 * Where a K6 pulse lands (spec/v3/workstreams/B-brain.md §7.5, B-37): the
 * document's square if it is drawn, else its department's band at the
 * document's age radius, else the core ring. Pure.
 */
import type { DialLayout, Pt } from './layout/dial';
import { docPoint } from './layout/dial';
import type { FxDocument, Model } from './model';

export type PulseTargetRef = { node?: string; uri?: string };
export type PulseTarget = { kind: 'doc' | 'band' | 'core'; point: Pt; doc?: FxDocument };

/** Index a model's documents by node id and URI, once per model. */
export function docIndex(model: Model): Map<string, FxDocument> {
  const m = new Map<string, FxDocument>();
  for (const d of model.documents) {
    m.set(d.id, d);
    if (d.uri) m.set(d.uri, d);
  }
  return m;
}

/**
 * The target for a pulse. `squares` is whether L3 has resolved squares (on
 * the dial at L1 a document sits on its band, so it lands on the band point).
 */
export function pulseTarget(model: Model, L: DialLayout, idx: Map<string, FxDocument>, ref: PulseTargetRef | undefined, squares = false): PulseTarget {
  const doc = (ref?.node && idx.get(ref.node)) || (ref?.uri && idx.get(ref.uri)) || undefined;
  if (doc && doc.department !== null) {
    const dept = model.depts[doc.department];
    if (dept) return { kind: squares ? 'doc' : 'band', point: docPoint(L, dept, doc), doc };
  }
  return { kind: 'core', point: { x: 0, y: 0 } };
}
