// B-10, B-17 (spec/v3/workstreams/B-brain.md §5.3): document bins, quartiles, and placement by sector and age.
import { describe, expect, it } from 'vitest';
import type { FxDocument } from '../model';
import { binStyle, binsFor, quartiles } from './dial';
import { ageRadius, capIds, placeDocuments } from './field';

const sectors = Array.from({ length: 8 }, (_, i) => ({ dept: { slot: i } as never, bearing: 180 + i * 45, b0: 0, b1: 0 }));
const L = { R: 400, sectors };
const doc = (id: string, age: number, dept: number | null = 0, degree = 0): FxDocument => ({ id, department: dept, age_days: age, degree, state: 'indexed' });

describe('field geometry (§5.3)', () => {
  it('age 0 sits at 0.92R, a year or more at 0.20R', () => {
    expect(ageRadius(0)).toBeCloseTo(0.92, 9);
    expect(ageRadius(365)).toBeCloseTo(0.2, 9);
    expect(ageRadius(2000)).toBeCloseTo(0.2, 9);
    const [today, year] = placeDocuments(L, [doc('a', 0), doc('b', 365)]);
    expect(today.r).toBeCloseTo(0.92 * 400, 6);
    expect(year.r).toBeCloseTo(0.2 * 400, 6);
  });

  it('a document stays inside 84% of its sector; unmapped documents sit on bearing 000', () => {
    const docs = Array.from({ length: 200 }, (_, i) => doc(`d${i}`, i % 30, i % 8));
    for (const p of placeDocuments(L, docs)) {
      const slot = Number(p.id.slice(1)) % 8;
      expect(Math.abs(p.bearing - (180 + slot * 45))).toBeLessThanOrEqual(45 * 0.42 + 1e-9);
    }
    const [u] = placeDocuments(L, [doc('u', 3, null)]);
    expect(Math.abs(u.bearing)).toBeLessThanOrEqual(9);
    expect(u.r).toBeLessThan(0.2 * 400);
  });

  it('placement is deterministic by id', () => {
    const docs = Array.from({ length: 50 }, (_, i) => doc(`x${i}`, i, i % 8));
    expect(placeDocuments(L, docs)).toEqual(placeDocuments(L, docs));
  });

  it('places 1,000 documents in 8 ms or less', () => {
    const docs = Array.from({ length: 1000 }, (_, i) => doc(`p${i}`, (i * 7) % 400, i % 8));
    placeDocuments(L, docs);
    const t0 = performance.now();
    placeDocuments(L, docs);
    expect(performance.now() - t0).toBeLessThanOrEqual(8);
  });

  it('24 bins by age, quartiles over non-empty bins, stroke 1 to 4 px by quartile, ink by the 7-day share', () => {
    const docs = [doc('a', 0), doc('b', 1), doc('c', 400), doc('d', 400), doc('e', 400)];
    const bins = binsFor(docs, 0.64, 0.86);
    expect(bins).toHaveLength(24);
    expect(bins.reduce((a, b) => a + b.count, 0)).toBe(5);
    expect(bins[23].count).toBe(1);
    expect(bins[0].count).toBe(3);
    const q = quartiles([1, 2, 3, 4, 5, 6, 7, 8, 0, 0]);
    expect(q).toEqual([3, 5, 7]);
    expect(binStyle(1, 0, q).width).toBe(1);
    expect(binStyle(4, 0, q).width).toBe(2);
    expect(binStyle(6, 0, q).width).toBe(3);
    expect(binStyle(8, 0, q).width).toBe(4);
    expect(binStyle(4, 4, q).ink).toBe('ink100');
    expect(binStyle(10, 2, q).ink).toBe('ink56');
    expect(binStyle(10, 0, q).ink).toBe('ink24');
  });

  it('the cap keeps the most linked, ties by id', () => {
    const docs = [doc('b', 0, 0, 5), doc('a', 0, 0, 5), doc('c', 0, 0, 9), doc('d', 0, 0, 1)];
    expect([...capIds(docs, 2)]).toEqual(['c', 'a']);
  });
});
