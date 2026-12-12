import type * as React from 'react';
import type { CharacterKey } from './catalog';

/**
 * The twelve characters (W05 §3.1): original FounderOS drawings on a 64 unit
 * box, built from the rig's shared parts (rig.tsx). A character only draws
 * its own silhouette and says where its face and anchors sit; eyes, brows,
 * mouths, accessories, the raised hand, the glyphs and the ground shadow are
 * the rig's. Colours are classes that resolve to kit tokens in avatars.css.
 *
 * Paint classes: fav-b body, fav-s shade, fav-l light, fav-f feature,
 * fav-ks / fav-kl a stroke in shade / light.
 */
export type Face = {
  /** Face centre (between the eyes). */
  x: number;
  y: number;
  /** Half the distance between the eyes. */
  ex: number;
  /** Eye radii. */
  rx: number;
  ry: number;
  /** Mouth centre below the eye line. */
  mouthY: number;
  /** What the features are drawn in: the feature token, or light on a dark visor. */
  tone?: 'feature' | 'light';
};

export type Anchors = {
  /** Head top centre and half width (cap, headset). */
  top: { x: number; y: number; w: number };
  /** Neck centre and half width (scarf). */
  neck: { x: number; y: number; w: number };
  /** Badge centre. */
  chest: { x: number; y: number };
  /** The raised hand (waiting). */
  hand: { x: number; y: number };
};

export type CharacterDef = {
  key: CharacterKey;
  /** Drawn behind the body (antennas, ears, the back of a ring). */
  back?: React.ReactNode;
  body: React.ReactNode;
  /** Drawn over the face (the front of a ring). */
  front?: React.ReactNode;
  face: Face;
  anchors: Anchors;
  /** How it breathes: a gentle scale, or a squash (Moss). */
  breathe?: 'scale' | 'squash';
};

const R = { strokeLinecap: 'round', strokeLinejoin: 'round', fill: 'none' } as const;

export const CHARACTER_DEFS: Record<CharacterKey, CharacterDef> = {
  pip: {
    key: 'pip',
    back: (
      <>
        <path className="fav-ks" d="M32 19 L32 11.5" strokeWidth={2.2} {...R} />
        <g className="fav-sway">
          <circle className="fav-l" cx={32} cy={9.5} r={3.3} />
        </g>
        <rect className="fav-s" x={11.5} y={31} width={5} height={10} rx={2.5} />
        <rect className="fav-s" x={47.5} y={31} width={5} height={10} rx={2.5} />
      </>
    ),
    body: (
      <>
        <circle className="fav-b" cx={32} cy={36} r={18} />
        <path className="fav-kl" d="M20 28 Q22 22 28 20" strokeWidth={1.6} {...R} />
      </>
    ),
    face: { x: 32, y: 34, ex: 6.5, rx: 2.6, ry: 3.3, mouthY: 7.5 },
    anchors: { top: { x: 32, y: 19, w: 15 }, neck: { x: 32, y: 51, w: 11 }, chest: { x: 41, y: 45 }, hand: { x: 51, y: 24 } },
  },
  juno: {
    key: 'juno',
    back: (
      <>
        <path className="fav-s" d="M17 23 L14.5 9 L27 17 Z" />
        <path className="fav-s" d="M47 23 L49.5 9 L37 17 Z" />
      </>
    ),
    body: (
      <>
        <path className="fav-b" d="M15 32 Q15 15 32 15 Q49 15 49 32 L49 40 Q49 55 32 55 Q15 55 15 40 Z" />
        <ellipse className="fav-l" cx={32} cy={46} rx={10} ry={7.5} />
        <path className="fav-ks" d="M27 45 L29.5 47.2 L32 45 L34.5 47.2 L37 45" strokeWidth={1.2} {...R} />
        <circle className="fav-l" cx={25} cy={30} r={7} />
        <circle className="fav-l" cx={39} cy={30} r={7} />
        <path className="fav-s" d="M30 34.5 L34 34.5 L32 38.5 Z" />
      </>
    ),
    face: { x: 32, y: 30, ex: 7, rx: 3.1, ry: 3.6, mouthY: 11 },
    anchors: { top: { x: 32, y: 16, w: 15 }, neck: { x: 32, y: 50, w: 12 }, chest: { x: 42, y: 47 }, hand: { x: 52, y: 28 } },
  },
  bolt: {
    key: 'bolt',
    back: (
      <>
        <rect className="fav-s" x={22} y={10.5} width={3} height={7} rx={1.5} />
        <rect className="fav-s" x={39} y={10.5} width={3} height={7} rx={1.5} />
        <rect className="fav-s" x={10.5} y={29} width={5.5} height={10} rx={2.5} />
        <rect className="fav-s" x={48} y={29} width={5.5} height={10} rx={2.5} />
      </>
    ),
    body: (
      <>
        <rect className="fav-b" x={15} y={16} width={34} height={36} rx={8} />
        <rect className="fav-f" x={18} y={23.5} width={28} height={13.5} rx={6.75} />
        <path className="fav-ks" d="M27 48.5 L37 48.5" strokeWidth={1.4} {...R} />
      </>
    ),
    face: { x: 32, y: 30.25, ex: 7, rx: 2.4, ry: 3, mouthY: 12.5, tone: 'light' },
    anchors: { top: { x: 32, y: 16, w: 17 }, neck: { x: 32, y: 52, w: 12 }, chest: { x: 42, y: 46 }, hand: { x: 53, y: 23 } },
  },
  fern: {
    key: 'fern',
    back: (
      <>
        <path className="fav-ks" d="M32 27 Q31 22 32 17.5" strokeWidth={2.2} {...R} />
        <g className="fav-sway">
          <path className="fav-l" d="M32 18 Q24 6 13 11 Q20 22 32 18 Z" />
          <path className="fav-l" d="M32 18 Q40 6 51 11 Q44 22 32 18 Z" />
          <path className="fav-ks" d="M31 17.5 Q23 12 16 12" strokeWidth={1} {...R} />
          <path className="fav-ks" d="M33 17.5 Q41 12 48 12" strokeWidth={1} {...R} />
        </g>
      </>
    ),
    body: (
      <>
        <path className="fav-b" d="M16 40 Q16 25 32 25 Q48 25 48 40 Q48 55 32 55 Q16 55 16 40 Z" />
        <ellipse className="fav-l" cx={22.5} cy={44} rx={2.8} ry={1.8} />
        <ellipse className="fav-l" cx={41.5} cy={44} rx={2.8} ry={1.8} />
      </>
    ),
    face: { x: 32, y: 38, ex: 6.5, rx: 2.4, ry: 3, mouthY: 6.5 },
    anchors: { top: { x: 32, y: 26, w: 14 }, neck: { x: 32, y: 51, w: 11 }, chest: { x: 41, y: 48 }, hand: { x: 51, y: 32 } },
  },
  moss: {
    key: 'moss',
    body: (
      <>
        <path className="fav-b" d="M11 46 Q9 31 20 23 Q32 14 44 23 Q55 31 53 46 Q51 55 32 55 Q13 55 11 46 Z" />
        <circle className="fav-l" cx={19.5} cy={34} r={2.2} />
        <circle className="fav-l" cx={45.5} cy={38} r={1.6} />
        <circle className="fav-l" cx={41.5} cy={26.5} r={1.4} />
      </>
    ),
    face: { x: 32, y: 38, ex: 7, rx: 2.6, ry: 3.1, mouthY: 7 },
    anchors: { top: { x: 32, y: 20, w: 14 }, neck: { x: 32, y: 51, w: 14 }, chest: { x: 43, y: 48 }, hand: { x: 53, y: 29 } },
    breathe: 'squash',
  },
  nova: {
    key: 'nova',
    back: (
      <>
        <rect className="fav-s" x={9.5} y={27.5} width={5.5} height={11} rx={2.75} />
        <rect className="fav-s" x={49} y={27.5} width={5.5} height={11} rx={2.75} />
      </>
    ),
    body: (
      <>
        <rect className="fav-s" x={20} y={48.5} width={24} height={7} rx={3.5} />
        <circle className="fav-b" cx={32} cy={32} r={19.5} />
        <path className="fav-f" d="M17 30 Q17 21 32 21 Q47 21 47 30 L47 36 Q47 45 32 45 Q17 45 17 36 Z" />
        <path className="fav-kl" d="M21 28 Q22 24.5 26.5 23.5" strokeWidth={1.4} {...R} />
      </>
    ),
    face: { x: 32, y: 31.5, ex: 6.5, rx: 2.4, ry: 3, mouthY: 7, tone: 'light' },
    anchors: { top: { x: 32, y: 13, w: 19 }, neck: { x: 32, y: 51, w: 12 }, chest: { x: 40, y: 52 }, hand: { x: 53, y: 21 } },
  },
  kit: {
    key: 'kit',
    back: (
      <>
        <path className="fav-b" d="M17 28 L15 8 L30.5 20 Z" />
        <path className="fav-b" d="M47 28 L49 8 L33.5 20 Z" />
        <path className="fav-l" d="M18.5 23.5 L17.5 12.5 L26 19.5 Z" />
        <path className="fav-l" d="M45.5 23.5 L46.5 12.5 L38 19.5 Z" />
      </>
    ),
    body: (
      <>
        <rect className="fav-b" x={14} y={18} width={36} height={34} rx={14} />
        <ellipse className="fav-l" cx={32} cy={42} rx={8.5} ry={5.8} />
        <path className="fav-f" d="M30 38.4 L34 38.4 L32 40.6 Z" />
        <path className="fav-ks" d="M13 39 L19 40 M13 43 L19 42 M51 39 L45 40 M51 43 L45 42" strokeWidth={1.1} {...R} />
      </>
    ),
    face: { x: 32, y: 31.5, ex: 7.5, rx: 2.5, ry: 3.2, mouthY: 11 },
    anchors: { top: { x: 32, y: 18, w: 16 }, neck: { x: 32, y: 52, w: 12 }, chest: { x: 42, y: 48.5 }, hand: { x: 53, y: 26 } },
  },
  drift: {
    key: 'drift',
    back: (
      <g className="fav-sway">
        <path className="fav-kl" d="M16 47 Q11 48 9.5 51" strokeWidth={2.2} {...R} />
        <path className="fav-kl" d="M22 50.5 Q17 53 13 53" strokeWidth={1.8} {...R} />
      </g>
    ),
    body: (
      <>
        <path className="fav-b" d="M17 47 Q9 47 9 40 Q9 32 17.5 32 Q17 21 29 20 Q39 19 42.5 27 Q50 25 53.5 32 Q57.5 39 52.5 45 Q50.5 47 46 47 Z" />
        <path className="fav-kl" d="M20 30 Q22 24 28 23" strokeWidth={1.5} {...R} />
      </>
    ),
    face: { x: 32, y: 36, ex: 6.5, rx: 2.4, ry: 3, mouthY: 6 },
    anchors: { top: { x: 30, y: 21, w: 13 }, neck: { x: 31, y: 46, w: 13 }, chest: { x: 44, y: 41 }, hand: { x: 54, y: 26 } },
  },
  orbit: {
    key: 'orbit',
    back: (
      <g transform="rotate(-14 32 41)">
        <ellipse className="fav-kl fav-ring" cx={32} cy={41} rx={25} ry={7} strokeWidth={2.6} fill="none" />
      </g>
    ),
    body: (
      <>
        <circle className="fav-b" cx={32} cy={33} r={15.5} />
        <path className="fav-kl" d="M21.5 28 Q23.5 21.5 29.5 20" strokeWidth={1.6} {...R} />
      </>
    ),
    front: (
      <g transform="rotate(-14 32 41)">
        <path className="fav-kl fav-ring" d="M7 41 A25 7 0 0 0 57 41" strokeWidth={2.6} {...R} />
      </g>
    ),
    face: { x: 32, y: 31, ex: 6, rx: 2.4, ry: 3, mouthY: 6.5 },
    anchors: { top: { x: 32, y: 18, w: 14 }, neck: { x: 32, y: 48, w: 10 }, chest: { x: 43.5, y: 24 }, hand: { x: 52, y: 22 } },
  },
  quill: {
    key: 'quill',
    back: (
      <g className="fav-sway">
        <path className="fav-l" d="M41 28 Q45 15 52 9 Q52.5 20 45 31 Z" />
        <path className="fav-ks" d="M42 30 Q46 19 51 11" strokeWidth={1.1} {...R} />
      </g>
    ),
    body: (
      <>
        <path className="fav-b" d="M32 11 Q39 22 45 32 Q50 41 46 49 Q41 56 32 56 Q23 56 18 49 Q14 41 19 32 Q25 22 32 11 Z" />
        <path className="fav-kl" d="M22.5 37 Q22.5 31 26.5 27" strokeWidth={1.6} {...R} />
      </>
    ),
    face: { x: 32, y: 40, ex: 6, rx: 2.3, ry: 3, mouthY: 6.5 },
    anchors: { top: { x: 32, y: 26, w: 11 }, neck: { x: 32, y: 52.5, w: 11 }, chest: { x: 40.5, y: 50 }, hand: { x: 51, y: 36 } },
  },
  ember: {
    key: 'ember',
    body: (
      <>
        <path className="fav-b" d="M32 8 Q35 16 41 21 Q51 29 50 41 Q49 55 32 55 Q15 55 14 41 Q13 32 20 26 Q21 33 25 34 Q23 21 32 8 Z" />
        <g className="fav-sway">
          <path className="fav-l" d="M32 45.5 Q37 48.5 37 51 Q37 54.5 32 54.5 Q27 54.5 27 51 Q27 48.5 32 45.5 Z" />
        </g>
      </>
    ),
    face: { x: 32, y: 36.5, ex: 6.5, rx: 2.4, ry: 3, mouthY: 6 },
    anchors: { top: { x: 32, y: 23, w: 12 }, neck: { x: 32, y: 51.5, w: 12 }, chest: { x: 42, y: 47 }, hand: { x: 52, y: 30 } },
  },
  tock: {
    key: 'tock',
    back: (
      <>
        <circle className="fav-s" cx={20.5} cy={17.5} r={5} />
        <circle className="fav-s" cx={43.5} cy={17.5} r={5} />
        <rect className="fav-s" x={30.5} y={12.5} width={3} height={6} rx={1.5} />
        <path className="fav-ks" d="M23 50 L20 55.5 M41 50 L44 55.5" strokeWidth={2.6} {...R} />
      </>
    ),
    body: (
      <>
        <circle className="fav-b" cx={32} cy={35} r={18} />
        <circle className="fav-l" cx={32} cy={35} r={13.5} />
        <path className="fav-ks" d="M32 22.5 L32 24.8 M44.5 35 L42.2 35 M32 47.5 L32 45.2 M19.5 35 L21.8 35" strokeWidth={1.4} {...R} />
      </>
    ),
    face: { x: 32, y: 33, ex: 5.5, rx: 2.2, ry: 2.8, mouthY: 6 },
    anchors: { top: { x: 32, y: 17, w: 16 }, neck: { x: 32, y: 52, w: 10 }, chest: { x: 44.5, y: 47 }, hand: { x: 52, y: 24 } },
  },
};
