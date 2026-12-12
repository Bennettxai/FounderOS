// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { GraphEdge, GraphNode, GraphPayload } from '../types';
import { brainRadial } from '../layout/brain-radial';
import { PARTICLES_MAX, brainScene } from './brain-scene';
import { driftAt, glowBreath } from './idle';
import { KIND } from './model';

/**
 * W06-40: idle is calm. Every node drifts at most 1.2 px (agents 0.8, skills
 * 1.0, files 1.2) over 60 s, the glow breathes within ±10%, and at most 24
 * particles run, on at most 12 trunks, even at 16 departments.
 */
const shaderSrc = readFileSync(fileURLToPath(new URL('./gl/shaders.ts', import.meta.url)), 'utf8');
const fixture = (name: string) => JSON.parse(readFileSync(fileURLToPath(new URL(`../../../tests/fixtures/graph/${name}.json`, import.meta.url)), 'utf8')) as GraphPayload;

function departments(N: number): GraphPayload {
  const nodes: GraphNode[] = [{ id: 'core', kind: 'core', label: 'Brain', status: 'live', data: {} }];
  const edges: GraphEdge[] = [];
  for (let i = 0; i < N; i++) {
    const dn = `department:d${i}`;
    nodes.push({ id: dn, kind: 'department', label: `Department ${i}`, status: 'idle', data: { position: i } });
    nodes.push({ id: `agent:d${i}`, kind: 'agent', label: `Agent ${i}`, parent_id: dn, status: 'idle', data: { department_id: `d${i}` } });
  }
  return { nodes, edges, meta: {} as GraphPayload['meta'] };
}

describe('idle motion', () => {
  it('mirrors the shader: the same period, the same Lissajous', () => {
    expect(shaderSrc).toContain('TAU / (7.0 + 6.0 * n.phase)');
    expect(shaderSrc).toContain('t3.y * 0.70710678 * vec2(sin(w * fA.x + ph), sin(w * 1.13 * fA.x + ph * 1.7))');
    expect(shaderSrc).toContain('glow *= 1.0 + 0.1 * sin(TAU * fA.x / (4.0 + g) + g * 2.0944)');
  });

  it('moves no node more than 1.2 px over 60 s, each kind within its amplitude', () => {
    const scene = brainScene(brainRadial(fixture('brain-530'), { w: 1440, h: 816 }));
    const limit: Record<number, number> = { [KIND.agent]: 0.8, [KIND.more]: 0.8, [KIND.skill]: 1.0, [KIND.file]: 1.2, [KIND.support]: 0.8 };
    let worst = 0;
    scene.spec.nodes.forEach((n, i) => {
      const amp = n.drift;
      expect(amp, n.id).toBeLessThanOrEqual(limit[scene.kind[i]] ?? 0);
      const phase = ((): number => {
        let h = 0x811c9dc5;
        for (let k = 0; k < n.id.length; k++) h = Math.imul(h ^ n.id.charCodeAt(k), 0x01000193);
        return (h >>> 0) / 4294967296;
      })();
      for (let f = 0; f <= 60 * 60; f += 7) {
        const [dx, dy] = driftAt(amp, phase, f / 60);
        worst = Math.max(worst, Math.hypot(dx, dy));
      }
    });
    expect(worst).toBeGreaterThan(0.5);
    expect(worst).toBeLessThanOrEqual(1.2 + 1e-9);
  });

  it('breathes the glow within ±10%', () => {
    for (const phase of [0, 0.2, 0.5, 0.9]) for (let t = 0; t < 60; t += 0.37) expect(Math.abs(glowBreath(phase, t) - 1)).toBeLessThanOrEqual(0.1 + 1e-9);
  });

  it('runs at most 24 particles on at most 12 trunks, at 8, 12 and 16 departments', () => {
    for (const N of [8, 12, 16]) {
      const scene = brainScene(brainRadial(departments(N), { w: 1440, h: 816 }));
      const parts = scene.spec.particles;
      expect(parts.length, `N=${N}`).toBeLessThanOrEqual(PARTICLES_MAX);
      expect(new Set(parts.map((p) => p.target)).size, `N=${N}`).toBeLessThanOrEqual(12);
      expect(parts.length).toBe(2 * Math.min(N, 12));
    }
  });
});
