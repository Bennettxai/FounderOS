import * as React from 'react';
import type { AccessoryKey, CharacterKey } from './catalog';
import { CHARACTER_DEFS, type Anchors, type Face } from './characters';

/**
 * The rig (W05 §3.1, §3.2): one SVG per avatar, built from shared parts. Every
 * state's parts are always in the tree; avatars.css shows, hides and moves
 * them from the root's data-state, so a state change is one attribute and an
 * idle avatar costs React nothing. Accessories drop below 32 px (`small`).
 *
 * No colour literals, images or fonts here (tokens.test.ts): paint classes
 * resolve to kit tokens in avatars.css, and the "z" and "!" are paths.
 */
const R = { strokeLinecap: 'round', strokeLinejoin: 'round', fill: 'none' } as const;

function Eyes({ f }: { f: Face }) {
  const glint = { r: Math.max(0.7, f.rx * 0.34), cx: f.rx * 0.32, cy: -f.ry * 0.38 };
  return (
    <g className="fav-look">
      <g className="fav-eyes">
        {[-f.ex, f.ex].map((x) => (
          <g key={x} transform={`translate(${x} 0)`}>
            <g className="fav-eye">
              <ellipse className="fav-ft" rx={f.rx} ry={f.ry} />
              <circle className="fav-glint" r={glint.r} cx={glint.cx} cy={glint.cy} />
            </g>
          </g>
        ))}
      </g>
      <g className="fav-eyes-closed">
        {[-f.ex, f.ex].map((x) => (
          <path key={x} className="fav-fts" d={`M${x - f.rx - 0.4} 0 Q${x} ${f.ry * 0.9} ${x + f.rx + 0.4} 0`} strokeWidth={1.6} {...R} />
        ))}
      </g>
    </g>
  );
}

function Brows({ f }: { f: Face }) {
  const y = -f.ry - 3;
  return (
    <g className="fav-brows">
      <path className="fav-fts" d={`M${-f.ex - 3} ${y + 1.2} L${-f.ex + 2.6} ${y - 1}`} strokeWidth={1.6} {...R} />
      <path className="fav-fts" d={`M${f.ex - 2.6} ${y - 1} L${f.ex + 3} ${y + 1.2}`} strokeWidth={1.6} {...R} />
    </g>
  );
}

/** Four talking shapes plus the smile, the worried frown and the sleepy "o". */
function Mouth({ f }: { f: Face }) {
  return (
    <g transform={`translate(0 ${f.mouthY})`}>
      <g className="fav-mouth">
        <path className="fav-m fav-m-0 fav-fts" d="M-3.6 -0.6 Q0 2.6 3.6 -0.6" strokeWidth={1.7} {...R} />
        <ellipse className="fav-m fav-m-1 fav-ft" rx={2.6} ry={1.4} />
        <ellipse className="fav-m fav-m-2 fav-ft" rx={3} ry={2.5} />
        <ellipse className="fav-m fav-m-3 fav-ft" rx={1.7} ry={2.1} />
        <path className="fav-m-frown fav-fts" d="M-3.2 1.4 Q0 -1.4 3.2 1.4" strokeWidth={1.7} {...R} />
        <ellipse className="fav-m-sleep fav-ft" rx={1.2} ry={1} />
        <path className="fav-m-flat fav-fts" d="M-2.4 0.4 L2.4 0.4" strokeWidth={1.6} {...R} />
      </g>
    </g>
  );
}

function Accessory({ kind, f, a }: { kind: AccessoryKey; f: Face; a: Anchors }) {
  const { top, neck, chest } = a;
  switch (kind) {
    case 'headset': {
      const mouth = { x: f.x + 5, y: f.y + f.mouthY + 1 };
      return (
        <g className="fav-acc" data-accessory="headset">
          <path className="fav-fs" d={`M${top.x - top.w} ${top.y + 10} Q${top.x - top.w} ${top.y - 3} ${top.x} ${top.y - 3} Q${top.x + top.w} ${top.y - 3} ${top.x + top.w} ${top.y + 10}`} strokeWidth={2.2} {...R} />
          <rect className="fav-f" x={top.x - top.w - 3} y={top.y + 7} width={6} height={10} rx={3} />
          <rect className="fav-f" x={top.x + top.w - 3} y={top.y + 7} width={6} height={10} rx={3} />
          <path className="fav-fs" d={`M${top.x + top.w} ${top.y + 15} Q${top.x + top.w - 1} ${mouth.y + 2} ${mouth.x + 2} ${mouth.y}`} strokeWidth={1.4} {...R} />
          <circle className="fav-f" cx={mouth.x + 1.5} cy={mouth.y} r={1.5} />
        </g>
      );
    }
    case 'glasses': {
      const r = Math.max(f.rx, f.ry) + 2.2;
      return (
        <g className="fav-acc" data-accessory="glasses">
          <circle className="fav-fs" cx={f.x - f.ex} cy={f.y} r={r} strokeWidth={1.5} fill="none" />
          <circle className="fav-fs" cx={f.x + f.ex} cy={f.y} r={r} strokeWidth={1.5} fill="none" />
          <path className="fav-fs" d={`M${f.x - f.ex + r} ${f.y - 0.4} Q${f.x} ${f.y - 2} ${f.x + f.ex - r} ${f.y - 0.4}`} strokeWidth={1.4} {...R} />
        </g>
      );
    }
    case 'cap': {
      const w = top.w * 0.8;
      return (
        <g className="fav-acc" data-accessory="cap">
          <path className="fav-s" d={`M${top.x - w} ${top.y + 1.5} Q${top.x - w} ${top.y - 8.5} ${top.x} ${top.y - 8.5} Q${top.x + w} ${top.y - 8.5} ${top.x + w} ${top.y + 1.5} Z`} />
          <path className="fav-s" d={`M${top.x - w * 0.3} ${top.y + 0.5} L${top.x + w * 1.35} ${top.y + 0.5} Q${top.x + w * 1.35} ${top.y + 3.5} ${top.x + w} ${top.y + 3.5} L${top.x - w * 0.3} ${top.y + 3.5} Z`} />
          <path className="fav-kl" d={`M${top.x - w + 2} ${top.y - 1.5} L${top.x + w - 2} ${top.y - 1.5}`} strokeWidth={1.2} {...R} />
          <circle className="fav-l" cx={top.x} cy={top.y - 8.5} r={1.6} />
        </g>
      );
    }
    case 'scarf': {
      const tail = neck.x + neck.w * 0.35;
      return (
        <g className="fav-acc" data-accessory="scarf">
          <path className="fav-l" d={`M${tail} ${neck.y + 1} L${tail + 2.5} ${neck.y + 9.5} L${tail + 6.5} ${neck.y + 8} L${tail + 4.5} ${neck.y + 1} Z`} />
          <rect className="fav-l" x={neck.x - neck.w} y={neck.y - 3} width={neck.w * 2} height={5.6} rx={2.8} />
          <path className="fav-ks" d={`M${neck.x - neck.w * 0.45} ${neck.y - 2.4} L${neck.x - neck.w * 0.45} ${neck.y + 2} M${neck.x + neck.w * 0.05} ${neck.y - 2.4} L${neck.x + neck.w * 0.05} ${neck.y + 2}`} strokeWidth={1.3} {...R} />
        </g>
      );
    }
    case 'badge':
      return (
        <g className="fav-acc" data-accessory="badge" transform={`translate(${chest.x} ${chest.y})`}>
          <circle className="fav-l fav-ks" r={3.5} strokeWidth={1} />
          <path className="fav-fs" d="M-1.6 0 L-0.4 1.2 L1.7 -1.2" strokeWidth={1.1} {...R} />
        </g>
      );
  }
}

function Hand({ a }: { a: Anchors }) {
  const { x, y } = a.hand;
  return (
    <g className="fav-hand">
      <path className="fav-bs" d={`M${x - 5} ${y + 11} Q${x - 1.5} ${y + 8} ${x} ${y + 3}`} strokeWidth={3.4} {...R} />
      <g className="fav-hand-pulse">
        <ellipse className="fav-b fav-fs" cx={x - 4} cy={y + 1.2} rx={1.7} ry={2.4} strokeWidth={1.1} />
        <circle className="fav-b fav-fs" cx={x} cy={y} r={4.8} strokeWidth={1.2} />
      </g>
    </g>
  );
}

/** Leaves: the only parts that fade (glass-motion.css R4). */
function Glyphs() {
  return (
    <g className="fav-glyphs">
      <g className="fav-orbit">
        <path className="fav-glyph fav-spark" d="M32 1.5 Q32.8 4.7 36 5.5 Q32.8 6.3 32 9.5 Q31.2 6.3 28 5.5 Q31.2 4.7 32 1.5 Z" />
      </g>
      <g className="fav-glyph fav-z-wrap" transform="translate(48 15)">
        <path className="fav-z fav-gs" d="M-2.4 -2.4 L2.4 -2.4 L-2.4 2.4 L2.4 2.4" strokeWidth={1.4} {...R} />
        <path className="fav-z fav-z-2 fav-gs" d="M4.6 -8.6 L7.8 -8.6 L4.6 -5.4 L7.8 -5.4" strokeWidth={1.2} {...R} />
      </g>
      <g className="fav-glyph fav-speech" transform="translate(50 11)">
        <path className="fav-g" d="M-6 -3.5 Q-6 -6.5 -3 -6.5 L5 -6.5 Q8 -6.5 8 -3.5 L8 0 Q8 3 5 3 L0 3 L-3.5 6 L-3 3 Q-6 3 -6 0 Z" />
        <circle className="fav-gi" cx={-2} cy={-1.8} r={0.9} />
        <circle className="fav-gi" cx={1} cy={-1.8} r={0.9} />
        <circle className="fav-gi" cx={4} cy={-1.8} r={0.9} />
      </g>
      <g className="fav-glyph fav-alert" transform="translate(51 12)">
        <circle className="fav-err" r={5} />
        <path className="fav-gis" d="M0 -2.6 L0 0.6" strokeWidth={1.6} {...R} />
        <circle className="fav-gi" cy={2.5} r={0.9} />
      </g>
    </g>
  );
}

export type CharacterSvgProps = {
  character: CharacterKey;
  accessory?: AccessoryKey | null;
  /** Below 32 px: no accessory (§3.1). */
  small?: boolean;
};

/** The character's SVG. Memoised: it only changes with the character or accessory, never with state. */
export const CharacterSvg = React.memo(function CharacterSvg({ character, accessory, small }: CharacterSvgProps) {
  const d = CHARACTER_DEFS[character];
  const f = d.face;
  return (
    <svg className="fav-svg" viewBox="0 0 64 64" aria-hidden="true" focusable="false" data-face-tone={f.tone ?? 'feature'}>
      <circle className="fav-dots" cx={32} cy={32} r={29.5} strokeWidth={1.4} fill="none" strokeDasharray="1.4 3.6" strokeLinecap="round" />
      <ellipse className="fav-shadow" cx={32} cy={57.5} rx={14} ry={2.4} />
      <g className="fav-figure">
        <g className="fav-bob">
          {d.back}
          <g className="fav-body">{d.body}</g>
          <g transform={`translate(${f.x} ${f.y})`}>
            <g className="fav-face">
              <Eyes f={f} />
              <Brows f={f} />
              <Mouth f={f} />
            </g>
          </g>
          {d.front}
          {accessory && !small ? <Accessory kind={accessory} f={f} a={d.anchors} /> : null}
          <Hand a={d.anchors} />
        </g>
      </g>
      <Glyphs />
    </svg>
  );
});
