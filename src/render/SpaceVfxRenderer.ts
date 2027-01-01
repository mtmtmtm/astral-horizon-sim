import * as THREE from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { GALAXY_CONSTANTS, SHIP_CONSTANTS } from '../core/constants.ts';
import { samplePlanetTerrain } from '../core/terrainMath.ts';
import { getSystemForPlanet } from '../data/galaxy.ts';
import type {
  CameraMode,
  JumpState,
  LandingTargetState,
  ManeuverNodeState,
  OrbitPathSample,
  PlanetDef,
  ShipState,
  StarSystemDef,
  Vec3,
} from '../core/types.ts';

const STAR_COUNT = 5000;
const HERO_STAR_COUNT = 60;
const ORBIT_MAX_POINTS = 1024;
const STREAK_COUNT = 650;
const DUST_COUNT = 260;
const DUST_BOX = 90;
const DUST_HALF = DUST_BOX * 0.5;
const PLUME_COUNT = 104;
const SPARK_COUNT = 48;
const WARP_RING_COUNT = 5;
const CHARGE_FILAMENT_COUNT = 96;
const CHARGE_RING_COUNT = 4;
const REENTRY_SPARK_COUNT = 140;
const REENTRY_HEAT_ON = 0.03;
const REENTRY_SPARK_ON = 0.08;
const BOW_SHOCK_RADIUS = 4.5;
const BOW_SHOCK_LENGTH = 18;
const BOW_SHOCK_LEAD = 4.2;
const SUN_DISTANCE = 28_000_000;
const STAR_RADIUS = 45_000_000;
const NEBULA_RADIUS = 50_000_000;
const LANDING_AID_AGL = 550;
const PAD_STEAM_DIST = 70;
const PAD_STEAM_AGL = 65;
const DUST_PLUME_AGL = 55;
const CONTRAIL_POINTS = 56;
const CONTRAIL_LIFE = 2.35;
const [NACELLE_X, NACELLE_Y, NACELLE_Z] = SHIP_CONSTANTS.REAR_NACELLE;
const SKY_PARENT_DIST = 20_000_000;
const SKY_MOON_DIST = 22_500_000;
const SKY_SIBLING_DIST = 30_000_000;
const SKY_COMET_DIST = 26_000_000;
const SKY_BELT_DIST = 32_000_000;
const SKY_PULSAR_DIST = 34_000_000;
const MANEUVER_MAX_POINTS = 1024;
const METEOR_COUNT = 18;
const BELT_COUNT = 420;
const LZ_BEAM_HEIGHT = 92_000;

export interface SpaceVfxExtras {
  system?: StarSystemDef;
  maneuverNode?: ManeuverNodeState | null;
  maneuverPreviewPoints?: readonly Vec3[];
  landingTarget?: LandingTargetState | null;
}

const RETICLE_CYAN = 0x38e8ff;
const RETICLE_EMERALD = 0x4be89a;
const RETICLE_AMBER = 0xffba49;
const RETICLE_CORAL = 0xff5a6e;

// Match the scene's logarithmic depth even for nearby particles and shells.
// The output chunks only transform color when drawing directly to the canvas.
const VFX_OUTPUT = /* glsl */ `
  #include <logdepthbuf_fragment>
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const NEBULA_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  #include <logdepthbuf_vertex>
}
`;

const NEBULA_FRAG = /* glsl */ `
#include <logdepthbuf_pars_fragment>
uniform float uTime;
varying vec3 vDir;

float hash(vec3 p) {
  p = fract(p * 0.3183099 + vec3(0.11, 0.17, 0.23));
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

float noise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x),
        mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
    mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x),
        mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y),
    f.z);
}

float fbm(vec3 p) {
  float s = 0.0;
  float a = 0.5;
  for (int i = 0; i < 6; i++) {
    s += a * noise(p);
    p *= 2.07;
    a *= 0.5;
  }
  return s;
}

void main() {
  vec3 d = normalize(vDir);
  vec3 galN = normalize(vec3(0.38, 0.78, 0.50));
  vec3 galC = normalize(vec3(0.72, -0.18, 0.67));
  float lat = dot(d, galN);
  float along = dot(d, galC);
  float band = exp(-lat * lat * 14.5);
  float coreBand = exp(-lat * lat * 28.0);

  float n = fbm(d * 2.6 + vec3(uTime * 0.003, 0.0, uTime * 0.0015));
  float n2 = fbm(d * 5.4 + 11.0);
  float n3 = fbm(d * 9.2 - 4.0);
  float dustLane = smoothstep(0.38, 0.72, fbm(d * 7.5 + galN * 3.0));
  float clouds = smoothstep(0.40, 0.80, n * 0.62 + n2 * 0.38);

  vec3 deep = vec3(0.002, 0.004, 0.009);
  vec3 sapphire = vec3(0.10, 0.28, 0.52);
  vec3 teal = vec3(0.08, 0.42, 0.46);
  vec3 magenta = vec3(0.46, 0.12, 0.42);
  vec3 violet = vec3(0.28, 0.10, 0.48);
  vec3 gold = vec3(1.15, 0.78, 0.38);

  vec3 outer = mix(sapphire, teal, n2);
  outer = mix(outer, mix(magenta, violet, n), smoothstep(-0.15, 0.55, n3));
  vec3 col = deep;
  col += outer * clouds * (0.065 + band * 0.16);
  col += mix(teal, magenta, n) * band * 0.065;
  col += gold * coreBand * (0.07 + 0.085 * max(along, 0.0)) * (0.65 + 0.35 * n);
  col *= 1.0 - dustLane * band * 0.62;
  col += vec3(0.04, 0.07, 0.12) * n2 * 0.07;

  gl_FragColor = vec4(col, 1.0);
` + VFX_OUTPUT;

const STAR_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute float aSize;
attribute float aPhase;
attribute float aHero;
uniform float uTime;
uniform float uScale;
varying vec3 vColor;
varying float vTwinkle;
varying float vHero;
void main() {
  vColor = color;
  vHero = aHero;
  float tw = 0.74 + 0.26 * sin(uTime * (1.15 + aPhase * 2.6) + aPhase * 6.2831853);
  vTwinkle = tw;
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  float dist = max(1.0, -mvPosition.z);
  float px = aSize * uScale / dist;
  if (aHero > 0.5) px *= 3.2;
  gl_PointSize = clamp(px, 1.0, 48.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <logdepthbuf_vertex>
}
`;

const STAR_FRAG = /* glsl */ `
#include <logdepthbuf_pars_fragment>
varying vec3 vColor;
varying float vTwinkle;
varying float vHero;
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r = length(p);
  if (r > 1.0) discard;
  float core = exp(-r * r * 10.5);
  float halo = exp(-r * r * 3.2) * 0.45;
  float spike = 0.0;
  if (vHero > 0.5) {
    float hx = exp(-abs(p.x) * 22.0) * exp(-p.y * p.y * 2.8);
    float hy = exp(-abs(p.y) * 22.0) * exp(-p.x * p.x * 2.8);
    spike = (hx + hy) * 0.85;
  }
  float lum = (core * 0.92 + halo * 0.55 + spike * 0.55) * vTwinkle;
  vec3 col = vColor * lum;
  if (vHero > 0.5) col += vec3(1.15, 1.12, 1.05) * core * 0.55;
  float alpha = clamp(lum, 0.0, 1.0);
  if (alpha < 0.02) discard;
  gl_FragColor = vec4(col, alpha);
` + VFX_OUTPUT;

const UV_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  #include <logdepthbuf_vertex>
}
`;

const SUN_FRAG = /* glsl */ `
#include <logdepthbuf_pars_fragment>
uniform vec3 uColor;
varying vec2 vUv;
void main() {
  vec2 p = vUv * 2.0 - 1.0;
  p.x *= 2.35; // Undo the wide flare quad's aspect ratio for a circular disc.
  float r = length(p);
  float disc = 1.0 - smoothstep(0.16, 0.21, r);
  float corona = exp(-r * 4.8) * 0.58;
  float glow = exp(-r * 2.6) * 0.18;
  vec2 q = vUv * 2.0 - 1.0;
  float streak = exp(-abs(q.y) * 28.0) * exp(-abs(q.x) * 1.15);
  float streakCore = exp(-abs(q.y) * 70.0) * exp(-abs(q.x) * 0.85);
  vec3 streakCol = mix(vec3(0.35, 0.85, 1.15), vec3(1.25, 0.92, 0.55), 0.45 + 0.55 * (1.0 - abs(q.x)));
  vec3 col = uColor * (disc * 2.4 + corona * 1.15) + vec3(1.15, 1.02, 0.82) * glow;
  col += streakCol * (streak * 0.21 + streakCore * 0.46);
  float alpha = clamp(disc + corona + glow + streak * 0.28 + streakCore * 0.35, 0.0, 1.0);
  if (alpha < 0.008) discard;
  gl_FragColor = vec4(col, alpha);
` + VFX_OUTPUT;

const WARP_FRAG = /* glsl */ `
#include <logdepthbuf_pars_fragment>
uniform float uIntensity;
uniform float uTime;
varying vec2 vUv;
void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  float pulse = 0.82 + 0.18 * sin(uTime * 9.0);
  float core = exp(-r * r * 32.0);
  float ring = exp(-pow(abs(r - 0.26) * 13.0, 2.0));
  float flash = exp(-r * r * 2.4) * pulse;
  vec3 col = vec3(0.95, 1.55, 2.2) * core * 1.25
    + vec3(0.35, 0.95, 1.35) * ring * 0.52
    + vec3(0.25, 0.58, 1.0) * flash * 0.28;
  float alpha = min(1.0, core + ring * 0.35 + flash * 0.22) * uIntensity;
  gl_FragColor = vec4(col, alpha);
` + VFX_OUTPUT;

const PLUME_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute float aSize;
attribute float aAlpha;
uniform float uScale;
varying float vAlpha;
void main() {
  vAlpha = aAlpha;
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = clamp(aSize * uScale / max(0.4, -mvPosition.z), 3.0, 420.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <logdepthbuf_vertex>
}
`;

const PLUME_FRAG = /* glsl */ `
#include <logdepthbuf_pars_fragment>
uniform vec3 uColor;
uniform sampler2D uMap;
varying float vAlpha;
void main() {
  vec4 tex = texture2D(uMap, gl_PointCoord);
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r = length(p);
  if (r > 1.0) discard;
  float puff = exp(-r * r * 1.85) * (0.42 + 0.58 * tex.a);
  float a = puff * vAlpha * tex.a;
  if (a < 0.01) discard;
  vec3 col = uColor * (0.78 + 0.34 * tex.r);
  gl_FragColor = vec4(col, a);
` + VFX_OUTPUT;

const SPARK_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute float aSize;
attribute float aAlpha;
uniform float uScale;
varying float vAlpha;
void main() {
  vAlpha = aAlpha;
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = clamp(aSize * uScale / max(0.4, -mvPosition.z), 1.5, 48.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <logdepthbuf_vertex>
}
`;

const SPARK_FRAG = /* glsl */ `
#include <logdepthbuf_pars_fragment>
varying float vAlpha;
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r = length(p);
  if (r > 1.0) discard;
  float core = exp(-r * r * 9.5);
  float halo = exp(-r * r * 3.1) * 0.45;
  float a = (core + halo) * vAlpha;
  if (a < 0.02) discard;
  vec3 col = mix(vec3(1.35, 0.72, 0.28), vec3(1.45, 1.28, 0.92), core);
  gl_FragColor = vec4(col, a);
` + VFX_OUTPUT;

const PLASMA_NOISE = /* glsl */ `
float hash(vec3 p) {
  p = fract(p * 0.3183099 + vec3(0.11, 0.17, 0.23));
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

float noise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x),
        mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
    mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x),
        mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y),
    f.z);
}

float fbm(vec3 p) {
  float s = 0.0;
  float a = 0.5;
  for (int i = 0; i < 5; i++) {
    s += a * noise(p);
    p *= 2.11;
    a *= 0.5;
  }
  return s;
}
`;

const FLOW_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
varying vec2 vUv;
varying vec3 vNormal;
varying vec3 vView;
void main() {
  vUv = uv;
  vNormal = normalize(normalMatrix * normal);
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  vView = -mvPosition.xyz;
  gl_Position = projectionMatrix * mvPosition;
  #include <logdepthbuf_vertex>
}
`;

const BOW_SHOCK_FRAG = /* glsl */ `
#include <logdepthbuf_pars_fragment>
uniform float uTime;
uniform float uHeat;
varying vec2 vUv;
varying vec3 vNormal;
varying vec3 vView;
${PLASMA_NOISE}
void main() {
  float t = clamp(vUv.y, 0.0, 1.0);
  float ang = vUv.x * 6.2831853;
  vec3 flow = vec3(ang * 1.7, t * 5.4 - uTime * 4.6, uTime * 0.85 + t * 2.2);
  float n = fbm(flow);
  float n2 = fbm(flow * 2.35 + vec3(3.1, -uTime * 1.8, 1.7));
  float turb = n * 0.62 + n2 * 0.38;
  float stag = exp(-t * t * 65.0);
  float shear = smoothstep(0.12, 0.95, t);
  float flicker = 0.78 + 0.22 * sin(uTime * 19.0 + n * 14.0 + ang * 3.0);

  vec3 whiteGold = vec3(2.5, 1.38, 0.48);
  vec3 amber = vec3(2.28, 1.05, 0.22);
  vec3 orange = vec3(1.95, 0.46, 0.08);
  vec3 crimson = vec3(1.62, 0.14, 0.42);
  vec3 violet = vec3(1.42, 0.28, 1.72);

  vec3 col = mix(whiteGold, amber, smoothstep(0.0, 0.22, t));
  col = mix(col, orange, smoothstep(0.18, 0.55, t));
  col = mix(col, mix(crimson, violet, n2), smoothstep(0.48, 1.0, t));
  col *= 0.72 + 0.58 * turb;
  col += whiteGold * stag * (1.25 + 0.95 * uHeat);
  col += mix(amber, violet, t) * shear * turb * 0.55;

  vec3 nrm = normalize(vNormal);
  vec3 view = normalize(vView);
  float fres = pow(max(0.0, 1.0 - abs(dot(nrm, view))), 1.55);
  col += mix(amber, violet, t) * fres * (0.7 + 0.55 * uHeat);
  col += whiteGold * fres * stag * 0.65;

  float heat = pow(max(uHeat, 0.0), 0.52);
  float body = 0.18 + stag * 0.82 + shear * (0.28 + 0.42 * turb) + fres * 0.38;
  float alpha = heat * flicker * body * (1.0 - smoothstep(0.65, 1.0, t));
  alpha = clamp(alpha, 0.0, 1.0);
  if (alpha < 0.012) discard;
  // Only the stagnation point should reach HDR. Fade the shell near the lens,
  // especially when the cockpit sits inside it at high angles of attack.
  float visibility = smoothstep(1.0, 9.0, length(vView));
  visibility *= mix(smoothstep(0.0, 0.12, t), 1.0, smoothstep(5.0, 10.0, length(vView)));
  vec3 hdr = col * (0.18 + heat * 0.22);
  gl_FragColor = vec4(hdr, alpha * visibility);
` + VFX_OUTPUT;

const WAKE_FRAG = /* glsl */ `
#include <logdepthbuf_pars_fragment>
uniform float uTime;
uniform float uHeat;
varying vec2 vUv;
varying vec3 vNormal;
varying vec3 vView;
${PLASMA_NOISE}
void main() {
  float along = clamp(vUv.y, 0.0, 1.0);
  float ang = vUv.x * 6.2831853;
  vec3 flow = vec3(ang * 2.2, along * 7.2 - uTime * 11.5, uTime * 1.4);
  float n = fbm(flow);
  float n2 = fbm(flow * 2.4 + vec3(1.4, -uTime * 2.9, 2.8));
  float turb = n * 0.58 + n2 * 0.42;
  float flicker = 0.8 + 0.2 * sin(uTime * 19.0 + n * 14.0 + along * 8.0);

  vec3 gold = vec3(2.25, 1.32, 0.42);
  vec3 orange = vec3(2.0, 0.58, 0.12);
  vec3 crimson = vec3(1.45, 0.2, 0.08);
  vec3 ember = vec3(0.82, 0.1, 0.04);
  vec3 col = mix(gold, orange, smoothstep(0.06, 0.34, along));
  col = mix(col, crimson, smoothstep(0.3, 0.7, along));
  col = mix(col, ember, smoothstep(0.65, 1.0, along));
  col *= 0.72 + 0.58 * turb;
  col += gold * (1.0 - smoothstep(0.0, 0.32, along)) * (0.35 + 0.35 * n2);

  float ndv = abs(dot(normalize(vNormal), normalize(vView)));
  float fres = pow(max(0.0, 1.0 - ndv), 1.45);
  // Soften silhouette rim so the wake never shows a hard curved shell edge.
  float edgeSoft = smoothstep(0.06, 0.44, ndv);
  col += mix(orange, crimson, along) * fres * 0.38;

  float heat = pow(max(uHeat, 0.0), 0.6);
  float fade = smoothstep(0.04, 0.26, along) * pow(1.0 - along, 1.7);
  float alpha = heat * flicker * fade * edgeSoft * (0.24 + 0.56 * turb);
  alpha = clamp(alpha, 0.0, 1.0);
  if (alpha < 0.01) discard;
  float visibility = smoothstep(2.5, 14.0, length(vView));
  float filaments = smoothstep(0.22, 0.78, turb + 0.16 * sin(ang * 11.0 + n2 * 5.0));
  gl_FragColor = vec4(col * (0.055 + heat * 0.11), alpha * visibility * filaments);
` + VFX_OUTPUT;

const PULSE_FRAG = /* glsl */ `
#include <logdepthbuf_pars_fragment>
uniform vec3 uColor;
uniform float uTime;
varying vec2 vUv;
void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  float core = exp(-r * r * 8.0);
  float ring = exp(-pow(abs(r - 0.42) * 9.0, 2.0));
  float pulse = 0.75 + 0.25 * sin(uTime * 6.0);
  vec3 col = uColor * (core * 1.8 + ring * 1.1) * pulse + vec3(1.2) * core * 0.45;
  float alpha = clamp((core + ring * 0.7) * pulse, 0.0, 1.0);
  if (alpha < 0.02) discard;
  gl_FragColor = vec4(col, alpha);
` + VFX_OUTPUT;

const VAPOR_FRAG = /* glsl */ `
#include <logdepthbuf_pars_fragment>
uniform float uTime;
uniform float uIntensity;
varying vec2 vUv;
varying vec3 vNormal;
varying vec3 vView;
${PLASMA_NOISE}
void main() {
  float t = clamp(vUv.y, 0.0, 1.0);
  float ang = vUv.x * 6.2831853;
  vec3 flow = vec3(ang * 2.1, t * 4.8 - uTime * 3.4, uTime * 0.7);
  float n = fbm(flow);
  float n2 = fbm(flow * 2.4 + vec3(2.2, -uTime * 1.6, 1.1));
  float shimmer = n * 0.58 + n2 * 0.42;
  float radial = 0.55 + 0.45 * sin(ang * 9.0 + uTime * 7.5 + shimmer * 6.0);
  float rim = smoothstep(0.08, 0.42, t) * (1.0 - smoothstep(0.72, 1.0, t));
  float disc = exp(-pow(abs(t - 0.38) * 4.6, 2.0));
  vec3 ice = vec3(1.35, 1.48, 1.62);
  vec3 white = vec3(1.55, 1.58, 1.62);
  vec3 col = mix(white, ice, shimmer) * (0.72 + 0.55 * radial);
  float fres = pow(max(0.0, 1.0 - abs(dot(normalize(vNormal), normalize(vView)))), 1.45);
  col += ice * fres * 0.55;
  float alpha = uIntensity * (0.18 + disc * 0.72 + rim * 0.38 + fres * 0.22) * (0.55 + 0.45 * shimmer);
  alpha = min(alpha * 0.32, 0.32) * smoothstep(0.4, 4.5, length(vView));
  if (alpha < 0.012) discard;
  gl_FragColor = vec4(col * 0.44, alpha);
` + VFX_OUTPUT;

const CONTRAIL_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute float aAge;
varying float vAge;
varying vec2 vUv;
void main() {
  vAge = aAge;
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  #include <logdepthbuf_vertex>
}
`;

const CONTRAIL_FRAG = /* glsl */ `
#include <logdepthbuf_pars_fragment>
uniform float uTime;
varying float vAge;
varying vec2 vUv;
void main() {
  float edge = 1.0 - abs(vUv.x * 2.0 - 1.0);
  float body = pow(max(edge, 0.0), 1.35);
  float fade = pow(max(0.0, 1.0 - vAge), 1.45);
  float silk = 0.78 + 0.22 * sin(vUv.y * 18.0 + uTime * 2.4);
  vec3 col = mix(vec3(0.72, 0.95, 1.12), vec3(1.18, 1.22, 1.28), body);
  float alpha = fade * body * silk * 0.26;
  if (alpha < 0.012) discard;
  gl_FragColor = vec4(col, alpha);
` + VFX_OUTPUT;

const SKY_BODY_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
varying vec3 vNormal;
varying vec3 vView;
void main() {
  vNormal = normalize(mat3(modelMatrix) * normal);
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  vView = -mvPosition.xyz;
  gl_Position = projectionMatrix * mvPosition;
  #include <logdepthbuf_vertex>
}
`;

const SKY_BODY_FRAG = /* glsl */ `
#include <logdepthbuf_pars_fragment>
uniform vec3 uAlbedo;
uniform vec3 uAtmo;
uniform vec3 uSunDir;
uniform float uHasAtmo;
uniform float uSeed;
uniform float uTime;
varying vec3 vNormal;
varying vec3 vView;
${PLASMA_NOISE}
void main() {
  vec3 n = normalize(vNormal);
  vec3 view = normalize(vView);
  float ndotl = dot(n, uSunDir);
  float wrap = max(0.0, ndotl * 0.82 + 0.18);
  float day = smoothstep(-0.12, 0.22, ndotl);
  float continents = fbm(n * 3.4 + vec3(uSeed));
  float grain = fbm(n * 11.0 - vec3(uSeed * 0.37, uTime * 0.01, 0.0));
  vec3 albedo = uAlbedo * (0.78 + 0.28 * continents + 0.12 * grain);
  vec3 night = albedo * vec3(0.04, 0.065, 0.12) + vec3(0.006, 0.009, 0.018);
  vec3 col = mix(night, albedo * (0.09 + 0.75 * wrap), day);
  float fres = pow(max(0.0, 1.0 - abs(dot(n, view))), 2.15);
  col += uAtmo * fres * (0.08 + 0.36 * day) * (0.35 + 0.65 * uHasAtmo);
  col += vec3(0.55, 0.72, 1.05) * fres * 0.08;
  gl_FragColor = vec4(col, 1.0);
` + VFX_OUTPUT;

const SKY_GLOW_FRAG = /* glsl */ `
#include <logdepthbuf_pars_fragment>
uniform vec3 uAtmo;
uniform vec3 uSunDir;
varying vec3 vNormal;
varying vec3 vView;
void main() {
  vec3 n = normalize(vNormal);
  vec3 view = normalize(vView);
  float fres = pow(max(0.0, 1.0 - abs(dot(n, view))), 1.65);
  float lit = 0.35 + 0.65 * smoothstep(-0.2, 0.45, dot(n, uSunDir));
  float alpha = fres * 0.38 * lit;
  if (alpha < 0.012) discard;
  gl_FragColor = vec4(uAtmo * (0.85 + 0.55 * lit), alpha);
` + VFX_OUTPUT;

const SKY_RING_FRAG = /* glsl */ `
#include <logdepthbuf_pars_fragment>
uniform vec3 uRingColor;
uniform vec3 uSunDir;
varying vec3 vNormal;
varying vec3 vView;
void main() {
  vec3 n = normalize(vNormal);
  float lit = 0.28 + 0.72 * abs(dot(n, uSunDir));
  float fres = pow(max(0.0, 1.0 - abs(dot(n, normalize(vView)))), 1.2);
  vec3 col = uRingColor * (0.35 + 0.85 * lit) + vec3(0.9, 0.86, 0.72) * fres * 0.25;
  gl_FragColor = vec4(col, 0.62);
` + VFX_OUTPUT;

const COMET_FRAG = /* glsl */ `
#include <logdepthbuf_pars_fragment>
uniform float uTime;
uniform float uKind;
varying vec2 vUv;
void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float along = clamp(vUv.y, 0.0, 1.0);
  float radial = abs(p.x);
  float fade = pow(1.0 - along, 1.35);
  float core = exp(-radial * radial * mix(18.0, 7.5, uKind));
  float haze = exp(-radial * radial * mix(5.5, 2.4, uKind));
  float flicker = 0.86 + 0.14 * sin(uTime * 3.4 + along * 9.0);
  vec3 ion = vec3(0.45, 1.15, 1.45);
  vec3 dust = vec3(1.25, 0.92, 0.42);
  vec3 coma = vec3(1.35, 1.42, 1.55);
  vec3 col = mix(coma, mix(ion, dust, uKind), along);
  float alpha = (core * 0.95 + haze * 0.42) * fade * flicker;
  if (uKind < 0.5) alpha *= 0.92;
  else alpha *= 0.78;
  if (alpha < 0.012) discard;
  gl_FragColor = vec4(col * (0.25 + core * 0.21), clamp(alpha, 0.0, 1.0));
` + VFX_OUTPUT;

const PULSAR_FRAG = /* glsl */ `
#include <logdepthbuf_pars_fragment>
uniform float uTime;
varying vec2 vUv;
void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  float spin = uTime * 7.5;
  float beam = exp(-pow(abs(p.x * cos(spin) + p.y * sin(spin)) * 14.0, 1.4));
  float core = exp(-r * r * 18.0);
  float halo = exp(-r * r * 4.2) * 0.55;
  vec3 col = vec3(0.55, 0.85, 1.45) * (core * 1.45 + halo * 0.55) + vec3(0.85, 0.55, 1.35) * beam * 0.54;
  float alpha = clamp(core + halo + beam * 0.7, 0.0, 1.0);
  if (alpha < 0.02) discard;
  gl_FragColor = vec4(col, alpha);
` + VFX_OUTPUT;

const JET_FRAG = /* glsl */ `
#include <logdepthbuf_pars_fragment>
uniform float uTime;
uniform vec3 uColor;
varying vec2 vUv;
void main() {
  float along = clamp(vUv.y, 0.0, 1.0);
  float radial = abs(vUv.x * 2.0 - 1.0);
  float body = pow(max(0.0, 1.0 - radial), 1.6) * (1.0 - along * 0.72);
  float pulse = 0.78 + 0.22 * sin(uTime * 11.0 - along * 18.0);
  float alpha = body * pulse * 0.32;
  if (alpha < 0.015) discard;
  gl_FragColor = vec4(uColor * (1.1 + (1.0 - along) * 0.8), alpha);
` + VFX_OUTPUT;

const CORONA_FRAG = /* glsl */ `
#include <logdepthbuf_pars_fragment>
uniform vec3 uColor;
uniform float uTime;
varying vec2 vUv;
void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  float ang = atan(p.y, p.x);
  float flare = 0.55 + 0.45 * sin(ang * 5.0 + uTime * 0.7) * sin(ang * 3.0 - uTime * 0.45);
  float corona = exp(-r * 4.35) * (0.55 + 0.45 * flare);
  float prominence = exp(-pow(abs(r - 0.19) * 16.0, 2.0)) * (0.35 + 0.65 * max(0.0, sin(ang * 4.0 + uTime)));
  float halo = exp(-r * 2.8) * 0.14;
  vec3 col = uColor * (corona * 0.48 + prominence * 0.38) + vec3(1.2, 0.85, 0.45) * halo;
  float alpha = clamp(corona + prominence * 0.8 + halo, 0.0, 1.0);
  if (alpha < 0.01) discard;
  gl_FragColor = vec4(col, alpha);
` + VFX_OUTPUT;

const BELT_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute float aSize;
attribute float aPhase;
uniform float uTime;
uniform float uScale;
varying float vGlint;
void main() {
  float tw = 0.35 + 0.65 * pow(0.5 + 0.5 * sin(uTime * (1.8 + aPhase * 3.4) + aPhase * 12.0), 6.0);
  vGlint = tw;
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = clamp(aSize * uScale * tw / max(1.0, -mvPosition.z), 1.0, 18.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <logdepthbuf_vertex>
}
`;

const BELT_FRAG = /* glsl */ `
#include <logdepthbuf_pars_fragment>
varying float vGlint;
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r = length(p);
  if (r > 1.0) discard;
  float core = exp(-r * r * 8.5);
  vec3 col = mix(vec3(0.72, 0.62, 0.48), vec3(1.25, 1.18, 0.95), core) * vGlint;
  float alpha = core * vGlint * 0.65;
  if (alpha < 0.03) discard;
  gl_FragColor = vec4(col, alpha);
` + VFX_OUTPUT;

const LZ_BEAM_FRAG = /* glsl */ `
#include <logdepthbuf_pars_fragment>
uniform float uTime;
varying vec2 vUv;
void main() {
  float along = clamp(vUv.y, 0.0, 1.0);
  float pulse = 0.72 + 0.28 * sin(uTime * 4.6 - along * 10.0);
  float fade = (1.0 - along) * (0.35 + 0.65 * (1.0 - along));
  vec3 col = mix(vec3(0.35, 1.25, 0.72), vec3(1.25, 0.95, 0.38), along * 0.55);
  float alpha = fade * pulse * 0.62;
  if (alpha < 0.012) discard;
  gl_FragColor = vec4(col, alpha);
` + VFX_OUTPUT;

function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function systemHasPulsar(system: StarSystemDef, planet: PlanetDef): boolean {
  if (system.sector === 'Outer Halo') return true;
  if (planet.biome === 'crystal') return true;
  const key = `${system.id} ${system.name}`.toLowerCase();
  if (key.includes('nyx') || key.includes('crystal')) return true;
  return hashString(system.id) % 100 < 35;
}

function makeManeuverBadgeTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, 512, 256);
    ctx.fillStyle = 'rgba(8, 10, 16, 0.82)';
    ctx.strokeStyle = '#ffc45a';
    ctx.lineWidth = 10;
    ctx.shadowColor = '#ffc45a';
    ctx.shadowBlur = 18;
    ctx.beginPath();
    ctx.rect(28, 58, 456, 140);
    ctx.fill();
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.fillStyle = '#ffe7b0';
    ctx.font = 'bold 64px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('MANEUVER', 256, 132);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function makeBadgeTexture(label: string, fill: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, 256, 256);
    const glow = ctx.createRadialGradient(128, 128, 70, 128, 128, 124);
    glow.addColorStop(0, 'rgba(0,0,0,0)');
    glow.addColorStop(0.72, fill);
    glow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = glow;
    ctx.globalAlpha = 0.55;
    ctx.beginPath();
    ctx.arc(128, 128, 124, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.beginPath();
    ctx.arc(128, 128, 92, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(4, 10, 18, 0.88)';
    ctx.fill();
    ctx.lineWidth = 10;
    ctx.strokeStyle = fill;
    ctx.shadowColor = fill;
    ctx.shadowBlur = 18;
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.beginPath();
    ctx.arc(128, 128, 78, 0, Math.PI * 2);
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(230, 245, 255, 0.55)';
    ctx.stroke();
    ctx.fillStyle = fill;
    ctx.font = 'bold 86px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = fill;
    ctx.shadowBlur = 12;
    ctx.fillText(label, 128, 136);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function makeAtmoEntryTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, 512, 256);
    ctx.save();
    ctx.translate(256, 128);
    ctx.rotate(Math.PI / 4);
    ctx.strokeStyle = '#ffc45a';
    ctx.lineWidth = 10;
    ctx.shadowColor = '#7af0ff';
    ctx.shadowBlur = 18;
    ctx.strokeRect(-46, -46, 92, 92);
    ctx.restore();
    ctx.beginPath();
    ctx.arc(256, 128, 78, 0, Math.PI * 2);
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(122, 240, 255, 0.85)';
    ctx.stroke();
    ctx.fillStyle = '#ffe7b0';
    ctx.font = 'bold 42px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = '#ffc45a';
    ctx.shadowBlur = 14;
    ctx.fillText('ATMO ENTRY', 256, 214);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function makeSmokeTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, 256, 256);
    const blobs: Array<[number, number, number, number]> = [
      [128, 128, 92, 0.72],
      [96, 118, 58, 0.42],
      [158, 112, 54, 0.4],
      [118, 156, 62, 0.46],
      [150, 150, 50, 0.38],
      [110, 100, 44, 0.34],
      [142, 92, 40, 0.3],
    ];
    for (const [x, y, r, a] of blobs) {
      const g = ctx.createRadialGradient(x, y, r * 0.08, x, y, r);
      g.addColorStop(0, `rgba(255,255,255,${a})`);
      g.addColorStop(0.45, `rgba(236,236,236,${a * 0.55})`);
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
    const img = ctx.getImageData(0, 0, 256, 256);
    for (let i = 0; i < img.data.length; i += 4) {
      const n = 0.82 + Math.random() * 0.18;
      img.data[i] = Math.min(255, img.data[i] * n);
      img.data[i + 1] = Math.min(255, img.data[i + 1] * n);
      img.data[i + 2] = Math.min(255, img.data[i + 2] * n);
      img.data[i + 3] = Math.min(255, img.data[i + 3] * (0.78 + Math.random() * 0.22));
    }
    ctx.putImageData(img, 0, 0);
    const fade = ctx.createRadialGradient(128, 128, 70, 128, 128, 126);
    fade.addColorStop(0, 'rgba(0,0,0,0)');
    fade.addColorStop(1, 'rgba(0,0,0,1)');
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = fade;
    ctx.fillRect(0, 0, 256, 256);
    ctx.globalCompositeOperation = 'source-over';
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  tex.premultiplyAlpha = false;
  return tex;
}

function makeGlowMaterial(color: number, opacity: number): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

function landingReticleColor(ship: ShipState): number {
  const sink = -ship.verticalSpeed;
  if (sink > 14 || ship.terrainSlopeDeg > 24) return RETICLE_CORAL;
  if (ship.distanceToPad < 32) return RETICLE_CYAN;
  if (sink <= 12 && ship.terrainSlopeDeg <= 22 && ship.horizontalSpeed <= 12) return RETICLE_EMERALD;
  return RETICLE_AMBER;
}

function stellarColor(t: number): THREE.Color {
  if (t < 0.08) return new THREE.Color(0.55, 0.72, 1.15);
  if (t < 0.22) return new THREE.Color(0.68, 0.82, 1.08);
  if (t < 0.48) return new THREE.Color(0.95, 0.97, 1.05);
  if (t < 0.7) return new THREE.Color(1.08, 1.02, 0.86);
  if (t < 0.86) return new THREE.Color(1.12, 0.84, 0.48);
  if (t < 0.95) return new THREE.Color(1.15, 0.58, 0.38);
  return new THREE.Color(1.05, 0.42, 0.55);
}

function wrapAxis(v: number, half: number): number {
  const size = half * 2;
  let x = (v + half) % size;
  if (x < 0) x += size;
  return x - half;
}

function makeLatheShell(
  segsU: number,
  segsV: number,
  sample: (t: number) => { radius: number; z: number }
): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  for (let v = 0; v <= segsV; v++) {
    const t = v / segsV;
    const { radius, z } = sample(t);
    for (let u = 0; u <= segsU; u++) {
      const a = (u / segsU) * Math.PI * 2;
      positions.push(Math.cos(a) * radius, Math.sin(a) * radius, z);
      uvs.push(u / segsU, t);
    }
  }
  const stride = segsU + 1;
  for (let v = 0; v < segsV; v++) {
    for (let u = 0; u < segsU; u++) {
      const i = v * stride + u;
      indices.push(i, i + stride, i + 1, i + 1, i + stride, i + stride + 1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function makeBowShockGeometry(): THREE.BufferGeometry {
  return makeLatheShell(56, 36, (t) => {
    const nose = Math.min(1, t / 0.22);
    const skirt = Math.max(0, (t - 0.22) / 0.78);
    const radius =
      t < 0.22
        ? BOW_SHOCK_RADIUS * 0.42 * Math.sin(nose * Math.PI * 0.5)
        : BOW_SHOCK_RADIUS * (0.42 + 0.58 * Math.pow(skirt, 0.72));
    const z = BOW_SHOCK_LEAD - t * BOW_SHOCK_LENGTH;
    return { radius: Math.max(0.04, radius), z };
  });
}

function makeWakeGeometry(): THREE.BufferGeometry {
  return makeLatheShell(44, 32, (t) => {
    // Starts seamlessly at the bow shock envelope, wraps outside the full hull,
    // and tapers gradually into a soft ionized tail far behind the stern.
    const noseRamp = Math.pow(Math.min(1, t / 0.22), 0.55);
    const body = 1.4 + 4.4 * noseRamp;
    const tailTaper = 1 - Math.pow(Math.max(0, (t - 0.24) / 0.76), 1.25) * 0.58;
    return { radius: body * tailTaper, z: -t };
  });
}

function makeVaporConeGeometry(): THREE.BufferGeometry {
  return makeLatheShell(64, 28, (t) => {
    const flare = Math.sin(Math.min(1, t * 1.08) * Math.PI);
    const radius = 0.55 + t * 7.8 + flare * 1.35;
    return { radius: Math.max(0.08, radius), z: 1.4 - t * 11.5 };
  });
}

function disposeTree(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    const mat = mesh.material;
    if (mat) {
      const mats = Array.isArray(mat) ? mat : [mat];
      for (const m of mats) {
        const anyMat = m as THREE.SpriteMaterial;
        if (anyMat.map) anyMat.map.dispose();
        m.dispose();
      }
    }
  });
}

export class SpaceVfxRenderer {
  readonly group: THREE.Group;

  private planet: PlanetDef | null = null;
  private stars: THREE.Points;
  private starUniforms: Record<string, THREE.IUniform>;
  private nebula: THREE.Mesh;
  private nebulaUniforms: Record<string, THREE.IUniform>;
  private sunSprite: THREE.Mesh;
  private sunUniforms: Record<string, THREE.IUniform>;
  private orbitLine: Line2;
  private orbitGeom: LineGeometry;
  private orbitMat: LineMaterial;
  private orbitPulse: THREE.Mesh;
  private orbitPulseUniforms: Record<string, THREE.IUniform>;
  private orbitScratch: Float32Array;
  private apSprite: THREE.Sprite;
  private peSprite: THREE.Sprite;
  private streaks: THREE.LineSegments;
  private streakPositions: Float32Array;
  private streakColors: Float32Array;
  private streakGeom: THREE.BufferGeometry;
  private streakDirs: Float32Array;
  private streakPhase: Float32Array;
  private warpCore: THREE.Mesh;
  private warpUniforms: Record<string, THREE.IUniform>;
  private warpRings: THREE.Mesh[];
  private chargeFilaments: THREE.LineSegments;
  private chargeGeom: THREE.BufferGeometry;
  private chargePositions: Float32Array;
  private chargeColors: Float32Array;
  private chargeDirs: Float32Array;
  private chargePhase: Float32Array;
  private chargeRings: THREE.Mesh[];
  private dust: THREE.LineSegments;
  private dustGeom: THREE.BufferGeometry;
  private dustPositions: Float32Array;
  private dustWorld: Float32Array;
  private plume: THREE.Points;
  private plumeGeom: THREE.BufferGeometry;
  private plumePositions: Float32Array;
  private plumeSizes: Float32Array;
  private plumeAlphas: Float32Array;
  private plumeUniforms: Record<string, THREE.IUniform>;
  private plumeMap: THREE.CanvasTexture;
  private sparks: THREE.Points;
  private sparkGeom: THREE.BufferGeometry;
  private sparkPositions: Float32Array;
  private sparkSizes: Float32Array;
  private sparkAlphas: Float32Array;
  private sparkUniforms: Record<string, THREE.IUniform>;
  private lastElapsed = 0;
  private tmpForward = new THREE.Vector3();
  private tmpRight = new THREE.Vector3();
  private tmpUp = new THREE.Vector3();
  private tmpQuat = new THREE.Quaternion();
  private tmpNormal = new THREE.Vector3();
  private tmpTangent = new THREE.Vector3();
  private tmpBitangent = new THREE.Vector3();
  private tmpZAxis = new THREE.Vector3(0, 0, 1);
  private tmpBasisMat = new THREE.Matrix4();
  private landingReticle: THREE.Group;
  private landingRingMat: THREE.MeshBasicMaterial;
  private landingInnerMat: THREE.MeshBasicMaterial;
  private landingCross: THREE.LineSegments;
  private landingCrossMat: THREE.LineBasicMaterial;
  private radarBeam: THREE.Line;
  private radarBeamGeom: THREE.BufferGeometry;
  private radarBeamPos: Float32Array;
  private radarBeamMat: THREE.LineBasicMaterial;
  private driftLine: THREE.Line;
  private driftGeom: THREE.BufferGeometry;
  private driftPos: Float32Array;
  private driftMat: THREE.LineBasicMaterial;
  private impactRing: THREE.Group;
  private impactRingMat: THREE.MeshBasicMaterial;
  private impactInnerMat: THREE.MeshBasicMaterial;
  private atmoMarker: THREE.Group;
  private atmoRingMat: THREE.MeshBasicMaterial;
  private atmoDiamond: THREE.LineLoop;
  private atmoDiamondMat: THREE.LineBasicMaterial;
  private atmoSprite: THREE.Sprite;
  private equatorGroup: THREE.Group;
  private equatorRingMat: THREE.MeshBasicMaterial;
  private equatorTickMat: THREE.LineBasicMaterial;
  private groundWash: THREE.Mesh;
  private groundWashMat: THREE.MeshBasicMaterial;
  private reentryGroup: THREE.Group;
  private bowShock: THREE.Mesh;
  private bowShockUniforms: Record<string, THREE.IUniform>;
  private plasmaWake: THREE.Mesh;
  private plasmaWakeCore: THREE.Mesh;
  private wakeUniforms: Record<string, THREE.IUniform>;
  private wakeCoreUniforms: Record<string, THREE.IUniform>;
  private reentryLight: THREE.PointLight;
  private reentrySparks: THREE.LineSegments;
  private reentrySparkGeom: THREE.BufferGeometry;
  private reentrySparkPositions: Float32Array;
  private reentrySparkColors: Float32Array;
  private reentrySparkPhase: Float32Array;
  private reentrySparkSeed: Float32Array;
  private reentryFlow = new THREE.Vector3(0, 0, -1);
  private tmpVel = new THREE.Vector3();
  private vaporCone: THREE.Mesh;
  private vaporUniforms: Record<string, THREE.IUniform>;
  private vaporFlow = new THREE.Vector3(0, 0, -1);
  private contrailMesh: THREE.Mesh;
  private contrailGeom: THREE.BufferGeometry;
  private contrailPos: Float32Array;
  private contrailAge: Float32Array;
  private contrailUv: Float32Array;
  private contrailUniforms: Record<string, THREE.IUniform>;
  private contrailWorld: Float32Array;
  private contrailStamp: Float32Array;
  private contrailHead = 0;
  private contrailFilled = 0;
  private lastContrailEmit = 0;
  private tmpNacelle = new THREE.Vector3();
  private tmpShipQuat = new THREE.Quaternion();
  private skyGroup = new THREE.Group();
  private phenomenaGroup = new THREE.Group();
  private skyPlanetId: string | null = null;
  private skySystemId: string | null = null;
  private skyBodies: Array<{
    def: PlanetDef;
    mesh: THREE.Mesh;
    glow: THREE.Mesh;
    rings: THREE.Mesh | null;
    kind: 'moon' | 'parent' | 'sibling';
    skyDist: number;
    visualRadius: number;
    uniforms: Record<string, THREE.IUniform>;
  }> = [];
  private cometGroup: THREE.Group | null = null;
  private cometUniforms: Record<string, THREE.IUniform> | null = null;
  private beltPoints: THREE.Points | null = null;
  private beltUniforms: Record<string, THREE.IUniform> | null = null;
  private meteorLines: THREE.LineSegments | null = null;
  private meteorGeom: THREE.BufferGeometry | null = null;
  private meteorPos: Float32Array | null = null;
  private meteorPhase: Float32Array | null = null;
  private meteorDir: Float32Array | null = null;
  private pulsarGroup: THREE.Group | null = null;
  private pulsarUniforms: Record<string, THREE.IUniform> | null = null;
  private coronaMesh: THREE.Mesh | null = null;
  private coronaUniforms: Record<string, THREE.IUniform> | null = null;
  private maneuverGroup: THREE.Group;
  private maneuverDiamond: THREE.LineLoop;
  private maneuverDiamondMat: THREE.LineBasicMaterial;
  private maneuverRingMat: THREE.MeshBasicMaterial;
  private maneuverSprite: THREE.Sprite;
  private maneuverLine: Line2;
  private maneuverGeom: LineGeometry;
  private maneuverMat: LineMaterial;
  private maneuverScratch: Float32Array;
  private lzGroup: THREE.Group;
  private lzRingMat: THREE.MeshBasicMaterial;
  private lzInnerMat: THREE.MeshBasicMaterial;
  private lzBeam: THREE.Mesh;
  private lzBeamUniforms: Record<string, THREE.IUniform>;
  private eclipticRadial = new THREE.Vector3();
  private eclipticEast = new THREE.Vector3();
  private eclipticNorth = new THREE.Vector3();
  private tmpHelioA = new THREE.Vector3();
  private tmpHelioB = new THREE.Vector3();

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'SpaceVfx';

    this.starUniforms = {
      uTime: { value: 0 },
      uScale: { value: 56000 },
    };
    this.stars = this.buildStarfield();
    this.group.add(this.stars);

    this.nebulaUniforms = { uTime: { value: 0 } };
    const nebulaMat = new THREE.ShaderMaterial({
      uniforms: this.nebulaUniforms,
      vertexShader: NEBULA_VERT,
      fragmentShader: NEBULA_FRAG,
      side: THREE.BackSide,
      transparent: false,
      depthWrite: false,
      depthTest: true,
    });
    this.nebula = new THREE.Mesh(new THREE.SphereGeometry(NEBULA_RADIUS, 48, 32), nebulaMat);
    this.nebula.frustumCulled = false;
    this.nebula.renderOrder = -10;
    this.group.add(this.nebula);

    this.sunUniforms = {
      uColor: { value: new THREE.Color(1, 0.96, 0.88) },
    };
    const sunMat = new THREE.ShaderMaterial({
      uniforms: this.sunUniforms,
      vertexShader: UV_VERT,
      fragmentShader: SUN_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.sunSprite = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), sunMat);
    this.sunSprite.frustumCulled = false;
    this.group.add(this.sunSprite);

    this.orbitScratch = new Float32Array(ORBIT_MAX_POINTS * 3);
    this.orbitGeom = new LineGeometry();
    this.orbitMat = new LineMaterial({
      color: 0x38e8ff,
      linewidth: 2.4,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.orbitMat.resolution.set(window.innerWidth, window.innerHeight);
    this.orbitLine = new Line2(this.orbitGeom, this.orbitMat);
    this.orbitLine.frustumCulled = false;
    this.orbitLine.visible = false;
    this.group.add(this.orbitLine);

    this.orbitPulseUniforms = {
      uColor: { value: new THREE.Color(0.45, 1.15, 1.35) },
      uTime: { value: 0 },
    };
    this.orbitPulse = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.ShaderMaterial({
        uniforms: this.orbitPulseUniforms,
        vertexShader: UV_VERT,
        fragmentShader: PULSE_FRAG,
        transparent: true,
        depthWrite: false,
        depthTest: false,
        blending: THREE.AdditiveBlending,
      })
    );
    this.orbitPulse.frustumCulled = false;
    this.orbitPulse.visible = false;
    this.group.add(this.orbitPulse);

    const apTex = makeBadgeTexture('AP', '#5af0ff');
    const peTex = makeBadgeTexture('PE', '#ffc45a');
    this.apSprite = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: apTex,
        transparent: true,
        depthTest: false,
        blending: THREE.AdditiveBlending,
      })
    );
    this.peSprite = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: peTex,
        transparent: true,
        depthTest: false,
        blending: THREE.AdditiveBlending,
      })
    );
    this.apSprite.visible = false;
    this.peSprite.visible = false;
    this.group.add(this.apSprite);
    this.group.add(this.peSprite);

    this.streakPositions = new Float32Array(STREAK_COUNT * 2 * 3);
    this.streakColors = new Float32Array(STREAK_COUNT * 2 * 3);
    this.streakDirs = new Float32Array(STREAK_COUNT * 3);
    this.streakPhase = new Float32Array(STREAK_COUNT);
    for (let i = 0; i < STREAK_COUNT; i++) {
      const u = Math.random();
      const v = Math.random();
      const theta = u * Math.PI * 2;
      const phi = Math.acos(2 * v - 1);
      this.streakDirs[i * 3] = Math.sin(phi) * Math.cos(theta);
      this.streakDirs[i * 3 + 1] = Math.sin(phi) * Math.sin(theta);
      this.streakDirs[i * 3 + 2] = Math.cos(phi);
      this.streakPhase[i] = Math.random();
      const tone = Math.random();
      let r = 0.78;
      let g = 0.9;
      let b = 1.15;
      if (tone < 0.34) {
        r = 0.45;
        g = 0.95;
        b = 1.25;
      } else if (tone < 0.62) {
        r = 0.72;
        g = 0.62;
        b = 1.2;
      } else if (tone < 0.82) {
        r = 0.95;
        g = 0.98;
        b = 1.2;
      }
      const o = i * 6;
      this.streakColors[o] = r;
      this.streakColors[o + 1] = g;
      this.streakColors[o + 2] = b;
      this.streakColors[o + 3] = r;
      this.streakColors[o + 4] = g;
      this.streakColors[o + 5] = b;
    }
    this.streakGeom = new THREE.BufferGeometry();
    this.streakGeom.setAttribute('position', new THREE.BufferAttribute(this.streakPositions, 3));
    this.streakGeom.setAttribute('color', new THREE.BufferAttribute(this.streakColors, 3));
    const streakMat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.streaks = new THREE.LineSegments(this.streakGeom, streakMat);
    this.streaks.frustumCulled = false;
    this.streaks.visible = false;
    this.group.add(this.streaks);

    this.warpUniforms = { uIntensity: { value: 0 }, uTime: { value: 0 } };
    const warpMat = new THREE.ShaderMaterial({
      uniforms: this.warpUniforms,
      vertexShader: UV_VERT,
      fragmentShader: WARP_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.warpCore = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), warpMat);
    this.warpCore.frustumCulled = false;
    this.warpCore.visible = false;
    this.group.add(this.warpCore);

    this.warpRings = [];
    for (let i = 0; i < WARP_RING_COUNT; i++) {
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(1, 0.035, 8, 48),
        new THREE.MeshBasicMaterial({
          color: i % 2 === 0 ? 0x7af0ff : 0xb8a8ff,
          transparent: true,
          opacity: 0,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        })
      );
      ring.frustumCulled = false;
      ring.visible = false;
      this.warpRings.push(ring);
      this.group.add(ring);
    }

    this.chargePositions = new Float32Array(CHARGE_FILAMENT_COUNT * 2 * 3);
    this.chargeColors = new Float32Array(CHARGE_FILAMENT_COUNT * 2 * 3);
    this.chargeDirs = new Float32Array(CHARGE_FILAMENT_COUNT * 3);
    this.chargePhase = new Float32Array(CHARGE_FILAMENT_COUNT);
    for (let i = 0; i < CHARGE_FILAMENT_COUNT; i++) {
      const u = Math.random();
      const v = Math.random();
      const theta = u * Math.PI * 2;
      const phi = Math.acos(2 * v - 1);
      this.chargeDirs[i * 3] = Math.sin(phi) * Math.cos(theta);
      this.chargeDirs[i * 3 + 1] = Math.sin(phi) * Math.sin(theta);
      this.chargeDirs[i * 3 + 2] = Math.cos(phi);
      this.chargePhase[i] = Math.random();
      const violet = i % 3 === 0;
      const r = violet ? 0.72 : 0.38;
      const g = violet ? 0.48 : 0.95;
      const b = violet ? 1.25 : 1.35;
      const o = i * 6;
      this.chargeColors[o] = r;
      this.chargeColors[o + 1] = g;
      this.chargeColors[o + 2] = b;
      this.chargeColors[o + 3] = r * 1.25;
      this.chargeColors[o + 4] = g * 1.15;
      this.chargeColors[o + 5] = b * 1.2;
    }
    this.chargeGeom = new THREE.BufferGeometry();
    this.chargeGeom.setAttribute('position', new THREE.BufferAttribute(this.chargePositions, 3));
    this.chargeGeom.setAttribute('color', new THREE.BufferAttribute(this.chargeColors, 3));
    this.chargeFilaments = new THREE.LineSegments(
      this.chargeGeom,
      new THREE.LineBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    this.chargeFilaments.frustumCulled = false;
    this.chargeFilaments.visible = false;
    this.group.add(this.chargeFilaments);

    this.chargeRings = [];
    for (let i = 0; i < CHARGE_RING_COUNT; i++) {
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(1, 0.045, 8, 56),
        new THREE.MeshBasicMaterial({
          color: i % 2 === 0 ? 0x7af0ff : 0xc4a8ff,
          transparent: true,
          opacity: 0,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        })
      );
      ring.frustumCulled = false;
      ring.visible = false;
      this.chargeRings.push(ring);
      this.group.add(ring);
    }

    this.dustWorld = new Float32Array(DUST_COUNT * 3);
    this.dustPositions = new Float32Array(DUST_COUNT * 2 * 3);
    for (let i = 0; i < DUST_COUNT; i++) {
      this.dustWorld[i * 3] = (Math.random() * 2 - 1) * DUST_HALF;
      this.dustWorld[i * 3 + 1] = (Math.random() * 2 - 1) * DUST_HALF;
      this.dustWorld[i * 3 + 2] = (Math.random() * 2 - 1) * DUST_HALF;
    }
    this.dustGeom = new THREE.BufferGeometry();
    this.dustGeom.setAttribute('position', new THREE.BufferAttribute(this.dustPositions, 3));
    this.dust = new THREE.LineSegments(
      this.dustGeom,
      new THREE.LineBasicMaterial({
        color: 0xc8e4f4,
        transparent: true,
        opacity: 0.28,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    this.dust.frustumCulled = false;
    this.dust.visible = false;
    this.group.add(this.dust);

    this.plumePositions = new Float32Array(PLUME_COUNT * 3);
    this.plumeSizes = new Float32Array(PLUME_COUNT);
    this.plumeAlphas = new Float32Array(PLUME_COUNT);
    this.plumeGeom = new THREE.BufferGeometry();
    this.plumeGeom.setAttribute('position', new THREE.BufferAttribute(this.plumePositions, 3));
    this.plumeGeom.setAttribute('aSize', new THREE.BufferAttribute(this.plumeSizes, 1));
    this.plumeGeom.setAttribute('aAlpha', new THREE.BufferAttribute(this.plumeAlphas, 1));
    this.plumeMap = makeSmokeTexture();
    this.plumeUniforms = {
      uColor: { value: new THREE.Color(0.72, 0.62, 0.48) },
      uScale: { value: 420 },
      uMap: { value: this.plumeMap },
    };
    this.plume = new THREE.Points(
      this.plumeGeom,
      new THREE.ShaderMaterial({
        uniforms: this.plumeUniforms,
        vertexShader: PLUME_VERT,
        fragmentShader: PLUME_FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.NormalBlending,
      })
    );
    this.plume.frustumCulled = false;
    this.plume.visible = false;
    this.group.add(this.plume);

    this.sparkPositions = new Float32Array(SPARK_COUNT * 3);
    this.sparkSizes = new Float32Array(SPARK_COUNT);
    this.sparkAlphas = new Float32Array(SPARK_COUNT);
    this.sparkGeom = new THREE.BufferGeometry();
    this.sparkGeom.setAttribute('position', new THREE.BufferAttribute(this.sparkPositions, 3));
    this.sparkGeom.setAttribute('aSize', new THREE.BufferAttribute(this.sparkSizes, 1));
    this.sparkGeom.setAttribute('aAlpha', new THREE.BufferAttribute(this.sparkAlphas, 1));
    this.sparkUniforms = { uScale: { value: 420 } };
    this.sparks = new THREE.Points(
      this.sparkGeom,
      new THREE.ShaderMaterial({
        uniforms: this.sparkUniforms,
        vertexShader: SPARK_VERT,
        fragmentShader: SPARK_FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
    );
    this.sparks.frustumCulled = false;
    this.sparks.visible = false;
    this.group.add(this.sparks);

    this.landingRingMat = makeGlowMaterial(RETICLE_CYAN, 0.92);
    this.landingInnerMat = makeGlowMaterial(RETICLE_CYAN, 0.78);
    this.landingCrossMat = new THREE.LineBasicMaterial({
      color: RETICLE_CYAN,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.landingReticle = new THREE.Group();
    this.landingReticle.frustumCulled = false;
    this.landingReticle.visible = false;
    const outerRing = new THREE.Mesh(new THREE.RingGeometry(5.4, 6.15, 64), this.landingRingMat);
    const innerRing = new THREE.Mesh(new THREE.RingGeometry(2.15, 2.55, 48), this.landingInnerMat);
    const crossGeom = new THREE.BufferGeometry();
    crossGeom.setAttribute(
      'position',
      new THREE.BufferAttribute(
        new Float32Array([
          -3.4, 0, 0, 3.4, 0, 0,
          0, -3.4, 0, 0, 3.4, 0,
          -0.55, 0, 0, 0.55, 0, 0,
          0, -0.55, 0, 0, 0.55, 0,
        ]),
        3
      )
    );
    this.landingCross = new THREE.LineSegments(crossGeom, this.landingCrossMat);
    this.landingReticle.add(outerRing, innerRing, this.landingCross);
    this.group.add(this.landingReticle);

    this.radarBeamPos = new Float32Array(6);
    this.radarBeamGeom = new THREE.BufferGeometry();
    this.radarBeamGeom.setAttribute('position', new THREE.BufferAttribute(this.radarBeamPos, 3));
    this.radarBeamMat = new THREE.LineBasicMaterial({
      color: RETICLE_CYAN,
      transparent: true,
      opacity: 0.45,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.radarBeam = new THREE.Line(this.radarBeamGeom, this.radarBeamMat);
    this.radarBeam.frustumCulled = false;
    this.radarBeam.visible = false;
    this.group.add(this.radarBeam);

    this.driftPos = new Float32Array(6);
    this.driftGeom = new THREE.BufferGeometry();
    this.driftGeom.setAttribute('position', new THREE.BufferAttribute(this.driftPos, 3));
    this.driftMat = new THREE.LineBasicMaterial({
      color: RETICLE_CYAN,
      transparent: true,
      opacity: 0.88,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.driftLine = new THREE.Line(this.driftGeom, this.driftMat);
    this.driftLine.frustumCulled = false;
    this.driftLine.visible = false;
    this.group.add(this.driftLine);

    this.impactRingMat = makeGlowMaterial(0xff8a4a, 0.9);
    this.impactInnerMat = makeGlowMaterial(0xff5a6e, 0.72);
    this.impactRing = new THREE.Group();
    this.impactRing.frustumCulled = false;
    this.impactRing.visible = false;
    this.impactRing.add(
      new THREE.Mesh(new THREE.RingGeometry(0.78, 1.0, 64), this.impactRingMat),
      new THREE.Mesh(new THREE.RingGeometry(0.28, 0.4, 40), this.impactInnerMat)
    );
    this.group.add(this.impactRing);

    this.atmoRingMat = makeGlowMaterial(0xffc45a, 0.82);
    this.atmoDiamondMat = new THREE.LineBasicMaterial({
      color: 0x7af0ff,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const diamondGeom = new THREE.BufferGeometry();
    diamondGeom.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array([0, 1, 0, 1, 0, 0, 0, -1, 0, -1, 0, 0]), 3)
    );
    this.atmoDiamond = new THREE.LineLoop(diamondGeom, this.atmoDiamondMat);
    this.atmoSprite = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: makeAtmoEntryTexture(),
        transparent: true,
        depthTest: false,
        blending: THREE.AdditiveBlending,
      })
    );
    this.atmoMarker = new THREE.Group();
    this.atmoMarker.frustumCulled = false;
    this.atmoMarker.visible = false;
    this.atmoMarker.add(
      new THREE.Mesh(new THREE.RingGeometry(0.62, 0.82, 40), this.atmoRingMat),
      this.atmoDiamond,
      this.atmoSprite
    );
    this.group.add(this.atmoMarker);

    this.equatorRingMat = makeGlowMaterial(0x6ec8d8, 0.22);
    this.equatorTickMat = new THREE.LineBasicMaterial({
      color: 0x8aa8b8,
      transparent: true,
      opacity: 0.38,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.equatorGroup = new THREE.Group();
    this.equatorGroup.frustumCulled = false;
    this.equatorGroup.visible = false;
    const equatorRing = new THREE.Mesh(new THREE.RingGeometry(0.992, 1.008, 192), this.equatorRingMat);
    equatorRing.rotation.x = Math.PI / 2;
    const tickPos: number[] = [];
    for (let deg = 0; deg < 360; deg += 10) {
      const rad = (deg * Math.PI) / 180;
      const major = deg % 90 === 0;
      const mid = deg % 30 === 0;
      const inner = major ? 0.955 : mid ? 0.972 : 0.984;
      const outer = major ? 1.055 : mid ? 1.032 : 1.018;
      const c = Math.cos(rad);
      const s = Math.sin(rad);
      tickPos.push(c * inner, 0, s * inner, c * outer, 0, s * outer);
    }
    const tickGeom = new THREE.BufferGeometry();
    tickGeom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(tickPos), 3));
    this.equatorGroup.add(equatorRing, new THREE.LineSegments(tickGeom, this.equatorTickMat));
    this.group.add(this.equatorGroup);

    this.groundWashMat = makeGlowMaterial(0xffd9a0, 0.0);
    this.groundWash = new THREE.Mesh(new THREE.RingGeometry(1.4, 3.6, 48), this.groundWashMat);
    this.groundWash.frustumCulled = false;
    this.groundWash.visible = false;
    this.group.add(this.groundWash);

    this.reentryGroup = new THREE.Group();
    this.reentryGroup.name = 'ReentryPlasma';
    this.reentryGroup.frustumCulled = false;
    this.reentryGroup.visible = false;

    this.bowShockUniforms = {
      uTime: { value: 0 },
      uHeat: { value: 0 },
    };
    this.bowShock = new THREE.Mesh(
      makeBowShockGeometry(),
      new THREE.ShaderMaterial({
        uniforms: this.bowShockUniforms,
        vertexShader: FLOW_VERT,
        fragmentShader: BOW_SHOCK_FRAG,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
      })
    );
    this.bowShock.frustumCulled = false;
    this.bowShock.renderOrder = 4;
    this.reentryGroup.add(this.bowShock);

    this.wakeUniforms = {
      uTime: { value: 0 },
      uHeat: { value: 0 },
    };
    this.wakeCoreUniforms = {
      uTime: { value: 0 },
      uHeat: { value: 0 },
    };
    const wakeMat = new THREE.ShaderMaterial({
      uniforms: this.wakeUniforms,
      vertexShader: FLOW_VERT,
      fragmentShader: WAKE_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    const wakeCoreMat = new THREE.ShaderMaterial({
      uniforms: this.wakeCoreUniforms,
      vertexShader: FLOW_VERT,
      fragmentShader: WAKE_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    this.plasmaWake = new THREE.Mesh(makeWakeGeometry(), wakeMat);
    this.plasmaWake.frustumCulled = false;
    this.plasmaWake.renderOrder = 3;
    this.plasmaWakeCore = new THREE.Mesh(makeWakeGeometry(), wakeCoreMat);
    this.plasmaWakeCore.frustumCulled = false;
    this.plasmaWakeCore.renderOrder = 3;
    this.reentryGroup.add(this.plasmaWake, this.plasmaWakeCore);

    this.reentryLight = new THREE.PointLight(0xffb24a, 0, 72, 1.6);
    this.reentryLight.castShadow = false;
    this.reentryGroup.add(this.reentryLight);

    this.reentrySparkPositions = new Float32Array(REENTRY_SPARK_COUNT * 2 * 3);
    this.reentrySparkColors = new Float32Array(REENTRY_SPARK_COUNT * 2 * 3);
    this.reentrySparkPhase = new Float32Array(REENTRY_SPARK_COUNT);
    this.reentrySparkSeed = new Float32Array(REENTRY_SPARK_COUNT * 3);
    for (let i = 0; i < REENTRY_SPARK_COUNT; i++) {
      this.reentrySparkPhase[i] = Math.random();
      this.reentrySparkSeed[i * 3] = Math.random() * Math.PI * 2;
      this.reentrySparkSeed[i * 3 + 1] = 0.55 + Math.random() * 6.4;
      this.reentrySparkSeed[i * 3 + 2] = Math.random();
      const hot = Math.random();
      const r = 1.45 + hot * 0.35;
      const g = 0.72 + hot * 0.55;
      const b = 0.28 + hot * 0.62;
      const o = i * 6;
      this.reentrySparkColors[o] = r;
      this.reentrySparkColors[o + 1] = g;
      this.reentrySparkColors[o + 2] = b;
      this.reentrySparkColors[o + 3] = r * 1.15;
      this.reentrySparkColors[o + 4] = g * 1.12;
      this.reentrySparkColors[o + 5] = b * 1.05;
    }
    this.reentrySparkGeom = new THREE.BufferGeometry();
    this.reentrySparkGeom.setAttribute('position', new THREE.BufferAttribute(this.reentrySparkPositions, 3));
    this.reentrySparkGeom.setAttribute('color', new THREE.BufferAttribute(this.reentrySparkColors, 3));
    this.reentrySparks = new THREE.LineSegments(
      this.reentrySparkGeom,
      new THREE.LineBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        depthTest: true,
      })
    );
    this.reentrySparks.frustumCulled = false;
    this.reentrySparks.renderOrder = 5;
    this.reentrySparks.visible = false;
    this.reentryGroup.add(this.reentrySparks);
    this.group.add(this.reentryGroup);

    this.vaporUniforms = {
      uTime: { value: 0 },
      uIntensity: { value: 0 },
    };
    this.vaporCone = new THREE.Mesh(
      makeVaporConeGeometry(),
      new THREE.ShaderMaterial({
        uniforms: this.vaporUniforms,
        vertexShader: FLOW_VERT,
        fragmentShader: VAPOR_FRAG,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.NormalBlending,
      })
    );
    this.vaporCone.frustumCulled = false;
    this.vaporCone.renderOrder = 4;
    this.vaporCone.visible = false;
    this.group.add(this.vaporCone);

    const ribbonVerts = 2 * CONTRAIL_POINTS * 2;
    this.contrailPos = new Float32Array(ribbonVerts * 3);
    this.contrailAge = new Float32Array(ribbonVerts);
    this.contrailUv = new Float32Array(ribbonVerts * 2);
    this.contrailWorld = new Float32Array(2 * CONTRAIL_POINTS * 3);
    this.contrailStamp = new Float32Array(CONTRAIL_POINTS);
    const indices: number[] = [];
    for (let trail = 0; trail < 2; trail++) {
      const base = trail * CONTRAIL_POINTS * 2;
      for (let i = 0; i < CONTRAIL_POINTS - 1; i++) {
        const a = base + i * 2;
        indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
    this.contrailGeom = new THREE.BufferGeometry();
    this.contrailGeom.setAttribute('position', new THREE.BufferAttribute(this.contrailPos, 3));
    this.contrailGeom.setAttribute('aAge', new THREE.BufferAttribute(this.contrailAge, 1));
    this.contrailGeom.setAttribute('uv', new THREE.BufferAttribute(this.contrailUv, 2));
    this.contrailGeom.setIndex(indices);
    this.contrailUniforms = { uTime: { value: 0 } };
    this.contrailMesh = new THREE.Mesh(
      this.contrailGeom,
      new THREE.ShaderMaterial({
        uniforms: this.contrailUniforms,
        vertexShader: CONTRAIL_VERT,
        fragmentShader: CONTRAIL_FRAG,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
      })
    );
    this.contrailMesh.frustumCulled = false;
    this.contrailMesh.renderOrder = 3;
    this.contrailMesh.visible = false;
    this.group.add(this.contrailMesh);

    this.skyGroup.name = 'SolarSystemSky';
    this.skyGroup.frustumCulled = false;
    this.phenomenaGroup.name = 'SpacePhenomena';
    this.phenomenaGroup.frustumCulled = false;
    this.group.add(this.skyGroup, this.phenomenaGroup);

    this.coronaUniforms = {
      uColor: { value: new THREE.Color(1, 0.92, 0.72) },
      uTime: { value: 0 },
    };
    this.coronaMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.ShaderMaterial({
        uniforms: this.coronaUniforms,
        vertexShader: UV_VERT,
        fragmentShader: CORONA_FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
    );
    this.coronaMesh.frustumCulled = false;
    this.coronaMesh.renderOrder = -7;
    this.group.add(this.coronaMesh);

    this.maneuverScratch = new Float32Array(MANEUVER_MAX_POINTS * 3);
    this.maneuverGeom = new LineGeometry();
    this.maneuverMat = new LineMaterial({
      color: 0xffc45a,
      linewidth: 2.8,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      dashed: true,
      dashSize: 1,
      gapSize: 0.55,
    });
    this.maneuverMat.resolution.set(window.innerWidth, window.innerHeight);
    this.maneuverLine = new Line2(this.maneuverGeom, this.maneuverMat);
    this.maneuverLine.frustumCulled = false;
    this.maneuverLine.visible = false;
    this.group.add(this.maneuverLine);

    this.maneuverDiamondMat = new THREE.LineBasicMaterial({
      color: 0xffc45a,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: false,
    });
    this.maneuverRingMat = makeGlowMaterial(0xffc45a, 0.88);
    const maneuverDiamondGeom = new THREE.BufferGeometry();
    maneuverDiamondGeom.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array([0, 1.15, 0, 1.15, 0, 0, 0, -1.15, 0, -1.15, 0, 0]), 3)
    );
    this.maneuverDiamond = new THREE.LineLoop(maneuverDiamondGeom, this.maneuverDiamondMat);
    this.maneuverSprite = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: makeManeuverBadgeTexture(),
        transparent: true,
        depthTest: false,
        blending: THREE.AdditiveBlending,
      })
    );
    this.maneuverGroup = new THREE.Group();
    this.maneuverGroup.frustumCulled = false;
    this.maneuverGroup.visible = false;
    this.maneuverGroup.add(
      new THREE.Mesh(new THREE.RingGeometry(0.72, 0.98, 48), this.maneuverRingMat),
      this.maneuverDiamond,
      this.maneuverSprite
    );
    this.group.add(this.maneuverGroup);

    this.lzRingMat = makeGlowMaterial(0x4be89a, 0.9);
    this.lzInnerMat = makeGlowMaterial(0xffc45a, 0.78);
    this.lzBeamUniforms = { uTime: { value: 0 } };
    this.lzBeam = new THREE.Mesh(
      new THREE.CylinderGeometry(1, 1.35, 1, 20, 1, true),
      new THREE.ShaderMaterial({
        uniforms: this.lzBeamUniforms,
        vertexShader: UV_VERT,
        fragmentShader: LZ_BEAM_FRAG,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
      })
    );
    this.lzGroup = new THREE.Group();
    this.lzGroup.frustumCulled = false;
    this.lzGroup.visible = false;
    const lzReticle = new THREE.Group();
    lzReticle.add(
      new THREE.Mesh(new THREE.RingGeometry(0.78, 1.0, 64), this.lzRingMat),
      new THREE.Mesh(new THREE.RingGeometry(0.28, 0.42, 40), this.lzInnerMat)
    );
    this.lzGroup.add(lzReticle, this.lzBeam);
    this.group.add(this.lzGroup);
  }

  setPlanet(planet: PlanetDef): void {
    this.planet = planet;
    const star = planet.palette.star;
    this.sunUniforms.uColor.value.setRGB(star[0], star[1], star[2]);
    if (this.coronaUniforms) {
      this.coronaUniforms.uColor.value.setRGB(star[0], star[1] * 0.92, star[2] * 0.72);
    }
    const mid = planet.palette.mid;
    this.plumeUniforms.uColor.value.setRGB(
      mid[0] * 0.85 + 0.18,
      mid[1] * 0.85 + 0.16,
      mid[2] * 0.85 + 0.14
    );
    this.rebuildSky(planet, getSystemForPlanet(planet.id));
  }

  update(
    planet: PlanetDef,
    ship: ShipState,
    orbitPath: OrbitPathSample,
    jump: JumpState,
    cameraWorldPos: Vec3,
    cameraMode: CameraMode,
    elapsedTime: number,
    extras?: SpaceVfxExtras
  ): void {
    if (!this.planet || this.planet.id !== planet.id) {
      this.setPlanet(planet);
    }
    const system = extras?.system ?? getSystemForPlanet(planet.id);
    if (this.skyPlanetId !== planet.id || this.skySystemId !== system.id) {
      this.rebuildSky(planet, system);
    }

    const dt = THREE.MathUtils.clamp(elapsedTime - this.lastElapsed, 0, 0.05);
    this.lastElapsed = elapsedTime;

    const scale = Math.max(240, window.innerHeight * 0.5);
    this.starUniforms.uTime.value = elapsedTime;
    this.starUniforms.uScale.value = scale * (STAR_RADIUS / 820);
    this.plumeUniforms.uScale.value = scale;
    this.sparkUniforms.uScale.value = scale;
    this.nebulaUniforms.uTime.value = elapsedTime;
    this.stars.rotation.y = elapsedTime * 0.002;
    this.nebula.rotation.y = elapsedTime * 0.0012;
    this.orbitMat.resolution.set(window.innerWidth, window.innerHeight);

    const sun = planet.sunDir;
    this.sunSprite.position.set(
      sun.x * SUN_DISTANCE - cameraWorldPos.x,
      sun.y * SUN_DISTANCE - cameraWorldPos.y,
      sun.z * SUN_DISTANCE - cameraWorldPos.z
    );
    const sunDist = this.sunSprite.position.length();
    const sunScale = sunDist * 0.085;
    this.sunSprite.scale.set(sunScale * 2.35, sunScale, 1);
    this.sunSprite.lookAt(0, 0, 0);
    this.sunSprite.visible = jump.tunnelIntensity <= 0.01;
    if (this.coronaMesh && this.coronaUniforms) {
      this.coronaMesh.position.copy(this.sunSprite.position);
      this.coronaMesh.scale.set(sunScale * 2.6, sunScale * 2.6, 1);
      this.coronaMesh.lookAt(0, 0, 0);
      this.coronaUniforms.uTime.value = elapsedTime;
      this.coronaMesh.visible = jump.tunnelIntensity <= 0.01;
    }

    this.updateSkyBodies(planet, system, cameraWorldPos, jump, elapsedTime);
    this.updatePhenomena(planet, system, cameraWorldPos, jump, elapsedTime);
    this.updateManeuverNode(ship, cameraWorldPos, cameraMode, jump, elapsedTime, extras);
    this.updateLandingTargetBeacon(planet, cameraWorldPos, jump, elapsedTime, extras);

    // Ballistic arcs are misleading during wing-borne flight. Keep the full
    // prediction in orbital view, and preserve warnings during steep descents.
    const cruising = planet.id === GALAXY_CONSTANTS.HOMEWORLD_ID && cameraMode !== 'ORBITAL'
      && ship.altitudeAGL < 10000 && ship.horizontalSpeed > 35 && ship.verticalSpeed > -30
      && !ship.gearDeployed && !ship.autoLandAssist && !ship.landed;
    if (cruising) {
      this.orbitLine.visible = this.orbitPulse.visible = false;
      this.apSprite.visible = this.peSprite.visible = false;
      this.impactRing.visible = this.atmoMarker.visible = false;
      this.hideLandingAids();
    } else {
      this.updateOrbit(orbitPath, ship, cameraWorldPos, cameraMode, elapsedTime);
      this.updateLandingAids(planet, ship, cameraWorldPos, jump, elapsedTime);
      this.updateImpactMarkers(orbitPath, ship, cameraWorldPos, jump, elapsedTime);
    }
    this.updateEquatorRing(planet, cameraWorldPos, cameraMode, jump);
    this.updateJump(ship, jump, cameraWorldPos, cameraMode, elapsedTime);
    this.updateDust(ship, cameraWorldPos, jump, dt);
    this.updatePlume(planet, ship, cameraWorldPos, jump, elapsedTime);
    this.updateReentry(planet, ship, jump, cameraWorldPos, cameraMode, elapsedTime, dt);
    this.updateVaporCone(planet, ship, jump, cameraWorldPos, cameraMode, elapsedTime, dt);
    this.updateContrails(planet, ship, jump, cameraWorldPos, elapsedTime);
  }

  dispose(): void {
    this.clearSky();
    disposeTree(this.group);
    this.plumeMap.dispose();
    this.group.clear();
  }

  private buildStarfield(): THREE.Points {
    const positions = new Float32Array(STAR_COUNT * 3);
    const colors = new Float32Array(STAR_COUNT * 3);
    const sizes = new Float32Array(STAR_COUNT);
    const phases = new Float32Array(STAR_COUNT);
    const heroes = new Float32Array(STAR_COUNT);
    const radius = STAR_RADIUS;
    for (let i = 0; i < STAR_COUNT; i++) {
      const u = Math.random();
      const v = Math.random();
      const theta = u * Math.PI * 2;
      const phi = Math.acos(2 * v - 1);
      const r = radius * (0.92 + Math.random() * 0.08);
      positions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      positions[i * 3 + 1] = r * Math.sin(phi) * Math.sin(theta);
      positions[i * 3 + 2] = r * Math.cos(phi);
      const col = stellarColor(Math.random());
      const mag = 0.62 + Math.random() * 0.5;
      colors[i * 3] = col.r * mag;
      colors[i * 3 + 1] = col.g * mag;
      colors[i * 3 + 2] = col.b * mag;
      const hero = i < HERO_STAR_COUNT;
      heroes[i] = hero ? 1 : 0;
      sizes[i] = hero ? 2.8 + Math.random() * 2.4 : 0.85 + Math.random() * 1.35;
      phases[i] = Math.random();
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    geo.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
    geo.setAttribute('aHero', new THREE.BufferAttribute(heroes, 1));
    const mat = new THREE.ShaderMaterial({
      uniforms: this.starUniforms,
      vertexShader: STAR_VERT,
      fragmentShader: STAR_FRAG,
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
    });
    const pts = new THREE.Points(geo, mat);
    pts.frustumCulled = false;
    pts.renderOrder = -9;
    return pts;
  }

  private updateOrbit(
    orbitPath: OrbitPathSample,
    ship: ShipState,
    cameraWorldPos: Vec3,
    cameraMode: CameraMode,
    elapsedTime: number
  ): void {
    const pts = orbitPath.points;
    const count = Math.min(pts.length, ORBIT_MAX_POINTS);
    if (count < 2 || ship.landed) {
      this.orbitLine.visible = false;
      this.orbitPulse.visible = false;
      this.apSprite.visible = false;
      this.peSprite.visible = false;
      return;
    }

    this.orbitLine.visible = true;
    for (let i = 0; i < count; i++) {
      const p = pts[i];
      this.orbitScratch[i * 3] = p.x - cameraWorldPos.x;
      this.orbitScratch[i * 3 + 1] = p.y - cameraWorldPos.y;
      this.orbitScratch[i * 3 + 2] = p.z - cameraWorldPos.z;
    }
    this.orbitGeom.setPositions(this.orbitScratch.subarray(0, count * 3));

    if (orbitPath.impactsSurface) {
      this.orbitMat.color.set(0xff5c72);
      this.orbitPulseUniforms.uColor.value.setRGB(1.25, 0.42, 0.52);
    } else if (orbitPath.isEscape) {
      this.orbitMat.color.set(0xffbb45);
      this.orbitPulseUniforms.uColor.value.setRGB(1.25, 0.92, 0.38);
    } else {
      this.orbitMat.color.set(0x38e8ff);
      this.orbitPulseUniforms.uColor.value.setRGB(0.42, 1.15, 1.35);
    }

    const travel = (elapsedTime * 0.085) % 1;
    const f = travel * (count - 1);
    const i0 = Math.min(count - 2, Math.floor(f));
    const t = f - i0;
    const ax = this.orbitScratch[i0 * 3];
    const ay = this.orbitScratch[i0 * 3 + 1];
    const az = this.orbitScratch[i0 * 3 + 2];
    const bx = this.orbitScratch[(i0 + 1) * 3];
    const by = this.orbitScratch[(i0 + 1) * 3 + 1];
    const bz = this.orbitScratch[(i0 + 1) * 3 + 2];
    const px = ax + (bx - ax) * t;
    const py = ay + (by - ay) * t;
    const pz = az + (bz - az) * t;
    this.orbitPulse.position.set(px, py, pz);
    const dist = Math.hypot(px, py, pz);
    // A fixed minimum in metres can put a screen-sized additive quad inside
    // the cockpit. Keep the projected area of path markers distance-independent.
    const pulseScale = dist * 0.028;
    this.orbitPulse.scale.set(pulseScale, pulseScale, 1);
    this.orbitPulse.lookAt(0, 0, 0);
    this.orbitPulseUniforms.uTime.value = elapsedTime;
    this.orbitPulse.visible = dist > 0.2;

    void cameraMode;
    this.placeMarker(this.apSprite, orbitPath.apoapsisPoint, cameraWorldPos, !ship.landed);
    this.placeMarker(this.peSprite, orbitPath.periapsisPoint, cameraWorldPos, !ship.landed);
  }

  private placeMarker(sprite: THREE.Sprite, point: Vec3 | null, cameraWorldPos: Vec3, show: boolean): void {
    if (!show || !point) {
      sprite.visible = false;
      return;
    }
    const x = point.x - cameraWorldPos.x;
    const y = point.y - cameraWorldPos.y;
    const z = point.z - cameraWorldPos.z;
    sprite.position.set(x, y, z);
    const dist = Math.hypot(x, y, z);
    const scale = dist * 0.048;
    sprite.scale.set(scale, scale, 1);
    sprite.visible = true;
  }

  private updateJump(
    ship: ShipState,
    jump: JumpState,
    cameraWorldPos: Vec3,
    cameraMode: CameraMode,
    elapsedTime: number
  ): void {
    const intensity = THREE.MathUtils.clamp(jump.tunnelIntensity, 0, 1);
    const charging = jump.phase === 'CHARGING';
    const tunneling = jump.phase === 'JUMPING' || jump.phase === 'ARRIVING';
    const tunnelActive = tunneling && intensity > 0.01;
    this.streaks.visible = tunnelActive;
    this.warpCore.visible = tunnelActive;
    for (const ring of this.warpRings) ring.visible = tunnelActive;
    this.chargeFilaments.visible = charging;
    for (const ring of this.chargeRings) ring.visible = charging;
    const streakMat = this.streaks.material as THREE.LineBasicMaterial;
    streakMat.opacity = intensity * 0.47;
    this.warpUniforms.uIntensity.value = intensity;
    this.warpUniforms.uTime.value = elapsedTime;

    this.tmpQuat.set(ship.orientation.x, ship.orientation.y, ship.orientation.z, ship.orientation.w);
    this.tmpForward.set(0, 0, -1).applyQuaternion(this.tmpQuat);
    this.tmpUp.set(0, 1, 0).applyQuaternion(this.tmpQuat);
    this.tmpRight.set(1, 0, 0).applyQuaternion(this.tmpQuat);

    const originX = cameraMode === 'COCKPIT' ? 0 : ship.position.x - cameraWorldPos.x;
    const originY = cameraMode === 'COCKPIT' ? 0 : ship.position.y - cameraWorldPos.y;
    const originZ = cameraMode === 'COCKPIT' ? 0 : ship.position.z - cameraWorldPos.z;

    if (charging) {
      this.updateWarpCharge(originX, originY, originZ, jump.phaseProgress, elapsedTime);
    } else {
      (this.chargeFilaments.material as THREE.LineBasicMaterial).opacity = 0;
    }

    if (!tunnelActive) return;

    const speed = 22 + intensity * 110;
    const length = 5 + intensity * 46;

    for (let i = 0; i < STREAK_COUNT; i++) {
      const dx = this.streakDirs[i * 3];
      const dy = this.streakDirs[i * 3 + 1];
      const dz = this.streakDirs[i * 3 + 2];
      const radial = 5 + (i % 19) * 1.22;
      const travel = ((this.streakPhase[i] + elapsedTime * speed * 0.08) % 1) * 78;
      const along = -24 + travel;
      const px = originX + this.tmpRight.x * dx * radial + this.tmpUp.x * dy * radial + this.tmpForward.x * (along + dz * 4);
      const py = originY + this.tmpRight.y * dx * radial + this.tmpUp.y * dy * radial + this.tmpForward.y * (along + dz * 4);
      const pz = originZ + this.tmpRight.z * dx * radial + this.tmpUp.z * dy * radial + this.tmpForward.z * (along + dz * 4);
      const qx = px + this.tmpForward.x * length;
      const qy = py + this.tmpForward.y * length;
      const qz = pz + this.tmpForward.z * length;
      const o = i * 6;
      this.streakPositions[o] = px;
      this.streakPositions[o + 1] = py;
      this.streakPositions[o + 2] = pz;
      this.streakPositions[o + 3] = qx;
      this.streakPositions[o + 4] = qy;
      this.streakPositions[o + 5] = qz;
    }
    const attr = this.streakGeom.getAttribute('position') as THREE.BufferAttribute;
    attr.needsUpdate = true;

    this.warpCore.position.set(
      originX + this.tmpForward.x * 18,
      originY + this.tmpForward.y * 18,
      originZ + this.tmpForward.z * 18
    );
    const coreScale = 10 + intensity * 16;
    this.warpCore.scale.set(coreScale, coreScale, 1);
    this.warpCore.lookAt(0, 0, 0);

    this.tmpQuat.setFromUnitVectors(new THREE.Vector3(0, 0, 1), this.tmpForward);
    for (let i = 0; i < WARP_RING_COUNT; i++) {
      const ring = this.warpRings[i];
      const travel = ((elapsedTime * (0.55 + intensity * 1.4) + i / WARP_RING_COUNT) % 1);
      const along = -8 + travel * 46;
      const pulse = 0.7 + 0.3 * Math.sin(elapsedTime * 7.0 + i);
      const radius = (3.2 + i * 0.55 + intensity * 4.5) * pulse;
      ring.position.set(
        originX + this.tmpForward.x * along,
        originY + this.tmpForward.y * along,
        originZ + this.tmpForward.z * along
      );
      ring.quaternion.copy(this.tmpQuat);
      ring.scale.set(radius, radius, radius);
      const mat = ring.material as THREE.MeshBasicMaterial;
      mat.opacity = intensity * (0.28 + 0.45 * (1.0 - Math.abs(travel - 0.5) * 1.4));
    }
  }

  private updateWarpCharge(
    originX: number,
    originY: number,
    originZ: number,
    phaseProgress: number,
    elapsedTime: number
  ): void {
    const p = THREE.MathUtils.clamp(phaseProgress, 0, 1);
    const pull = p * p * (3 - 2 * p);
    const aftX = originX - this.tmpForward.x * 4.6;
    const aftY = originY - this.tmpForward.y * 4.6;
    const aftZ = originZ - this.tmpForward.z * 4.6;
    const filamentMat = this.chargeFilaments.material as THREE.LineBasicMaterial;
    filamentMat.opacity = 0.28 + pull * 0.7;

    for (let i = 0; i < CHARGE_FILAMENT_COUNT; i++) {
      const dx = this.chargeDirs[i * 3];
      const dy = this.chargeDirs[i * 3 + 1];
      const dz = this.chargeDirs[i * 3 + 2];
      const swirl = elapsedTime * (1.6 + pull * 3.4) + this.chargePhase[i] * Math.PI * 2;
      const cs = Math.cos(swirl);
      const sn = Math.sin(swirl);
      const rx = dx * cs - dy * sn;
      const ry = dx * sn + dy * cs;
      const rz = dz;
      const outer = 35 * (1 - pull * 0.82) + 4 * (1 - pull);
      const inner = 1.4 + (1 - pull) * 3.2;
      const travel = (this.chargePhase[i] + elapsedTime * (0.55 + pull * 1.4)) % 1;
      const radius = THREE.MathUtils.lerp(outer, inner, travel * (0.35 + pull * 0.65));
      const px =
        originX + this.tmpRight.x * rx * radius + this.tmpUp.x * ry * radius + this.tmpForward.x * rz * radius * 0.72;
      const py =
        originY + this.tmpRight.y * rx * radius + this.tmpUp.y * ry * radius + this.tmpForward.y * rz * radius * 0.72;
      const pz =
        originZ + this.tmpRight.z * rx * radius + this.tmpUp.z * ry * radius + this.tmpForward.z * rz * radius * 0.72;
      const qx = THREE.MathUtils.lerp(px, aftX, 0.28 + pull * 0.55);
      const qy = THREE.MathUtils.lerp(py, aftY, 0.28 + pull * 0.55);
      const qz = THREE.MathUtils.lerp(pz, aftZ, 0.28 + pull * 0.55);
      const o = i * 6;
      this.chargePositions[o] = px;
      this.chargePositions[o + 1] = py;
      this.chargePositions[o + 2] = pz;
      this.chargePositions[o + 3] = qx;
      this.chargePositions[o + 4] = qy;
      this.chargePositions[o + 5] = qz;
    }
    (this.chargeGeom.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;

    this.tmpQuat.setFromUnitVectors(this.tmpZAxis, this.tmpForward);
    for (let i = 0; i < CHARGE_RING_COUNT; i++) {
      const ring = this.chargeRings[i];
      const peak = Math.pow(p, 1.35);
      const pulse = 0.78 + 0.22 * Math.sin(elapsedTime * (6.5 + peak * 8) + i * 1.3);
      const radius = (4.2 + i * 1.8 + peak * (10 + i * 3.4)) * pulse;
      ring.position.set(originX, originY, originZ);
      ring.quaternion.copy(this.tmpQuat);
      ring.scale.set(radius, radius, radius);
      const mat = ring.material as THREE.MeshBasicMaterial;
      mat.opacity = (0.12 + peak * 0.78) * (0.55 + 0.45 * pulse) * (1 - i * 0.12);
    }
  }

  private updateDust(_ship: ShipState, _cameraWorldPos: Vec3, _jump: JumpState, _dt: number): void {
    // White speed lines are disabled outside of Space Jump warping (handled by hyperspace streaks).
    this.dust.visible = false;
    void wrapAxis;
  }

  private hideLandingAids(): void {
    this.landingReticle.visible = false;
    this.radarBeam.visible = false;
    this.driftLine.visible = false;
  }

  private orientFlush(obj: THREE.Object3D, nx: number, ny: number, nz: number): void {
    this.tmpNormal.set(nx, ny, nz);
    if (this.tmpNormal.lengthSq() < 1e-10) this.tmpNormal.set(0, 1, 0);
    this.tmpNormal.normalize();
    this.tmpQuat.setFromUnitVectors(this.tmpZAxis, this.tmpNormal);
    obj.quaternion.copy(this.tmpQuat);
  }

  private updateLandingAids(
    planet: PlanetDef,
    ship: ShipState,
    cameraWorldPos: Vec3,
    jump: JumpState,
    elapsedTime: number
  ): void {
    const show =
      jump.tunnelIntensity <= 0.01 &&
      planet.landable &&
      !ship.landed &&
      ship.altitudeAGL < LANDING_AID_AGL;
    if (!show) {
      this.hideLandingAids();
      return;
    }

    const sample = samplePlanetTerrain(planet, ship.position);
    const r = Math.hypot(ship.position.x, ship.position.y, ship.position.z) || 1;
    const rx = ship.position.x / r;
    const ry = ship.position.y / r;
    const rz = ship.position.z / r;
    const groundX = rx * sample.collisionRadius;
    const groundY = ry * sample.collisionRadius;
    const groundZ = rz * sample.collisionRadius;
    const gx = groundX - cameraWorldPos.x;
    const gy = groundY - cameraWorldPos.y;
    const gz = groundZ - cameraWorldPos.z;

    const nx = ship.surfaceNormal.x;
    const ny = ship.surfaceNormal.y;
    const nz = ship.surfaceNormal.z;
    const color = landingReticleColor(ship);
    this.landingRingMat.color.setHex(color);
    this.landingInnerMat.color.setHex(color);
    this.landingCrossMat.color.setHex(color);
    this.radarBeamMat.color.setHex(color);
    this.driftMat.color.setHex(color);

    const pulse = 0.78 + 0.22 * Math.sin(elapsedTime * 7.4);
    this.landingRingMat.opacity = 0.72 + 0.22 * pulse;
    this.landingInnerMat.opacity = 0.58 + 0.28 * pulse;
    this.landingCrossMat.opacity = 0.82 + 0.16 * pulse;

    this.landingReticle.position.set(gx, gy, gz);
    this.orientFlush(this.landingReticle, nx, ny, nz);
    const reticleScale = THREE.MathUtils.clamp(1 + ship.altitudeAGL * 0.01, 1, 2.6);
    this.landingReticle.scale.setScalar(reticleScale);
    this.landingReticle.visible = true;

    const bellyDrop = ship.gearProgress > 0.45 ? SHIP_CONSTANTS.GEAR_HEIGHT : SHIP_CONSTANTS.HULL_RADIUS;
    const bellyR = Math.max(sample.collisionRadius + 0.35, r - bellyDrop);
    this.radarBeamPos[0] = rx * bellyR - cameraWorldPos.x;
    this.radarBeamPos[1] = ry * bellyR - cameraWorldPos.y;
    this.radarBeamPos[2] = rz * bellyR - cameraWorldPos.z;
    this.radarBeamPos[3] = gx;
    this.radarBeamPos[4] = gy;
    this.radarBeamPos[5] = gz;
    (this.radarBeamGeom.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    const proximity = 1 - THREE.MathUtils.clamp(ship.altitudeAGL / LANDING_AID_AGL, 0, 1);
    const radarPulse = 0.55 + 0.45 * Math.sin(elapsedTime * (5.5 + proximity * 6.5));
    this.radarBeamMat.opacity = (0.18 + 0.62 * proximity) * radarPulse;
    this.radarBeam.visible = true;

    const vr = ship.velocity.x * rx + ship.velocity.y * ry + ship.velocity.z * rz;
    let hx = ship.velocity.x - vr * rx;
    let hy = ship.velocity.y - vr * ry;
    let hz = ship.velocity.z - vr * rz;
    const hSpeed = Math.hypot(hx, hy, hz);
    if (hSpeed > 0.18) {
      const inv = 1 / hSpeed;
      hx *= inv;
      hy *= inv;
      hz *= inv;
      const driftLen = THREE.MathUtils.clamp(hSpeed * 0.85, 2.4, 28);
      this.driftPos[0] = gx;
      this.driftPos[1] = gy;
      this.driftPos[2] = gz;
      this.driftPos[3] = gx + hx * driftLen;
      this.driftPos[4] = gy + hy * driftLen;
      this.driftPos[5] = gz + hz * driftLen;
      (this.driftGeom.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      this.driftMat.opacity = THREE.MathUtils.clamp(0.35 + hSpeed * 0.04, 0.35, 0.95);
      this.driftLine.visible = true;
    } else {
      this.driftLine.visible = false;
    }
  }

  private updateImpactMarkers(
    orbitPath: OrbitPathSample,
    ship: ShipState,
    cameraWorldPos: Vec3,
    jump: JumpState,
    elapsedTime: number
  ): void {
    const jumping = jump.tunnelIntensity > 0.01;
    const impact = orbitPath.impactPoint;
    if (jumping || ship.landed || !impact) {
      this.impactRing.visible = false;
    } else {
      const ix = impact.x - cameraWorldPos.x;
      const iy = impact.y - cameraWorldPos.y;
      const iz = impact.z - cameraWorldPos.z;
      const ilen = Math.hypot(impact.x, impact.y, impact.z) || 1;
      this.impactRing.position.set(ix, iy, iz);
      this.orientFlush(this.impactRing, impact.x / ilen, impact.y / ilen, impact.z / ilen);
      const dist = Math.hypot(ix, iy, iz);
      const pulse = 0.9 + 0.12 * Math.sin(elapsedTime * 5.6);
      const scale = dist * 0.034 * pulse;
      this.impactRing.scale.setScalar(scale);
      this.impactRingMat.opacity = 0.62 + 0.28 * pulse;
      this.impactInnerMat.opacity = 0.5 + 0.3 * pulse;
      this.impactRing.visible = true;
    }

    const entry = orbitPath.atmoEntryPoint;
    if (jumping || ship.landed || !entry) {
      this.atmoMarker.visible = false;
      return;
    }
    const ax = entry.x - cameraWorldPos.x;
    const ay = entry.y - cameraWorldPos.y;
    const az = entry.z - cameraWorldPos.z;
    this.atmoMarker.position.set(ax, ay, az);
    const dist = Math.hypot(ax, ay, az);
    const scale = dist * 0.03;
    this.atmoMarker.scale.setScalar(scale);
    this.atmoMarker.lookAt(0, 0, 0);
    this.atmoSprite.position.set(0, -1.55, 0);
    this.atmoSprite.scale.set(2.6, 1.3, 1);
    const pulse = 0.78 + 0.22 * Math.sin(elapsedTime * 4.8);
    this.atmoRingMat.opacity = 0.55 + 0.3 * pulse;
    this.atmoDiamondMat.opacity = 0.7 + 0.25 * pulse;
    this.atmoMarker.visible = true;
  }

  private updateEquatorRing(
    planet: PlanetDef,
    cameraWorldPos: Vec3,
    cameraMode: CameraMode,
    jump: JumpState
  ): void {
    const show = cameraMode === 'ORBITAL' && jump.tunnelIntensity <= 0.01;
    this.equatorGroup.visible = show;
    if (!show) return;
    this.equatorGroup.position.set(-cameraWorldPos.x, -cameraWorldPos.y, -cameraWorldPos.z);
    this.equatorGroup.scale.setScalar(planet.radius * 1.42);
    this.equatorGroup.quaternion.identity();
  }

  private updatePlume(
    planet: PlanetDef,
    ship: ShipState,
    cameraWorldPos: Vec3,
    jump: JumpState,
    elapsedTime: number
  ): void {
    const smoke = THREE.MathUtils.clamp(ship.takeoffSmokeIntensity, 0, 1);
    const thrusting = ship.vtolThrottle > 0.06 || ship.throttle > 0.15;
    const nearGround = planet.landable && ship.altitudeAGL < Math.max(PAD_STEAM_AGL, DUST_PLUME_AGL);
    const thrustDrive = nearGround && thrusting ? Math.max(ship.vtolThrottle, ship.throttle * 0.72) : 0;
    const water = nearGround && planet.id === GALAXY_CONSTANTS.HOMEWORLD_ID
      && ship.altitudeASL - planet.seaLevel < 60 && samplePlanetTerrain(planet, ship.position).isOcean;
    const skim = water ? THREE.MathUtils.smoothstep(ship.horizontalSpeed, 16, 95)
      * (1 - THREE.MathUtils.smoothstep(ship.altitudeAGL, 4, 23)) : 0;
    const intensity = Math.max(smoke, thrustDrive, skim);
    const active = jump.tunnelIntensity <= 0.01 && planet.landable && intensity > 0.035;
    this.plume.visible = active;
    this.groundWash.visible = active && !water;
    this.sparks.visible = active && !water && intensity > 0.25;
    if (!active) return;

    const sample = samplePlanetTerrain(planet, ship.position);
    const r = Math.hypot(ship.position.x, ship.position.y, ship.position.z) || 1;
    this.tmpNormal.set(ship.position.x / r, ship.position.y / r, ship.position.z / r);
    this.tmpTangent.set(this.tmpNormal.y, -this.tmpNormal.x, 0);
    if (this.tmpTangent.lengthSq() < 1e-6) this.tmpTangent.set(1, 0, 0);
    this.tmpTangent.normalize();
    this.tmpBitangent.crossVectors(this.tmpNormal, this.tmpTangent).normalize();

    const groundR = sample.collisionRadius;
    const gx = this.tmpNormal.x * groundR - cameraWorldPos.x;
    const gy = this.tmpNormal.y * groundR - cameraWorldPos.y;
    const gz = this.tmpNormal.z * groundR - cameraWorldPos.z;
    const fadeSpan = ship.distanceToPad < PAD_STEAM_DIST ? PAD_STEAM_AGL : DUST_PLUME_AGL;
    const fade = Math.max(smoke, 1 - THREE.MathUtils.clamp(ship.altitudeAGL / fadeSpan, 0, 1));
    const padBlend = 1 - THREE.MathUtils.clamp((ship.distanceToPad - 18) / (PAD_STEAM_DIST - 18), 0, 1);
    const mid = planet.palette.mid;
    const dustR = mid[0] * 0.78 + 0.22;
    const dustG = mid[1] * 0.78 + 0.18;
    const dustB = mid[2] * 0.78 + 0.14;
    const steamR = 0.42;
    const steamG = 0.48;
    const steamB = 0.54;
    this.plumeUniforms.uColor.value.setRGB(
      THREE.MathUtils.lerp(dustR, steamR, padBlend),
      THREE.MathUtils.lerp(dustG, steamG, padBlend),
      THREE.MathUtils.lerp(dustB, steamB, padBlend)
    );
    this.groundWashMat.color.setRGB(
      THREE.MathUtils.lerp(mid[0] * 0.7 + 0.35, 1.12, padBlend),
      THREE.MathUtils.lerp(mid[1] * 0.7 + 0.28, 0.96, padBlend),
      THREE.MathUtils.lerp(mid[2] * 0.7 + 0.18, 0.82, padBlend)
    );

    if (water) {
      this.plumeUniforms.uColor.value.setRGB(.54, .87, 1);
      if (skim > 0) {
        this.tmpTangent.copy(ship.velocity).projectOnPlane(this.tmpNormal).normalize();
        this.tmpBitangent.crossVectors(this.tmpNormal, this.tmpTangent);
      }
    }
    const swirl = 0.95 + intensity * 0.45;
    const expand = 11 + intensity * 15;

    for (let i = 0; i < PLUME_COUNT; i++) {
      const life = (elapsedTime * (0.48 + intensity * 0.95) + i / PLUME_COUNT) % 1;
      const ang =
        (i / PLUME_COUNT) * Math.PI * 2 +
        elapsedTime * swirl +
        Math.sin(elapsedTime * 2.1 + i * 0.63) * 0.7;
      const diameter = THREE.MathUtils.lerp(4, 28, life) * (0.72 + intensity * 0.38);
      const radius = diameter * 0.5 * (0.35 + life * 0.9);
      const curl = life * life * (2.4 + intensity * 3.6) * (radius / Math.max(1, expand));
      const height = life * (1.6 + intensity * 3.4) * (1 - life * 0.22) + curl;
      const tx = this.tmpTangent.x * Math.cos(ang) + this.tmpBitangent.x * Math.sin(ang);
      const ty = this.tmpTangent.y * Math.cos(ang) + this.tmpBitangent.y * Math.sin(ang);
      const tz = this.tmpTangent.z * Math.cos(ang) + this.tmpBitangent.z * Math.sin(ang);
      this.plumePositions[i * 3] = gx + tx * radius + this.tmpNormal.x * height;
      this.plumePositions[i * 3 + 1] = gy + ty * radius + this.tmpNormal.y * height;
      this.plumePositions[i * 3 + 2] = gz + tz * radius + this.tmpNormal.z * height;
      this.plumeSizes[i] = diameter * (0.85 + life * 0.35);
      if (skim > 0) {
        // Spray separates to port and starboard, falling back to the surface.
        const aft = -life * Math.min(62, ship.horizontalSpeed * .56);
        const side = (i % 2 ? 1 : -1) * (2 + life * 13 + 1.6 * Math.sin(i * 37));
        const rise = .4 + life * (1 - life) * (6 + 13 * skim) * (.7 + .3 * Math.cos(i));
        const f = this.tmpTangent, r = this.tmpBitangent, n = this.tmpNormal;
        this.plumePositions[i * 3] = gx + f.x * aft + r.x * side + n.x * rise;
        this.plumePositions[i * 3 + 1] = gy + f.y * aft + r.y * side + n.y * rise;
        this.plumePositions[i * 3 + 2] = gz + f.z * aft + r.z * side + n.z * rise;
        this.plumeSizes[i] = (4 + 16 * life) * (.55 + .45 * skim);
      }
      this.plumeAlphas[i] = (1 - life) * (1 - life * 0.25) * fade * (0.18 + intensity * 0.34) * (water ? .54 : 1);
    }
    (this.plumeGeom.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (this.plumeGeom.getAttribute('aSize') as THREE.BufferAttribute).needsUpdate = true;
    (this.plumeGeom.getAttribute('aAlpha') as THREE.BufferAttribute).needsUpdate = true;

    if (this.sparks.visible) {
      for (let i = 0; i < SPARK_COUNT; i++) {
        const life = (elapsedTime * (1.8 + intensity * 2.4) + i / SPARK_COUNT) % 1;
        const ang = (i / SPARK_COUNT) * Math.PI * 2 + elapsedTime * 3.4 + i * 0.37;
        const radius = 0.4 + life * (2.2 + intensity * 4.8);
        const height = 0.35 + life * (1.8 + intensity * 2.6) * (1 - life);
        const tx = this.tmpTangent.x * Math.cos(ang) + this.tmpBitangent.x * Math.sin(ang);
        const ty = this.tmpTangent.y * Math.cos(ang) + this.tmpBitangent.y * Math.sin(ang);
        const tz = this.tmpTangent.z * Math.cos(ang) + this.tmpBitangent.z * Math.sin(ang);
        this.sparkPositions[i * 3] = gx + tx * radius + this.tmpNormal.x * height;
        this.sparkPositions[i * 3 + 1] = gy + ty * radius + this.tmpNormal.y * height;
        this.sparkPositions[i * 3 + 2] = gz + tz * radius + this.tmpNormal.z * height;
        this.sparkSizes[i] = (0.55 + (1 - life) * 1.4) * (0.8 + intensity);
        this.sparkAlphas[i] = (1 - life) * fade * (0.45 + intensity * 0.5);
      }
      (this.sparkGeom.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      (this.sparkGeom.getAttribute('aSize') as THREE.BufferAttribute).needsUpdate = true;
      (this.sparkGeom.getAttribute('aAlpha') as THREE.BufferAttribute).needsUpdate = true;
    }

    this.groundWash.position.set(gx, gy, gz);
    this.orientFlush(this.groundWash, this.tmpNormal.x, this.tmpNormal.y, this.tmpNormal.z);
    const washScale = 1.6 + intensity * 4.6 + padBlend * 1.4;
    this.groundWash.scale.setScalar(washScale);
    this.groundWashMat.opacity = fade * (0.05 + intensity * 0.15);
  }

  private hideReentry(): void {
    this.reentryGroup.visible = false;
    this.reentrySparks.visible = false;
    this.reentryLight.intensity = 0;
    (this.reentrySparks.material as THREE.LineBasicMaterial).opacity = 0;
  }

  private updateReentry(
    planet: PlanetDef,
    ship: ShipState,
    jump: JumpState,
    cameraWorldPos: Vec3,
    cameraMode: CameraMode,
    elapsedTime: number,
    dt: number
  ): void {
    const heat = THREE.MathUtils.clamp(ship.reentryHeat, 0, 1);
    const active =
      jump.tunnelIntensity <= 0.01 &&
      planet.hasAtmosphere &&
      heat > REENTRY_HEAT_ON &&
      !ship.landed;
    if (!active) {
      this.hideReentry();
      return;
    }

    const shipX = ship.position.x - cameraWorldPos.x;
    const shipY = ship.position.y - cameraWorldPos.y;
    const shipZ = ship.position.z - cameraWorldPos.z;
    this.reentryGroup.position.set(shipX, shipY, shipZ);

    this.tmpVel.set(ship.velocity.x, ship.velocity.y, ship.velocity.z);
    const speed = this.tmpVel.length();
    if (speed > 8) {
      this.tmpVel.multiplyScalar(1 / speed);
    } else {
      this.tmpQuat.set(ship.orientation.x, ship.orientation.y, ship.orientation.z, ship.orientation.w);
      this.tmpVel.set(0, 0, -1).applyQuaternion(this.tmpQuat);
    }
    if (!this.reentryGroup.visible || dt <= 1e-4 || this.reentryFlow.dot(this.tmpVel) < 0.5) {
      this.reentryFlow.copy(this.tmpVel);
    } else {
      const blend = 1 - Math.exp(-dt * 24);
      this.reentryFlow.lerp(this.tmpVel, blend);
    }
    if (this.reentryFlow.lengthSq() < 1e-8) this.reentryFlow.copy(this.tmpVel);
    this.reentryFlow.normalize();
    this.reentryGroup.visible = true;

    this.tmpShipQuat.set(ship.orientation.x, ship.orientation.y, ship.orientation.z, ship.orientation.w);
    this.tmpUp.set(0, 1, 0).applyQuaternion(this.tmpShipQuat);
    this.tmpUp.addScaledVector(this.reentryFlow, -this.tmpUp.dot(this.reentryFlow));
    if (this.tmpUp.lengthSq() < 1e-6) {
      this.tmpUp.set(0, 0, 1).applyQuaternion(this.tmpShipQuat);
      this.tmpUp.addScaledVector(this.reentryFlow, -this.tmpUp.dot(this.reentryFlow));
    }
    if (this.tmpUp.lengthSq() < 1e-6) {
      this.tmpQuat.setFromUnitVectors(this.tmpZAxis, this.reentryFlow);
    } else {
      this.tmpUp.normalize();
      this.tmpRight.crossVectors(this.tmpUp, this.reentryFlow).normalize();
      this.tmpUp.crossVectors(this.reentryFlow, this.tmpRight).normalize();
      this.tmpBasisMat.makeBasis(this.tmpRight, this.tmpUp, this.reentryFlow);
      this.tmpQuat.setFromRotationMatrix(this.tmpBasisMat);
    }
    // ShipRenderer already renders the front bow shock dome around the nose;
    // keep the duplicate inner bowShock cone hidden so nothing cuts across mid-ship.
    this.bowShock.visible = false;
    this.plasmaWake.quaternion.copy(this.tmpQuat);
    this.plasmaWakeCore.quaternion.copy(this.tmpQuat);

    // Anchor wake origin ahead of the nose (matching ShipRenderer's bow shock dome)
    // so plasma streams continuously from front to stern instead of starting mid-hull.
    const wakeLead = 9.8;
    const wakeLen = 46 + heat * 40;
    const wakeRad = 0.88 + heat * 0.34;
    this.plasmaWake.position.set(
      this.reentryFlow.x * wakeLead,
      this.reentryFlow.y * wakeLead,
      this.reentryFlow.z * wakeLead
    );
    this.plasmaWakeCore.position.set(
      this.reentryFlow.x * (wakeLead - 1.4),
      this.reentryFlow.y * (wakeLead - 1.4),
      this.reentryFlow.z * (wakeLead - 1.4)
    );
    this.plasmaWake.scale.set(wakeRad * 1.18, wakeRad * 0.72, wakeLen);
    this.plasmaWakeCore.scale.set(wakeRad * 0.72, wakeRad * 0.44, wakeLen * 0.84);
    this.wakeUniforms.uTime.value = elapsedTime;
    this.wakeUniforms.uHeat.value = heat;
    this.wakeCoreUniforms.uTime.value = elapsedTime;
    this.wakeCoreUniforms.uHeat.value = Math.min(1, heat * 1.1);

    this.reentryLight.position.set(
      this.reentryFlow.x * (5.2 + heat * 2.0),
      this.reentryFlow.y * (5.2 + heat * 2.0),
      this.reentryFlow.z * (5.2 + heat * 2.0)
    );
    this.reentryLight.intensity = 9 * heat;
    this.reentryLight.distance = 48 + heat * 36;

    // Floating red dash/spark streaks removed for a clean, continuous plasma flow.
    this.reentrySparks.visible = false;
    (this.reentrySparks.material as THREE.LineBasicMaterial).opacity = 0;
  }

  private updateVaporCone(
    planet: PlanetDef,
    ship: ShipState,
    jump: JumpState,
    cameraWorldPos: Vec3,
    cameraMode: CameraMode,
    elapsedTime: number,
    dt: number
  ): void {
    const mach = ship.mach;
    const active =
      planet.hasAtmosphere &&
      !ship.landed &&
      jump.tunnelIntensity <= 0.01 &&
      mach >= 0.88 &&
      mach <= 1.24;
    if (!active) {
      this.vaporCone.visible = false;
      this.vaporUniforms.uIntensity.value = 0;
      return;
    }

    const peak = Math.exp(-(((mach - 1.0) / 0.11) ** 2));
    const originX = cameraMode === 'COCKPIT' ? 0 : ship.position.x - cameraWorldPos.x;
    const originY = cameraMode === 'COCKPIT' ? 0 : ship.position.y - cameraWorldPos.y;
    const originZ = cameraMode === 'COCKPIT' ? 0 : ship.position.z - cameraWorldPos.z;
    this.vaporCone.position.set(originX, originY, originZ);

    this.tmpVel.set(ship.velocity.x, ship.velocity.y, ship.velocity.z);
    const speed = this.tmpVel.length();
    if (speed > 8) this.tmpVel.multiplyScalar(1 / speed);
    else {
      this.tmpShipQuat.set(ship.orientation.x, ship.orientation.y, ship.orientation.z, ship.orientation.w);
      this.tmpVel.set(0, 0, -1).applyQuaternion(this.tmpShipQuat);
    }
    if (!this.vaporCone.visible || dt <= 1e-4) this.vaporFlow.copy(this.tmpVel);
    else this.vaporFlow.lerp(this.tmpVel, 1 - Math.exp(-dt * 10));
    if (this.vaporFlow.lengthSq() < 1e-8) this.vaporFlow.copy(this.tmpVel);
    this.vaporFlow.normalize();
    this.tmpQuat.setFromUnitVectors(this.tmpZAxis, this.vaporFlow);
    this.vaporCone.quaternion.copy(this.tmpQuat);
    const scale = 0.82 + peak * 0.38;
    this.vaporCone.scale.setScalar(scale);
    this.vaporUniforms.uTime.value = elapsedTime;
    this.vaporUniforms.uIntensity.value = peak;
    this.vaporCone.visible = peak > 0.04;
  }

  private nacelleWorld(ship: ShipState, side: number, out: THREE.Vector3): void {
    this.tmpShipQuat.set(ship.orientation.x, ship.orientation.y, ship.orientation.z, ship.orientation.w);
    out.set(side * NACELLE_X, NACELLE_Y, NACELLE_Z).applyQuaternion(this.tmpShipQuat);
    out.x += ship.position.x;
    out.y += ship.position.y;
    out.z += ship.position.z;
  }

  private resetContrails(): void {
    this.contrailHead = 0;
    this.contrailFilled = 0;
    this.lastContrailEmit = 0;
    this.contrailMesh.visible = false;
  }

  private updateContrails(
    planet: PlanetDef,
    ship: ShipState,
    jump: JumpState,
    cameraWorldPos: Vec3,
    elapsedTime: number
  ): void {
    const emit =
      planet.hasAtmosphere &&
      !ship.landed &&
      jump.tunnelIntensity <= 0.01 &&
      ship.atmosphericDensity > 0.03 &&
      ship.speed > 70 &&
      (ship.liftG > 0.2 || ship.speed > 130);

    if (jump.tunnelIntensity > 0.01 || ship.landed || !planet.hasAtmosphere) {
      this.resetContrails();
      return;
    }

    if (this.contrailFilled > 0) {
      const newest = (this.contrailHead + CONTRAIL_POINTS - 1) % CONTRAIL_POINTS;
      const dx = this.contrailWorld[newest * 3] - ship.position.x;
      const dy = this.contrailWorld[newest * 3 + 1] - ship.position.y;
      const dz = this.contrailWorld[newest * 3 + 2] - ship.position.z;
      if (dx * dx + dy * dy + dz * dz > 18000) {
        this.resetContrails();
      }
    }

    if (emit && elapsedTime - this.lastContrailEmit > 0.028) {
      this.nacelleWorld(ship, -1, this.tmpNacelle);
      const port = this.contrailHead * 3;
      this.contrailWorld[port] = this.tmpNacelle.x;
      this.contrailWorld[port + 1] = this.tmpNacelle.y;
      this.contrailWorld[port + 2] = this.tmpNacelle.z;
      this.nacelleWorld(ship, 1, this.tmpNacelle);
      const star = (CONTRAIL_POINTS + this.contrailHead) * 3;
      this.contrailWorld[star] = this.tmpNacelle.x;
      this.contrailWorld[star + 1] = this.tmpNacelle.y;
      this.contrailWorld[star + 2] = this.tmpNacelle.z;
      this.contrailStamp[this.contrailHead] = elapsedTime;
      this.contrailHead = (this.contrailHead + 1) % CONTRAIL_POINTS;
      this.contrailFilled = Math.min(CONTRAIL_POINTS, this.contrailFilled + 1);
      this.lastContrailEmit = elapsedTime;
    }

    if (this.contrailFilled < 2) {
      this.contrailMesh.visible = false;
      return;
    }

    this.tmpShipQuat.set(ship.orientation.x, ship.orientation.y, ship.orientation.z, ship.orientation.w);
    this.tmpUp.set(0, 1, 0).applyQuaternion(this.tmpShipQuat);
    let live = 0;
    const oldest = (this.contrailHead - this.contrailFilled + CONTRAIL_POINTS) % CONTRAIL_POINTS;
    for (let trail = 0; trail < 2; trail++) {
      for (let i = 0; i < CONTRAIL_POINTS; i++) {
        const valid = i < this.contrailFilled;
        const src = valid
          ? (oldest + i) % CONTRAIL_POINTS
          : (oldest + this.contrailFilled - 1 + CONTRAIL_POINTS) % CONTRAIL_POINTS;
        const age = valid ? (elapsedTime - this.contrailStamp[src]) / CONTRAIL_LIFE : 1;
        const worldBase = (trail * CONTRAIL_POINTS + src) * 3;
        const wx = this.contrailWorld[worldBase] - cameraWorldPos.x;
        const wy = this.contrailWorld[worldBase + 1] - cameraWorldPos.y;
        const wz = this.contrailWorld[worldBase + 2] - cameraWorldPos.z;
        const width = 0.28 + Math.min(1, Math.max(0, age)) * 1.85;
        const vx = this.tmpUp.x * width;
        const vy = this.tmpUp.y * width;
        const vz = this.tmpUp.z * width;
        const vert = (trail * CONTRAIL_POINTS + i) * 2;
        this.contrailPos[vert * 3] = wx - vx;
        this.contrailPos[vert * 3 + 1] = wy - vy;
        this.contrailPos[vert * 3 + 2] = wz - vz;
        this.contrailPos[(vert + 1) * 3] = wx + vx;
        this.contrailPos[(vert + 1) * 3 + 1] = wy + vy;
        this.contrailPos[(vert + 1) * 3 + 2] = wz + vz;
        const fadeAge = valid ? Math.min(1, Math.max(0, age)) : 1;
        this.contrailAge[vert] = fadeAge;
        this.contrailAge[vert + 1] = fadeAge;
        const u = i / (CONTRAIL_POINTS - 1);
        this.contrailUv[vert * 2] = 0;
        this.contrailUv[vert * 2 + 1] = u;
        this.contrailUv[(vert + 1) * 2] = 1;
        this.contrailUv[(vert + 1) * 2 + 1] = u;
        if (fadeAge < 0.98) live++;
      }
    }
    (this.contrailGeom.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (this.contrailGeom.getAttribute('aAge') as THREE.BufferAttribute).needsUpdate = true;
    (this.contrailGeom.getAttribute('uv') as THREE.BufferAttribute).needsUpdate = true;
    this.contrailUniforms.uTime.value = elapsedTime;
    this.contrailMesh.visible = live > 0;
  }

  private clearSky(): void {
    disposeTree(this.skyGroup);
    this.skyGroup.clear();
    disposeTree(this.phenomenaGroup);
    this.phenomenaGroup.clear();
    this.skyBodies = [];
    this.cometGroup = null;
    this.cometUniforms = null;
    this.beltPoints = null;
    this.beltUniforms = null;
    this.meteorLines = null;
    this.meteorGeom = null;
    this.meteorPos = null;
    this.meteorPhase = null;
    this.meteorDir = null;
    this.pulsarGroup = null;
    this.pulsarUniforms = null;
    this.skyPlanetId = null;
    this.skySystemId = null;
  }

  private rebuildSky(planet: PlanetDef, system: StarSystemDef): void {
    this.clearSky();
    this.skyPlanetId = planet.id;
    this.skySystemId = system.id;
    this.buildSkyBodies(planet, system);
    this.buildPhenomena(planet, system);
  }

  private updateEcliptic(sun: Vec3): void {
    this.eclipticRadial.set(sun.x, sun.y, sun.z);
    if (this.eclipticRadial.lengthSq() < 1e-10) this.eclipticRadial.set(1, 0, 0);
    this.eclipticRadial.normalize().negate();
    this.eclipticNorth.set(0, 1, 0);
    this.eclipticEast.crossVectors(this.eclipticNorth, this.eclipticRadial);
    if (this.eclipticEast.lengthSq() < 1e-8) this.eclipticEast.set(1, 0, 0);
    this.eclipticEast.normalize();
    this.eclipticNorth.crossVectors(this.eclipticRadial, this.eclipticEast).normalize();
  }

  private helioPosition(body: PlanetDef, system: StarSystemDef, elapsedTime: number, out: THREE.Vector3): void {
    const host = body.isMoon && body.parentBodyId
      ? system.planets.find((p) => p.id === body.parentBodyId) ?? body
      : body;
    const angle = host.orbitAngle + host.orbitSpeed * elapsedTime;
    const radius = Math.max(0.18, host.orbitDistance);
    const inc = (((host.seed % 997) / 997) - 0.5) * 0.09;
    out.copy(this.eclipticRadial).multiplyScalar(Math.cos(angle) * radius);
    out.addScaledVector(this.eclipticEast, Math.sin(angle) * radius);
    out.addScaledVector(this.eclipticNorth, Math.sin(angle) * radius * inc);
  }

  private moonOrbitDir(moon: PlanetDef, elapsedTime: number, out: THREE.Vector3): void {
    const angle = moon.orbitAngle + moon.orbitSpeed * elapsedTime;
    const inc = 0.18 + ((moon.seed % 50) / 50) * 0.22;
    out.copy(this.eclipticEast).multiplyScalar(Math.cos(angle));
    out.addScaledVector(this.eclipticNorth, Math.sin(angle) * inc);
    out.addScaledVector(this.eclipticRadial, Math.sin(angle) * 0.22);
    if (out.lengthSq() < 1e-10) out.copy(this.eclipticEast);
    out.normalize();
  }

  private makeSkyBodyMaterial(def: PlanetDef): {
    mat: THREE.ShaderMaterial;
    uniforms: Record<string, THREE.IUniform>;
  } {
    const uniforms: Record<string, THREE.IUniform> = {
      uAlbedo: { value: new THREE.Color(def.palette.mid[0], def.palette.mid[1], def.palette.mid[2]) },
      uAtmo: { value: new THREE.Color(def.atmosphereColor[0], def.atmosphereColor[1], def.atmosphereColor[2]) },
      uSunDir: { value: new THREE.Vector3(def.sunDir.x, def.sunDir.y, def.sunDir.z) },
      uHasAtmo: { value: def.hasAtmosphere ? 1 : 0 },
      uSeed: { value: (def.seed % 10000) / 1000 },
      uTime: { value: 0 },
    };
    const mat = new THREE.ShaderMaterial({
      uniforms,
      vertexShader: SKY_BODY_VERT,
      fragmentShader: SKY_BODY_FRAG,
    });
    return { mat, uniforms };
  }

  private buildSkyBodies(planet: PlanetDef, system: StarSystemDef): void {
    const segs = 32;
    const addBody = (
      def: PlanetDef,
      kind: 'moon' | 'parent' | 'sibling',
      skyDist: number,
      visualRadius: number
    ) => {
      const { mat, uniforms } = this.makeSkyBodyMaterial(def);
      const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, segs, segs - 8), mat);
      mesh.frustumCulled = false;
      mesh.renderOrder = -8;
      const glow = new THREE.Mesh(
        new THREE.SphereGeometry(1.08, 24, 16),
        new THREE.ShaderMaterial({
          uniforms: {
            uAtmo: uniforms.uAtmo,
            uSunDir: uniforms.uSunDir,
          },
          vertexShader: SKY_BODY_VERT,
          fragmentShader: SKY_GLOW_FRAG,
          transparent: true,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
          side: THREE.BackSide,
        })
      );
      glow.frustumCulled = false;
      glow.renderOrder = -7;
      let rings: THREE.Mesh | null = null;
      if (def.hasRings) {
        rings = new THREE.Mesh(
          new THREE.RingGeometry(def.ringInnerRatio, def.ringOuterRatio, 64, 1),
          new THREE.ShaderMaterial({
            uniforms: {
              uRingColor: { value: new THREE.Color(def.ringColor[0], def.ringColor[1], def.ringColor[2]) },
              uSunDir: uniforms.uSunDir,
            },
            vertexShader: SKY_BODY_VERT,
            fragmentShader: SKY_RING_FRAG,
            transparent: true,
            depthWrite: false,
            side: THREE.DoubleSide,
          })
        );
        rings.rotation.x = Math.PI / 2 + 0.32;
        rings.frustumCulled = false;
        rings.renderOrder = -7;
      }
      const holder = new THREE.Group();
      holder.add(mesh, glow);
      if (rings) holder.add(rings);
      this.skyGroup.add(holder);
      this.skyBodies.push({ def, mesh, glow, rings, kind, skyDist, visualRadius, uniforms });
    };

    if (planet.isMoon && planet.parentBodyId) {
      const parent = system.planets.find((p) => p.id === planet.parentBodyId)
        ?? system.allBodies.find((p) => p.id === planet.parentBodyId);
      if (parent) {
        addBody(parent, 'parent', SKY_PARENT_DIST, SKY_PARENT_DIST * 0.155);
      }
    } else {
      const moons = system.moonsByPlanetId[planet.id] ?? [];
      moons.forEach((moon, i) => {
        const size = THREE.MathUtils.clamp(moon.radius / Math.max(planet.radius, 1), 0.08, 0.42);
        addBody(moon, 'moon', SKY_MOON_DIST + i * 700_000, SKY_MOON_DIST * (0.038 + size * 0.07));
      });
    }

    const skip = new Set<string>([planet.id]);
    if (planet.isMoon && planet.parentBodyId) skip.add(planet.parentBodyId);
    let siblingIndex = 0;
    for (const sibling of system.planets) {
      if (skip.has(sibling.id)) continue;
      const dist = SKY_SIBLING_DIST + siblingIndex * 380_000;
      const size = THREE.MathUtils.clamp(sibling.radius / 600_000, 0.18, 1.6);
      addBody(sibling, 'sibling', Math.min(34_000_000, dist), dist * (0.007 + size * 0.011));
      siblingIndex++;
    }
  }

  private updateSkyBodies(
    planet: PlanetDef,
    system: StarSystemDef,
    cameraWorldPos: Vec3,
    jump: JumpState,
    elapsedTime: number
  ): void {
    const hide = jump.tunnelIntensity > 0.01;
    this.skyGroup.visible = !hide;
    if (hide) return;
    this.updateEcliptic(planet.sunDir);
    this.helioPosition(planet, system, elapsedTime, this.tmpHelioA);

    for (const body of this.skyBodies) {
      body.uniforms.uTime.value = elapsedTime;
      (body.uniforms.uSunDir.value as THREE.Vector3).set(planet.sunDir.x, planet.sunDir.y, planet.sunDir.z);
      if (body.kind === 'moon') {
        this.moonOrbitDir(body.def, elapsedTime, this.tmpHelioB);
      } else if (body.kind === 'parent') {
        const moon = planet;
        this.moonOrbitDir(moon, elapsedTime, this.tmpHelioB);
        this.tmpHelioB.negate();
      } else {
        this.helioPosition(body.def, system, elapsedTime, this.tmpHelioB);
        this.tmpHelioB.sub(this.tmpHelioA);
        if (this.tmpHelioB.lengthSq() < 1e-8) this.tmpHelioB.copy(this.eclipticEast);
        this.tmpHelioB.normalize();
      }
      const px = this.tmpHelioB.x * body.skyDist - cameraWorldPos.x;
      const py = this.tmpHelioB.y * body.skyDist - cameraWorldPos.y;
      const pz = this.tmpHelioB.z * body.skyDist - cameraWorldPos.z;
      const holder = body.mesh.parent;
      if (holder) holder.position.set(px, py, pz);
      body.mesh.scale.setScalar(body.visualRadius);
      body.glow.scale.setScalar(body.visualRadius);
      if (body.rings) body.rings.scale.setScalar(body.visualRadius);
    }
  }

  private buildPhenomena(planet: PlanetDef, system: StarSystemDef): void {
    // Anchor crossed quads at their source before scaling to astronomical lengths.
    const rayGeometry = () => new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0);
    const rng = mulberry32(hashString(system.id) ^ (planet.seed >>> 0));

    this.cometUniforms = { uTime: { value: 0 }, uKind: { value: 0 } };
    const ionUniforms = { uTime: this.cometUniforms.uTime, uKind: { value: 0 } };
    const dustUniforms = { uTime: this.cometUniforms.uTime, uKind: { value: 1 } };
    const cometMat = (uniforms: Record<string, THREE.IUniform>) =>
      new THREE.ShaderMaterial({
        uniforms,
        vertexShader: UV_VERT,
        fragmentShader: COMET_FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });
    this.cometGroup = new THREE.Group();
    this.cometGroup.frustumCulled = false;
    const coma = new THREE.Mesh(
      new THREE.SphereGeometry(1, 20, 14),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(0.82, 1.02, 1.25),
        transparent: true,
        opacity: 0.92,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    const ion = new THREE.Mesh(rayGeometry(), cometMat(ionUniforms));
    const ionCross = new THREE.Mesh(rayGeometry(), cometMat(ionUniforms));
    const dust = new THREE.Mesh(rayGeometry(), cometMat(dustUniforms));
    const dustCross = new THREE.Mesh(rayGeometry(), cometMat(dustUniforms));
    ionCross.rotation.y = Math.PI / 2;
    dust.rotation.z = 0.38;
    dustCross.rotation.z = 0.38;
    dustCross.rotateY(Math.PI / 2);
    this.cometGroup.add(coma, ion, ionCross, dust, dustCross);
    this.cometGroup.userData.comaScale = 180_000 + rng() * 90_000;
    this.cometGroup.userData.ionLen = 3_400_000 + rng() * 1_600_000;
    this.cometGroup.userData.dustLen = 2_600_000 + rng() * 1_200_000;
    this.cometGroup.userData.phase = rng() * Math.PI * 2;
    this.cometGroup.userData.incl = (rng() - 0.5) * 0.55;
    this.phenomenaGroup.add(this.cometGroup);

    const beltPos = new Float32Array(BELT_COUNT * 3);
    const beltSize = new Float32Array(BELT_COUNT);
    const beltPhase = new Float32Array(BELT_COUNT);
    for (let i = 0; i < BELT_COUNT; i++) {
      const a = rng() * Math.PI * 2;
      const radial = 0.92 + rng() * 0.16;
      const y = (rng() - 0.5) * 0.045;
      beltPos[i * 3] = Math.cos(a) * radial;
      beltPos[i * 3 + 1] = y;
      beltPos[i * 3 + 2] = Math.sin(a) * radial;
      beltSize[i] = 0.7 + rng() * 1.8;
      beltPhase[i] = rng();
    }
    const beltGeom = new THREE.BufferGeometry();
    beltGeom.setAttribute('position', new THREE.BufferAttribute(beltPos, 3));
    beltGeom.setAttribute('aSize', new THREE.BufferAttribute(beltSize, 1));
    beltGeom.setAttribute('aPhase', new THREE.BufferAttribute(beltPhase, 1));
    this.beltUniforms = {
      uTime: { value: 0 },
      uScale: { value: 56000 },
    };
    this.beltPoints = new THREE.Points(
      beltGeom,
      new THREE.ShaderMaterial({
        uniforms: this.beltUniforms,
        vertexShader: BELT_VERT,
        fragmentShader: BELT_FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
    );
    this.beltPoints.frustumCulled = false;
    this.beltPoints.renderOrder = -8;
    this.phenomenaGroup.add(this.beltPoints);

    this.meteorPos = new Float32Array(METEOR_COUNT * 2 * 3);
    this.meteorPhase = new Float32Array(METEOR_COUNT);
    this.meteorDir = new Float32Array(METEOR_COUNT * 3);
    for (let i = 0; i < METEOR_COUNT; i++) {
      this.meteorPhase[i] = rng();
      const theta = rng() * Math.PI * 2;
      const phi = 0.18 + rng() * 0.7;
      this.meteorDir[i * 3] = Math.sin(phi) * Math.cos(theta);
      this.meteorDir[i * 3 + 1] = Math.cos(phi);
      this.meteorDir[i * 3 + 2] = Math.sin(phi) * Math.sin(theta);
    }
    this.meteorGeom = new THREE.BufferGeometry();
    this.meteorGeom.setAttribute('position', new THREE.BufferAttribute(this.meteorPos, 3));
    this.meteorLines = new THREE.LineSegments(
      this.meteorGeom,
      new THREE.LineBasicMaterial({
        color: 0xd8f4ff,
        transparent: true,
        opacity: 0.0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    this.meteorLines.frustumCulled = false;
    this.meteorLines.renderOrder = -6;
    this.phenomenaGroup.add(this.meteorLines);

    if (systemHasPulsar(system, planet)) {
      this.pulsarUniforms = { uTime: { value: 0 } };
      const core = new THREE.Mesh(
        new THREE.PlaneGeometry(1, 1),
        new THREE.ShaderMaterial({
          uniforms: this.pulsarUniforms,
          vertexShader: UV_VERT,
          fragmentShader: PULSAR_FRAG,
          transparent: true,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        })
      );
      const jetMat = (color: THREE.Color) =>
        new THREE.ShaderMaterial({
          uniforms: { uTime: this.pulsarUniforms!.uTime, uColor: { value: color } },
          vertexShader: UV_VERT,
          fragmentShader: JET_FRAG,
          transparent: true,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
          side: THREE.DoubleSide,
        });
      const jetA = new THREE.Mesh(rayGeometry(), jetMat(new THREE.Color(0.55, 0.95, 1.45)));
      const jetACross = new THREE.Mesh(rayGeometry(), jetMat(new THREE.Color(0.55, 0.95, 1.45)));
      const jetB = new THREE.Mesh(rayGeometry(), jetMat(new THREE.Color(1.15, 0.55, 1.35)));
      const jetBCross = new THREE.Mesh(rayGeometry(), jetMat(new THREE.Color(1.15, 0.55, 1.35)));
      jetACross.rotation.y = Math.PI / 2;
      jetB.rotation.z = Math.PI;
      jetBCross.rotation.z = Math.PI;
      jetBCross.rotateY(Math.PI / 2);
      this.pulsarGroup = new THREE.Group();
      this.pulsarGroup.frustumCulled = false;
      this.pulsarGroup.add(core, jetA, jetACross, jetB, jetBCross);
      this.pulsarGroup.userData.phase = rng() * Math.PI * 2;
      this.phenomenaGroup.add(this.pulsarGroup);
    }
  }

  private updatePhenomena(
    planet: PlanetDef,
    system: StarSystemDef,
    cameraWorldPos: Vec3,
    jump: JumpState,
    elapsedTime: number
  ): void {
    const hide = jump.tunnelIntensity > 0.01;
    this.phenomenaGroup.visible = !hide;
    if (hide) return;
    this.updateEcliptic(planet.sunDir);

    if (this.cometGroup && this.cometUniforms) {
      this.cometUniforms.uTime.value = elapsedTime;
      const phase = (this.cometGroup.userData.phase as number) + elapsedTime * 0.012;
      const incl = this.cometGroup.userData.incl as number;
      this.tmpHelioB.copy(this.eclipticEast).multiplyScalar(Math.cos(phase));
      this.tmpHelioB.addScaledVector(this.eclipticRadial, Math.sin(phase) * 0.72);
      this.tmpHelioB.addScaledVector(this.eclipticNorth, Math.sin(phase * 0.7) * incl + 0.28);
      this.tmpHelioB.normalize();
      this.cometGroup.position.set(
        this.tmpHelioB.x * SKY_COMET_DIST - cameraWorldPos.x,
        this.tmpHelioB.y * SKY_COMET_DIST - cameraWorldPos.y,
        this.tmpHelioB.z * SKY_COMET_DIST - cameraWorldPos.z
      );
      this.tmpNormal.set(-planet.sunDir.x, -planet.sunDir.y, -planet.sunDir.z).normalize();
      this.tmpQuat.setFromUnitVectors(new THREE.Vector3(0, 1, 0), this.tmpNormal);
      this.cometGroup.quaternion.copy(this.tmpQuat);
      const comaScale = this.cometGroup.userData.comaScale as number;
      const ionLen = this.cometGroup.userData.ionLen as number;
      const dustLen = this.cometGroup.userData.dustLen as number;
      const coma = this.cometGroup.children[0];
      coma.scale.setScalar(comaScale);
      this.cometGroup.children[1].scale.set(comaScale * 1.6, ionLen, 1);
      this.cometGroup.children[2].scale.set(comaScale * 1.6, ionLen, 1);
      this.cometGroup.children[3].scale.set(comaScale * 2.4, dustLen, 1);
      this.cometGroup.children[4].scale.set(comaScale * 2.4, dustLen, 1);
    }

    if (this.beltPoints && this.beltUniforms) {
      this.beltUniforms.uTime.value = elapsedTime;
      this.beltUniforms.uScale.value = Math.max(240, window.innerHeight * 0.5) * (SKY_BELT_DIST / 820);
      this.beltPoints.position.set(-cameraWorldPos.x, -cameraWorldPos.y, -cameraWorldPos.z);
      this.beltPoints.scale.setScalar(SKY_BELT_DIST);
      this.tmpQuat.setFromUnitVectors(new THREE.Vector3(0, 1, 0), this.eclipticNorth);
      this.beltPoints.quaternion.copy(this.tmpQuat);
      this.beltPoints.rotateY(elapsedTime * 0.008);
    }

    if (this.meteorLines && this.meteorGeom && this.meteorPos && this.meteorPhase && this.meteorDir) {
      const atmoBoost = planet.hasAtmosphere ? 1.25 : 0.85;
      const beltBoost = system.planets.some((p) => p.hasRings || p.biome === 'barren') ? 1.15 : 1;
      const mat = this.meteorLines.material as THREE.LineBasicMaterial;
      mat.opacity = 0.55 * atmoBoost;
      const sky = 18_500_000;
      for (let i = 0; i < METEOR_COUNT; i++) {
        const cycle = (this.meteorPhase[i] + elapsedTime * (0.18 + (i % 5) * 0.035) * beltBoost) % 1;
        const active = cycle < 0.16;
        const t = active ? cycle / 0.16 : 0;
        const dx = this.meteorDir[i * 3];
        const dy = this.meteorDir[i * 3 + 1];
        const dz = this.meteorDir[i * 3 + 2];
        const travel = t * 0.22;
        const hx = dx + this.eclipticEast.x * travel;
        const hy = dy - travel * 0.35;
        const hz = dz + this.eclipticRadial.z * travel;
        const len = Math.hypot(hx, hy, hz) || 1;
        const px = (hx / len) * sky - cameraWorldPos.x;
        const py = (hy / len) * sky - cameraWorldPos.y;
        const pz = (hz / len) * sky - cameraWorldPos.z;
        const streak = active ? 420_000 + t * 280_000 : 0;
        const o = i * 6;
        this.meteorPos[o] = px;
        this.meteorPos[o + 1] = py;
        this.meteorPos[o + 2] = pz;
        this.meteorPos[o + 3] = px - dx * streak;
        this.meteorPos[o + 4] = py - dy * streak;
        this.meteorPos[o + 5] = pz - dz * streak;
      }
      (this.meteorGeom.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    }

    if (this.pulsarGroup && this.pulsarUniforms) {
      this.pulsarUniforms.uTime.value = elapsedTime;
      const phase = this.pulsarGroup.userData.phase as number;
      this.tmpHelioB.copy(this.eclipticNorth).multiplyScalar(0.62);
      this.tmpHelioB.addScaledVector(this.eclipticEast, Math.cos(phase) * 0.55);
      this.tmpHelioB.addScaledVector(this.eclipticRadial, Math.sin(phase) * 0.55);
      this.tmpHelioB.normalize();
      this.pulsarGroup.position.set(
        this.tmpHelioB.x * SKY_PULSAR_DIST - cameraWorldPos.x,
        this.tmpHelioB.y * SKY_PULSAR_DIST - cameraWorldPos.y,
        this.tmpHelioB.z * SKY_PULSAR_DIST - cameraWorldPos.z
      );
      this.pulsarGroup.lookAt(0, 0, 0);
      this.pulsarGroup.rotateZ(elapsedTime * 1.8);
      const coreScale = 520_000;
      this.pulsarGroup.children[0].scale.set(coreScale, coreScale, 1);
      for (let i = 1; i < this.pulsarGroup.children.length; i++) {
        this.pulsarGroup.children[i].scale.set(coreScale * 0.22, 4_800_000, 1);
      }
    }
  }

  private updateManeuverNode(
    ship: ShipState,
    cameraWorldPos: Vec3,
    cameraMode: CameraMode,
    jump: JumpState,
    elapsedTime: number,
    extras?: SpaceVfxExtras
  ): void {
    const node = extras?.maneuverNode ?? null;
    const show = !!node && !ship.landed && jump.tunnelIntensity <= 0.01;
    this.maneuverGroup.visible = show;
    this.maneuverLine.visible = false;
    this.maneuverMat.resolution.set(window.innerWidth, window.innerHeight);
    if (!show || !node) return;

    const x = node.position.x - cameraWorldPos.x;
    const y = node.position.y - cameraWorldPos.y;
    const z = node.position.z - cameraWorldPos.z;
    this.maneuverGroup.position.set(x, y, z);
    const dist = Math.hypot(x, y, z);
    const orbitalBoost = cameraMode === 'ORBITAL' ? 1.35 : 1;
    const scale = dist * 0.042 * orbitalBoost;
    this.maneuverGroup.scale.setScalar(scale);
    this.maneuverGroup.lookAt(0, 0, 0);
    this.maneuverSprite.position.set(0, -1.85, 0);
    this.maneuverSprite.scale.set(3.4, 1.7, 1);
    const pulse = 0.78 + 0.22 * Math.sin(elapsedTime * (node.executing ? 9.5 : 5.2));
    this.maneuverRingMat.opacity = 0.62 + 0.3 * pulse;
    this.maneuverDiamondMat.opacity = 0.75 + 0.22 * pulse;

    const pts = extras?.maneuverPreviewPoints;
    if (!pts || pts.length < 2) return;
    const count = Math.min(pts.length, MANEUVER_MAX_POINTS);
    for (let i = 0; i < count; i++) {
      const p = pts[i];
      this.maneuverScratch[i * 3] = p.x - cameraWorldPos.x;
      this.maneuverScratch[i * 3 + 1] = p.y - cameraWorldPos.y;
      this.maneuverScratch[i * 3 + 2] = p.z - cameraWorldPos.z;
    }
    this.maneuverGeom.setPositions(this.maneuverScratch.subarray(0, count * 3));
    this.maneuverLine.computeLineDistances();
    const dash = THREE.MathUtils.clamp(dist * 0.018, 80, 2400);
    this.maneuverMat.dashSize = dash;
    this.maneuverMat.gapSize = dash * 0.55;
    this.maneuverMat.opacity = 0.72 + 0.22 * pulse;
    this.maneuverLine.visible = true;
  }

  private updateLandingTargetBeacon(
    planet: PlanetDef,
    cameraWorldPos: Vec3,
    jump: JumpState,
    elapsedTime: number,
    extras?: SpaceVfxExtras
  ): void {
    const target = extras?.landingTarget ?? null;
    const show = !!target && jump.tunnelIntensity <= 0.01;
    this.lzGroup.visible = show;
    if (!show || !target) return;

    const x = target.position.x - cameraWorldPos.x;
    const y = target.position.y - cameraWorldPos.y;
    const z = target.position.z - cameraWorldPos.z;
    this.lzGroup.position.set(x, y, z);
    const dist = Math.hypot(x, y, z);
    const pulse = 0.82 + 0.18 * Math.sin(elapsedTime * 5.8);
    const reticle = this.lzGroup.children[0];
    this.orientFlush(reticle, target.normal.x, target.normal.y, target.normal.z);
    const reticleScale = dist * 0.028 * pulse;
    reticle.scale.setScalar(reticleScale);
    this.lzRingMat.opacity = 0.62 + 0.3 * pulse;
    this.lzInnerMat.opacity = 0.5 + 0.32 * pulse;

    this.tmpNormal.set(target.normal.x, target.normal.y, target.normal.z);
    if (this.tmpNormal.lengthSq() < 1e-10) this.tmpNormal.set(0, 1, 0);
    this.tmpNormal.normalize();
    this.tmpQuat.setFromUnitVectors(new THREE.Vector3(0, 1, 0), this.tmpNormal);
    this.lzBeam.quaternion.copy(this.tmpQuat);
    const beamH = Math.max(LZ_BEAM_HEIGHT, planet.radius * 0.12);
    const beamR = dist * 0.012;
    this.lzBeam.scale.set(beamR, beamH, beamR);
    this.lzBeam.position.set(
      this.tmpNormal.x * beamH * 0.5,
      this.tmpNormal.y * beamH * 0.5,
      this.tmpNormal.z * beamH * 0.5
    );
    this.lzBeamUniforms.uTime.value = elapsedTime;
  }
}
