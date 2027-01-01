import * as THREE from 'three';
import { isMobileDevice } from '../core/device.ts';
import { runwayDirection, runwayFrame } from '../core/runway.ts';
import { samplePlanetTerrain } from '../core/terrainMath.ts';
import type { PlanetDef, Vec3 } from '../core/types.ts';

/**
 * Terrain cloud-shadow GLSL snippet for PlanetRenderer (TERRAIN_FRAG / OCEAN_FRAG).
 * Uses only PlanetRenderer's existing `noise3(vec3)` and `uRadius` (no extra uniforms).
 * Returns a light multiplier in [0.70, 1.00] over terrain / ocean.
 */
export const CLOUD_SHADOW_GLSL = /* glsl */ `
float aureliaCloudLight(vec3 worldPos, vec3 sunDir, float time) {
  float r = length(worldPos);
  vec3 up = worldPos / max(r, 1.0);
  float sunElev = dot(up, sunDir);
  float dayFade = smoothstep(0.02, 0.24, sunElev);
  if (dayFade <= 0.001) return 1.0;

  float alt = r - uRadius;
  float altFade = 1.0 - smoothstep(2600.0, 4400.0, alt);
  if (altFade <= 0.001) return 1.0;

  // Project surface point along sun ray to mean cumulus base/mid layer (~4.2 km ASL).
  float hDelta = max(0.0, (uRadius + 4200.0) - r);
  float sinElev = max(0.16, sunElev);
  float rayDist = min(hDelta / sinElev, 28000.0);
  vec3 cloudDir = normalize(worldPos + sunDir * rayDist);

  // Match Aurelia's gentle trade-wind drift (~22.8 m/s at R = 600 km).
  float ang = time * 0.000038;
  float ca = cos(ang);
  float sa = sin(ang);
  vec3 d = vec3(
    cloudDir.x * ca - cloudDir.z * sa,
    cloudDir.y,
    cloudDir.x * sa + cloudDir.z * ca
  );

  // Coherent multi-scale cumulus street + tower shadow pattern with clear-sky gaps.
  float macro = noise3(d * 24.0) * 0.62
              + noise3(d * 58.0 + vec3(7.3, -4.1, 2.9)) * 0.38;
  float detail = noise3(d * 132.0 - vec3(3.1, 5.7, -8.2)) * 0.20;
  float cover = smoothstep(0.055, 0.32, macro + detail);

  return 1.0 - 0.30 * cover * dayFade * altFade;
}
`;

// Planetary trade-wind angular velocity around +Y (~22.8 m/s at 600 km radius).
const WIND_ANGULAR_SPEED = 0.000038;

// Precomputed 3D billow volume resolution (32^3 RGBA8 = 128 KB, ~6-10 ms startup).
const NOISE_SIZE = 32;
const NOISE_MASK = NOISE_SIZE - 1;

// Altitude transition envelopes (meters ASL).
const CUMULUS_FADE_START = 18_000;
const CUMULUS_FADE_END = 42_000;
const SHAFTS_FADE_START = 10_500;
const SHAFTS_FADE_END = 20_500;
const ORBITAL_SHELL_ALT = 5_500;
const CIRRUS_SHELL_ALT = 15_500;

interface CloudBudget {
  isMobile: boolean;
  maxPuffs: number;
  maxShafts: number;
  streamRadius: number;
  cellSize: number;
  gridStep: number;
  horizonFadeStart: number;
  horizonFadeEnd: number;
  shellSegsW: number;
  shellSegsH: number;
  puffScale: number;
}

interface PuffRecord {
  // Position in wind-fixed planet coordinates (Float64, meters).
  wx: number;
  wy: number;
  wz: number;
  // Macro cloud-tower normal in wind-fixed coordinates.
  nx: number;
  ny: number;
  nz: number;
  radius: number;
  heightFrac: number;
  seedPhase: number;
  opacity: number;
  aspectY: number;
}

interface ShaftRecord {
  // Anchor in wind-fixed planet coordinates (Float64, meters) near cloud base edge.
  wx: number;
  wy: number;
  wz: number;
  width: number;
  length: number;
  seedPhase: number;
  intensity: number;
}

interface NoiseVolumeResult {
  texture: THREE.Data3DTexture;
  weatherField: Float32Array;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function hashInt3(x: number, y: number, z: number, seed: number): number {
  let h =
    Math.imul(x | 0, 374761393) +
    Math.imul(y | 0, 668265263) +
    Math.imul(z | 0, 2147483647) +
    Math.imul(seed | 0, 1597334677);
  h = (h ^ (h >>> 13)) | 0;
  h = Math.imul(h, 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function tileableValue3D(
  x: number,
  y: number,
  z: number,
  period: number,
  seed: number
): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const uz = fz * fz * (3 - 2 * fz);

  const wrap = (n: number) => ((n % period) + period) % period;
  const x0 = wrap(ix);
  const y0 = wrap(iy);
  const z0 = wrap(iz);
  const x1 = wrap(ix + 1);
  const y1 = wrap(iy + 1);
  const z1 = wrap(iz + 1);

  const c000 = hashInt3(x0, y0, z0, seed);
  const c100 = hashInt3(x1, y0, z0, seed);
  const c010 = hashInt3(x0, y1, z0, seed);
  const c110 = hashInt3(x1, y1, z0, seed);
  const c001 = hashInt3(x0, y0, z1, seed);
  const c101 = hashInt3(x1, y0, z1, seed);
  const c011 = hashInt3(x0, y1, z1, seed);
  const c111 = hashInt3(x1, y1, z1, seed);

  const x00 = c000 + (c100 - c000) * ux;
  const x10 = c010 + (c110 - c010) * ux;
  const x01 = c001 + (c101 - c001) * ux;
  const x11 = c011 + (c111 - c011) * ux;
  const y0v = x00 + (x10 - x00) * uy;
  const y1v = x01 + (x11 - x01) * uy;
  return y0v + (y1v - y0v) * uz;
}

function makeWorleyGrid(cells: number, seed: number): Float32Array {
  const total = cells * cells * cells;
  const pts = new Float32Array(total * 3);
  let k = 0;
  for (let z = 0; z < cells; z++) {
    for (let y = 0; y < cells; y++) {
      for (let x = 0; x < cells; x++) {
        pts[k++] = hashInt3(x, y, z, seed);
        pts[k++] = hashInt3(x, y, z, seed + 193);
        pts[k++] = hashInt3(x, y, z, seed + 419);
      }
    }
  }
  return pts;
}

function sampleWorleyGrid(
  pts: Float32Array,
  cells: number,
  u: number,
  v: number,
  w: number
): number {
  const gx = u * cells;
  const gy = v * cells;
  const gz = w * cells;
  const ix = Math.floor(gx);
  const iy = Math.floor(gy);
  const iz = Math.floor(gz);
  const mask = cells - 1;
  const c2 = cells * cells;
  let minD2 = 1e9;

  for (let dz = -1; dz <= 1; dz++) {
    const cz = (iz + dz) & mask;
    const zBase = cz * c2;
    const oz = iz + dz - gz;
    for (let dy = -1; dy <= 1; dy++) {
      const cy = (iy + dy) & mask;
      const yzBase = zBase + cy * cells;
      const oy = iy + dy - gy;
      for (let dx = -1; dx <= 1; dx++) {
        const cx = (ix + dx) & mask;
        const p = (yzBase + cx) * 3;
        const ex = ix + dx + pts[p] - gx;
        const ey = oy + pts[p + 1];
        const ez = oz + pts[p + 2];
        const d2 = ex * ex + ey * ey + ez * ez;
        if (d2 < minD2) minD2 = d2;
      }
    }
  }
  // Inverted cellular distance gives rounded cauliflower billows in [0, 1].
  return clamp01(1.0 - Math.sqrt(minD2) * 0.92);
}

/**
 * Generates a tileable 32^3 RGBA8 3D volume texture shared across all Aurelia cloud layers:
 * - R: Perlin-Worley cauliflower billow shape
 * - G: High-frequency Worley edge erosion
 * - B: Smooth macro weather FBM (also cached in JS for exact 3D-to-orbital alignment)
 * - A: Fine wispy cirrus / mist detail
 */
function buildCloudNoiseVolume(seed: number): NoiseVolumeResult {
  const size = NOISE_SIZE;
  const total = size * size * size;
  const data = new Uint8Array(total * 4);
  const weatherField = new Float32Array(total);
  const inv = 1 / size;

  const grid4 = makeWorleyGrid(4, seed + 11);
  const grid8a = makeWorleyGrid(8, seed + 37);
  const grid8b = makeWorleyGrid(8, seed + 211);

  let idx = 0;
  let wIdx = 0;
  for (let z = 0; z < size; z++) {
    const wz = z * inv;
    for (let y = 0; y < size; y++) {
      const wy = y * inv;
      for (let x = 0; x < size; x++) {
        const wx = x * inv;

        // R: Perlin-Worley billow (rounded puffy cumulus lobes).
        const w4 = sampleWorleyGrid(grid4, 4, wx, wy, wz);
        const w8 = sampleWorleyGrid(grid8a, 8, wx, wy, wz);
        const p4 = tileableValue3D(wx * 4, wy * 4, wz * 4, 4, seed + 71);
        const p8 = tileableValue3D(wx * 8, wy * 8, wz * 8, 8, seed + 109);
        const billow = clamp01(w4 * 0.56 + w8 * 0.24 + (p4 * 0.65 + p8 * 0.35) * 0.30);

        // G: Finer cauliflower erosion.
        const w12 = sampleWorleyGrid(grid8b, 8, wx, wy, wz);
        const p16 = tileableValue3D(wx * 16, wy * 16, wz * 16, 16, seed + 257);
        const erode = clamp01(w12 * 0.68 + p16 * 0.32);

        // B: Smooth periodic macro weather field (coherent banks & clear-sky corridors).
        const f1 = tileableValue3D(wx * 2, wy * 2, wz * 2, 2, seed + 313);
        const f2 = tileableValue3D(wx * 4, wy * 4, wz * 4, 4, seed + 389);
        const f3 = tileableValue3D(wx * 8, wy * 8, wz * 8, 8, seed + 467);
        const weather = clamp01(f1 * 0.52 + f2 * 0.32 + f3 * 0.16);
        weatherField[wIdx++] = weather;

        // A: Wispy cirrus / fine edge turbulence.
        const t1 = tileableValue3D(wx * 6, wy * 6, wz * 6, 6, seed + 547);
        const t2 = tileableValue3D(wx * 12, wy * 12, wz * 12, 12, seed + 619);
        const wisp = clamp01(t1 * 0.6 + t2 * 0.4);

        data[idx++] = Math.round(billow * 255);
        data[idx++] = Math.round(erode * 255);
        data[idx++] = Math.round(weather * 255);
        data[idx++] = Math.round(wisp * 255);
      }
    }
  }

  const texture = new THREE.Data3DTexture(data, size, size, size);
  texture.format = THREE.RGBAFormat;
  texture.type = THREE.UnsignedByteType;
  texture.wrapS = texture.wrapT = texture.wrapR = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;

  return { texture, weatherField };
}

function sampleWeatherVolume(field: Float32Array, u: number, v: number, w: number): number {
  const x = (((u % 1) + 1) % 1) * NOISE_SIZE - 0.5;
  const y = (((v % 1) + 1) % 1) * NOISE_SIZE - 0.5;
  const z = (((w % 1) + 1) % 1) * NOISE_SIZE - 0.5;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const x0 = ix & NOISE_MASK;
  const y0 = iy & NOISE_MASK;
  const z0 = iz & NOISE_MASK;
  const x1 = (x0 + 1) & NOISE_MASK;
  const y1 = (y0 + 1) & NOISE_MASK;
  const z1 = (z0 + 1) & NOISE_MASK;
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;

  const at = (ix: number, iy: number, iz: number) =>
    field[ix + (iy << 5) + (iz << 10)];

  const c000 = at(x0, y0, z0);
  const c100 = at(x1, y0, z0);
  const c010 = at(x0, y1, z0);
  const c110 = at(x1, y1, z0);
  const c001 = at(x0, y0, z1);
  const c101 = at(x1, y0, z1);
  const c011 = at(x0, y1, z1);
  const c111 = at(x1, y1, z1);

  const x00 = c000 + (c100 - c000) * fx;
  const x10 = c010 + (c110 - c010) * fx;
  const x01 = c001 + (c101 - c001) * fx;
  const x11 = c011 + (c111 - c011) * fx;
  const y0v = x00 + (x10 - x00) * fy;
  const y1v = x01 + (x11 - x01) * fy;
  return y0v + (y1v - y0v) * fz;
}

/**
 * Shared macro weather evaluator (unit sphere direction -> [0, 1] cloudiness).
 * Used identically in JS (3D cumulus placement) and GLSL (orbital shell) so
 * cloud banks and clear-sky corridors align seamlessly across all altitudes.
 */
function evaluateMacroWeatherJS(field: Float32Array, dx: number, dy: number, dz: number): number {
  const w1 = sampleWeatherVolume(field, dx * 2.4 + 0.13, dy * 2.8 + 0.27, dz * 2.4 + 0.41);
  const w2 = sampleWeatherVolume(field, dx * 5.6 - 0.31, dy * 6.4 + 0.19, dz * 5.6 - 0.17);
  const w3 = sampleWeatherVolume(field, dx * 11.2 + 0.52, dy * 11.2 - 0.44, dz * 11.2 + 0.08);
  return w1 * 0.56 + w2 * 0.30 + w3 * 0.14;
}

function makeColor(rgb: [number, number, number]): THREE.Color {
  return new THREE.Color(rgb[0], rgb[1], rgb[2]);
}

function normalize3(x: number, y: number, z: number): Vec3 {
  const len = Math.hypot(x, y, z) || 1;
  return { x: x / len, y: y / len, z: z / len };
}

/** Allocation-free descending introsort/quicksort on paired index + float key arrays. */
function sortIndicesDescending(
  indices: Int32Array,
  keys: Float32Array,
  count: number,
  stack: Int32Array
): void {
  if (count <= 1) return;
  let sp = 0;
  stack[sp++] = 0;
  stack[sp++] = count - 1;

  while (sp > 0) {
    const hi = stack[--sp];
    const lo = stack[--sp];
    if (hi - lo <= 16) {
      for (let i = lo + 1; i <= hi; i++) {
        const idx = indices[i];
        const k = keys[i];
        let j = i - 1;
        while (j >= lo && keys[j] < k) {
          indices[j + 1] = indices[j];
          keys[j + 1] = keys[j];
          j--;
        }
        indices[j + 1] = idx;
        keys[j + 1] = k;
      }
      continue;
    }

    const mid = (lo + hi) >>> 1;
    // Median-of-three pivot selection.
    if (keys[mid] > keys[lo]) {
      const tk = keys[lo]; keys[lo] = keys[mid]; keys[mid] = tk;
      const ti = indices[lo]; indices[lo] = indices[mid]; indices[mid] = ti;
    }
    if (keys[hi] > keys[lo]) {
      const tk = keys[lo]; keys[lo] = keys[hi]; keys[hi] = tk;
      const ti = indices[lo]; indices[lo] = indices[hi]; indices[hi] = ti;
    }
    if (keys[hi] > keys[mid]) {
      const tk = keys[mid]; keys[mid] = keys[hi]; keys[hi] = tk;
      const ti = indices[mid]; indices[mid] = indices[hi]; indices[hi] = ti;
    }

    const pivot = keys[mid];
    let i = lo;
    let j = hi;
    while (i <= j) {
      while (keys[i] > pivot) i++;
      while (keys[j] < pivot) j--;
      if (i <= j) {
        const tk = keys[i]; keys[i] = keys[j]; keys[j] = tk;
        const ti = indices[i]; indices[i] = indices[j]; indices[j] = ti;
        i++;
        j--;
      }
    }
    if (j - lo > hi - i) {
      if (lo < j) {
        stack[sp++] = lo;
        stack[sp++] = j;
      }
      if (i < hi) {
        stack[sp++] = i;
        stack[sp++] = hi;
      }
    } else {
      if (i < hi) {
        stack[sp++] = i;
        stack[sp++] = hi;
      }
      if (lo < j) {
        stack[sp++] = lo;
        stack[sp++] = j;
      }
    }
  }
}

// ============================================================================
// SHADERS
// ============================================================================

const COMMON_CLOUD_GLSL = /* glsl */ `
float acMax3(vec3 c) { return max(c.r, max(c.g, c.b)); }

// Match PlanetRenderer's highlight compression so bright sunlit clouds preserve
// warm hue and never trigger blinding whiteout bloom.
vec3 acReflected(vec3 col) {
  return col / (1.0 + max(0.0, acMax3(col) - 0.52));
}

float acHgPhase(float cosTheta, float g) {
  float g2 = g * g;
  return (1.0 - g2) / (4.0 * 3.14159265 * pow(max(0.002, 1.0 + g2 - 2.0 * g * cosTheta), 1.5));
}

float acGolden(float sunElev) {
  float s = sunElev - 0.045;
  return exp(-34.0 * s * s);
}

vec3 acRotY(vec3 v, float ang) {
  float c = cos(ang);
  float s = sin(ang);
  return vec3(v.x * c + v.z * s, v.y, -v.x * s + v.z * c);
}
`;

// ----------------------------------------------------------------------------
// 1. Towering 3D Volumetric Cumulus Puffs (Spherical-Volume Impostor Billboards)
// ----------------------------------------------------------------------------

const CUMULUS_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>

attribute vec3 aCenter;
attribute vec4 aParams;      // x: radius, y: heightFrac (0..1), z: seedPhase, w: opacityMul
attribute vec4 aClusterInfo; // xyz: macro cloud-tower normal (wind-rotated), w: aspectY

uniform vec3 uPlanetCenter;
uniform float uWindAngle;

varying vec2 vQuad;
varying vec3 vEyePos;
varying vec3 vPuffUp;
varying vec3 vMacroNormal;
varying vec3 vBillRight;
varying vec3 vBillUp;
varying vec3 vToCam;
varying vec3 vNoiseRight;
varying vec3 vNoiseUp;
varying vec3 vNoiseToCam;
varying vec4 vParams;
varying float vCamDist;
varying float vAspectY;

vec3 rotYInv(vec3 v, float ang) {
  float c = cos(ang);
  float s = sin(ang);
  return vec3(v.x * c - v.z * s, v.y, v.x * s + v.z * c);
}

void main() {
  float radius = aParams.x;
  float camDist = max(length(aCenter), 1.0);
  vec3 toCam = -aCenter / camDist;

  // Camera basis from viewMatrix (rows are world-space camera axes).
  vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 camUp    = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);

  // Spherical-facing billboard perpendicular to camera-to-puff ray avoids
  // perspective distortion at wide FOV screen corners.
  vec3 refUp = abs(dot(toCam, camUp)) > 0.985 ? camRight : camUp;
  vec3 billRight = normalize(cross(refUp, toCam));
  vec3 billUp = cross(toCam, billRight);

  // World-space radial vertical at this puff (true planetary curvature).
  vec3 puffUp = normalize(aCenter - uPlanetCenter);

  vec2 q = position.xy; // [-1, 1]
  // Slight perspective expansion when very close keeps volumetric silhouette smooth.
  float quadScale = radius * 1.12;
  vec3 eyePos = aCenter + (billRight * q.x + billUp * q.y) * quadScale;

  vQuad = q;
  vEyePos = eyePos;
  vPuffUp = puffUp;
  vMacroNormal = normalize(aClusterInfo.xyz);
  vBillRight = billRight;
  vBillUp = billUp;
  vToCam = toCam;

  // Pre-rotate billboard axes into wind-fixed space so 3D billow textures
  // stay 100% locked to drifting clouds and NEVER spin with aircraft roll!
  vNoiseRight = rotYInv(billRight, uWindAngle);
  vNoiseUp    = rotYInv(billUp, uWindAngle);
  vNoiseToCam = rotYInv(toCam, uWindAngle);

  vParams = aParams;
  vCamDist = camDist;
  vAspectY = aClusterInfo.w;

  gl_Position = projectionMatrix * viewMatrix * vec4(eyePos, 1.0);
  #include <logdepthbuf_vertex>
}
`;

const CUMULUS_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>

uniform sampler3D uCloudNoise;
uniform vec3 uSunDir;
uniform vec3 uStar;
uniform vec3 uAtmoColor;
uniform vec3 uSunsetColor;
uniform vec3 uCloudColor;
uniform float uTime;
uniform float uGlobalAlpha;
uniform float uHorizonFadeStart;
uniform float uHorizonFadeEnd;
uniform float uWindAngle;
uniform float uIsMobile;

varying vec2 vQuad;
varying vec3 vEyePos;
varying vec3 vPuffUp;
varying vec3 vMacroNormal;
varying vec3 vBillRight;
varying vec3 vBillUp;
varying vec3 vToCam;
varying vec3 vNoiseRight;
varying vec3 vNoiseUp;
varying vec3 vNoiseToCam;
varying vec4 vParams;
varying float vCamDist;
varying float vAspectY;

` + COMMON_CLOUD_GLSL + /* glsl */ `

void main() {
  float r2 = dot(vQuad, vQuad);
  if (r2 >= 1.0) discard;

  float radius = vParams.x;
  float heightFrac = vParams.y;
  float seedPhase = vParams.z;
  float puffOpacity = vParams.w * uGlobalAlpha;
  if (puffOpacity <= 0.004) discard;

  // Spherical-volume coordinate in world space (parallax-accurate as you orbit/roll).
  float zSphere = sqrt(max(0.0, 1.0 - r2));
  vec3 quadDir = vBillRight * vQuad.x + vBillUp * vQuad.y;
  vec3 worldDir = quadDir + vToCam * (zSphere * 0.72);
  vec3 puffNormal = normalize(worldDir);
  float localVert = dot(worldDir, vPuffUp); // -1 at bottom, +1 at top

  // True 3D oblate spheroid projection along planet-radial vertical:
  // broad flat bases when viewed from the side, perfectly round when viewed from above.
  float quadVert = dot(quadDir, vPuffUp);
  float vStretch = 1.0 / clamp(vAspectY * .81, 0.44, 1.0) - 1.0;
  vec3 shapedQuad = quadDir + vPuffUp * (quadVert * vStretch);
  float e2 = dot(shapedQuad, shapedQuad);
  if (e2 >= 1.0) discard;

  // Flat-ish cumulus condensation base for low-tier puffs, billowing crowns above.
  float baseFlatten = (1.0 - smoothstep(0.0, 0.34, heightFrac))
                    * (1.0 - smoothstep(-0.58, -0.08, localVert));
  float env = pow(max(0.0, 1.0 - e2), 0.74) * (1.0 - 0.52 * baseFlatten);

  // Wind-locked 3D volumetric sample coordinates with slow convective boiling.
  vec3 noiseDir = vNoiseRight * vQuad.x + vNoiseUp * vQuad.y + vNoiseToCam * (zSphere * 0.70);
  vec3 seedOff = vec3(
    fract(seedPhase * 0.137),
    fract(seedPhase * 0.293),
    fract(seedPhase * 0.419)
  );
  vec3 boil = vec3(0.0, -uTime * 0.0045, 0.0);
  vec3 uvw1 = noiseDir * 0.57 + seedOff + boil;

  vec4 n1 = texture(uCloudNoise, uvw1);
  // Second finer cauliflower octave (skipped on very distant mobile puffs for speed).
  float erode = n1.g;
  if (uIsMobile < 0.5 || vCamDist < 38000.0) {
    vec4 n2 = texture(uCloudNoise, uvw1 * 2.15 + vec3(0.37, -0.21, 0.14) + boil * 1.4);
    erode = mix(n1.g, n2.g, 0.62);
  }

  float billow = n1.r * 0.64 + erode * 0.36;
  // Carve crisp yet feathery cauliflower silhouettes well inside the quad boundary.
  float edgeMask = smoothstep(0.0, 0.26, env);
  float turbulence = (billow - .5) * 1.82 + (n1.a - .5) * .48;
  float rawDensity = env + turbulence - .26;
  float density = smoothstep(.035, .44, rawDensity) * edgeMask;
  if (density <= 0.008) discard;

  // Directional 3D self-shadow tap shifted along the sun ray in wind-fixed noise space.
  vec3 sunNoiseDir = acRotY(uSunDir, -uWindAngle);
  float nSun = texture(uCloudNoise, uvw1 + sunNoiseDir * 0.16).r;
  float microShadow = clamp((nSun - n1.r * 0.48) * 1.35, 0.0, 1.0);

  // Lighting geometry.
  vec3 viewDir = normalize(vEyePos);
  float sunElev = dot(vPuffUp, uSunDir);
  float day = smoothstep(-0.14, 0.24, sunElev);
  float golden = acGolden(sunElev);
  float night = 1.0 - day;
  float cosTheta = clamp(dot(viewDir, uSunDir), -1.0, 1.0);

  // Unified macro-tower + micro-puff sun exposure (prevents "cotton ball" look).
  float macroLit = dot(vMacroNormal, uSunDir) * 0.5 + 0.5;
  float puffLit  = dot(puffNormal, uSunDir) * 0.5 + 0.5;
  float topLit   = clamp(heightFrac * 0.78 + (localVert * 0.5 + 0.5) * 0.36, 0.0, 1.0);
  float sunExposure = clamp(macroLit * .24 + topLit * .48 + puffLit * .28
                         + .85 * (n1.r - nSun) + turbulence * .19, 0., 1.);

  // Optical depth along the sun path through the cloud tower.
  float opticalDepth = mix(1.48, 0.14, sunExposure) + microShadow * 0.68 + density * 0.38;
  float beer = exp(-opticalDepth * 1.38);
  float multiScatter = exp(-opticalDepth * 0.44) * 0.62;
  float powder = 1.0 - 0.54 * exp(-density * 3.2);
  float directTrans = mix(beer, max(beer, multiScatter), 0.56)
                    * mix(1.0, powder, smoothstep(-0.1, 0.85, cosTheta));

  // Dual-lobe Henyey-Greenstein scattering for creamy faces & glowing silver linings.
  float phaseBroad = mix(acHgPhase(cosTheta, 0.34), acHgPhase(cosTheta, -0.22), 0.38) * 7.8;
  float phaseSilver = pow(max(0.0, cosTheta), 6.0) * 0.65
                    + pow(max(0.0, cosTheta), 26.0) * 1.45;

  // Sun color transitions cleanly from warm ivory daylight to rich sunset gold/coral.
  vec3 sunCol = mix(uStar, uSunsetColor * 1.18, golden * 0.86);

  // Painterly cerulean / cobalt sky-blue ambient shadows (never muddy grey).
  vec3 deepBlueShadow = mix(vec3(0.11, 0.21, 0.40), uAtmoColor * vec3(0.44, 0.56, 0.78), 0.52);
  vec3 upperSkyShadow = mix(vec3(0.32, 0.48, 0.76), uAtmoColor * vec3(0.76, 0.86, 1.00), 0.58);
  deepBlueShadow = mix(deepBlueShadow, vec3(0.24, 0.16, 0.32), golden * 0.68);
  upperSkyShadow = mix(upperSkyShadow, vec3(0.56, 0.34, 0.45), golden * 0.56);

  vec3 ambient = mix(deepBlueShadow, upperSkyShadow, topLit) * day;
  // Subtle warm terrain/ocean bounce on low cloud undersides.
  ambient += vec3(0.035, 0.068, 0.058) * (1.0 - heightFrac) * max(0.0, -localVert) * day;

  // Direct sunlit faces & sculptural cauliflower rims.
  vec3 direct = sunCol * uCloudColor * directTrans * (0.72 + 0.32 * phaseBroad) * day;

  // Crisp silver lining on thin backlit edges facing the sun.
  float thinEdge = smoothstep(0.02, 0.36, density) * (1.0 - density * 0.68);
  vec3 silverCol = mix(uStar, uSunsetColor * 1.25, golden * 0.72);
  vec3 silver = silverCol * thinEdge * phaseSilver * (0.38 + 0.62 * beer) * day * 0.96;
  // Subtle warm sunward silhouette sheen on towering turrets.
  float turretRim = pow(1.0 - zSphere, 2.0) * smoothstep(0.25, 0.95, dot(puffNormal, uSunDir)) * heightFrac;
  silver += sunCol * turretRim * day * 0.18;

  // Night-side cool moonlit silhouettes.
  vec3 nightCol = mix(vec3(0.018, 0.030, 0.058), vec3(0.044, 0.068, 0.115), topLit)
                + vec3(0.012, 0.020, 0.034) * thinEdge;

  vec3 col = ambient * .39 + direct * mix(.52, 2.05, sunExposure) + silver + nightCol * night;
  col = acReflected(col);

  // Aerial perspective (airlight) so distant towers melt gracefully into the horizon sky.
  float dist = length(vEyePos);
  float grazing = 1.0 - clamp(abs(dot(vPuffUp, -viewDir)), 0.0, 1.0);
  float fog = 1.0 - exp(-dist / 108000.0);
  float airAmt = clamp(fog * (0.10 + 0.56 * grazing * grazing), 0.0, 0.74);
  vec3 haze = uAtmoColor * (0.010 + 0.44 * smoothstep(-0.22, 0.42, sunElev))
            + uSunsetColor * golden * 0.38;
  col = mix(col, haze, airAmt);

  // Smooth horizon handoff to Orbital Planetary Cloud Shell.
  float horizonFade = 1.0 - smoothstep(uHorizonFadeStart, uHorizonFadeEnd, vCamDist);

  // Anti-whiteout fly-through: solid puff core smoothly parts around the aircraft,
  // leaving only gentle translucent rushing mist when flying inside a cloud.
  float nearCoreFade = smoothstep(radius * 0.24, radius * 1.25, vCamDist);
  float insideMist = (1.0 - nearCoreFade) * smoothstep(radius * 0.06, radius * 0.48, vCamDist) * 0.14;

  float nightOpacity = mix(0.50, 1.0, day);
  float alpha = density * puffOpacity * horizonFade * nightOpacity * (0.86 * nearCoreFade + insideMist);
  alpha = min(alpha, mix(0.24, 0.90, nearCoreFade));
  if (alpha <= 0.005) discard;

  gl_FragColor = vec4(col, alpha);
  #include <logdepthbuf_fragment>
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// ----------------------------------------------------------------------------
// 2. Atmospheric Light Shafts (Axial Sun-Aligned Volumetric Crepuscular Beams)
// ----------------------------------------------------------------------------

const SHAFT_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>

attribute vec3 aAnchor;    // camera-relative top anchor at cloud-base edge
attribute vec4 aShaftData; // x: width, y: length, z: seedPhase, w: intensity

uniform vec3 uSunDir;
uniform vec3 uPlanetCenter;

varying vec2 vUv;
varying vec3 vEyePos;
varying vec3 vUp;
varying float vViewSin;
varying float vSeed;
varying float vIntensity;

void main() {
  float width = aShaftData.x;
  float len   = aShaftData.y;
  // Shaft descends from cloud base anchor along -uSunDir toward terrain.
  vec3 midPos = aAnchor - uSunDir * (len * 0.5);
  vec3 toCam = normalize(-midPos);

  // Axial billboard: locked parallel to uSunDir, facing camera laterally.
  vec3 side = cross(uSunDir, toCam);
  float sideLen = length(side);
  vec3 right = sideLen > 0.001 ? side / sideLen : vec3(1.0, 0.0, 0.0);

  // Slight natural widening as the sunbeam fans toward the ground (uv.y = 0 top, 1 bottom).
  float tDown = uv.y;
  float halfW = width * (0.52 + 0.42 * tDown);
  vec3 eyePos = aAnchor - uSunDir * (tDown * len) + right * (position.x * halfW);

  vUv = uv;
  vEyePos = eyePos;
  vUp = normalize(midPos - uPlanetCenter);
  vViewSin = sideLen; // sin(angle between view ray and sun ray) -> fades gracefully when looking straight down shaft
  vSeed = aShaftData.z;
  vIntensity = aShaftData.w;

  gl_Position = projectionMatrix * viewMatrix * vec4(eyePos, 1.0);
  #include <logdepthbuf_vertex>
}
`;

const SHAFT_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>

uniform vec3 uSunDir;
uniform vec3 uStar;
uniform vec3 uAtmoColor;
uniform vec3 uSunsetColor;
uniform float uTime;
uniform float uGlobalAlpha;

varying vec2 vUv;
varying vec3 vEyePos;
varying vec3 vUp;
varying float vViewSin;
varying float vSeed;
varying float vIntensity;

` + COMMON_CLOUD_GLSL + /* glsl */ `

void main() {
  float sunElev = dot(vUp, uSunDir);
  float day = smoothstep(0.03, 0.24, sunElev);
  if (day <= 0.002 || uGlobalAlpha <= 0.002) discard;

  // Soft lateral Gaussian envelope + multi-streak crepuscular sub-beams.
  float x = vUv.x * 2.0 - 1.0;
  float across = pow(max(0.0, 1.0 - x * x), 2.1);

  float drift = uTime * 0.055 + vSeed * 6.2831;
  float streaks = 0.54
                + 0.28 * sin(vUv.x * 13.0 + drift + vUv.y * 1.4)
                + 0.18 * sin(vUv.x * 27.0 - drift * 0.7);
  streaks = clamp(streaks, 0.22, 1.0);

  // Soft entry at cloud base (vUv.y = 0) and gentle dissolution near ground (vUv.y = 1).
  float along = smoothstep(0.0, 0.16, vUv.y) * (1.0 - smoothstep(0.55, 1.0, vUv.y));

  // Distance + viewing angle modulation (prevent clipping or flat edge-on planes).
  float dist = length(vEyePos);
  float nearFade = smoothstep(750.0, 3200.0, dist);
  float farFade = 1.0 - smoothstep(26000.0, 52000.0, dist);
  float angleFade = smoothstep(0.14, 0.52, vViewSin);

  // Mie forward-scattering glow strongest when looking toward the sun.
  vec3 viewDir = normalize(vEyePos);
  float cosTheta = clamp(dot(viewDir, uSunDir), -1.0, 1.0);
  float forwardBoost = 0.34 + 0.66 * pow(0.5 + 0.5 * cosTheta, 2.2)
                     + 0.55 * pow(max(0.0, cosTheta), 6.0);

  float golden = acGolden(sunElev);
  vec3 shaftCol = mix(
    mix(uAtmoColor * 0.55 + uStar * 0.62, uStar * 1.05, 0.65),
    uSunsetColor * 1.15,
    golden * 0.82
  );

  float strength = across * streaks * along * nearFade * farFade * angleFade
                 * forwardBoost * day * vIntensity * uGlobalAlpha * 0.105;
  if (strength <= 0.0015) discard;

  gl_FragColor = vec4(shaftCol * strength, strength);
  #include <logdepthbuf_fragment>
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// ----------------------------------------------------------------------------
// 3. High-Altitude Painterly Cirrus Veil (Curved Shell at R + 15.5 km)
// ----------------------------------------------------------------------------

const CIRRUS_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>

varying vec3 vPlanet;
varying vec3 vEyePos;

void main() {
  vPlanet = position;
  vEyePos = (modelMatrix * vec4(position, 1.0)).xyz;
  gl_Position = projectionMatrix * viewMatrix * vec4(vEyePos, 1.0);
  #include <logdepthbuf_vertex>
}
`;

const CIRRUS_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>

uniform sampler3D uCloudNoise;
uniform vec3 uSunDir;
uniform vec3 uStar;
uniform vec3 uAtmoColor;
uniform vec3 uSunsetColor;
uniform vec3 uCloudColor;
uniform float uTime;
uniform float uWindAngle;
uniform float uCamAlt;

varying vec3 vPlanet;
varying vec3 vEyePos;

` + COMMON_CLOUD_GLSL + /* glsl */ `

void main() {
  vec3 up = normalize(vPlanet);
  vec3 viewDir = normalize(vEyePos);
  float dist = length(vEyePos);

  // Fade gently near the camera when passing through 15.5 km and fade out in deep orbit.
  float nearFade = smoothstep(550.0, 3200.0, dist);
  float orbitFade = 1.0 - smoothstep(58000.0, 145000.0, uCamAlt);
  float grazingFade = smoothstep(0.015, 0.18, abs(dot(up, -viewDir)));
  float baseFade = nearFade * orbitFade * grazingFade;
  if (baseFade <= 0.004) discard;

  // Higher-altitude jet-stream drift (slightly faster than lower trade winds).
  vec3 d = acRotY(up, -uWindAngle * 1.45);

  // Anisotropic stretched mare's-tail cirrus streaks along planetary trade latitudes.
  vec3 warp = vec3(
    texture(uCloudNoise, d * 3.8 + vec3(0.11, 0.23, 0.37)).a - 0.5,
    0.0,
    texture(uCloudNoise, d * 3.8 + vec3(0.61, 0.17, 0.43)).a - 0.5
  );
  vec3 p = d * vec3(5.2, 13.5, 5.2) + warp * 0.48;
  float band = texture(uCloudNoise, p * 0.48).b;
  float streak = texture(uCloudNoise, p * vec3(0.85, 2.6, 0.85) + vec3(0.2, 0.0, -0.3)).a;
  float fine = texture(uCloudNoise, p * vec3(2.4, 6.2, 2.4)).g;

  float wisp = smoothstep(0.50, 0.84, band * 0.62 + streak * 0.46)
             * smoothstep(0.24, 0.78, streak * 0.65 + fine * 0.35);
  if (wisp <= 0.008) discard;

  float sunElev = dot(up, uSunDir);
  float day = smoothstep(-0.18, 0.22, sunElev);
  float golden = acGolden(sunElev + 0.03);
  float cosTheta = clamp(dot(viewDir, uSunDir), -1.0, 1.0);
  float silver = pow(max(0.0, cosTheta), 10.0) * 0.65;

  vec3 sunCol = mix(uStar, uSunsetColor * 1.25, golden * 0.90);
  vec3 col = mix(vec3(0.03, 0.05, 0.09), sunCol * uCloudColor * 0.92 + uAtmoColor * 0.16, day);
  col += sunCol * silver * day * 0.55;
  col = acReflected(col);

  float alpha = wisp * 0.30 * baseFade * mix(0.28, 1.0, day);
  if (alpha <= 0.005) discard;

  gl_FragColor = vec4(col, alpha);
  #include <logdepthbuf_fragment>
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// ----------------------------------------------------------------------------
// 4. Seamless Orbital & Far-Horizon Planetary Cloud Shell (R + 5.5 km)
// ----------------------------------------------------------------------------

const ORBITAL_CLOUD_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>

varying vec3 vPlanet;
varying vec3 vEyePos;

void main() {
  vPlanet = position;
  vEyePos = (modelMatrix * vec4(position, 1.0)).xyz;
  gl_Position = projectionMatrix * viewMatrix * vec4(vEyePos, 1.0);
  #include <logdepthbuf_vertex>
}
`;

const ORBITAL_CLOUD_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>

uniform sampler3D uCloudNoise;
uniform vec3 uSunDir;
uniform vec3 uStar;
uniform vec3 uAtmoColor;
uniform vec3 uSunsetColor;
uniform vec3 uCloudColor;
uniform vec3 uCamUp;
uniform float uRadius;
uniform float uCamAlt;
uniform float uWindAngle;
uniform float uCoverage;
uniform float uHorizonFadeStart;
uniform float uHorizonFadeEnd;

varying vec3 vPlanet;
varying vec3 vEyePos;

` + COMMON_CLOUD_GLSL + /* glsl */ `

float sampleMacroWeather(vec3 d) {
  float w1 = texture(uCloudNoise, d * vec3(2.4, 2.8, 2.4) + vec3(0.13, 0.27, 0.41)).b;
  float w2 = texture(uCloudNoise, d * vec3(5.6, 6.4, 5.6) + vec3(-0.31, 0.19, -0.17)).b;
  float w3 = texture(uCloudNoise, d * 11.2 + vec3(0.52, -0.44, 0.08)).b;
  return w1 * 0.56 + w2 * 0.30 + w3 * 0.14;
}

float samplePlanetaryCloud(vec3 d, out float billowsOut) {
  // Subtle planetary trade-wind curl for organic synoptic weather bands in orbit.
  float swirlA = texture(uCloudNoise, d * 2.1 + vec3(0.31, 0.17, 0.63)).a - 0.5;
  float swirlB = texture(uCloudNoise, d * 2.1 + vec3(-0.41, 0.53, 0.19)).a - 0.5;
  vec3 tangentSwirl = cross(d, vec3(swirlA, swirlB * 0.6, -swirlA)) * 0.055;
  vec3 p = normalize(d + tangentSwirl);

  float macro = sampleMacroWeather(p);
  float billow = texture(uCloudNoise, p * 18.0 + vec3(0.12, -0.24, 0.31)).r;
  float fine = texture(uCloudNoise, p * 44.0 - vec3(0.08, 0.19, -0.14)).g;
  billowsOut = billow * 0.68 + fine * 0.32;

  float threshold = 0.54 - (uCoverage - 0.42) * 0.45;
  float shaped = macro * 0.72 + billowsOut * 0.36;
  return smoothstep(threshold - 0.08, threshold + 0.18, shaped);
}

void main() {
  vec3 up = normalize(vPlanet);
  vec3 viewDir = normalize(vEyePos);
  float dist = length(vEyePos);

  // Seamless dual crossfade:
  // - At low altitude, carve a clean window where 3D instanced cumulus own the sky,
  //   fading in smoothly toward the distant curved horizon.
  // - As camera ascends from 14 km -> 36 km into orbit/map view, close the window
  //   smoothly for a full-planet cloud deck.
  float surfDist = length(up - uCamUp) * uRadius;
  float holeWeight = 1.0 - smoothstep(14000.0, 36000.0, uCamAlt);
  float radialMask = mix(1.0, smoothstep(uHorizonFadeStart - 6000.0, uHorizonFadeEnd - 4000.0, surfDist), holeWeight);
  float nearCamFade = smoothstep(1200.0, 6500.0, dist);
  float facing = abs(dot(up, -viewDir));
  float limbFade = smoothstep(0.008, 0.14, facing);
  float shellMask = radialMask * nearCamFade * limbFade;
  if (shellMask <= 0.004) discard;

  vec3 d = acRotY(up, -uWindAngle);
  float billows = 0.0;
  float body = samplePlanetaryCloud(d, billows);
  if (body <= 0.008) discard;

  // Directional relief self-shadowing along tangent sun direction.
  float sunElev = dot(up, uSunDir);
  vec3 sunTangent = uSunDir - up * sunElev;
  float stLen = length(sunTangent);
  vec3 sunStep = stLen > 0.001 ? (sunTangent / stLen) * 0.0075 : vec3(0.0);
  float dummyB = 0.0;
  float bodySun = samplePlanetaryCloud(normalize(d + acRotY(sunStep, -uWindAngle)), dummyB);
  float selfShade = smoothstep(-0.08, 0.34, bodySun - body * 0.85);

  float day = smoothstep(-0.15, 0.28, sunElev);
  float golden = acGolden(sunElev);
  float night = 1.0 - day;
  float cosTheta = clamp(dot(viewDir, uSunDir), -1.0, 1.0);
  float silver = pow(max(0.0, cosTheta), 10.0) * (1.0 - body * 0.55);

  vec3 sunCol = mix(uStar, uSunsetColor * 1.18, golden * 0.86);
  vec3 blueShadow = mix(vec3(0.14, 0.25, 0.46), uAtmoColor * vec3(0.55, 0.68, 0.90), 0.52);
  blueShadow = mix(blueShadow, vec3(0.32, 0.18, 0.36), golden * 0.62);

  // Underside view (when below 5.5 km looking toward far horizon) stays slightly cooler/shaded.
  float viewingFromAbove = smoothstep(-0.15, 0.15, dot(up, -viewDir));
  float litWeight = clamp((0.68 + 0.34 * body + 0.22 * billows - 0.38 * selfShade)
                  * mix(0.76, 1.0, viewingFromAbove), 0.12, 1.15);

  vec3 dayCol = mix(blueShadow * 0.72, sunCol * uCloudColor * 1.02, litWeight)
              + sunCol * silver * 0.48
              + uSunsetColor * golden * (1.05 - body * 0.45) * 0.24;
  vec3 nightCol = vec3(0.022, 0.036, 0.068) * (0.65 + 0.5 * body);
  vec3 col = acReflected(mix(nightCol, dayCol, day));

  // Subtle horizon airlight when viewed from low altitude.
  float lowAltBlend = 1.0 - smoothstep(15000.0, 60000.0, uCamAlt);
  float horizonHaze = lowAltBlend * (1.0 - exp(-dist / 135000.0)) * (1.0 - facing) * 0.55;
  vec3 haze = uAtmoColor * (0.012 + 0.44 * smoothstep(-0.22, 0.42, sunElev))
            + uSunsetColor * golden * 0.34;
  col = mix(col, haze, clamp(horizonHaze, 0.0, 0.65));

  float alpha = min(0.88, body * 0.86) * shellMask * mix(0.46, 1.0, day);
  if (alpha <= 0.005) discard;

  gl_FragColor = vec4(col, alpha);
  #include <logdepthbuf_fragment>
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// ============================================================================
// MAIN CLASS
// ============================================================================

export class AureliaClouds {
  readonly group: THREE.Group;

  private readonly planet: PlanetDef;
  private readonly budget: CloudBudget;
  private readonly noiseTexture: THREE.Data3DTexture;
  private readonly weatherField: Float32Array;
  private readonly sunDir: Vec3;
  private readonly padDir: Vec3;
  private readonly runwayMidDir: Vec3;

  // Meshes
  private readonly cumulusMesh: THREE.Mesh;
  private readonly cumulusGeo: THREE.InstancedBufferGeometry;
  private readonly cumulusMat: THREE.ShaderMaterial;

  private readonly shaftsMesh: THREE.Mesh;
  private readonly shaftsGeo: THREE.InstancedBufferGeometry;
  private readonly shaftsMat: THREE.ShaderMaterial;

  private readonly cirrusMesh: THREE.Mesh;
  private readonly cirrusMat: THREE.ShaderMaterial;

  private readonly orbitalMesh: THREE.Mesh;
  private readonly orbitalMat: THREE.ShaderMaterial;

  // Preallocated instance attribute arrays (zero per-frame allocations)
  private readonly puffCenters: Float32Array;
  private readonly puffParams: Float32Array;
  private readonly puffClusterInfo: Float32Array;
  private readonly puffCenterAttr: THREE.InstancedBufferAttribute;
  private readonly puffParamAttr: THREE.InstancedBufferAttribute;
  private readonly puffClusterAttr: THREE.InstancedBufferAttribute;

  private readonly shaftAnchors: Float32Array;
  private readonly shaftData: Float32Array;
  private readonly shaftAnchorAttr: THREE.InstancedBufferAttribute;
  private readonly shaftDataAttr: THREE.InstancedBufferAttribute;

  // Streamed wind-fixed cloud records & sorting scratch buffers
  private readonly puffs: PuffRecord[] = [];
  private readonly shafts: ShaftRecord[] = [];
  private readonly sortIndices: Int32Array;
  private readonly sortDistSq: Float32Array;
  private readonly sortStack: Int32Array;
  private readonly terrainAltCache = new Map<number, number>();
  private readonly seenCells = new Set<number>();

  // Last streaming center in wind-fixed unit direction
  private lastStreamDir: Vec3 | null = null;
  private readonly tmpPlanetCenter = new THREE.Vector3();
  private readonly tmpCamUp = new THREE.Vector3();
  private disposed = false;

  constructor(planet: PlanetDef) {
    this.planet = planet;
    this.group = new THREE.Group();
    this.group.name = 'AureliaClouds';

    const isMobile = isMobileDevice();
    this.budget = isMobile
      ? {
          isMobile: true,
          maxPuffs: 620,
          maxShafts: 28,
          streamRadius: 68_000,
          cellSize: 7_800,
          gridStep: 7_200,
          horizonFadeStart: 46_000,
          horizonFadeEnd: 72_000,
          shellSegsW: 72,
          shellSegsH: 48,
          puffScale: 1.12,
        }
      : {
          isMobile: false,
          maxPuffs: 1_240,
          maxShafts: 54,
          streamRadius: 82_000,
          cellSize: 6_900,
          gridStep: 6_400,
          horizonFadeStart: 54_000,
          horizonFadeEnd: 84_000,
          shellSegsW: 112,
          shellSegsH: 72,
          puffScale: 1.0,
        };

    this.sunDir = normalize3(planet.sunDir.x, planet.sunDir.y, planet.sunDir.z);
    this.padDir = normalize3(planet.launchpadDir.x, planet.launchpadDir.y, planet.launchpadDir.z);
    const rw = runwayFrame(planet);
    this.runwayMidDir = runwayDirection(rw, 850, 0);

    const volume = buildCloudNoiseVolume(planet.seed);
    this.noiseTexture = volume.texture;
    this.weatherField = volume.weatherField;

    const sunVec = new THREE.Vector3(this.sunDir.x, this.sunDir.y, this.sunDir.z);
    const starCol = makeColor(planet.palette.star);
    const atmoCol = makeColor(planet.atmosphereColor);
    const sunsetCol = makeColor(planet.sunsetColor);
    const cloudCol = makeColor(planet.palette.clouds);

    // 1. Towering 3D Volumetric Cumulus Instanced Mesh
    const quad = new THREE.PlaneGeometry(2, 2);
    this.cumulusGeo = new THREE.InstancedBufferGeometry();
    this.cumulusGeo.index = quad.index;
    this.cumulusGeo.attributes.position = quad.attributes.position;
    this.cumulusGeo.attributes.uv = quad.attributes.uv;
    this.cumulusGeo.instanceCount = 0;

    const maxPuffs = this.budget.maxPuffs;
    this.puffCenters = new Float32Array(maxPuffs * 3);
    this.puffParams = new Float32Array(maxPuffs * 4);
    this.puffClusterInfo = new Float32Array(maxPuffs * 4);
    this.puffCenterAttr = new THREE.InstancedBufferAttribute(this.puffCenters, 3);
    this.puffParamAttr = new THREE.InstancedBufferAttribute(this.puffParams, 4);
    this.puffClusterAttr = new THREE.InstancedBufferAttribute(this.puffClusterInfo, 4);
    this.puffCenterAttr.setUsage(THREE.DynamicDrawUsage);
    this.puffParamAttr.setUsage(THREE.DynamicDrawUsage);
    this.puffClusterAttr.setUsage(THREE.DynamicDrawUsage);
    this.cumulusGeo.setAttribute('aCenter', this.puffCenterAttr);
    this.cumulusGeo.setAttribute('aParams', this.puffParamAttr);
    this.cumulusGeo.setAttribute('aClusterInfo', this.puffClusterAttr);

    this.cumulusMat = new THREE.ShaderMaterial({
      name: 'Aurelia 3D Cumulus',
      vertexShader: CUMULUS_VERT,
      fragmentShader: CUMULUS_FRAG,
      uniforms: {
        uCloudNoise: { value: this.noiseTexture },
        uSunDir: { value: sunVec },
        uStar: { value: starCol },
        uAtmoColor: { value: atmoCol },
        uSunsetColor: { value: sunsetCol },
        uCloudColor: { value: cloudCol },
        uPlanetCenter: { value: this.tmpPlanetCenter },
        uTime: { value: 0 },
        uWindAngle: { value: 0 },
        uGlobalAlpha: { value: 1 },
        uHorizonFadeStart: { value: this.budget.horizonFadeStart },
        uHorizonFadeEnd: { value: this.budget.horizonFadeEnd },
        uIsMobile: { value: this.budget.isMobile ? 1 : 0 },
      },
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
    });
    this.cumulusMesh = new THREE.Mesh(this.cumulusGeo, this.cumulusMat);
    this.cumulusMesh.name = 'AureliaCumulusField';
    this.cumulusMesh.frustumCulled = false;
    this.cumulusMesh.renderOrder = 2;

    // 2. Atmospheric Crepuscular Light Shafts Instanced Mesh
    const shaftQuad = new THREE.PlaneGeometry(2, 1);
    this.shaftsGeo = new THREE.InstancedBufferGeometry();
    this.shaftsGeo.index = shaftQuad.index;
    this.shaftsGeo.attributes.position = shaftQuad.attributes.position;
    this.shaftsGeo.attributes.uv = shaftQuad.attributes.uv;
    this.shaftsGeo.instanceCount = 0;

    const maxShafts = this.budget.maxShafts;
    this.shaftAnchors = new Float32Array(maxShafts * 3);
    this.shaftData = new Float32Array(maxShafts * 4);
    this.shaftAnchorAttr = new THREE.InstancedBufferAttribute(this.shaftAnchors, 3);
    this.shaftDataAttr = new THREE.InstancedBufferAttribute(this.shaftData, 4);
    this.shaftAnchorAttr.setUsage(THREE.DynamicDrawUsage);
    this.shaftDataAttr.setUsage(THREE.DynamicDrawUsage);
    this.shaftsGeo.setAttribute('aAnchor', this.shaftAnchorAttr);
    this.shaftsGeo.setAttribute('aShaftData', this.shaftDataAttr);

    this.shaftsMat = new THREE.ShaderMaterial({
      name: 'Aurelia Atmospheric Light Shafts',
      vertexShader: SHAFT_VERT,
      fragmentShader: SHAFT_FRAG,
      uniforms: {
        uSunDir: { value: sunVec },
        uStar: { value: starCol },
        uAtmoColor: { value: atmoCol },
        uSunsetColor: { value: sunsetCol },
        uPlanetCenter: { value: this.tmpPlanetCenter },
        uTime: { value: 0 },
        uGlobalAlpha: { value: 1 },
      },
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    this.shaftsMesh = new THREE.Mesh(this.shaftsGeo, this.shaftsMat);
    this.shaftsMesh.name = 'AureliaLightShafts';
    this.shaftsMesh.frustumCulled = false;
    this.shaftsMesh.renderOrder = 1;

    // 3. High-Altitude Painterly Cirrus Shell
    this.cirrusMat = new THREE.ShaderMaterial({
      name: 'Aurelia High Cirrus Veil',
      vertexShader: CIRRUS_VERT,
      fragmentShader: CIRRUS_FRAG,
      uniforms: {
        uCloudNoise: { value: this.noiseTexture },
        uSunDir: { value: sunVec },
        uStar: { value: starCol },
        uAtmoColor: { value: atmoCol },
        uSunsetColor: { value: sunsetCol },
        uCloudColor: { value: cloudCol },
        uTime: { value: 0 },
        uWindAngle: { value: 0 },
        uCamAlt: { value: 0 },
      },
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
    });
    this.cirrusMesh = new THREE.Mesh(
      new THREE.SphereGeometry(
        planet.radius + CIRRUS_SHELL_ALT,
        this.budget.shellSegsW,
        this.budget.shellSegsH
      ),
      this.cirrusMat
    );
    this.cirrusMesh.name = 'AureliaCirrusShell';
    this.cirrusMesh.frustumCulled = false;
    this.cirrusMesh.renderOrder = 1;

    // 4. Seamless Far-Horizon & Orbital Planetary Cloud Shell
    this.orbitalMat = new THREE.ShaderMaterial({
      name: 'Aurelia Orbital Cloud Shell',
      vertexShader: ORBITAL_CLOUD_VERT,
      fragmentShader: ORBITAL_CLOUD_FRAG,
      uniforms: {
        uCloudNoise: { value: this.noiseTexture },
        uSunDir: { value: sunVec },
        uStar: { value: starCol },
        uAtmoColor: { value: atmoCol },
        uSunsetColor: { value: sunsetCol },
        uCloudColor: { value: cloudCol },
        uCamUp: { value: this.tmpCamUp },
        uRadius: { value: planet.radius },
        uCamAlt: { value: 0 },
        uWindAngle: { value: 0 },
        uCoverage: { value: planet.cloudCoverage },
        uHorizonFadeStart: { value: this.budget.horizonFadeStart },
        uHorizonFadeEnd: { value: this.budget.horizonFadeEnd },
      },
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
    });
    this.orbitalMesh = new THREE.Mesh(
      new THREE.SphereGeometry(
        planet.radius + ORBITAL_SHELL_ALT,
        this.budget.shellSegsW,
        this.budget.shellSegsH
      ),
      this.orbitalMat
    );
    this.orbitalMesh.name = 'AureliaOrbitalCloudShell';
    this.orbitalMesh.frustumCulled = false;
    this.orbitalMesh.renderOrder = 1;

    // Preallocate sorting scratch arrays.
    this.sortIndices = new Int32Array(maxPuffs);
    this.sortDistSq = new Float32Array(maxPuffs);
    this.sortStack = new Int32Array(128);

    this.group.add(this.orbitalMesh, this.cirrusMesh, this.shaftsMesh, this.cumulusMesh);
  }

  update(shipPos: Vec3, cameraWorldPos: Vec3, time: number, dt: number): void {
    if (this.disposed) return;
    void shipPos;
    void dt;

    const R = this.planet.radius;
    const camX = cameraWorldPos.x;
    const camY = cameraWorldPos.y;
    const camZ = cameraWorldPos.z;
    const camR = Math.hypot(camX, camY, camZ) || R;
    const camAlt = camR - R;

    const camUpX = camX / camR;
    const camUpY = camY / camR;
    const camUpZ = camZ / camR;

    const windAngle = (time * WIND_ANGULAR_SPEED) % (Math.PI * 2);

    // Planet-center offset relative to floating-origin camera (Float64 -> Float32).
    this.tmpPlanetCenter.set(-camX, -camY, -camZ);
    this.tmpCamUp.set(camUpX, camUpY, camUpZ);

    // Position planetary shells at planet center relative to camera.
    this.orbitalMesh.position.copy(this.tmpPlanetCenter);
    this.cirrusMesh.position.copy(this.tmpPlanetCenter);

    // Update orbital shell uniforms (active from far horizon on ground all the way to orbit & map).
    this.orbitalMat.uniforms.uCamAlt.value = camAlt;
    this.orbitalMat.uniforms.uWindAngle.value = windAngle;

    // Update high cirrus shell uniforms & dynamic renderOrder relative to cumulus deck.
    this.cirrusMesh.visible = camAlt < 150_000;
    if (this.cirrusMesh.visible) {
      this.cirrusMat.uniforms.uTime.value = time;
      this.cirrusMat.uniforms.uWindAngle.value = windAngle;
      this.cirrusMat.uniforms.uCamAlt.value = camAlt;
      this.cirrusMesh.renderOrder = camAlt < 13_500 ? 1 : 2;
    }

    // Altitude gating for 3D volumetric cumulus & atmospheric light shafts.
    const cumulusFade = 1 - smoothstep(CUMULUS_FADE_START, CUMULUS_FADE_END, camAlt);
    const shaftsFade = 1 - smoothstep(SHAFTS_FADE_START, SHAFTS_FADE_END, camAlt);

    if (cumulusFade <= 0.002) {
      this.cumulusMesh.visible = false;
      this.shaftsMesh.visible = false;
      this.cumulusGeo.instanceCount = 0;
      this.shaftsGeo.instanceCount = 0;
      return;
    }

    this.cumulusMesh.visible = true;
    this.cumulusMat.uniforms.uTime.value = time;
    this.cumulusMat.uniforms.uWindAngle.value = windAngle;
    this.cumulusMat.uniforms.uGlobalAlpha.value = cumulusFade;

    // Inverse-rotate camera sub-point into wind-fixed frame for world-anchored cell streaming.
    const cosW = Math.cos(windAngle);
    const sinW = Math.sin(windAngle);
    const camWindX = camUpX * cosW - camUpZ * sinW;
    const camWindY = camUpY;
    const camWindZ = camUpX * sinW + camUpZ * cosW;

    // Re-stream active cloud cells only when camera moves > 1.8 km along the surface.
    let needsRestream = this.lastStreamDir === null;
    if (this.lastStreamDir !== null) {
      const dx = camWindX - this.lastStreamDir.x;
      const dy = camWindY - this.lastStreamDir.y;
      const dz = camWindZ - this.lastStreamDir.z;
      if ((dx * dx + dy * dy + dz * dz) * R * R > 1_800 * 1_800) {
        needsRestream = true;
      }
    }
    if (needsRestream) {
      this.streamCloudCells(camWindX, camWindY, camWindZ, cosW, sinW);
      this.lastStreamDir = { x: camWindX, y: camWindY, z: camWindZ };
    }

    // Update camera-relative Float64 positions & back-to-front sort for 3D cumulus puffs.
    this.uploadSortedPuffs(camX, camY, camZ, camR, cosW, sinW);

    // Update atmospheric light shafts.
    if (shaftsFade > 0.002 && this.shafts.length > 0) {
      this.shaftsMesh.visible = true;
      this.shaftsMat.uniforms.uTime.value = time;
      this.shaftsMat.uniforms.uGlobalAlpha.value = shaftsFade;
      this.uploadShafts(camX, camY, camZ, cosW, sinW);
    } else {
      this.shaftsMesh.visible = false;
      this.shaftsGeo.instanceCount = 0;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cumulusGeo.dispose();
    this.cumulusMat.dispose();
    this.shaftsGeo.dispose();
    this.shaftsMat.dispose();
    this.cirrusMesh.geometry.dispose();
    this.cirrusMat.dispose();
    this.orbitalMesh.geometry.dispose();
    this.orbitalMat.dispose();
    this.noiseTexture.dispose();
    this.puffs.length = 0;
    this.shafts.length = 0;
    this.terrainAltCache.clear();
    this.seenCells.clear();
    this.group.clear();
  }

  private sampleCachedTerrainAlt(cellKey: number, dir: Vec3): number {
    const cached = this.terrainAltCache.get(cellKey);
    if (cached !== undefined) return cached;
    if (this.terrainAltCache.size > 2048) {
      this.terrainAltCache.clear();
    }
    const sample = samplePlanetTerrain(this.planet, dir);
    const alt = Math.max(0, sample.surfaceRadius - this.planet.radius);
    this.terrainAltCache.set(cellKey, alt);
    return alt;
  }

  /**
   * Streams deterministic 3D surface-voxel cloud formations around the camera's
   * wind-fixed sub-point, placing multi-tiered towering cumulus & light shafts on
   * the true curved planetary sphere with zero poles or cube-face seams.
   */
  private streamCloudCells(
    upX: number,
    upY: number,
    upZ: number,
    cosW: number,
    sinW: number
  ): void {
    this.puffs.length = 0;
    this.shafts.length = 0;
    this.seenCells.clear();

    const R = this.planet.radius;
    const {
      streamRadius,
      cellSize,
      gridStep,
      maxPuffs,
      maxShafts,
      isMobile,
      puffScale,
    } = this.budget;
    const seed = this.planet.seed | 0;

    // Local tangent basis (east, north) at camera wind-fixed sub-point.
    let ex: number;
    let ey: number;
    let ez: number;
    if (Math.abs(upY) < 0.96) {
      const el = Math.hypot(upZ, upX) || 1;
      ex = upZ / el;
      ey = 0;
      ez = -upX / el;
    } else {
      ex = 1;
      ey = 0;
      ez = 0;
    }
    // north = up x east
    const nx = upY * ez - upZ * ey;
    const ny = upZ * ex - upX * ez;
    const nz = upX * ey - upY * ex;

    // Starport clear-sky reference directions in wind-fixed frame so launchpad &
    // runway always sit under crisp sunlit sky framed by nearby towering cumulus.
    const padWX = this.padDir.x * cosW - this.padDir.z * sinW;
    const padWY = this.padDir.y;
    const padWZ = this.padDir.x * sinW + this.padDir.z * cosW;
    const rwWX = this.runwayMidDir.x * cosW - this.runwayMidDir.z * sinW;
    const rwWY = this.runwayMidDir.y;
    const rwWZ = this.runwayMidDir.x * sinW + this.runwayMidDir.z * cosW;

    const steps = Math.ceil(streamRadius / gridStep);
    const streamRadiusSq = streamRadius * streamRadius;
    const invCell = 1 / cellSize;

    // Coverage threshold tuned so ~42-46% of sky has sculptural cumulus banks
    // and ~54-58% remains open luminous blue sky.
    const baseThreshold = 0.515 - (this.planet.cloudCoverage - 0.42) * 0.40;

    // Collect candidate cells sorted roughly inward-outward (rings) so nearby hero
    // clouds always claim budget priority over very distant horizon cells.
    const maxRing = steps;
    for (let ring = 0; ring <= maxRing; ring++) {
      if (this.puffs.length >= maxPuffs) break;

      for (let iv = -ring; iv <= ring; iv++) {
        for (let iu = -ring; iu <= ring; iu++) {
          if (Math.max(Math.abs(iu), Math.abs(iv)) !== ring) continue;
          if (this.puffs.length >= maxPuffs) break;

          const u = iu * gridStep;
          const v = iv * gridStep;
          const horizDistSq = u * u + v * v;
          if (horizDistSq > streamRadiusSq) continue;

          // Project tangent point onto curved sphere of radius R.
          const px = upX * R + ex * u + nx * v;
          const py = upY * R + ey * u + ny * v;
          const pz = upZ * R + ez * u + nz * v;
          const plen = Math.hypot(px, py, pz) || 1;
          const sx = (px / plen) * R;
          const sy = (py / plen) * R;
          const sz = (pz / plen) * R;

          const ix = Math.floor(sx * invCell);
          const iy = Math.floor(sy * invCell);
          const iz = Math.floor(sz * invCell);

          // Pack 3D cell coords into a unique 32-bit integer key (no string alloc).
          const key = (ix + 256) + ((iy + 256) << 9) + ((iz + 256) << 18);
          if (this.seenCells.has(key)) continue;
          this.seenCells.add(key);

          // Deterministic jitter inside cell, re-projected onto unit sphere.
          const h0 = hashInt3(ix, iy, iz, seed + 17);
          const h1 = hashInt3(ix, iy, iz, seed + 53);
          const h2 = hashInt3(ix, iy, iz, seed + 97);
          const h3 = hashInt3(ix, iy, iz, seed + 149);
          const h4 = hashInt3(ix, iy, iz, seed + 211);

          const cx = (ix + 0.16 + h0 * 0.68) * cellSize;
          const cy = (iy + 0.16 + h1 * 0.68) * cellSize;
          const cz = (iz + 0.16 + h2 * 0.68) * cellSize;
          const clen = Math.hypot(cx, cy, cz) || 1;
          const dirX = cx / clen;
          const dirY = cy / clen;
          const dirZ = cz / clen;

          // Keep a crisp sunlit sky window directly over Launchpad Alpha & Runway
          // (~2.8 km clear core), while allowing dramatic cumulus framing right beyond!
          const padArc = Math.hypot(dirX - padWX, dirY - padWY, dirZ - padWZ) * R;
          const rwArc = Math.hypot(dirX - rwWX, dirY - rwWY, dirZ - rwWZ) * R;
          const starportDist = Math.min(padArc, rwArc);
          if (starportDist < 2_850) continue;

          // Shared macro weather field (matches Orbital Cloud Shell 1-to-1).
          const weather = evaluateMacroWeatherJS(this.weatherField, dirX, dirY, dirZ);
          // Gentle scenic framing boost in the 5-22 km amphitheater around the starport
          // so launchpad/runway views always show towering cumulus framing clear sky.
          const scenicBoost =
            starportDist > 4_800 && starportDist < 22_000 ? 0.032 : 0;
          const effectiveWeather = weather + scenicBoost;
          if (effectiveWeather < baseThreshold) continue;

          const strength = clamp01((effectiveWeather - baseThreshold) / 0.15);
          const dirObj: Vec3 = { x: dirX, y: dirY, z: dirZ };
          const groundAlt = this.sampleCachedTerrainAlt(key, dirObj);

          // Local orthonormal frame on curved sphere at this cloud cell.
          let tex: number;
          let tey: number;
          let tez: number;
          if (Math.abs(dirY) < 0.96) {
            const tl = Math.hypot(dirZ, dirX) || 1;
            tex = dirZ / tl;
            tey = 0;
            tez = -dirX / tl;
          } else {
            tex = 1;
            tey = 0;
            tez = 0;
          }
          const tnx = dirY * tez - dirZ * tey;
          const tny = dirZ * tex - dirX * tez;
          const tnz = dirX * tey - dirY * tex;

          // Cloud condensation base clears launchpad (~532m) and lifts over mountains.
          const baseAlt = Math.max(2_450, groundAlt + 950) + h3 * 520;
          const isTower = strength > 0.42 && h4 > 0.28;
          const isMediocris = !isTower && strength > 0.16;

          const horizDist = Math.sqrt(horizDistSq);
          // Slightly simpler puff counts for far distant clouds (> 45 km) to save budget.
          const farLod = horizDist > 46_000;

          if (isTower) {
            this.buildTowerFormation(
              dirX, dirY, dirZ,
              tex, tey, tez,
              tnx, tny, tnz,
              baseAlt, strength, h0, h1, h2, h3, h4,
              isMobile || farLod, puffScale, maxPuffs
            );
          } else if (isMediocris) {
            this.buildMediocrisFormation(
              dirX, dirY, dirZ,
              tex, tey, tez,
              tnx, tny, tnz,
              baseAlt, strength, h0, h1, h2, h3, h4,
              isMobile || farLod, puffScale, maxPuffs
            );
          } else {
            this.buildHumilisFormation(
              dirX, dirY, dirZ,
              tex, tey, tez,
              tnx, tny, tnz,
              baseAlt + 650, strength, h0, h1, h2, h3,
              isMobile || farLod, puffScale, maxPuffs
            );
          }

          // Spawn atmospheric crepuscular light shafts along sunlit gaps of nearby clouds.
          if (
            this.shafts.length < maxShafts &&
            horizDist > 2_500 &&
            horizDist < 42_000 &&
            strength > 0.22 &&
            h4 < 0.56
          ) {
            // Check approximate sunlit status in planet frame.
            const rxDir = dirX * cosW + dirZ * sinW;
            const rzDir = -dirX * sinW + dirZ * cosW;
            const sunDot = rxDir * this.sunDir.x + dirY * this.sunDir.y + rzDir * this.sunDir.z;
            if (sunDot > 0.08) {
              const shaftCount = !isMobile && isTower && this.shafts.length + 1 < maxShafts ? 2 : 1;
              for (let s = 0; s < shaftCount; s++) {
                const ang = (h0 + s * 0.43) * Math.PI * 2;
                const edgeR = 1_150 + h2 * 1_100;
                const ox = Math.cos(ang) * edgeR;
                const oz = Math.sin(ang) * edgeR;
                const ax = dirX * (R + baseAlt + 280) + tex * ox + tnx * oz;
                const ay = dirY * (R + baseAlt + 280) + tey * ox + tny * oz;
                const az = dirZ * (R + baseAlt + 280) + tez * ox + tnz * oz;
                const shaftLen = Math.min(4_600, Math.max(2_200, (baseAlt - groundAlt) / Math.max(0.32, sunDot)));
                this.shafts.push({
                  wx: ax,
                  wy: ay,
                  wz: az,
                  width: 950 + h1 * 850,
                  length: shaftLen,
                  seedPhase: h3 + s * 0.37,
                  intensity: 0.65 + 0.45 * strength,
                });
              }
            }
          }
        }
      }
    }
  }

  /**
   * Towering Cumulus Congestus: wide flat-bottomed shaded base, sculpted mid-deck,
   * and dramatic sunlit cauliflower turrets climbing to ~6.5 - 9.8 km ASL.
   */
  private buildTowerFormation(
    upX: number, upY: number, upZ: number,
    ex: number, ey: number, ez: number,
    nx: number, ny: number, nz: number,
    baseAlt: number,
    strength: number,
    h0: number, h1: number, h2: number, h3: number, h4: number,
    lowLod: boolean,
    puffScale: number,
    maxPuffs: number
  ): void {
    const R = this.planet.radius;
    const towerHeight = (3_200 + strength * 2_400 + h2 * 1_100); // rises +3.2..+6.7 km above base!
    const baseSpread = 1_900 + strength * 1_250;
    const rot0 = h0 * Math.PI * 2;

    const pushPuff = (
      u: number,
      v: number,
      hFrac: number,
      radius: number,
      aspectY: number,
      opacity: number,
      seedPhase: number
    ) => {
      if (this.puffs.length >= maxPuffs) return;
      const alt = baseAlt + hFrac * towerHeight;
      const pLen = Math.hypot(upX * R + ex * u + nx * v, upY * R + ey * u + ny * v, upZ * R + ez * u + nz * v) || 1;
      const pUpX = (upX * R + ex * u + nx * v) / pLen;
      const pUpY = (upY * R + ey * u + ny * v) / pLen;
      const pUpZ = (upZ * R + ez * u + nz * v) / pLen;

      // Macro normal points outward from tower center & upward at crown.
      const mVert = hFrac * 1.45 - 0.55;
      const mScale = 1 / Math.max(1, baseSpread);
      const mnX = ex * (u * mScale) + nx * (v * mScale) + upX * mVert;
      const mnY = ey * (u * mScale) + ny * (v * mScale) + upY * mVert;
      const mnZ = ez * (u * mScale) + nz * (v * mScale) + upZ * mVert;
      const mnLen = Math.hypot(mnX, mnY, mnZ) || 1;

      this.puffs.push({
        wx: pUpX * (R + alt),
        wy: pUpY * (R + alt),
        wz: pUpZ * (R + alt),
        nx: mnX / mnLen,
        ny: mnY / mnLen,
        nz: mnZ / mnLen,
        radius: radius * puffScale,
        heightFrac: clamp01(hFrac),
        seedPhase,
        opacity,
        aspectY,
      });
    };

    // Tier 1: Broad flat condensation base ring + core.
    const baseCount = lowLod ? 4 : 6;
    for (let i = 0; i < baseCount; i++) {
      const a = rot0 + (i / baseCount) * Math.PI * 2 + (h1 - 0.5) * 0.45;
      const rad = baseSpread * (0.62 + 0.34 * ((i * 37) % 10) * 0.1);
      pushPuff(
        Math.cos(a) * rad,
        Math.sin(a) * rad,
        0.04 + (i % 2) * 0.05,
        1_180 + h3 * 360,
        0.68,
        0.92,
        h0 * 41 + i * 7.3
      );
    }
    pushPuff(0, 0, 0.10, 1_450 + strength * 280, 0.72, 0.96, h1 * 53 + 1.7);

    // Tier 2: Sculptural mid-body cumulus shoulders.
    const midCount = lowLod ? 3 : 5;
    for (let i = 0; i < midCount; i++) {
      const a = rot0 + 0.55 + (i / midCount) * Math.PI * 2;
      const rad = baseSpread * (0.36 + 0.24 * ((i * 23) % 7) / 7);
      pushPuff(
        Math.cos(a) * rad,
        Math.sin(a) * rad,
        0.34 + (i % 3) * 0.09,
        1_120 + h2 * 320,
        0.88,
        0.95,
        h2 * 67 + i * 11.1
      );
    }

    // Tier 3: Towering sunlit cauliflower turrets & crown.
    const topCount = lowLod ? 2 : 3;
    for (let i = 0; i < topCount; i++) {
      const a = rot0 + 1.1 + i * 2.15;
      const rad = i === 0 ? baseSpread * 0.12 : baseSpread * 0.28;
      const hf = i === 0 ? 0.96 : 0.68 + i * 0.09;
      pushPuff(
        Math.cos(a) * rad,
        Math.sin(a) * rad,
        hf,
        (i === 0 ? 1_050 : 940) + h4 * 260,
        1.06,
        0.94,
        h3 * 89 + i * 13.7
      );
    }
  }

  /** Fair-weather Cumulus Mediocris: pillowy horizontal sunlit cloud loaf. */
  private buildMediocrisFormation(
    upX: number, upY: number, upZ: number,
    ex: number, ey: number, ez: number,
    nx: number, ny: number, nz: number,
    baseAlt: number,
    strength: number,
    h0: number, h1: number, h2: number, h3: number, h4: number,
    lowLod: boolean,
    puffScale: number,
    maxPuffs: number
  ): void {
    const R = this.planet.radius;
    const heightSpan = 1_500 + strength * 1_150 + h2 * 550;
    const spread = 1_450 + strength * 950;
    const rot0 = h0 * Math.PI * 2;
    const count = lowLod ? 4 : 7;

    for (let i = 0; i < count; i++) {
      if (this.puffs.length >= maxPuffs) return;
      const isCrown = i >= count - 2;
      const a = rot0 + (i / Math.max(1, count - 2)) * Math.PI * 2;
      const rad = isCrown ? spread * (i === count - 1 ? 0.15 : 0.34) : spread * (0.55 + (i % 2) * 0.32);
      const u = Math.cos(a) * rad;
      const v = Math.sin(a) * rad;
      const hFrac = isCrown ? (i === count - 1 ? 0.88 : 0.56) : 0.08 + (i % 2) * 0.10;
      const alt = baseAlt + hFrac * heightSpan;

      const px = upX * R + ex * u + nx * v;
      const py = upY * R + ey * u + ny * v;
      const pz = upZ * R + ez * u + nz * v;
      const pLen = Math.hypot(px, py, pz) || 1;

      const mVert = hFrac * 1.4 - 0.5;
      const mScale = 1 / Math.max(1, spread);
      const mnX = ex * (u * mScale) + nx * (v * mScale) + upX * mVert;
      const mnY = ey * (u * mScale) + ny * (v * mScale) + upY * mVert;
      const mnZ = ez * (u * mScale) + nz * (v * mScale) + upZ * mVert;
      const mnLen = Math.hypot(mnX, mnY, mnZ) || 1;

      this.puffs.push({
        wx: (px / pLen) * (R + alt),
        wy: (py / pLen) * (R + alt),
        wz: (pz / pLen) * (R + alt),
        nx: mnX / mnLen,
        ny: mnY / mnLen,
        nz: mnZ / mnLen,
        radius: (isCrown ? 980 + h3 * 240 : 1_060 + h1 * 320) * puffScale,
        heightFrac: clamp01(hFrac),
        seedPhase: h4 * 59 + i * 9.3,
        opacity: 0.84 + 0.10 * strength,
        aspectY: isCrown ? 0.96 : 0.70,
      });
    }
  }

  /** Detached soft Cumulus Humilis / wispy floating puffs adding scale variety. */
  private buildHumilisFormation(
    upX: number, upY: number, upZ: number,
    ex: number, ey: number, ez: number,
    nx: number, ny: number, nz: number,
    baseAlt: number,
    strength: number,
    h0: number, h1: number, h2: number, h3: number,
    lowLod: boolean,
    puffScale: number,
    maxPuffs: number
  ): void {
    const R = this.planet.radius;
    const count = lowLod ? 2 : 3;
    const spread = 850 + h1 * 650;
    const rot0 = h0 * Math.PI * 2;

    for (let i = 0; i < count; i++) {
      if (this.puffs.length >= maxPuffs) return;
      const a = rot0 + i * 2.1;
      const rad = i === 0 ? 0 : spread;
      const u = Math.cos(a) * rad;
      const v = Math.sin(a) * rad;
      const hFrac = i === 0 ? 0.55 : 0.25 + i * 0.12;
      const alt = baseAlt + hFrac * 900;

      const px = upX * R + ex * u + nx * v;
      const py = upY * R + ey * u + ny * v;
      const pz = upZ * R + ez * u + nz * v;
      const pLen = Math.hypot(px, py, pz) || 1;

      const mnX = ex * (u / (spread + 1)) * 0.6 + nx * (v / (spread + 1)) * 0.6 + upX * (hFrac - 0.15);
      const mnY = ey * (u / (spread + 1)) * 0.6 + ny * (v / (spread + 1)) * 0.6 + upY * (hFrac - 0.15);
      const mnZ = ez * (u / (spread + 1)) * 0.6 + nz * (v / (spread + 1)) * 0.6 + upZ * (hFrac - 0.15);
      const mnLen = Math.hypot(mnX, mnY, mnZ) || 1;

      this.puffs.push({
        wx: (px / pLen) * (R + alt),
        wy: (py / pLen) * (R + alt),
        wz: (pz / pLen) * (R + alt),
        nx: mnX / mnLen,
        ny: mnY / mnLen,
        nz: mnZ / mnLen,
        radius: (720 + h2 * 280) * puffScale,
        heightFrac: hFrac,
        seedPhase: h3 * 73 + i * 15.1,
        opacity: 0.62 + 0.18 * strength,
        aspectY: 0.78,
      });
    }
  }

  private uploadSortedPuffs(
    camX: number,
    camY: number,
    camZ: number,
    camR: number,
    cosW: number,
    sinW: number
  ): void {
    const count = this.puffs.length;
    if (count === 0) {
      this.cumulusGeo.instanceCount = 0;
      return;
    }

    const R = this.planet.radius;
    // Maximum line-of-sight distance before a cloud top disappears behind curved horizon.
    const camHorizon = Math.sqrt(Math.max(0, camR * camR - R * R * 0.992));
    const maxReach = camHorizon + 125_000;
    const maxReachSq = maxReach * maxReach;

    let visibleCount = 0;
    for (let i = 0; i < count; i++) {
      const p = this.puffs[i];
      // Forward-rotate wind-fixed world position into current planet frame (Float64).
      const wx = p.wx * cosW + p.wz * sinW;
      const wy = p.wy;
      const wz = -p.wx * sinW + p.wz * cosW;

      const rx = wx - camX;
      const ry = wy - camY;
      const rz = wz - camZ;
      const distSq = rx * rx + ry * ry + rz * rz;
      if (distSq > maxReachSq) continue;

      this.sortIndices[visibleCount] = i;
      this.sortDistSq[visibleCount] = distSq;
      visibleCount++;
    }

    if (visibleCount === 0) {
      this.cumulusGeo.instanceCount = 0;
      return;
    }

    sortIndicesDescending(this.sortIndices, this.sortDistSq, visibleCount, this.sortStack);

    const centers = this.puffCenters;
    const params = this.puffParams;
    const clusterInfo = this.puffClusterInfo;

    for (let k = 0; k < visibleCount; k++) {
      const p = this.puffs[this.sortIndices[k]];
      const wx = p.wx * cosW + p.wz * sinW;
      const wy = p.wy;
      const wz = -p.wx * sinW + p.wz * cosW;

      const c3 = k * 3;
      centers[c3] = wx - camX;
      centers[c3 + 1] = wy - camY;
      centers[c3 + 2] = wz - camZ;

      const c4 = k * 4;
      params[c4] = p.radius;
      params[c4 + 1] = p.heightFrac;
      params[c4 + 2] = p.seedPhase;
      params[c4 + 3] = p.opacity;

      // Rotate macro normal into current planet frame too.
      clusterInfo[c4] = p.nx * cosW + p.nz * sinW;
      clusterInfo[c4 + 1] = p.ny;
      clusterInfo[c4 + 2] = -p.nx * sinW + p.nz * cosW;
      clusterInfo[c4 + 3] = p.aspectY;
    }

    this.puffCenterAttr.needsUpdate = true;
    this.puffParamAttr.needsUpdate = true;
    this.puffClusterAttr.needsUpdate = true;
    this.cumulusGeo.instanceCount = visibleCount;
  }

  private uploadShafts(
    camX: number,
    camY: number,
    camZ: number,
    cosW: number,
    sinW: number
  ): void {
    const count = this.shafts.length;
    const anchors = this.shaftAnchors;
    const data = this.shaftData;

    for (let i = 0; i < count; i++) {
      const s = this.shafts[i];
      const wx = s.wx * cosW + s.wz * sinW;
      const wy = s.wy;
      const wz = -s.wx * sinW + s.wz * cosW;

      const i3 = i * 3;
      anchors[i3] = wx - camX;
      anchors[i3 + 1] = wy - camY;
      anchors[i3 + 2] = wz - camZ;

      const i4 = i * 4;
      data[i4] = s.width;
      data[i4 + 1] = s.length;
      data[i4 + 2] = s.seedPhase;
      data[i4 + 3] = s.intensity;
    }

    this.shaftAnchorAttr.needsUpdate = true;
    this.shaftDataAttr.needsUpdate = true;
    this.shaftsGeo.instanceCount = count;
  }
}
