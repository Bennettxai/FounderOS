/**
 * The creature as static SVG (B-49): the no-GPU and test fallback, drawn
 * from the same rig table as the shader (rig.ts), so each K7 state keeps its
 * own eyes and ring here too. Colours are token-derived only: the body is
 * the family token in OKLCH relative-colour syntax (palette.ts `bodyCss`),
 * the eyes the ground ink, the ring the Instrument inks. No raw colour.
 *
 * Geometry is in sphere units (r = 1), y down: the body at the origin, the
 * ring 1.3 below, eyes at yaw +/-0.32 and pitch +0.12 (§6.3).
 */
import { bodyCss, familyToken, type HueFamily } from './palette';
import { EYE, RIG, RING, type AgentState } from './rig';
import type { CreatureRef } from './defaults';

/** The frame every DOM creature uses (SVG and atlas cells alike): the body is 1/2.9 of the frame across, 7/64 of it from the top, the ring inside the frame. */
export const SVG_VIEWBOX = '-1.45 -1.3172 2.9 2.9';

const INK: Record<string, string> = {
  ink24: 'var(--in-ink-24)',
  ink56: 'var(--in-ink-56)',
  ink100: 'var(--in-ink-100)',
  signal: 'var(--in-signal)',
  alert: 'var(--in-alert)',
};

const n = (v: number) => String(+v.toFixed(4));
let uid = 0;

/** The eye stroke's points (y = -k*w*mix(1 - x^2, 1 - |x|, sharp), y down), centred on its sagitta. */
export function eyePoints(k: number, sharp: number, w: number): [number, number][] {
  const pts: [number, number][] = [];
  for (let i = 0; i <= 6; i++) {
    const x = -1 + i / 3;
    const y = k * ((1 - sharp) * (1 - x * x) + sharp * (1 - Math.abs(x)));
    pts.push([x * w, -(y - 0.5 * k) * w]);
  }
  return pts;
}

/** One eye as SVG: a stroke path or, when open, a dot. */
function eye(cx: number, cy: number, s: AgentState, side: -1 | 1): string {
  const e = RIG[s].eyes;
  const ink = 'var(--in-ground)';
  if (e.open >= 0.5) return `<circle cx="${n(cx)}" cy="${n(cy)}" r="${n(EYE.dot)}" style="fill:${ink}"/>`;
  const pts = eyePoints(e.k, e.sharp, EYE.halfWidth);
  const tilt = ((-side * e.tilt * 180) / Math.PI).toFixed(2);
  const d = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${n(x)} ${n(y)}`).join('');
  return `<path d="${d}" transform="translate(${n(cx)} ${n(cy)}) rotate(${tilt})" style="fill:none;stroke:${ink};stroke-width:${n(EYE.stroke * 2)};stroke-linecap:round;stroke-linejoin:round"/>`;
}

/** The ring under the body in §4.3's fill language. */
function ring(s: AgentState): string {
  const r = RIG[s].ring;
  const ink = INK[r.ink];
  const cy = -RING.cy;
  const rx = RING.rx;
  const ry = RING.ry;
  const line = `vector-effect="non-scaling-stroke"`;
  const ell = (extra: string) => `<ellipse cx="0" cy="${n(cy)}" rx="${n(rx)}" ry="${n(ry)}" ${line} style="${extra}"/>`;
  let out: string;
  switch (r.fill) {
    case 'solid':
      out = ell(`fill:${ink};stroke:${ink};stroke-width:1`);
      break;
    case 'dashed':
      out = ell(`fill:none;stroke:${ink};stroke-width:1;stroke-dasharray:4 4`);
      break;
    case 'notched': {
      // A 60 degree gap at 12 o'clock: the arc from 30 to 330 degrees clockwise from the top.
      const p = (deg: number) => {
        const a = (deg * Math.PI) / 180;
        return `${n(rx * Math.sin(a))} ${n(cy - ry * Math.cos(a))}`;
      };
      out = `<path d="M${p(30)}A${n(rx)} ${n(ry)} 0 1 1 ${p(330)}" fill="none" ${line} style="stroke:${ink};stroke-width:1"/>`;
      break;
    }
    case 'arc': {
      // The outline in ink-24, and the arc parked at 45 degrees (the still pose), a quarter turn long.
      const p = (deg: number) => {
        const a = (deg * Math.PI) / 180;
        return `${n(rx * Math.sin(a))} ${n(cy - ry * Math.cos(a))}`;
      };
      out = ell(`fill:none;stroke:${INK.ink24};stroke-width:1`) + `<path d="M${p(45)}A${n(rx)} ${n(ry)} 0 0 1 ${p(135)}" fill="none" ${line} style="stroke:${ink};stroke-width:2"/>`;
      break;
    }
    default:
      out = ell(`fill:none;stroke:${ink};stroke-width:1`);
  }
  if (r.echo) out += `<ellipse cx="0" cy="${n(cy)}" rx="${n(rx * 1.2)}" ry="${n(ry * 1.2)}" ${line} style="fill:none;stroke:${INK.ink56};stroke-width:1;opacity:0.5"/>`;
  return out;
}

export type SvgInput = { ref: Pick<CreatureRef, 'hue_family' | 'seed' | 'swatch'>; state: AgentState; size: number };

/** The creature's SVG markup (no text, no user content). */
export function creatureSvgMarkup({ ref, state, size }: SvgInput): string {
  const id = `crs${++uid}`;
  const fam = ref.hue_family as HueFamily;
  const body = bodyCss(fam, ref.seed, ref.swatch);
  const low = bodyCss(fam, ref.seed, ref.swatch, -0.06);
  const high = bodyCss(fam, ref.seed, ref.swatch, 0.05);
  const e = RIG[state].eyes;
  const talk = state === 'talking' ? 0.04 : 0;
  const ey = -(Math.sin(EYE.pitch + e.lift)) - talk;
  const ex = Math.sin(EYE.yaw);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${SVG_VIEWBOX}" width="${n(size)}" height="${n(size)}" data-creature-svg="" data-family="${fam}" data-token="${familyToken(fam, ref.seed)}" data-state="${state}" aria-hidden="true" focusable="false">` +
    `<defs><radialGradient id="${id}" cx="0.36" cy="0.3" r="0.8"><stop offset="0" style="stop-color:${high}"/><stop offset="0.55" style="stop-color:${body}"/><stop offset="1" style="stop-color:${low}"/></radialGradient></defs>` +
    ring(state) +
    `<circle cx="0" cy="0" r="1" style="fill:url(#${id})"/>` +
    // The rounded-rectangle window highlight, upper left (the signature, §6.8).
    `<rect x="-0.62" y="-0.66" width="0.3" height="0.18" rx="0.07" transform="rotate(-28 -0.47 -0.57)" style="fill:var(--in-ink-100);opacity:0.55"/>` +
    eye(-ex, ey, state, -1) +
    eye(ex, ey, state, 1) +
    `</svg>`
  );
}
