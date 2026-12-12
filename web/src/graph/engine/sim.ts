import { forceCollide, forceLink, forceManyBody, forceRadial, forceSimulation, forceX, forceY, type Simulation, type SimulationNodeDatum } from 'd3-force';
import { PHYSICS } from '../layout/knowledge';
import type { Point } from '../types';

/**
 * The graph engine's physics (M07 §3.2.9): one d3-force simulation per
 * payload, never rebuilt on focus or selection. Layout results are glide
 * targets (forceX and forceY at 0.32, forceRadial to the ring at rest);
 * ticks run freely and the caller coalesces painting to one frame.
 */
export type SimNode = SimulationNodeDatum & {
  id: string;
  /** Glyph radius (collision is r + 3). */
  r: number;
  kind: string;
  /** Target position. */
  tx: number;
  ty: number;
  /** Target ring radius about the centre (radial force), or null. */
  tr: number | null;
};

export type SimMode = {
  /** Pull nodes onto their ring radius (rest only). */
  radial: boolean;
  /** Ids in the focused tree: everything else collides at 0.5 while a tree is focused. */
  focused: Set<string> | null;
  /** The targeted node collides at r + 4. */
  targetId: string | null;
};

export type SimLink = { source: string; target: string; distance: number };

export class GraphSim {
  readonly nodes: SimNode[];
  readonly byId: Map<string, SimNode>;
  private sim: Simulation<SimNode, undefined>;
  private centre: Point;
  private mode: SimMode = { radial: true, focused: null, targetId: null };

  constructor(nodes: SimNode[], links: SimLink[], centre: Point, onTick: () => void) {
    this.nodes = nodes;
    this.byId = new Map(nodes.map((n) => [n.id, n]));
    this.centre = centre;
    const valid = links.filter((l) => this.byId.has(l.source) && this.byId.has(l.target));
    this.sim = forceSimulation<SimNode>(nodes)
      .alpha(0)
      .alphaMin(0.002)
      .alphaDecay(PHYSICS.alphaDecay)
      .velocityDecay(PHYSICS.velocityDecay)
      .force(
        'link',
        forceLink<SimNode, SimLink & SimulationNodeDatum>(valid as (SimLink & SimulationNodeDatum)[])
          .id((d) => d.id)
          .distance((l) => (l as unknown as SimLink).distance)
          .strength(0.04),
      )
      .force(
        'charge',
        forceManyBody<SimNode>()
          .strength((d) => (d.kind === 'core' ? 0 : PHYSICS.charge))
          .distanceMax(42),
      )
      .force('x', forceX<SimNode>((d) => d.tx).strength(PHYSICS.centre))
      .force('y', forceY<SimNode>((d) => d.ty).strength(PHYSICS.centre))
      .on('tick', onTick);
    this.applyMode();
    this.sim.stop();
    this.sim.on('tick', onTick);
  }

  /** New glide targets and mode; reheat to start gliding. */
  setTargets(targets: Map<string, Point>, rings: Map<string, number | null>, mode: SimMode) {
    for (const n of this.nodes) {
      const t = targets.get(n.id);
      if (t) {
        n.tx = t.x;
        n.ty = t.y;
      }
      if (rings.has(n.id)) n.tr = rings.get(n.id) ?? null;
    }
    this.mode = mode;
    this.applyMode();
  }

  private applyMode() {
    const { radial, focused, targetId } = this.mode;
    this.sim.force('x', forceX<SimNode>((d) => d.tx).strength(PHYSICS.centre));
    this.sim.force('y', forceY<SimNode>((d) => d.ty).strength(PHYSICS.centre));
    this.sim.force(
      'radial',
      radial
        ? forceRadial<SimNode>((d) => d.tr ?? 0, this.centre.x, this.centre.y).strength((d) => (d.tr === null || d.kind === 'core' ? 0 : 0.35))
        : null,
    );
    this.sim.force(
      'collide',
      forceCollide<SimNode>((d) => {
        if (d.id === targetId) return d.r + PHYSICS.collideTarget;
        if (focused && !focused.has(d.id)) return PHYSICS.collideFocusedNonTarget;
        return d.r + PHYSICS.collidePad;
      }).iterations(1),
    );
  }

  /** Start gliding with this much energy. */
  reheat(alpha: number) {
    this.sim.alpha(Math.max(this.sim.alpha(), alpha)).restart();
  }

  /** Every node straight to its target (Reset, reduced motion). */
  snap() {
    this.sim.stop();
    for (const n of this.nodes) {
      n.x = n.tx;
      n.y = n.ty;
      n.vx = 0;
      n.vy = 0;
    }
    this.sim.alpha(0);
  }

  /** A drag: the node is fixed under the pointer while the graph reacts. */
  drag(id: string, p: Point) {
    const n = this.byId.get(id);
    if (!n) return;
    n.fx = p.x;
    n.fy = p.y;
    this.sim.alphaTarget(0.12).restart();
  }

  /** The drag ends: the node rejoins, the graph settles (reheat 0.14). */
  release(id: string) {
    const n = this.byId.get(id);
    if (n) {
      n.fx = null;
      n.fy = null;
    }
    this.sim.alphaTarget(0);
    this.reheat(PHYSICS.reheatDrag);
  }

  get alpha() {
    return this.sim.alpha();
  }

  stop() {
    this.sim.stop();
    this.sim.on('tick', null);
  }
}
