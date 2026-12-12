/**
 * The creature shader (spec/v3/workstreams/B-brain.md §6.1 to §6.6): one
 * instanced ray-cast sphere program, the one source of truth for the live
 * Brain, the creature layer and the baked atlas.
 *
 * One quad per creature. Per fragment: the unit-disc silhouette with fwidth
 * antialiasing; the normal n = (p, sqrt(1 - p.p)); wrap diffuse from a fixed
 * upper-left key light; a two-tone ambient (the body above, L - 0.06 below);
 * fake occlusion 0.85 + 0.15 n.y; a rim pow(1 - n.z, 3) in the body hue; the
 * rounded-rectangle window highlight; satin only. No halo, glow or bloom.
 *
 * The eyes are two stroke SDFs placed on the sphere at yaw +/-0.32 and pitch
 * +0.12 that slide and foreshorten with gaze; the sphere itself never rotates,
 * squashes or stretches. State (K7) lives in the eyes and the 1 px ring under
 * the body; the body colour is per creature and never depends on state.
 *
 * Every colour is a uniform or attribute resolved from a token (B-01); the
 * GLSL rule (scripts/fos/instrument/glsl-colour.mjs) keeps it that way.
 *
 * Instance attributes (one 24-float record per creature, CREATURE_FLOATS):
 *   aPos   x, y (CSS px, world), radius (CSS px), alpha
 *   aBody  body (linear sRGB), conductor (1) or worker (0)
 *   aLow   lower ambient (linear sRGB), seed (24 bit)
 *   aState state, previous state, morph start (ms), state start (ms)
 *   aGaze  from yaw, from pitch, to yaw, to pitch (radians)
 *   aMisc  gaze start (ms), ring progress (0..1, or -1 unknown), talk cadence (ms per token, 0 none), department slot
 */
import { EASE_GLSL } from '../instrument/ease';
import { AGENT_STATES, EYE, GAZE, LOD, MOTION, RIG, RING, RING_FILLS, RING_INKS } from './rig';

export const CREATURE_FLOATS = 24;
const f = (n: number) => (Number.isInteger(n) ? n.toFixed(1) : String(+n.toFixed(6)));

/** The state table as GLSL: one function per parameter, by state code. */
function table(name: string, pick: (s: (typeof AGENT_STATES)[number]) => number): string {
  const cases = AGENT_STATES.map((s, i) => `  if (s == ${i}) return ${f(pick(s))};`).join('\n');
  return `float ${name}(int s) {\n${cases}\n  return 0.0;\n}`;
}

const RIG_GLSL = [
  table('eyeK', (s) => RIG[s].eyes.k),
  table('eyeSharp', (s) => RIG[s].eyes.sharp),
  table('eyeTilt', (s) => RIG[s].eyes.tilt),
  table('eyeOpen', (s) => RIG[s].eyes.open),
  table('eyeLift', (s) => RIG[s].eyes.lift),
  table('ringFill', (s) => RING_FILLS.indexOf(RIG[s].ring.fill)),
  table('ringInk', (s) => RING_INKS.indexOf(RIG[s].ring.ink)),
  table('ringEcho', (s) => (RIG[s].ring.echo ? 1 : 0)),
  table('breathMs', (s) => RIG[s].breathe),
  table('blinks', (s) => (RIG[s].blink ? 1 : 0)),
  table('gazeOn', (s) => RIG[s].gaze),
  table('morphMs', (s) => RIG[s].morph),
].join('\n');

const HASH_GLSL = /* glsl */ `
float hash01(uint seed, uint n) {
  uint h = seed ^ (n * 0x9E3779B9u);
  h ^= h >> 16; h *= 0x7FEB352Du; h ^= h >> 15; h *= 0x846CA68Bu; h ^= h >> 16;
  return float(h) / 4294967296.0;
}
float blinkAmount(uint seed, float t) {
  float slot = ${f(MOTION.blinkSlotMs)};
  float n = floor(t / slot);
  float best = 0.0;
  for (int i = -1; i <= 0; i++) {
    float m = n + float(i);
    if (m < 0.0) continue;
    float at = m * slot + hash01(seed, uint(m)) * ${f(MOTION.blinkJitterMs)};
    float u = (t - at) / ${f(MOTION.blinkMs)};
    if (u >= 0.0 && u <= 1.0) best = max(best, 1.0 - abs(2.0 * u - 1.0));
  }
  return best;
}
`;

export const CREATURE_VS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aPos;
layout(location = 2) in vec4 aBody;
layout(location = 3) in vec4 aLow;
layout(location = 4) in vec4 aState;
layout(location = 5) in vec4 aGaze;
layout(location = 6) in vec4 aMisc;

uniform vec4 uView;   // scale, tx, ty (CSS px in the viewport), dpr
uniform vec4 uVp;     // viewport w, h (CSS px), time (ms), calm (1: still poses)
uniform vec4 uRigAdj; // eye yaw, eye pitch, stroke, half-width (sphere units; the look-dev sliders)

out vec2 vP;
flat out vec4 vEye;    // k, sharp, tilt, open
flat out vec4 vEye2;   // gaze yaw, gaze pitch, lift (rad), talk lift (sphere units)
flat out vec4 vRing;   // fill, ink, echo phase (0..1, or -1), arc start (rad)
flat out vec4 vRing2;  // arc span (rad), ring cy, department slot (0..7, 8 the Conductor), unused
flat out vec4 vLod;    // on-screen radius (CSS px), alpha, conductor, dpr
flat out vec3 vBody;
flat out vec3 vLow;

${EASE_GLSL}
${HASH_GLSL}
${RIG_GLSL}

// The quad's extent in sphere units: x0, y0 and x1, y1.
const vec2 EXT0 = vec2(-1.55, -1.95);
const vec2 EXT1 = vec2(1.55, 1.25);

void main() {
  float t = uVp.z;
  float calm = uVp.w;
  int s = int(aState.x + 0.5);
  int p = int(aState.y + 0.5);
  uint seed = uint(aLow.w + 0.5);
  float phase = hash01(seed, 7u) * 10000.0;

  // State morph (160 ms, 120 ms into error) on the one curve.
  float m = calm > 0.5 ? 1.0 : easeInstrument((t - aState.z) / morphMs(s));
  vEye = mix(vec4(eyeK(p), eyeSharp(p), eyeTilt(p), eyeOpen(p)), vec4(eyeK(s), eyeSharp(s), eyeTilt(s), eyeOpen(s)), m);
  float lift = mix(eyeLift(p), eyeLift(s), m);

  // Blink (idle only): k flattens to 0 for 90 ms on a seeded 3 to 7 s schedule.
  if (calm < 0.5 && blinks(s) > 0.5 && m >= 1.0) vEye.x *= 1.0 - blinkAmount(seed, t + phase);

  // Gaze: eased from the last target over 180 ms, clamped, held forward where the state says so.
  float g = calm > 0.5 ? 1.0 : easeInstrument((t - aMisc.x) / ${f(GAZE.ms)});
  vec2 gaze = clamp(mix(aGaze.xy, aGaze.zw, g), vec2(-${f(GAZE.clamp)}), vec2(${f(GAZE.clamp)})) * gazeOn(s);
  if (calm > 0.5) gaze = vec2(0.0);

  // Breathing: a uniform scale only.
  float bms = breathMs(s);
  float breathe = (calm < 0.5 && bms > 0.0) ? 1.0 + ${f(MOTION.breatheAmp)} * sin(6.2831853 * (t + phase) / bms) : 1.0;

  // Hops are translations (CSS px, up). needs_you: 4 px every 2,400 ms. done: one 6 px hop on entry.
  float hop = 0.0;
  float since = t - aState.w;
  if (calm < 0.5 && s == 4) {
    float u = mod(since, ${f(MOTION.needsHopEvery)});
    if (u < ${f(MOTION.needsHopMs)}) hop = ${f(MOTION.needsHopPx)} * sin(3.14159265 * u / ${f(MOTION.needsHopMs)});
  }
  if (calm < 0.5 && s == 6 && since >= 0.0 && since < ${f(MOTION.doneHopMs)}) hop = ${f(MOTION.doneHopPx)} * sin(3.14159265 * since / ${f(MOTION.doneHopMs)});

  float scale = uView.x;
  float rcss = max(aPos.z * scale * breathe, 0.01);
  // Talking: the eyes hop 1 to 2 px at the token cadence; still pose: raised 1 px.
  float talkPx = 0.0;
  if (s == 2) talkPx = calm > 0.5 ? 1.0 : (aMisc.z > 0.0 ? ${f(MOTION.talkHopPx)} * abs(sin(3.14159265 * t / aMisc.z)) : 0.0);
  vEye2 = vec4(gaze, lift, talkPx / rcss);

  // Ring: fill and ink by state; the echo; the working arc (real progress, else 90 degrees turning once per 1,200 ms).
  float echo = -1.0;
  if (ringEcho(s) > 0.5) echo = calm > 0.5 ? 0.5 : fract((t + phase) / ${f(MOTION.echoMs)});
  float arcStart = 0.0;
  float arcSpan = 1.5707963;
  if (s == 3) {
    if (aMisc.y >= 0.0) { arcStart = 0.0; arcSpan = max(aMisc.y, 0.02) * 6.2831853; }
    else arcStart = calm > 0.5 ? ${f(MOTION.arcParked)} : 6.2831853 * fract((t + phase) / ${f(MOTION.arcTurnMs)});
  }
  vRing = vec4(ringFill(s), ringInk(s), echo, arcStart);
  vRing2 = vec4(arcSpan, aBody.w > 0.5 ? ${f(RING.conductorCy)} : ${f(RING.cy)}, aMisc.w, 0.0);
  vLod = vec4(rcss, aPos.w, aBody.w, uView.w);
  vBody = aBody.rgb;
  vLow = aLow.rgb;

  // The quad: never smaller than the diamond's box (3 CSS px half-diagonal plus 1).
  float minUnits = (${f(LOD.diamondHalf)} + 1.5) / rcss;
  vec4 ext = vec4(min(EXT0, vec2(-minUnits)), max(EXT1, vec2(minUnits)));
  vec2 local = mix(ext.xy, ext.zw, aCorner);
  vP = local;
  vec2 css = aPos.xy * scale + uView.yz + vec2(local.x, -local.y) * rcss - vec2(0.0, hop);
  vec2 clip = css / uVp.xy * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
}
`;

export const CREATURE_FS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
in vec2 vP;
flat in vec4 vEye;
flat in vec4 vEye2;
flat in vec4 vRing;
flat in vec4 vRing2;
flat in vec4 vLod;
flat in vec3 vBody;
flat in vec3 vLow;

uniform vec4 uLight;   // key light direction (normalised, toward the light), wrap
uniform vec4 uShade;   // rim strength, window strength, window softness, eye stroke scale
uniform vec4 uRigAdj;  // eye yaw, eye pitch, stroke, half-width (sphere units)
uniform vec4 uEyeInk;  // eye colour (straight sRGB + alpha)
uniform vec4 uHi;      // window highlight colour (straight sRGB)
uniform vec4 uInk24;
uniform vec4 uInk56;
uniform vec4 uInk100;
uniform vec4 uSignal;
uniform vec4 uAlert;
uniform vec4 uDeptCols[9]; // department strokes 0..7 and the Conductor's ink (straight sRGB), for the diamond
uniform vec4 uVp;

out vec4 outColor;

const float SRGB_GAMMA = 2.4;
vec3 toSrgb(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(12.92 * c, 1.055 * pow(c, vec3(1.0 / SRGB_GAMMA)) - 0.055, step(0.0031308, c));
}
vec3 toLin(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(SRGB_GAMMA)), step(0.04045, c)); }

/** Premultiplied a over b. */
vec4 over(vec4 a, vec4 b) { return a + b * (1.0 - a.a); }
vec4 pm(vec4 c, float cov) { return vec4(c.rgb * c.a * cov, c.a * cov); }

float segDist(vec2 q, vec2 a, vec2 b) {
  vec2 pa = q - a, ba = b - a;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-8), 0.0, 1.0);
  return length(pa - ba * h);
}

/** The eye stroke: y = k*w*mix(1 - x^2, 1 - |x|, sharp) as a 6-segment polyline with round caps, or a dot when open. */
float eyeSdf(vec2 q, float k, float sharp, float open, float w, float stroke, float dotR) {
  float d = 1e9;
  vec2 prev = vec2(-w, 0.0);
  for (int i = 1; i <= 6; i++) {
    float x = -1.0 + float(i) / 3.0;
    float y = k * mix(1.0 - x * x, 1.0 - abs(x), sharp);
    vec2 cur = vec2(x * w, y * w);
    d = min(d, segDist(q, prev, cur));
    prev = cur;
  }
  // Centre the stroke on its own height, so a flat line and a ^ sit at the same place.
  float sd = d - stroke;
  float dd = length(q) - dotR;
  return mix(sd, dd, open);
}

float ringInkAlpha(int ink, out vec3 rgb) {
  if (ink == 0) { rgb = uInk24.rgb; return uInk24.a; }
  if (ink == 1) { rgb = uInk56.rgb; return uInk56.a; }
  if (ink == 2) { rgb = uInk100.rgb; return uInk100.a; }
  if (ink == 3) { rgb = uSignal.rgb; return uSignal.a; }
  rgb = uAlert.rgb; return uAlert.a;
}

/** Distance (device px) to an ellipse outline, and the clockwise angle from 12 o'clock. */
float ellipseDist(vec2 q, vec2 ab, float pxPerUnit, out float ang) {
  vec2 e = q / ab;
  float l = length(e);
  vec2 grad = e / (ab * max(l, 1e-5));
  ang = atan(q.x / ab.x, q.y / ab.y);
  if (ang < 0.0) ang += 6.2831853;
  return (l - 1.0) / max(length(grad), 1e-5) * pxPerUnit;
}

/** The 1 px ring under the body (§6.4), in device px coverage. */
vec4 ring(vec2 p, float pxPerUnit, float scaleUp, float alphaMul) {
  int fill = int(vRing.x + 0.5);
  int ink = int(vRing.y + 0.5);
  vec2 ab = vec2(${f(RING.rx)}, ${f(RING.ry)}) * scaleUp;
  vec2 q = p - vec2(0.0, vRing2.y);
  float ang;
  float d = ellipseDist(q, ab, pxPerUnit, ang);
  vec3 rgb;
  float a = ringInkAlpha(ink, rgb) * alphaMul;
  float line = clamp(1.0 - abs(d), 0.0, 1.0);
  if (fill == 2) {
    // solid
    float inside = clamp(0.5 - d, 0.0, 1.0);
    return pm(vec4(rgb, a), max(inside, line));
  }
  if (fill == 4) {
    // dashed: 4 on, 4 off (device px) along the outline
    float s = ang * 0.5 * (ab.x + ab.y) * pxPerUnit;
    line *= step(mod(s, 8.0), 4.0);
    return pm(vec4(rgb, a), line);
  }
  if (fill == 3) {
    // notched: a 60 degree gap at 12 o'clock
    float gap = abs(ang - 3.14159265 * (ang > 3.14159265 ? 2.0 : 0.0));
    line *= step(0.5235988, gap);
    return pm(vec4(rgb, a), line);
  }
  if (fill == 1) {
    // sweeping arc: the outline in ink-24 and the arc in this ink, 2 device px
    vec4 base = pm(uInk24, line * alphaMul);
    float rel = mod(ang - vRing.w + 6.2831853, 6.2831853);
    float arc = step(rel, vRing2.x) * clamp(1.5 - abs(d), 0.0, 1.0);
    return over(pm(vec4(rgb, a), arc), base);
  }
  return pm(vec4(rgb, a), line);
}

float sdRoundBox(vec2 q, vec2 b, float r) {
  vec2 d = abs(q) - b + r;
  return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - r;
}

void main() {
  vec2 p = vP;
  float aa = max(fwidth(p.x), 1e-5);   // sphere units per device px
  float pxPerUnit = 1.0 / aa;
  float rcss = vLod.x;
  float alpha = vLod.y;
  float band = ${f(LOD.band)};
  float wDia = 1.0 - smoothstep(${f(LOD.diamond)} - band * 0.5, ${f(LOD.diamond)} + band * 0.5, rcss);
  float wEyes = smoothstep(${f(LOD.eyes)} - band * 0.5, ${f(LOD.eyes)} + band * 0.5, rcss);
  float wRig = smoothstep(${f(LOD.rig)} - band * 0.5, ${f(LOD.rig)} + band * 0.5, rcss);
  float wWin = uShade.y * mix(0.6, 1.0, smoothstep(${f(LOD.window)} - band * 0.5, ${f(LOD.window)} + band * 0.5, rcss));

  vec4 col = vec4(0.0);

  // The ring and the talking echo, under the body (full rig only).
  if (wRig > 0.0) {
    col = ring(p, pxPerUnit, 1.0, wRig);
    if (vRing.z >= 0.0) {
      float sc = mix(1.0, ${f(MOTION.echoScale)}, vRing.z);
      vec2 ab = vec2(${f(RING.rx)}, ${f(RING.ry)}) * sc;
      float ang;
      float d = ellipseDist(p - vec2(0.0, vRing2.y), ab, pxPerUnit, ang);
      col = over(col, pm(uInk56, clamp(1.0 - abs(d), 0.0, 1.0) * (1.0 - vRing.z) * wRig));
    }
  }

  // The sphere.
  float r = length(p);
  float cov = clamp((1.0 - r) * pxPerUnit + 0.5, 0.0, 1.0);
  if (cov > 0.0 && wDia < 1.0) {
    vec2 pc = p / max(r, 1.0);
    vec3 n = vec3(pc, sqrt(max(0.0, 1.0 - dot(pc, pc))));
    vec3 L = uLight.xyz;
    float wrap = uLight.w;
    float diff = clamp((dot(n, L) + wrap) / (1.0 + wrap), 0.0, 1.0);
    vec3 amb = mix(vLow, vBody, n.y * 0.5 + 0.5);
    float occ = 0.85 + 0.15 * n.y;
    vec3 lin = amb * (0.5 + 0.5 * diff) * occ;
    lin += vBody * pow(1.0 - n.z, 3.0) * uShade.x;
    // The window highlight: a rounded rectangle seen in the reflected direction, upper left. Satin, no bloom.
    vec3 R = vec3(2.0 * n.z * n.xy, 2.0 * n.z * n.z - 1.0);
    float wd = sdRoundBox(R.xy - vec2(-0.42, 0.47), vec2(0.17, 0.1), 0.06);
    float hl = 1.0 - smoothstep(-uShade.z, uShade.z, wd);
    hl *= smoothstep(-0.2, 0.2, R.z);
    lin = mix(lin, toLin(uHi.rgb), hl * 0.62 * wWin);
    vec3 srgb = toSrgb(lin);

    // The eyes: strokes in the eye ink, flat, last.
    if (wEyes > 0.0) {
      float k = mix(${f(RIG.idle.eyes.k)}, vEye.x, wRig);
      float sharp = mix(${f(RIG.idle.eyes.sharp)}, vEye.y, wRig);
      float tilt = vEye.z * wRig;
      float open = vEye.w * wRig;
      vec2 gaze = vEye2.xy * wRig;
      float lift = vEye2.z * wRig;
      float stroke = uRigAdj.z * uShade.w;
      float halfW = uRigAdj.w;
      float eyeCov = 0.0;
      for (int i = 0; i < 2; i++) {
        float sgn = i == 0 ? -1.0 : 1.0;
        float yaw = sgn * uRigAdj.x + gaze.x;
        float pitch = uRigAdj.y + lift + gaze.y;
        float fore = cos(yaw) * cos(pitch);
        if (fore < 0.25) continue;
        vec2 c = vec2(sin(yaw) * cos(pitch), sin(pitch) + vEye2.w);
        vec2 q = p - c;
        q.x /= max(cos(yaw), 0.25);
        q.y /= max(cos(pitch), 0.25);
        float th = -sgn * tilt;
        q = mat2(cos(th), sin(th), -sin(th), cos(th)) * q;
        // Centre a bent stroke on its sagitta, so k changes the shape, not where the eye sits.
        q.y += 0.5 * vEye.x * wRig * halfW * (1.0 - open);
        float d = eyeSdf(q, k, sharp, open, halfW, stroke, ${f(EYE.dot)});
        eyeCov = max(eyeCov, clamp(0.5 - d * pxPerUnit, 0.0, 1.0) * smoothstep(0.25, 0.4, fore));
      }
      srgb = mix(srgb, uEyeInk.rgb, eyeCov * wEyes * uEyeInk.a);
    }
    vec4 body = vec4(srgb * cov, cov) * (1.0 - wDia);
    col = over(body, col);
  }

  // The agent diamond below 3 px (§4.3): a 1 px stroke in the department colour.
  if (wDia > 0.0) {
    vec2 dp = p * pxPerUnit;
    float R = ${f(LOD.diamondHalf)} * vLod.w;
    float d = (abs(dp.x) + abs(dp.y) - R) * 0.70710678;
    float line = clamp(1.0 - abs(d + 0.5), 0.0, 1.0);
    col = over(pm(uDeptCols[int(vRing2.z + 0.5)], line * wDia), col * (1.0 - wDia));
  }

  outColor = col * alpha;
}
`;
