/**
 * The Instrument prototype's stroke and shape programs (B-02 spike, the
 * prototypes of B-08 and B-09). GLSL ES 3.00, instanced, premultiplied output.
 *
 * Strokes: every line is a segment instance with a width in device px, so a
 * hairline stays 1 device px at any zoom and DPR. Axis-aligned segments are
 * snapped to the device pixel grid (odd widths on pixel centres, even widths
 * on pixel edges). A segment can draw on from its start over a duration, on
 * the one curve, for breadth-first grow.
 *
 * Shapes (§4.3): circle (skill), diamond (agent below the creature's smallest
 * zoom level), square (document), hexagon (source). Shape tells the type,
 * fill tells the state: hollow, a sweeping wedge (running), solid, notched
 * (a 60 degree gap at 12 o'clock in the signal colour), dashed. 1 device px
 * strokes at any DPR.
 *
 * Every colour arrives as an attribute or uniform resolved from a token.
 */
import { EASE_GLSL } from '../ease';

export const LINE_FLOATS = 12;
export const SHAPE_FLOATS = 12;

export const LINE_VS = /* glsl */ `#version 300 es
precision highp float;
layout(location = 0) in vec2 aCorner;  // x: 0..1 along, y: -1..1 across
layout(location = 1) in vec4 aSeg;     // x0, y0, x1, y1 (world CSS px)
layout(location = 2) in vec4 aCol;     // straight sRGB + alpha
layout(location = 3) in vec4 aSty;     // width (device px), screen space (1) or world (0), draw start (ms), draw duration (ms)
uniform vec4 uView;   // scale, tx, ty, dpr
uniform vec4 uVp;     // viewport w, h (CSS px), time (ms), unused
out float vAcross;
out float vAlong;
flat out vec4 vCol;
flat out float vWidth;
flat out float vFrac;
${EASE_GLSL}
vec2 toDev(vec2 w) {
  vec2 css = aSty.y > 0.5 ? w : w * uView.x + uView.yz;
  return css * uView.w;
}
void main() {
  float w = aSty.x;
  vec2 a = toDev(aSeg.xy);
  vec2 b = toDev(aSeg.zw);
  // Pixel-snap axis-aligned strokes: odd widths on pixel centres, even widths on pixel edges.
  float odd = mod(floor(w + 0.5), 2.0);
  float off = odd > 0.5 ? 0.5 : 0.0;
  if (abs(a.y - b.y) < 0.01) { float y = floor(a.y) + off; a.y = y; b.y = y; }
  if (abs(a.x - b.x) < 0.01) { float x = floor(a.x) + off; a.x = x; b.x = x; }
  vec2 d = b - a;
  float len = max(length(d), 1e-4);
  vec2 dir = d / len;
  vec2 nrm = vec2(-dir.y, dir.x);
  float halfW = w * 0.5 + 1.0;
  vec2 pos = mix(a, b, aCorner.x) + nrm * aCorner.y * halfW;
  vAcross = aCorner.y * halfW;
  vAlong = aCorner.x;
  vCol = aCol;
  vWidth = w;
  vFrac = aSty.w > 0.0 ? easeInstrument((uVp.z - aSty.z) / aSty.w) : 1.0;
  vec2 clip = pos / (uVp.xy * uView.w) * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
}
`;

export const LINE_FS = /* glsl */ `#version 300 es
precision highp float;
in float vAcross;
in float vAlong;
flat in vec4 vCol;
flat in float vWidth;
flat in float vFrac;
out vec4 outColor;
void main() {
  if (vAlong > vFrac) discard;
  float cov = clamp(vWidth * 0.5 + 0.5 - abs(vAcross), 0.0, 1.0);
  float a = vCol.a * cov;
  outColor = vec4(vCol.rgb * a, a);
}
`;

export const SHAPE_VS = /* glsl */ `#version 300 es
precision highp float;
layout(location = 0) in vec2 aCorner;  // -1..1
layout(location = 1) in vec4 aNode;    // x, y (world CSS px), size (CSS px), alpha
layout(location = 2) in vec4 aCol;     // stroke (straight sRGB + alpha)
layout(location = 3) in vec4 aSt;      // type, state, progress (0..1, or -1 unknown), appear start (ms)
uniform vec4 uView;   // scale, tx, ty, dpr
uniform vec4 uVp;     // viewport w, h (CSS px), time (ms), node scale
out vec2 vP;
flat out vec4 vCol;
flat out vec4 vSt;
flat out float vR;
flat out float vAlpha;
${EASE_GLSL}
void main() {
  float dpr = uView.w;
  float R = aNode.z * uVp.w * dpr;            // device px
  float appear = aSt.w > -1e8 ? easeInstrument((uVp.z - aSt.w) / 120.0) : 1.0;
  vec2 c = (aNode.xy * uView.x + uView.yz) * dpr;
  // Snap the centre so 1 px strokes land on whole device pixels.
  c = floor(c) + 0.5;
  float ext = R * 1.2 + 2.0;
  vP = aCorner * ext;
  vec2 pos = c + vP;
  vCol = aCol;
  vSt = aSt;
  vR = R;
  vAlpha = aNode.w * appear;
  vec2 clip = pos / (uVp.xy * dpr) * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
}
`;

export const SHAPE_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 vP;
flat in vec4 vCol;
flat in vec4 vSt;
flat in float vR;
flat in float vAlpha;
uniform vec4 uVp;      // viewport w, h, time (ms), node scale
uniform vec4 uSignal;  // the notch (straight sRGB + alpha)
out vec4 outColor;

float sdHex(vec2 p, float r) {
  // Pointy-top regular hexagon with circumradius r.
  const vec2 k = vec2(-0.8660254, 0.5);
  p = abs(p.yx);
  p -= 2.0 * min(dot(k, p), 0.0) * k;
  float a = r * 0.8660254;
  p -= vec2(clamp(p.x, -a * 0.57735, a * 0.57735), a);
  return length(p) * sign(p.y);
}

float sdf(int type, vec2 p, float R) {
  if (type == 0) return length(p) - R;
  if (type == 1) return (abs(p.x) + abs(p.y) - R) * 0.70710678;
  if (type == 2) { vec2 d = abs(p) - vec2(R); return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0); }
  return sdHex(p, R);
}

vec4 pm(vec4 c, float cov) { float a = c.a * cov; return vec4(c.rgb * a, a); }
vec4 over(vec4 a, vec4 b) { return a + b * (1.0 - a.a); }

void main() {
  int type = int(vSt.x + 0.5);
  int state = int(vSt.y + 0.5);
  vec2 p = vP;
  float d = sdf(type, p, vR);
  // 1 device px stroke on the inside of the edge.
  float line = clamp(1.0 - abs(d + 0.5), 0.0, 1.0);
  float inside = clamp(0.5 - d, 0.0, 1.0);
  // Clockwise from 12 o'clock (screen y grows down).
  float ang = atan(p.x, -p.y);
  if (ang < 0.0) ang += 6.2831853;
  vec4 col = vec4(0.0);
  if (state == 0) {
    col = pm(vCol, line);
  } else if (state == 1) {
    // Running: the outline, and a wedge inset 1.5 px: real progress from 12 o'clock, else 90 degrees turning once per 1,200 ms.
    float start = vSt.z >= 0.0 ? 0.0 : 6.2831853 * fract(uVp.z / 1200.0);
    float span = vSt.z >= 0.0 ? max(vSt.z, 0.03) * 6.2831853 : 1.5707963;
    float rel = mod(ang - start + 6.2831853, 6.2831853);
    float wedge = step(rel, span) * clamp(-0.5 - (d + 1.5), 0.0, 1.0);
    col = over(pm(vCol, line), pm(vCol, wedge));
  } else if (state == 2) {
    col = pm(vCol, max(inside, line));
  } else if (state == 3) {
    // Notched: a 60 degree gap at 12 o'clock, drawn in the signal colour.
    float gap = min(ang, 6.2831853 - ang);
    float inGap = 1.0 - step(0.5235988, gap);
    col = over(pm(uSignal, line * inGap), pm(vCol, line * (1.0 - inGap)));
  } else {
    // Dashed: 12 dashes around.
    float on = step(fract(ang / 6.2831853 * 12.0), 0.5);
    col = pm(vCol, line * on);
  }
  outColor = col * vAlpha;
}
`;
