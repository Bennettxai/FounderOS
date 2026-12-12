/**
 * GLSL ES 3.00 for the four programs (W06-04): edges, nodes, the core
 * constellation (the node program with the rotation applied) and particles.
 *
 * Colour never appears here: every colour is a palette entry, and the
 * palette is read from tokens (palette.ts). The no-raw-colour lint covers
 * these strings like any other source.
 *
 * Uniform blocks:
 * - Frame (written once per frame, one buffer write): time (s), the
 *   transition clock (ms), ms since the hover last changed (uDim), the
 *   constellation rotation (uRot), the viewport (CSS px) and the pixel ratio.
 * - Scene (written only when the scene, palette or a transition changes):
 *   the 16-entry palette, the wheel turn, the particle start, the rotating
 *   node count, the idle-motion switch and the hover timings.
 */

const PRELUDE = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
layout(std140) uniform Frame {
  vec4 fA; // x time (s), y transition clock (ms), z ms since hover change (uDim), w constellation rotation (uRot)
  vec4 fB; // xy viewport (CSS px), z device pixel ratio, w unused
};
layout(std140) uniform Scene {
  vec4 uPalette[16];
  vec4 sA; // x wheel turn (rad), y particles start (ms), z rotating node count, w idle motion (1 or 0)
  vec4 sB; // x colour duration, y lift duration, z hover dim, w lit edge alpha
};
uniform sampler2D uNodes;
uniform sampler2D uEase;
const int TEXW = 2048;
const float TAU = 6.2831853;
vec4 texel(int i, int k) {
  int idx = i * 4 + k;
  return texelFetch(uNodes, ivec2(idx % TEXW, idx / TEXW), 0);
}
float ease(int c, float t) {
  float x = clamp(t, 0.0, 1.0) * 63.0;
  int i = int(floor(x));
  int j = min(i + 1, 63);
  return mix(texelFetch(uEase, ivec2(i, c), 0).r, texelFetch(uEase, ivec2(j, c), 0).r, x - float(i));
}
vec2 rot2(vec2 p, float a) {
  float c = cos(a);
  float s = sin(a);
  return vec2(c * p.x - s * p.y, s * p.x + c * p.y);
}
struct Node { vec2 p; float s; float a; float r; float phase; int kind; int pal; int bits; float eU; float fromA; float toA; float start; float t0; };
Node node(int i) {
  vec4 t0 = texel(i, 0);
  vec4 t1 = texel(i, 1);
  vec4 t2 = texel(i, 2);
  vec4 t3 = texel(i, 3);
  float T = fA.y;
  int c = int(t2.w + 0.5);
  float dur = max(t2.y, 0.001);
  float eT = ease(c, (T - t2.x) / dur);
  float eU = ease(c, (T - t2.x - t2.z) / dur);
  Node n;
  vec2 f = rot2(t0.xy, sA.x * eT);
  n.p = mix(f, t0.zw, eU);
  n.s = mix(t1.x, t1.y, eU);
  n.a = mix(t1.z, t1.w, eU);
  n.r = t3.x;
  n.phase = t3.z;
  int code = int(t3.w + 0.5);
  n.kind = code & 15;
  n.pal = (code >> 4) & 15;
  n.bits = code >> 8;
  n.eU = eU;
  n.fromA = t1.z;
  n.toA = t1.w;
  // W07: the transition's start, and when the node's own move starts (start plus delay).
  n.start = t2.x;
  n.t0 = t2.x + t2.z;
  // Idle drift in the shader (§6.4): a slow Lissajous, period 7 to 13 s, |offset| <= amplitude.
  if (sA.w > 0.5 && t3.y > 0.0) {
    float w = TAU / (7.0 + 6.0 * n.phase);
    float ph = n.phase * TAU;
    n.p += t3.y * 0.70710678 * vec2(sin(w * fA.x + ph), sin(w * 1.13 * fA.x + ph * 1.7));
  }
  if (i < int(sA.z + 0.5)) n.p = rot2(n.p, fA.w);
  return n;
}
// The idle drift node(i) added to its position, turned with it (W06-40): a sprite takes it back out.
vec2 idleDrift(int i, Node n) {
  vec4 t3 = texel(i, 3);
  if (!(sA.w > 0.5 && t3.y > 0.0)) return vec2(0.0);
  float w = TAU / (7.0 + 6.0 * n.phase);
  float ph = n.phase * TAU;
  vec2 d = t3.y * 0.70710678 * vec2(sin(w * fA.x + ph), sin(w * 1.13 * fA.x + ph * 1.7));
  return i < int(sA.z + 0.5) ? rot2(d, fA.w) : d;
}
vec2 toClip(vec2 p) {
  vec2 q = (p + 0.5 * fB.xy) / fB.xy * 2.0 - 1.0;
  return vec2(q.x, -q.y);
}
const vec4 OFF = vec4(2.0, 2.0, 2.0, 1.0);
`;

/** Glow strength by kind (§6.1): agents 22%, skills 10%, files 0 (18% when recent), the nucleus its own. */
const KIND_GLOW = /* glsl */ `
float kindGlow(int kind, int state) {
  if (kind == 0) return 0.6;   // nucleus
  if (kind == 1) return 0.10;  // seat ring
  if (kind == 2) return 0.22;  // agent
  if (kind == 3) return 0.12;  // "+N"
  if (kind == 4) return 0.10;  // skill
  if (kind == 5) return (state & 32) != 0 ? 0.18 : 0.0; // file
  if (kind == 6) return 0.12;  // support
  if (kind == 7) return 0.25;  // folder (constellation)
  if (kind == 8) return 0.10;  // core file
  if (kind == 9) return (state & 32) != 0 ? 0.18 : 0.06; // dive page
  return 0.2;                  // dive folder
}
`;

export const NODE_VS = (rotating: boolean) => /* glsl */ `${PRELUDE}
#define ROTATING ${rotating ? 1 : 0}
${KIND_GLOW}
layout(location = 0) in uint aState;
layout(location = 1) in vec2 aHoverFrom;
uniform int uBase;
out vec2 vLocal;
out float vR;
out float vGlow;
out vec4 vColour;
flat out int vKind;
flat out int vBits;
out float vPx;
out vec2 vBurst;
void main() {
  int i = uBase + gl_InstanceID;
  Node n = node(i);
  int st = int(aState);
  float kC = clamp(fA.z / sB.x, 0.0, 1.0);
  float kL = ease(3, fA.z / sB.y);
  float alphaMul = mix(aHoverFrom.x, (st & 4) != 0 ? sB.z : 1.0, kC);
  float lift = mix(1.0 + 0.35 * aHoverFrom.y, (st & 1) != 0 ? 1.35 : 1.0, kL);
  float r = n.r * n.s * lift;
  float glow = kindGlow(n.kind, st);
  if (sA.w > 0.5) {
    // Glow breathes 10% over 4 to 6 s, in three phase groups.
    float g = floor(n.phase * 3.0);
    glow *= 1.0 + 0.1 * sin(TAU * fA.x / (4.0 + g) + g * 2.0944);
    if (n.kind == 0) glow *= 1.0 + 0.35 * exp(-6.0 * fract(fA.x / 3.2));
  }
  float reach = n.kind == 0 ? 80.0 * n.s : (glow > 0.0 ? 3.6 * r : r);
  float ext = max(r, reach) + 1.5 / fB.z;
  vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2.0 - 1.0;
  vec4 col = uPalette[n.pal];
  float a = col.a * n.a * alphaMul;
  // W07: the growth ring burst (FLAG burst), r to 5r and 0.6 to 0 over 700 ms on --ease-enter from the node's own start.
  vBurst = vec2(0.0);
  if ((st & 64) != 0) {
    float b = (fA.y - n.t0) / 700.0;
    if (b >= 0.0 && b <= 1.0) {
      float e = ease(2, b);
      vBurst = vec2(n.r * (1.0 + 4.0 * e), 0.6 * (1.0 - e) * col.a * alphaMul);
      ext = max(ext, vBurst.x + 2.0 / fB.z);
    }
  }
  if ((r <= 0.0 || a <= 0.002) && vBurst.y <= 0.002) {
    gl_Position = OFF;
    return;
  }
  vLocal = corner * ext;
  vR = r;
  vGlow = glow;
  vKind = n.kind;
  vBits = n.bits;
  vPx = 1.0 / fB.z;
  vColour = vec4(col.rgb, a);
  gl_Position = vec4(toClip(n.p + corner * ext), 0.0, 1.0);
}
`;

export const NODE_FS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
in vec2 vLocal;
in float vR;
in float vGlow;
in vec4 vColour;
flat in int vKind;
flat in int vBits;
in float vPx;
in vec2 vBurst;
out vec4 outColour;
void main() {
  float d = length(vLocal);
  float cov;
  float rr = max(vR, 1e-3);
  if ((vBits & 1) != 0) {
    // A ring: skills (hollow, capability) and the seat's 1.5 px ring.
    float w = (vBits & 4) != 0 ? 1.5 : max(0.9, 0.36 * vR);
    cov = clamp((0.5 * w - abs(d - (vR - 0.5 * w))) / vPx + 0.5, 0.0, 1.0);
    if ((vBits & 2) != 0) cov *= step(0.0, sin(atan(vLocal.y, vLocal.x) * 6.0));
    if ((vBits & 8) != 0) cov = max(cov, 0.12 * clamp((vR - d) / vPx + 0.5, 0.0, 1.0));
  } else {
    cov = clamp((vR - d) / vPx + 0.5, 0.0, 1.0);
  }
  float g;
  if (vKind == 0) {
    // The nucleus: glowing 14 px at 60% and 34 px at 25%.
    g = vGlow * exp(-(d * d) / 196.0) + 0.25 * (vGlow / 0.6) * exp(-(d * d) / 1156.0);
  } else {
    // exp(-d^2 / sigma^2), sigma = 1.6 r.
    g = vGlow > 0.0 ? vGlow * exp(-(d * d) / (2.56 * rr * rr)) : 0.0;
  }
  // A node popping from scale 0 has no disc yet, only its burst (W07).
  float a = vR > 0.0 ? clamp(cov + g * (1.0 - cov), 0.0, 1.0) * vColour.a : 0.0;
  if (vBurst.y > 0.0) {
    // W07: the burst, a 1.2 px ring at radius vBurst.x.
    float bc = clamp((0.6 - abs(d - vBurst.x)) / vPx + 0.5, 0.0, 1.0) * vBurst.y;
    a = clamp(a + bc * (1.0 - a), 0.0, 1.0);
  }
  if (a <= 0.002) discard;
  outColour = vec4(vColour.rgb * a, a);
}
`;

export const EDGE_VS = /* glsl */ `${PRELUDE}
layout(location = 0) in uvec2 aEnds;
layout(location = 1) in vec4 aStyle; // base alpha, width, bow, code (kind | palette << 4)
layout(location = 2) in uint aEState;
layout(location = 3) in vec2 aEFrom;  // lit from, dim from
out float vAcross;
out float vHalfW;
out vec4 vColour;
out float vPx;
void main() {
  Node s = node(int(aEnds.x));
  Node t = node(int(aEnds.y));
  int k = gl_VertexID >> 1;
  float side = (gl_VertexID & 1) == 0 ? -1.0 : 1.0;
  // An edge whose end is appearing grows out from its start (the entrance's trunks drawing out).
  float grow = (t.fromA <= 0.001 && t.toA > 0.001) ? clamp(t.eU, 0.0, 1.0) : 1.0;
  // W07: a lead node's edge draws ahead of it, over 600 ms from the transition's start (--ease).
  if ((t.bits & 16) != 0 && t.fromA <= 0.001 && t.toA > 0.001) grow = ease(1, (fA.y - t.start) / 600.0);
  float u = (float(k) / 8.0) * grow;
  vec2 a = s.p;
  vec2 b = t.p;
  vec2 d = b - a;
  float len = length(d);
  vec2 nrm = len > 1e-4 ? vec2(-d.y, d.x) / len : vec2(0.0, 1.0);
  vec2 c = 0.5 * (a + b) + nrm * aStyle.z * len;
  float iu = 1.0 - u;
  vec2 p = iu * iu * a + 2.0 * iu * u * c + u * u * b;
  vec2 tg = 2.0 * iu * (c - a) + 2.0 * u * (b - c);
  vec2 nn = length(tg) > 1e-5 ? normalize(vec2(-tg.y, tg.x)) : nrm;
  float hw = 0.5 * aStyle.y;
  float pad = hw + 1.0 / fB.z;
  int st = int(aEState);
  float kC = clamp(fA.z / sB.x, 0.0, 1.0);
  float lit = mix(aEFrom.x, (st & 1) != 0 ? 1.0 : 0.0, kC);
  float dimm = mix(aEFrom.y, (st & 2) != 0 ? sB.z : 1.0, kC);
  float base = mix(aStyle.x, sB.w, lit) * dimm;
  float ends = min(s.a, grow < 1.0 ? 1.0 : t.a);
  int code = int(aStyle.w + 0.5);
  vec4 col = uPalette[(code >> 4) & 15];
  float alpha = col.a * base * ends;
  if (alpha <= 0.001 || len < 0.001) {
    gl_Position = OFF;
    return;
  }
  vAcross = side * pad;
  vHalfW = hw;
  vPx = 1.0 / fB.z;
  vColour = vec4(col.rgb, alpha);
  gl_Position = vec4(toClip(p + nn * side * pad), 0.0, 1.0);
}
`;

export const EDGE_FS = /* glsl */ `#version 300 es
precision highp float;
in float vAcross;
in float vHalfW;
in vec4 vColour;
in float vPx;
out vec4 outColour;
void main() {
  float cov = clamp((vHalfW - abs(vAcross)) / vPx + 0.5, 0.0, 1.0);
  float a = cov * vColour.a;
  if (a <= 0.002) discard;
  outColour = vec4(vColour.rgb * a, a);
}
`;

export const PARTICLE_VS = /* glsl */ `${PRELUDE}
layout(location = 0) in uvec2 aEnds;
layout(location = 1) in vec4 aP; // period (s), offset (0..1), size (px), code (palette | inward << 4)
out vec2 vLocal;
out float vR;
out vec4 vColour;
out float vPx;
void main() {
  if (aP.x == 0.0) {
    // An idle spark slot.
    gl_Position = OFF;
    return;
  }
  Node s = node(int(aEnds.x));
  Node t = node(int(aEnds.y));
  float on;
  float u;
  if (aP.x < 0.0) {
    // A spark (W06-41): once, from aP.y for -aP.x seconds on the idle clock.
    u = (fA.x - aP.y) / -aP.x;
    on = (u >= 0.0 && u <= 1.0 ? 1.0 : 0.0) * step(0.5, sA.w);
    u = clamp(u, 0.0, 1.0);
  } else {
    on = clamp((fA.y - sA.y) / 300.0, 0.0, 1.0) * step(0.5, sA.w);
    u = fract(fA.x / aP.x + aP.y);
  }
  int code = int(aP.w + 0.5);
  bool inward = (code >> 4) != 0;
  // Fade in over the first 10% of a crossing, out over the last 15%.
  float fade = smoothstep(0.0, 0.1, u) * (1.0 - smoothstep(0.85, 1.0, u));
  vec2 p = inward ? mix(t.p, s.p, u) : mix(s.p, t.p, u);
  vec4 col = uPalette[code & 15];
  float alpha = col.a * on * fade * min(s.a, t.a) * 0.9;
  float r = 0.5 * aP.z;
  if (alpha <= 0.002) {
    gl_Position = OFF;
    return;
  }
  float ext = 3.0 * r + 1.0 / fB.z;
  vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2.0 - 1.0;
  vLocal = corner * ext;
  vR = r;
  vPx = 1.0 / fB.z;
  vColour = vec4(col.rgb, alpha);
  gl_Position = vec4(toClip(p + corner * ext), 0.0, 1.0);
}
`;

export const PARTICLE_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 vLocal;
in float vR;
in vec4 vColour;
in float vPx;
out vec4 outColour;
void main() {
  float d = length(vLocal);
  float cov = clamp((vR - d) / vPx + 0.5, 0.0, 1.0);
  float g = 0.35 * exp(-(d * d) / (2.56 * vR * vR));
  float a = clamp(cov + g * (1.0 - cov), 0.0, 1.0) * vColour.a;
  if (a <= 0.002) discard;
  outColour = vec4(vColour.rgb * a, a);
}
`;

/**
 * Sprites over nodes (W05-16): the avatar atlas. One quad per sprite at its
 * node's position, scaled and faded with the node, dimmed and lifted with
 * its hover state like the node program. A sprite marked ANIMATE (bit 7)
 * steps its 4 frames on the idle clock; every other holds frame 0.
 * A sprite holds still at idle: it sits at its node's position without the
 * node's idle drift (W06-40, CR22). The dot under it still drifts (at most
 * 0.8 px for an agent); a 48 px picture resampled at a sub-pixel offset every
 * frame was the field's largest idle motion (38.6 dB without the sprites,
 * 37.9 with them drifting).
 */
export const SPRITE_VS = /* glsl */ `${PRELUDE}
layout(location = 0) in uint aNode;
layout(location = 1) in vec4 aU;
layout(location = 2) in vec4 aV;
layout(location = 3) in uint aState;
layout(location = 4) in vec2 aHoverFrom;
uniform vec4 uSprite; // x radius (CSS px), y cell width (UV), z cell height (UV), w frames per second
out vec2 vUv;
out float vA;
void main() {
  Node n = node(int(aNode));
  n.p -= idleDrift(int(aNode), n);
  int st = int(aState);
  float kC = clamp(fA.z / sB.x, 0.0, 1.0);
  float kL = ease(3, fA.z / sB.y);
  float alphaMul = mix(aHoverFrom.x, (st & 4) != 0 ? sB.z : 1.0, kC);
  float lift = mix(1.0 + 0.35 * aHoverFrom.y, (st & 1) != 0 ? 1.35 : 1.0, kL);
  float r = uSprite.x * n.s * lift;
  float a = n.a * alphaMul;
  if (r <= 0.0 || a <= 0.002) {
    gl_Position = OFF;
    return;
  }
  int f = (st & 128) != 0 && uSprite.w > 0.0 ? int(floor(fA.x * uSprite.w)) % 4 : 0;
  float u = f == 0 ? aU.x : f == 1 ? aU.y : f == 2 ? aU.z : aU.w;
  float v = f == 0 ? aV.x : f == 1 ? aV.y : f == 2 ? aV.z : aV.w;
  vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
  vUv = vec2(u, v) + corner * uSprite.yz;
  vA = a;
  gl_Position = vec4(toClip(n.p + (corner * 2.0 - 1.0) * r), 0.0, 1.0);
}
`;

export const SPRITE_FS = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uSprites;
in vec2 vUv;
in float vA;
out vec4 outColour;
void main() {
  // The atlas is uploaded premultiplied; its colours are W05's, painted from kit tokens (atlas.ts).
  if (texture(uSprites, vUv).a * vA <= 0.002) discard;
  outColour = texture(uSprites, vUv) * vA;
}
`;
