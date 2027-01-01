import * as THREE from 'three';
import { GALAXY_CONSTANTS } from '../core/constants.ts';
import { isMobileDevice } from '../core/device.ts';
import { RUNWAY, runwayCoordinates, runwayFrame, type RunwayFrame } from '../core/runway.ts';
import { samplePlanetTerrain, valueNoise3D } from '../core/terrainMath.ts';
import type { PlanetDef, Vec3 } from '../core/types.ts';
import { SHIP_SPOTLIGHT_GLSL, SHIP_SPOTLIGHT_UNIFORMS } from './ShipRenderer.ts';

/*
 * Streamed woodland, meadow and boulders for Aurelia Prime.
 *
 * Plants are generated once per equal-angle cube-sphere cell from a seed made
 * of the cell's address, so the same grove is always in the same place. Cached
 * cells are packed into a handful of InstancedMeshes around the camera. Every
 * plant owns a fade distance; thinning, LOD cross-fades and the outer edge are
 * dithered in the shader, so repacking never pops.
 */

type Rng = () => number;
type RGB = [number, number, number];

const enum Kind { Broad, Tall, Conifer, Bush, Rock, Grass, Flower }

/** Instances of one kind in a cell, relative to the cell origin. */
interface Batch {
  kind: Kind;
  count: number;
  matrices: Float32Array; // 16 per instance
  colors: Float32Array; // 3 per instance
  info: Float32Array; // fade distance, sway phase, shade length, shade width
}

interface Cell {
  origin: THREE.Vector3;
  batches: Batch[];
}

interface Layer {
  cellSize: number;
  reach: number;
  cells: Map<string, Cell>;
  queue: { key: string; face: number; i: number; j: number; d: number }[];
  scanPos: THREE.Vector3;
  packPos: THREE.Vector3;
  packTime: number;
  dirty: boolean;
  build: (cell: Cell, face: number, i: number, j: number, rng: Rng) => void;
}

interface Pool {
  mesh: THREE.InstancedMesh;
  info: THREE.InstancedBufferAttribute;
  colors: THREE.InstancedBufferAttribute;
  capacity: number;
  count: number;
}

const FACE_ANGLE = Math.PI / 4;
const TREE_LINE = 900;
const TWO_PI = Math.PI * 2;
/** Numbers per plant while a cell is built: matrix, tint, info. */
const STRIDE = 23;

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const smooth = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

function random(seed: number): Rng {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function cellSeed(seed: number, salt: number, face: number, i: number, j: number) {
  let h = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) ^ salt;
  for (const v of [face, i, j]) {
    h = Math.imul(h ^ v, 0xcc9e2d51);
    h = (h << 15) | (h >>> 17);
    h = (Math.imul(h, 5) + 0x38495ab5) | 0;
  }
  return h ^ (h >>> 16);
}

// --- Cube-sphere addressing -------------------------------------------------

function faceDir(face: number, a: number, b: number, out: THREE.Vector3) {
  const s = Math.tan(a), t = Math.tan(b);
  const sign = face & 1 ? -1 : 1;
  if (face < 2) out.set(sign, s, t);
  else if (face < 4) out.set(s, sign, t);
  else out.set(s, t, sign);
  return out.normalize();
}

function dirFace(d: Vec3) {
  const x = Math.abs(d.x), y = Math.abs(d.y), z = Math.abs(d.z);
  if (x >= y && x >= z) return { face: d.x < 0 ? 1 : 0, a: Math.atan(d.y / x), b: Math.atan(d.z / x) };
  if (y >= z) return { face: d.y < 0 ? 3 : 2, a: Math.atan(d.x / y), b: Math.atan(d.z / y) };
  return { face: d.z < 0 ? 5 : 4, a: Math.atan(d.x / z), b: Math.atan(d.y / z) };
}

// --- Procedural models ------------------------------------------------------
// Attributes: color = baked albedo and ambient occlusion, aMat = (instance tint,
// foliage, sway, leaf card), uv = leaf cluster coordinates.

class Sculpt {
  private p: number[] = [];
  private n: number[] = [];
  private c: number[] = [];
  private m: number[] = [];
  private t: number[] = [];

  vertex(p: THREE.Vector3, n: THREE.Vector3, color: RGB, mat: number[], u = 0.5, v = 0.5) {
    this.p.push(p.x, p.y, p.z);
    this.n.push(n.x, n.y, n.z);
    this.c.push(...color);
    this.m.push(...mat);
    this.t.push(u, v);
  }

  add(g: THREE.BufferGeometry, paint: (p: THREE.Vector3, n: THREE.Vector3) => { color: RGB; mat: number[] }) {
    const flat = g.index ? g.toNonIndexed() : g;
    const pos = flat.getAttribute('position'), nor = flat.getAttribute('normal');
    const p = new THREE.Vector3(), n = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      p.fromBufferAttribute(pos, i);
      n.fromBufferAttribute(nor, i);
      const { color, mat } = paint(p, n);
      // Loose wrap for the painted leaf mottling on crown volumes.
      this.vertex(p, n, color, mat, p.x * 5.1 + p.y * 3.7, p.z * 5.1 - p.y * 4.3);
    }
    if (flat !== g) flat.dispose();
    g.dispose();
  }

  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setAttribute('aMat', new THREE.Float32BufferAttribute(this.m, 4));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.t, 2));
    return g;
  }
}

const UP = new THREE.Vector3(0, 1, 0);

function limb(s: Sculpt, from: THREE.Vector3, to: THREE.Vector3, r0: number, r1: number, sides: number, bark: RGB) {
  const g = new THREE.CylinderGeometry(r1, r0, from.distanceTo(to), sides, 1, true);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(UP, to.clone().sub(from).normalize()));
  const mid = from.clone().add(to).multiplyScalar(0.5);
  g.translate(mid.x, mid.y, mid.z);
  s.add(g, (p) => {
    const k = 0.6 + 0.4 * smooth(0, 0.25, p.y);
    return { color: [bark[0] * k, bark[1] * k, bark[2] * k], mat: [0, 0, p.y * p.y * 0.3, 0] };
  });
}

/** Unit-height broadleaf: clustered crowns wrapped in feathery leaf cards. */
function broadleaf(seed: number, tall: boolean, detail: 0 | 1, cards: number) {
  const rng = random(seed);
  const s = new Sculpt();
  const bark: RGB = tall ? [0.34, 0.3, 0.25] : [0.17, 0.115, 0.075];
  const width = tall ? 0.19 : 0.35;
  const mid = tall ? 0.61 : 0.66;
  const half = tall ? 0.38 : 0.31;
  const crown = new THREE.Vector3(0, mid, 0);
  const near = detail === 1;
  const lobes: { c: THREE.Vector3; r: number }[] = [{ c: crown.clone(), r: tall ? 0.2 : 0.25 }];
  const lobeCount = near ? 9 : 5;
  for (let i = 0; i < lobeCount; i++) {
    const h = (i + 0.5) / lobeCount * 1.7 - 0.8;
    const ring = Math.sqrt(Math.max(0.05, 1 - h * h));
    const a = i * 2.4 + rng() * 0.7;
    lobes.push({
      c: new THREE.Vector3(Math.cos(a) * ring * width * 0.72, mid + h * half * 0.68, Math.sin(a) * ring * width * 0.72),
      r: (tall ? 0.115 : 0.155) * (0.85 + rng() * 0.4) * (near ? 1 : 1.18),
    });
  }
  limb(s, new THREE.Vector3(), new THREE.Vector3(0.012, mid, 0), tall ? 0.018 : 0.032, 0.01, near ? 7 : 3, bark);
  if (near) {
    for (let i = 2; i < 7; i += 2) {
      limb(s, new THREE.Vector3(0, mid * (0.45 + i * 0.05), 0), lobes[i].c, 0.013, 0.005, 4, bark);
    }
  }
  // Tone by height and depth in the crown: pools of shade beneath, light above.
  const tone = (p: THREE.Vector3, lobe: { c: THREE.Vector3; r: number }, vary: number): RGB => {
    const height = smooth(mid - half, mid + half, p.y);
    const local = smooth(-0.9, 0.8, (p.y - lobe.c.y) / lobe.r);
    const out = smooth(0.35, 1, Math.hypot((p.x) / width, (p.y - mid) / half, p.z / width));
    const k = (0.34 + 0.4 * height + 0.34 * local) * (0.62 + 0.38 * out) * vary;
    return [k * (0.86 + 0.24 * height), k, k * (1.06 - 0.3 * height)];
  };
  const normalAt = (p: THREE.Vector3, lobe: THREE.Vector3) =>
    p.clone().sub(crown).divide(new THREE.Vector3(width, half, width)).normalize()
      .multiplyScalar(0.55).add(p.clone().sub(lobe).normalize()).normalize();
  for (const lobe of lobes) {
    const g = new THREE.IcosahedronGeometry(near && cards ? lobe.r * 0.8 : lobe.r, detail);
    g.scale(1, 0.84, 1);
    g.translate(lobe.c.x, lobe.c.y, lobe.c.z);
    const pos = g.getAttribute('position');
    for (let i = 0; i < pos.count; i++) {
      // Position-keyed displacement keeps the unindexed triangles joined.
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      const k = 1 + 0.24 * valueNoise3D(x * 17, y * 17, z * 17, seed);
      pos.setXYZ(i, lobe.c.x + (x - lobe.c.x) * k, lobe.c.y + (y - lobe.c.y) * k, lobe.c.z + (z - lobe.c.z) * k);
    }
    s.add(g, (p, n) => {
      n.copy(normalAt(p, lobe.c));
      return { color: tone(p, lobe, 0.9), mat: [1, 1, p.y * p.y, 0] };
    });
  }
  for (let i = 0; i < cards; i++) {
    const lobe = lobes[1 + (i % lobeCount)];
    const y = rng() * 1.75 - 0.75, a = rng() * TWO_PI, r = Math.sqrt(Math.max(0, 1 - y * y));
    const d = new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r);
    const c = lobe.c.clone().addScaledVector(d, lobe.r * (0.86 + rng() * 0.2));
    // Cards lie half tangent to the crown, half at random, so no angle is bare.
    const facing = d.clone().add(new THREE.Vector3(rng() - 0.5, rng() - 0.5, rng() - 0.5).multiplyScalar(1.5)).normalize();
    const e1 = new THREE.Vector3(rng() - 0.5, rng() - 0.5, rng() - 0.5).cross(facing).normalize();
    const e2 = facing.clone().cross(e1);
    const size = lobe.r * (0.5 + rng() * 0.28);
    const n = normalAt(c, lobe.c);
    const color = tone(c, lobe, 0.88 + rng() * 0.34);
    for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 0], [1, 1], [0, 1]]) {
      const p = c.clone().addScaledVector(e1, (u - 0.5) * 2 * size).addScaledVector(e2, (v - 0.5) * 2 * size);
      s.vertex(p, n, color, [1, 1, p.y * p.y * 1.3, 1], u, v);
    }
  }
  return s.build();
}

/** Unit-height conifer: overlapping skirts of drooping, pointed boughs. */
function conifer(seed: number, tiers: number, points: number) {
  const rng = random(seed);
  const s = new Sculpt();
  limb(s, new THREE.Vector3(), new THREE.Vector3(0, 0.9, 0), 0.02, 0.004, points > 5 ? 6 : 4, [0.16, 0.1, 0.065]);
  for (let tier = 0; tier < tiers; tier++) {
    const f = tier / (tiers - 1);
    const base = mix(0.13, 0.86, Math.pow(f, 0.92));
    const radius = mix(0.2, 0.035, Math.pow(f, 0.85)) * (0.9 + rng() * 0.2);
    const rise = mix(1.7 / tiers, 0.15, f);
    const turn = rng() * TWO_PI;
    const apex = new THREE.Vector3(0, Math.min(1, base + rise), 0);
    const rim: THREE.Vector3[] = [];
    for (let i = 0; i < points * 2; i++) {
      const tip = i % 2 === 0;
      const r = radius * (tip ? 0.88 + rng() * 0.26 : 0.52);
      const a = turn + i / (points * 2) * TWO_PI;
      rim.push(new THREE.Vector3(Math.cos(a) * r, base + (tip ? -0.022 - rng() * 0.016 : 0.018), Math.sin(a) * r));
    }
    const k = 0.58 + 0.42 * f;
    for (let i = 0; i < rim.length; i++) {
      const pair = [rim[(i + 1) % rim.length], rim[i]];
      const n0 = pair[0].clone().add(pair[1]).setY(0).normalize().setY(0.75).normalize();
      s.vertex(apex, n0, [0.3 * k, 0.36 * k, 0.36 * k], [1, 1, apex.y * apex.y, 0]);
      for (const p of pair) {
        const tip = p.y < base;
        const b = tip ? 1.12 * k : 0.5 * k;
        s.vertex(p, p.clone().setY(0).normalize().setY(tip ? 0.55 : 0.3).normalize(),
          [b * 0.94, b, b * 0.92], [1, 1, p.y * p.y * 1.2, 0]);
      }
    }
  }
  return s.build();
}

/** Unit-width stone, chiselled by intersecting random planes. */
function boulder(seed: number, detail: number) {
  const rng = random(seed);
  const planes = Array.from({ length: 13 }, (_, i) => {
    const y = 1 - (i + 0.5) / 13 * 2, a = i * 2.4 + rng(), r = Math.sqrt(1 - y * y);
    return { n: new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r), d: 0.36 + rng() * 0.16 };
  });
  const g = new THREE.IcosahedronGeometry(1, detail);
  const pos = g.getAttribute('position');
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).normalize();
    let r = 0.62;
    for (const { n, d } of planes) {
      const dot = v.dot(n);
      if (dot > 0.01) r = Math.min(r, d / dot);
    }
    r *= 1 + 0.05 * valueNoise3D(v.x * 5, v.y * 5, v.z * 5, seed);
    pos.setXYZ(i, v.x * r, v.y * r * 0.78 + 0.2, v.z * r);
  }
  g.computeVertexNormals();
  const s = new Sculpt();
  s.add(g, (p, n) => {
    const k = (0.42 + 0.58 * smooth(-0.05, 0.4, p.y)) * (0.88 + 0.24 * valueNoise3D(p.x * 9, p.y * 9, p.z * 9, seed + 5));
    const moss = smooth(0.55, 0.9, n.y) * 0.75;
    return {
      color: [mix(0.37, 0.15, moss) * k, mix(0.35, 0.25, moss) * k, mix(0.32, 0.07, moss) * k],
      mat: [0, 0, 0, 0],
    };
  });
  return s.build();
}

function blade(s: Sculpt, root: THREE.Vector3, lean: THREE.Vector3, h: number, w: number, color: RGB, mid: boolean) {
  const side = new THREE.Vector3(-lean.z, 0, lean.x).normalize().multiplyScalar(w);
  const n = new THREE.Vector3(lean.x * 0.4, 1, lean.z * 0.4).normalize();
  const at = (t: number, k: number) => root.clone().addScaledVector(lean, t * t).add(new THREE.Vector3(0, h * t, 0)).addScaledVector(side, k);
  const put = (t: number, k: number) => {
    const shade = 0.34 + 0.86 * t;
    s.vertex(at(t, k), n, [color[0] * shade * (0.9 + 0.3 * t), color[1] * shade, color[2] * shade], [1, 1, t * t * 0.7, 0]);
  };
  if (mid) {
    put(0, -1); put(0, 1); put(0.55, 0.7);
    put(0, -1); put(0.55, 0.7); put(0.55, -0.7);
    put(0.55, -0.7); put(0.55, 0.7); put(1, 0);
  } else {
    put(0, -1); put(0, 1); put(1, 0);
  }
  return at(1, 0);
}

function grassTuft(seed: number, blades: number, mid: boolean) {
  const rng = random(seed);
  const s = new Sculpt();
  for (let i = 0; i < blades; i++) {
    const a = i * 2.4 + rng(), r = Math.sqrt(rng()) * 0.52;
    const root = new THREE.Vector3(Math.cos(a) * r, -0.06, Math.sin(a) * r);
    const b = rng() * TWO_PI, l = 0.12 + rng() * 0.3, k = 0.82 + rng() * 0.36;
    blade(s, root, new THREE.Vector3(Math.cos(b) * l, 0, Math.sin(b) * l), 0.5 + rng() * 0.55, mid ? 0.034 : 0.055, [k, k, k * 0.9], mid);
  }
  return s.build();
}

function flowerTuft(seed: number, heads: number) {
  const rng = random(seed);
  const s = new Sculpt();
  for (let i = 0; i < heads; i++) {
    const a = i * 2.4 + rng(), r = Math.sqrt(rng()) * 0.6, b = rng() * TWO_PI, l = 0.05 + rng() * 0.14;
    const root = new THREE.Vector3(Math.cos(a) * r, -0.05, Math.sin(a) * r);
    const lean = new THREE.Vector3(Math.cos(b) * l, 0, Math.sin(b) * l);
    const h = 0.42 + rng() * 0.42;
    const top = root.clone().add(lean).add(new THREE.Vector3(0, h, 0));
    const green: RGB = [0.11, 0.21, 0.05];
    const side = new THREE.Vector3(-lean.z, 0, lean.x).normalize().multiplyScalar(0.016);
    const n = UP;
    s.vertex(root.clone().sub(side), n, green, [0, 1, 0, 0]);
    s.vertex(root.clone().add(side), n, green, [0, 1, 0, 0]);
    s.vertex(top, n, green, [0, 1, 0.5, 0]);
    // A shallow five-petal cup reads from above and from the cockpit.
    const size = 0.085 + rng() * 0.05;
    for (let k = 0; k < 5; k++) {
      const p = (o: number, q: number, y: number) =>
        top.clone().add(new THREE.Vector3(Math.cos((k + o) / 5 * TWO_PI) * size * q, y, Math.sin((k + o) / 5 * TWO_PI) * size * q));
      s.vertex(top, n, [0.9, 0.55, 0.12], [0, 1, 0.5, 0]);
      s.vertex(p(0.92, 1, size * 0.5), n, [1, 1, 1], [1, 1, 0.5, 0]);
      s.vertex(p(0.08, 1, size * 0.5), n, [0.86, 0.86, 0.86], [1, 1, 0.5, 0]);
    }
  }
  return s.build();
}

/** Small painted leaf cluster: red is tone, alpha is coverage. */
function leafTexture() {
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  const rng = random(7331);
  for (let i = 0; i < size * size; i++) data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = 150;
  for (let leaf = 0; leaf < 34; leaf++) {
    const a = leaf * 2.4, r = Math.sqrt(leaf / 34) * 22;
    const cx = 32 + Math.cos(a) * r, cy = 32 + Math.sin(a) * r, turn = a + (rng() - 0.5) * 1.6;
    const long = 7.5 + rng() * 2.5, wide = 3.3 + rng(), tone = 125 + rng() * 125;
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const u = ((x - cx) * Math.cos(turn) + (y - cy) * Math.sin(turn)) / long;
      const v = (-(x - cx) * Math.sin(turn) + (y - cy) * Math.cos(turn)) / wide;
      const inside = 1 - Math.abs(u) ** 1.7 - Math.abs(v);
      if (inside <= 0) continue;
      const k = (y * size + x) * 4;
      data[k] = data[k + 1] = data[k + 2] = Math.min(255, tone * (0.84 + 0.22 * clamp01(Math.abs(v) * 2)));
      data[k + 3] = Math.max(data[k + 3], Math.min(255, inside * 900));
    }
  }
  const texture = new THREE.DataTexture(data, size, size);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

// --- Shaders ----------------------------------------------------------------

const PLANT_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute vec4 aMat;
attribute vec4 aInfo;
uniform vec3 uEye, uUp;
uniform float uTime;
varying vec3 vEyePos, vNormal, vAlbedo;
varying vec2 vLeafUv;
varying vec3 vFade; // distance, fade distance, foliage
varying float vCard;
void main() {
  vec3 origin = instanceMatrix[3].xyz;
  float dist = length(origin - uEye);
  mat3 basis = mat3(instanceMatrix);
  vec3 p = origin + basis * position;
  float gust = sin(uTime * 1.15 + aInfo.y + dot(origin, vec3(0.021, 0.017, 0.026)));
  float flutter = sin(uTime * 3.7 + aInfo.y * 3.0 + position.x * 9.0 + position.z * 7.0);
  float height = length(basis[1]);
  p += normalize(basis[0]) * aMat.z * (gust * 0.022 + flutter * 0.006) * min(height, 9.0) * SWAY;
  // Settle into the ground over the last stretch of the fade.
  p -= uUp * height * 0.35 * smoothstep(0.86, 1.0, dist / aInfo.x);
  vAlbedo = color * mix(vec3(1.0), instanceColor, aMat.x);
  vNormal = normalize(basis * normal);
  vLeafUv = uv;
  vCard = aMat.w;
  vFade = vec3(dist, aInfo.x, aMat.y);
  vEyePos = (modelMatrix * vec4(p, 1.0)).xyz;
  gl_Position = projectionMatrix * viewMatrix * vec4(vEyePos, 1.0);
  #include <logdepthbuf_vertex>
}
`;

const LIGHT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform vec3 uUp, uSunDir, uStar, uAtmoColor, uSunsetColor;
uniform float uScaleHeight, uDensity;
varying vec3 vEyePos;
// These match PlanetRenderer so plants sit in the same light as the ground.
float dusk(float sun) { return exp(-56.0 * sun * sun); }
vec3 airlight(vec3 col, float sun) {
  float grazing = 1.0 - saturate(dot(uUp, normalize(-vEyePos)));
  float fog = 1.0 - exp(-length(vEyePos) / max(1.0, uScaleHeight * 2.8));
  vec3 haze = uAtmoColor * (0.008 + 0.46 * smoothstep(-0.23, 0.42, sun)) + uSunsetColor * dusk(sun) * 0.44;
  return mix(col, haze, fog * (0.02 + 0.43 * pow4(grazing)) * min(1.3, uDensity));
}
`;

const PLANT_FRAG = LIGHT + SHIP_SPOTLIGHT_GLSL + /* glsl */ `
uniform sampler2D uLeaves;
uniform vec2 uBand; // LOD cross-fade start and end
varying vec3 vNormal, vAlbedo, vFade;
varying vec2 vLeafUv;
varying float vCard;
float dither(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
void main() {
  float grain = dither(floor(gl_FragCoord.xy));
  if (1.0 - smoothstep(0.84, 1.0, vFade.x / vFade.y) <= grain) discard;
  float lod = smoothstep(uBand.x, uBand.y, vFade.x);
  #ifdef NEAR_LOD
    if (lod > grain) discard;
  #endif
  #ifdef FAR_LOD
    if (lod <= grain) discard;
  #endif
  vec3 albedo = vAlbedo;
  #ifdef LEAVES
    vec4 leaf = texture2D(uLeaves, vLeafUv);
    if (vCard > 0.5) {
      if (leaf.a < 0.42) discard;
      albedo *= leaf.r * 1.5;
    } else if (vFade.z > 0.5) {
      albedo *= 0.42 + smoothstep(0.4, 1.0, leaf.r) * (0.35 + 0.65 * leaf.a) * 1.15;
    }
  #endif
  vec3 n = normalize(vNormal);
  #ifdef BLADES
    n = normalize(mix(n, uUp, 0.6));
  #endif
  vec3 ray = normalize(vEyePos);
  float sun = dot(uUp, uSunDir);
  float day = smoothstep(-0.055, 0.09, sun);
  float ndl = dot(n, uSunDir);
  float foliage = vFade.z;
  // Broad painted light: a soft terminator, then a second warm highlight step.
  float lit = mix(max(ndl, 0.0), smoothstep(-0.28, 0.72, ndl) * 0.82 + smoothstep(0.35, 0.8, ndl) * 0.3, foliage);
  vec3 star = mix(uStar, uSunsetColor, dusk(sun) * min(1.0, uDensity) * 0.87);
  float sky = 0.5 + 0.5 * dot(n, uUp);
  vec3 ambient = uAtmoColor * (0.05 + 0.2 * sky) * smoothstep(-0.18, 0.45, sun) + vec3(0.012, 0.016, 0.028);
  float night = 1.0 - smoothstep(-0.24, 0.10, sun);
  ambient += night * vec3(0.20, 0.30, 0.52) * 0.19 * (0.4 + 0.6 * sky);
  // Sunlight passing through leaves when looking towards the sun.
  float through = pow(saturate(dot(ray, uSunDir)), 3.0) * foliage * (0.35 + 0.65 * (1.0 - abs(ndl)));
  vec3 col = albedo * (ambient + star * day * lit * 1.05);
  col += albedo * vec3(1.15, 1.05, 0.35) * star * day * through * 0.65;
  col += albedo * shipSpotlight(vEyePos, n, day);
  col /= 1.0 + max(0.0, max3(col) - 0.35);
  gl_FragColor = vec4(airlight(col, sun), 1.0);
  #include <logdepthbuf_fragment>
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const SHADE_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute vec4 aInfo;
uniform vec3 uEye, uUp;
varying vec3 vEyePos;
varying vec2 vShade;
varying vec2 vShape;
varying float vFade;
void main() {
  vec3 origin = instanceMatrix[3].xyz;
  float dist = length(origin - uEye);
  // The lift grows with distance to stay clear of coarser terrain triangles.
  vec3 p = (instanceMatrix * vec4(position, 1.0)).xyz + uUp * (0.05 + dist * 0.0012);
  vShade = position.xz;
  vShape = aInfo.zw;
  vFade = 1.0 - smoothstep(0.72, 0.98, dist / aInfo.x);
  vEyePos = (modelMatrix * vec4(p, 1.0)).xyz;
  gl_Position = projectionMatrix * viewMatrix * vec4(vEyePos, 1.0);
  #include <logdepthbuf_vertex>
  #ifdef USE_LOGDEPTHBUF
    vFragDepth *= 0.9975;
  #endif
}
`;

const SHADE_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
varying vec3 vEyePos;
varying vec2 vShade;
varying vec2 vShape; // contact position along the quad, cast strength
varying float vFade;
void main() {
  float shadeLobe = 1.0 - smoothstep(0.25, 1.0, length(vec2((vShade.y - 0.3) / 0.7, vShade.x)));
  float contact = 1.0 - smoothstep(0.0, 0.62, length(vec2((vShade.y - vShape.x) * 1.3, vShade.x)));
  float a = max(shadeLobe * vShape.y, contact * 0.5) * vFade;
  if (a < 0.01) discard;
  gl_FragColor = vec4(0.012, 0.022, 0.03, a);
  #include <logdepthbuf_fragment>
}
`;

// --- Scenery ----------------------------------------------------------------

export class AureliaWilds {
  readonly group = new THREE.Group();

  private readonly planet: PlanetDef;
  private readonly active: boolean;
  private readonly mobile = isMobileDevice();
  private readonly density = this.mobile ? 0.55 : 1;
  private readonly nearTree = this.mobile ? 120 : 200;
  private readonly frame: RunwayFrame;
  private readonly padUp: THREE.Vector3;
  private readonly padTangent = new THREE.Vector3();
  private readonly padRight = new THREE.Vector3();
  private readonly layers: Layer[] = [];
  private readonly pools = new Map<string, Pool>();
  private readonly leaves = leafTexture();
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.ShaderMaterial[] = [];
  /** Instances are stored relative to this planet-space point for precision. */
  private readonly anchor = new THREE.Vector3(Infinity, 0, 0);
  private readonly camera = new THREE.Vector3();
  private readonly uniforms: Record<string, THREE.IUniform>;
  private warm = false;
  private disposed = false;

  constructor(planet: PlanetDef) {
    this.planet = planet;
    this.active = planet.id === GALAXY_CONSTANTS.HOMEWORLD_ID && planet.landable;
    this.group.name = 'Aurelia Wilds';
    this.group.visible = false;
    this.frame = runwayFrame(planet);
    this.padUp = new THREE.Vector3().copy(planet.launchpadDir).normalize();
    // Same tangent as PlanetRenderer.padTangentFrame: the lamp-lined path.
    this.padTangent.crossVectors(UP, this.padUp);
    if (this.padTangent.lengthSq() < 1e-8) this.padTangent.set(0, 0, -1);
    this.padTangent.normalize().negate();
    this.padRight.crossVectors(this.padUp, this.padTangent).normalize();
    const color = (c: RGB) => new THREE.Vector3(...c);
    this.uniforms = {
      uEye: { value: new THREE.Vector3() },
      uUp: { value: new THREE.Vector3(0, 1, 0) },
      uTime: { value: 0 },
      uSunDir: { value: new THREE.Vector3().copy(planet.sunDir).normalize() },
      uStar: { value: color(planet.palette.star) },
      uAtmoColor: { value: color(planet.atmosphereColor) },
      uSunsetColor: { value: color(planet.sunsetColor) },
      uScaleHeight: { value: Math.max(1, planet.atmosphereScaleHeight) },
      uDensity: { value: planet.hasAtmosphere ? planet.atmosphereDensity : 0 },
      uLeaves: { value: this.leaves },
      uBand: { value: new THREE.Vector2(this.nearTree * 0.8, this.nearTree) },
      ...SHIP_SPOTLIGHT_UNIFORMS,
    };
    if (this.active) this.buildModels();
  }

  update(shipPos: Vec3, cameraWorldPos: Vec3, time: number, dt: number): void {
    if (!this.active || this.disposed) return;
    const r = Math.hypot(cameraWorldPos.x, cameraWorldPos.y, cameraWorldPos.z);
    const reach = this.layers[0].reach;
    const shipR = Math.hypot(shipPos.x, shipPos.y, shipPos.z);
    const ceiling = this.planet.radius + this.planet.terrainAmplitude * 1.3 + reach;
    // Neither sampled nor drawn from altitude or orbit.
    const altitude = !(r > 1) || Math.min(r, shipR) > ceiling
      ? Infinity : r - samplePlanetTerrain(this.planet, cameraWorldPos).collisionRadius;
    if (altitude > reach) {
      this.group.visible = false;
      return;
    }
    this.group.visible = true;
    const speed = dt > 0 ? this.camera.distanceTo(cameraWorldPos as THREE.Vector3) / dt : 0;
    this.camera.copy(cameraWorldPos);
    if (!(this.anchor.distanceToSquared(this.camera) < 4000 ** 2)) {
      this.anchor.copy(this.camera).round();
      for (const layer of this.layers) layer.dirty = true;
    }
    this.group.position.subVectors(this.anchor, this.camera);
    (this.uniforms.uEye.value as THREE.Vector3).subVectors(this.camera, this.anchor);
    (this.uniforms.uUp.value as THREE.Vector3).copy(this.camera).normalize();
    this.uniforms.uTime.value = time % 3600;

    // Fill the title view at once, then spend a small slice of each frame.
    const start = performance.now();
    const budget = this.warm ? (this.mobile ? 2 : 3.2) : (this.mobile ? 90 : 140);
    let teleported = false;
    // Grass is out of sight, and not worth growing, above its own reach.
    const layers = this.layers.filter((layer) => altitude < layer.reach);
    for (const layer of layers) teleported = this.scan(layer) || teleported;
    const end = start + (teleported ? budget * 4 : budget);
    // Grass is nearest the eye and comes first, until speed blurs it anyway.
    if (speed < 160) layers.reverse();
    for (const layer of layers) {
      while (layer.queue.length && performance.now() < end) {
        const next = layer.queue.pop()!;
        layer.cells.set(next.key, this.makeCell(layer, next.face, next.i, next.j));
        layer.dirty = true;
      }
    }
    for (const layer of this.layers) {
      const moved = layer.packPos.distanceTo(this.camera);
      const stale = moved > layer.cellSize * 0.2 || layer.dirty;
      const rest = layer.cellSize > 60 ? 0.16 : 0.08;
      if (stale && (!this.warm || start / 1000 - layer.packTime > rest)) {
        this.pack(layer);
        layer.packTime = start / 1000;
      }
    }
    this.warm = true;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const pool of this.pools.values()) pool.mesh.dispose();
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    this.leaves.dispose();
    this.pools.clear();
    this.layers.length = 0;
    this.group.clear();
    this.group.removeFromParent();
  }

  // --- Setup ---

  private buildModels() {
    const m = this.mobile;
    const material = (sway: number, defines: Record<string, unknown>) => {
      const mat = new THREE.ShaderMaterial({
        name: 'Aurelia foliage',
        vertexShader: PLANT_VERT,
        fragmentShader: PLANT_FRAG,
        vertexColors: true,
        uniforms: this.uniforms,
        defines: { SWAY: sway.toFixed(2), ...defines },
        side: THREE.DoubleSide,
      });
      this.materials.push(mat);
      return mat;
    };
    const near = material(1, { NEAR_LOD: 1, LEAVES: 1 });
    const far = material(1, { FAR_LOD: 1, LEAVES: 1 });
    const bush = material(1, { LEAVES: 1 });
    const rock = material(0, {});
    const grass = material(3.2, { BLADES: 1 });
    const cards = m ? 90 : 210;
    const pool = (key: string, g: THREE.BufferGeometry, mat: THREE.Material, capacity: number) => {
      this.geometries.push(g);
      const mesh = new THREE.InstancedMesh(g, mat, capacity);
      mesh.name = `Wilds ${key}`;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      const colors = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
      const info = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
      colors.setUsage(THREE.DynamicDrawUsage);
      info.setUsage(THREE.DynamicDrawUsage);
      mesh.instanceColor = colors;
      g.setAttribute('aInfo', info);
      // The set always surrounds the camera; shading is baked, so no casters.
      mesh.frustumCulled = false;
      mesh.castShadow = mesh.receiveShadow = false;
      mesh.count = 0;
      mesh.visible = false;
      this.pools.set(key, { mesh, info, colors, capacity, count: 0 });
      this.group.add(mesh);
      return mesh;
    };
    const trees: [Kind, THREE.BufferGeometry, THREE.BufferGeometry][] = [
      [Kind.Broad, broadleaf(11, false, 1, cards), broadleaf(11, false, 0, 0)],
      [Kind.Tall, broadleaf(23, true, 1, cards), broadleaf(23, true, 0, 0)],
      [Kind.Conifer, conifer(37, m ? 9 : 13, m ? 9 : 13), conifer(37, 5, 5)],
    ];
    for (const [kind, close, distant] of trees) {
      pool(`n${kind}`, close, near, m ? 260 : 800);
      pool(`f${kind}`, distant, far, m ? 2600 : 9000);
    }
    pool(`n${Kind.Bush}`, this.bushModel(m ? 30 : 64), bush, m ? 500 : 1600);
    pool(`n${Kind.Rock}`, boulder(53, 2), rock, m ? 300 : 900);
    pool(`n${Kind.Grass}`, grassTuft(61, m ? 7 : 10, !m), grass, m ? 5000 : 22000);
    pool(`n${Kind.Flower}`, flowerTuft(71, m ? 5 : 7), grass, m ? 900 : 4000);

    const quad = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);
    const shade = new THREE.ShaderMaterial({
      name: 'Aurelia ground shade',
      vertexShader: SHADE_VERT,
      fragmentShader: SHADE_FRAG,
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.materials.push(shade);
    pool('shade', quad, shade, m ? 2600 : 9000).renderOrder = -1;

    const layer = (cellSize: number, reach: number, build: Layer['build']) => this.layers.push({
      cellSize, reach, build, cells: new Map(), queue: [], dirty: true, packTime: -1,
      scanPos: new THREE.Vector3(Infinity, 0, 0), packPos: new THREE.Vector3(Infinity, 0, 0),
    });
    layer(160, m ? 1300 : 2400, this.plantWoodland);
    layer(32, m ? 105 : 190, this.plantMeadow);
  }

  private bushModel(cards: number) {
    const g = broadleaf(41, false, 0, cards);
    // Drop the trunk below ground and spread the crown into a low thicket.
    g.translate(0, -0.36, 0);
    g.scale(1.5, 1.45, 1.5);
    return g;
  }

  // --- Streaming ---

  /** Queue missing cells nearest first. Returns true after a teleport. */
  private scan(layer: Layer) {
    const moved = layer.scanPos.distanceTo(this.camera);
    if (moved < layer.cellSize * 0.35) return false;
    layer.scanPos.copy(this.camera);
    const radius = this.camera.length();
    const ground = this.planet.radius;
    const per = Math.round(2 * FACE_ANGLE * ground / layer.cellSize);
    const step = 2 * FACE_ANGLE / per;
    const here = dirFace(this.camera);
    const ci = Math.floor((here.a + FACE_ANGLE) / step), cj = Math.floor((here.b + FACE_ANGLE) / step);
    const limit = layer.reach + layer.cellSize;
    // Equal-angle cells narrow to about 0.71 of nominal towards cube corners.
    const span = Math.ceil(limit / layer.cellSize * 1.42);
    const wanted = new Set<string>();
    const dir = new THREE.Vector3();
    layer.queue.length = 0;
    for (let dj = -span; dj <= span; dj++) for (let di = -span; di <= span; di++) {
      let face = here.face, i = ci + di, j = cj + dj;
      faceDir(face, (i + 0.5) * step - FACE_ANGLE, (j + 0.5) * step - FACE_ANGLE, dir);
      const d = Math.sqrt(Math.max(0, 2 - 2 * dir.dot(this.camera) / radius)) * ground;
      if (d > limit) continue;
      if (i < 0 || j < 0 || i >= per || j >= per) {
        // Over a cube edge: use the neighbouring face's own address.
        const over = dirFace(dir);
        face = over.face;
        i = Math.min(per - 1, Math.max(0, Math.floor((over.a + FACE_ANGLE) / step)));
        j = Math.min(per - 1, Math.max(0, Math.floor((over.b + FACE_ANGLE) / step)));
      }
      const key = `${face}:${i}:${j}`;
      if (wanted.has(key)) continue;
      wanted.add(key);
      if (!layer.cells.has(key)) layer.queue.push({ key, face, i, j, d });
    }
    for (const key of layer.cells.keys()) {
      if (!wanted.has(key)) layer.cells.delete(key);
    }
    layer.queue.sort((a, b) => b.d - a.d);
    return moved > layer.reach;
  }

  private makeCell(layer: Layer, face: number, i: number, j: number): Cell {
    const cell: Cell = { origin: new THREE.Vector3(), batches: [] };
    const salt = Math.round(layer.cellSize);
    layer.build.call(this, cell, face, i, j, random(cellSeed(this.planet.seed, salt, face, i, j)));
    return cell;
  }

  private pack(layer: Layer) {
    layer.dirty = false;
    layer.packPos.copy(this.camera);
    const woods = layer === this.layers[0];
    const kinds = woods ? [Kind.Broad, Kind.Tall, Kind.Conifer, Kind.Bush, Kind.Rock] : [Kind.Grass, Kind.Flower];
    const used: Pool[] = [];
    for (const kind of kinds) {
      used.push(this.pools.get(`n${kind}`)!);
      if (kind <= Kind.Conifer) used.push(this.pools.get(`f${kind}`)!);
    }
    const shade = this.pools.get('shade')!;
    if (woods) used.push(shade);
    for (const pool of used) pool.count = 0;
    // Slack covers travel until the next repack; the shader hides the excess.
    const slack = woods ? 50 : 14;
    const shadeReach = this.mobile ? 420 : 900;
    const sun = this.uniforms.uSunDir.value as THREE.Vector3;
    const up = this.uniforms.uUp.value as THREE.Vector3;
    const sunUp = sun.dot(up);
    const away = sun.clone().addScaledVector(up, -sunUp).negate().normalize();
    const across = new THREE.Vector3().crossVectors(up, away);
    const daylight = smooth(0.02, 0.25, sunUp);
    const stretch = Math.min(1.5, Math.sqrt(Math.max(0, 1 - sunUp * sunUp)) / Math.max(0.2, sunUp)) * daylight;
    const eye = this.uniforms.uEye.value as THREE.Vector3;
    const nearest = [...layer.cells.values()]
      .map((cell) => ({ cell, d: cell.origin.distanceToSquared(this.camera) })).sort((a, b) => a.d - b.d);
    for (const { cell, d: d2 } of nearest) {
      const ox = cell.origin.x - this.anchor.x, oy = cell.origin.y - this.anchor.y, oz = cell.origin.z - this.anchor.z;
      // Plants are sorted by reach, so most of a distant cell is never visited.
      const nearestPlant = Math.sqrt(d2) - layer.cellSize * 0.8 - slack;
      for (const batch of cell.batches) {
        const close = this.pools.get(`n${batch.kind}`)!;
        const distant = this.pools.get(`f${batch.kind}`);
        for (let k = 0; k < batch.count; k++) {
          const q = k * 16, reach = batch.info[k * 4];
          if (reach < nearestPlant) break;
          const x = batch.matrices[q + 12] + ox, y = batch.matrices[q + 13] + oy, z = batch.matrices[q + 14] + oz;
          const dx = x - eye.x, dy = y - eye.y, dz = z - eye.z;
          const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (d > reach + slack) continue;
          if (!distant || d < this.nearTree + slack) this.push(close, batch, k, x, y, z);
          if (distant && d > this.nearTree * 0.8 - slack) this.push(distant, batch, k, x, y, z);
          if (!woods || d > shadeReach || shade.count >= shade.capacity) continue;
          // One soft quad per plant: a contact pool and a crown shadow downsun.
          const width = batch.info[k * 4 + 3], height = batch.info[k * 4 + 2];
          const cast = height * stretch, half = (width * 2 + cast) * 0.5;
          const at = shade.count++ * 16, mat = shade.mesh.instanceMatrix.array as Float32Array;
          // Follow the slope: both quad axes lie in the plant's ground plane,
          // whose normal is stored in the unused bottom row of its matrix.
          const nx = batch.matrices[q + 3], ny = batch.matrices[q + 7], nz = batch.matrices[q + 11];
          const nu = Math.max(0.35, nx * up.x + ny * up.y + nz * up.z);
          const ga = (nx * away.x + ny * away.y + nz * away.z) / nu;
          const gc = (nx * across.x + ny * across.y + nz * across.z) / nu;
          const ax = away.x - up.x * ga, ay = away.y - up.y * ga, az = away.z - up.z * ga;
          mat[at] = (across.x - up.x * gc) * width; mat[at + 1] = (across.y - up.y * gc) * width;
          mat[at + 2] = (across.z - up.z * gc) * width; mat[at + 3] = 0;
          mat[at + 4] = nx; mat[at + 5] = ny; mat[at + 6] = nz; mat[at + 7] = 0;
          mat[at + 8] = ax * half; mat[at + 9] = ay * half; mat[at + 10] = az * half; mat[at + 11] = 0;
          const shift = half - width;
          mat[at + 12] = x + ax * shift; mat[at + 13] = y + ay * shift; mat[at + 14] = z + az * shift; mat[at + 15] = 1;
          shade.info.setXYZW(shade.count - 1, Math.min(shadeReach, reach), 0, width / half - 1, 0.62 * daylight);
        }
      }
    }
    for (const pool of used) {
      const { mesh, info, colors, count } = pool;
      mesh.count = count;
      mesh.visible = count > 0;
      if (!count) continue;
      for (const [attribute, size] of [[mesh.instanceMatrix, 16], [info, 4], [colors, 3]] as const) {
        attribute.clearUpdateRanges();
        attribute.addUpdateRange(0, count * size);
        attribute.needsUpdate = true;
      }
    }
  }

  private push(pool: Pool, batch: Batch, k: number, x: number, y: number, z: number) {
    if (pool.count >= pool.capacity) return;
    const to = pool.count++, q = k * 16, at = to * 16;
    const m = pool.mesh.instanceMatrix.array as Float32Array, src = batch.matrices;
    m[at] = src[q]; m[at + 1] = src[q + 1]; m[at + 2] = src[q + 2]; m[at + 3] = 0;
    m[at + 4] = src[q + 4]; m[at + 5] = src[q + 5]; m[at + 6] = src[q + 6]; m[at + 7] = 0;
    m[at + 8] = src[q + 8]; m[at + 9] = src[q + 9]; m[at + 10] = src[q + 10]; m[at + 11] = 0;
    m[at + 12] = x; m[at + 13] = y; m[at + 14] = z; m[at + 15] = 1;
    const c = pool.colors.array as Float32Array, info = pool.info.array as Float32Array;
    for (let n = 0; n < 3; n++) c[to * 3 + n] = batch.colors[k * 3 + n];
    for (let n = 0; n < 4; n++) info[to * 4 + n] = batch.info[k * 4 + n];
  }

  // --- Placement ---

  /** What may grow in this direction: 0 nothing, 1 meadow, 2 shrubs and rocks, 3 trees. */
  private clearance(dir: THREE.Vector3): 0 | 1 | 2 | 3 {
    const chord = dir.distanceTo(this.padUp) * this.frame.radius;
    if (chord > 14000) return 3;
    if (chord < 43) return 0;
    // Lamp-lined path and science outpost beside the pad.
    const path = dir.dot(this.padTangent) * this.frame.radius, side = dir.dot(this.padRight) * this.frame.radius;
    if (path > 0 && path < 320 && Math.abs(side) < 9) return 0;
    if (Math.hypot(path - 320, side) < 38) return 0;
    const { along, lateral } = runwayCoordinates(this.frame, dir);
    const off = Math.abs(lateral);
    if (off < 38 && along > RUNWAY.start - 60 && along < RUNWAY.end + 60) return 0;
    if (off < 20 && along > RUNWAY.start - 780 && along < RUNWAY.start) return 0;
    if (along > -490 && along < 2210 && lateral > -660 && lateral < -95) return 0;
    if (along > 1090 && along < 3910 && lateral > 690 && lateral < 2460) return 1;
    if (off < 60 && along > -7000 && along < 6000) return 1;
    // Crown radius is added so that no foliage leans into the approach.
    if (chord < 72 || (off < 94 && along > -7000 && along < 6000)) return 2;
    return 3;
  }

  private cellGrid(layer: Layer, face: number, i: number, j: number) {
    const per = Math.round(2 * FACE_ANGLE * this.planet.radius / layer.cellSize);
    const step = 2 * FACE_ANGLE / per;
    const a = i * step - FACE_ANGLE, b = j * step - FACE_ANGLE;
    const dir = new THREE.Vector3();
    const center = faceDir(face, a + step / 2, b + step / 2, new THREE.Vector3());
    // The graded pad and runway shoulders bend too sharply for a wide grid.
    const close = center.distanceTo(this.padUp) * this.planet.radius < 32500;
    const n = layer.cellSize > 60 ? (close ? 8 : 4) : 2;
    const heights = new Float32Array((n + 1) ** 2);
    let high = -Infinity;
    let snow = 0;
    for (let y = 0; y <= n; y++) for (let x = 0; x <= n; x++) {
      const sample = samplePlanetTerrain(this.planet, faceDir(face, a + x / n * step, b + y / n * step, dir));
      const h = sample.surfaceRadius - this.planet.radius;
      snow += smooth(0.5, 0.75, Math.min(...sample.color)) / heights.length;
      heights[y * (n + 1) + x] = h;
      high = Math.max(high, h);
    }
    const height = (u: number, v: number) => {
      const x = Math.min(n - 1, Math.floor(u * n)), y = Math.min(n - 1, Math.floor(v * n));
      const fx = u * n - x, fy = v * n - y, w = n + 1;
      return mix(mix(heights[y * w + x], heights[y * w + x + 1], fx), mix(heights[(y + 1) * w + x], heights[(y + 1) * w + x + 1], fx), fy);
    };
    const e = 0.5 / n;
    const size = step * this.planet.radius;
    const o = new THREE.Vector3(), da = new THREE.Vector3(), db = new THREE.Vector3();
    const place = (u: number, v: number, out: THREE.Vector3) => faceDir(face, a + u * step, b + v * step, out);
    // Ground tangents from the same grid; the normal drives slope and shade.
    const normalAt = (u: number, v: number, out: THREE.Vector3) => {
      const u0 = Math.max(0, u - e), u1 = Math.min(1, u + e), v0 = Math.max(0, v - e), v1 = Math.min(1, v + e);
      const R = this.planet.radius;
      place(u1, v, da).multiplyScalar(R + height(u1, v)).sub(place(u0, v, o).multiplyScalar(R + height(u0, v)));
      place(u, v1, db).multiplyScalar(R + height(u, v1)).sub(place(u, v0, o).multiplyScalar(R + height(u, v0)));
      out.crossVectors(da, db).normalize();
      return out.dot(place(u, v, o)) < 0 ? out.negate() : out;
    };
    return { center, high, snow, height, place, normalAt, size };
  }

  /** Large soft groves with glades, and a fuller ring framing the launchpad. */
  private grove(p: THREE.Vector3, padDistance: number) {
    const s = this.planet.seed;
    const broad = valueNoise3D(p.x / 520, p.y / 520, p.z / 520, s + 4001);
    const fine = valueNoise3D(p.x / 115, p.y / 115, p.z / 115, s + 4002);
    const frame = smooth(60, 110, padDistance) * (1 - smooth(500, 1100, padDistance));
    return smooth(-0.2, 0.34, broad * 0.75 + fine * 0.62 + frame * 0.5);
  }

  private plantWoodland = (cell: Cell, face: number, i: number, j: number, rng: Rng) => {
    const grid = this.cellGrid(this.layers[0], face, i, j);
    const { planet } = this;
    const shore = planet.hasOcean ? planet.seaLevel + 2.5 : -Infinity;
    cell.origin.copy(grid.center).multiplyScalar(planet.radius + Math.max(0, grid.high));
    if (grid.high < shore) return;
    const out = new Map<Kind, number[]>();
    const dir = new THREE.Vector3(), pos = new THREE.Vector3(), normal = new THREE.Vector3();
    const reach = this.layers[0].reach;
    const s = planet.seed;
    const attempts = Math.round(grid.size * grid.size / 120 * this.density);
    const taken: number[] = [];
    for (let k = 0; k < attempts; k++) {
      // Draw every variate first, so a rejected plant never shifts the others.
      const u = rng(), v = rng(), pick = rng(), sizeRoll = rng(), rank = rng(), tint = rng(), yaw = rng() * TWO_PI, species = rng();
      const h = grid.height(u, v);
      if (h < shore) continue;
      grid.place(u, v, dir);
      const zone = this.clearance(dir);
      if (zone < 2) continue;
      pos.copy(dir).multiplyScalar(planet.radius + h);
      const pad = dir.distanceTo(this.padUp) * this.frame.radius;
      const grove = this.grove(pos, pad);
      const edge = grove * (1 - grove) * 4;
      let kind: Kind;
      if (pick < grove * 0.8) kind = Kind.Broad;
      else if (pick < grove * 0.8 + 0.018 + edge * 0.1) kind = Kind.Bush;
      else if (pick > 0.988 - 0.012 * smooth(500, 1200, h)) kind = Kind.Rock;
      else if (pick > 0.975 && grove < 0.3) kind = Kind.Broad; // lone meadow trees
      else continue;
      grid.normalAt(u, v, normal);
      const flat = Math.min(1, normal.dot(dir));
      let size: number, width: number, fadeAt: number;
      let color: RGB;
      if (kind === Kind.Broad) {
        if (zone < 3 || flat < 0.62 || h > TREE_LINE * (0.85 + 0.3 * tint)) continue;
        const needle = valueNoise3D(pos.x / 340, pos.y / 340, pos.z / 340, s + 4003) * 0.9 + smooth(150, 700, h) * 0.9 + (0.93 - flat) * 1.2 + grid.snow * 2;
        if (species < smooth(-0.35, 0.75, needle)) kind = Kind.Conifer;
        else if (species > 0.8) kind = Kind.Tall;
        const age = 0.62 + 0.38 * grove;
        const range = kind === Kind.Conifer ? [11, 15] : kind === Kind.Tall ? [11, 9] : [8.5, 8.5];
        size = (range[0] + range[1] * sizeRoll ** 1.6) * age * (1 - 0.4 * smooth(400, TREE_LINE, h));
        width = size * (kind === Kind.Conifer ? 0.19 : kind === Kind.Tall ? 0.2 : 0.37);
        // Keep trunks apart while letting neighbouring crowns knit together.
        const x = u * grid.size, y = v * grid.size, gap = width * 1.1;
        let crowded = false;
        for (let q = 0; q < taken.length && !crowded; q += 3) {
          crowded = Math.hypot(taken[q] - x, taken[q + 1] - y) < Math.max(gap, taken[q + 2]);
        }
        if (crowded) continue;
        taken.push(x, y, gap);
        fadeAt = reach * mix(kind === Kind.Conifer ? 0.23 : 0.27, 1, rank ** 3);
        const warm = valueNoise3D(pos.x / 260, pos.y / 260, pos.z / 260, s + 4004);
        color = kind === Kind.Conifer
          ? [0.06 + 0.035 * tint, 0.155 + 0.05 * tint, 0.085 + 0.02 * sizeRoll]
          : [0.13 + 0.09 * tint + 0.05 * warm, 0.27 + 0.07 * tint, 0.055 + 0.03 * sizeRoll];
        if (kind !== Kind.Conifer && species > 0.7 && warm > 0.34) {
          // Small drifts of blossom and gold among the greens.
          color = tint < 0.5 ? [0.66, 0.27, 0.33] : [0.56, 0.33, 0.05];
        }
        if (this.nearCanopy(pad)) fadeAt = Math.max(fadeAt, reach * 0.55);
      } else if (kind === Kind.Bush) {
        if (flat < 0.6 || h > TREE_LINE * 1.15) continue;
        size = 1.3 + 2.1 * sizeRoll;
        width = size * 0.55;
        fadeAt = reach * mix(0.12, 0.3, rank);
        color = [0.13 + 0.1 * tint, 0.25 + 0.06 * tint, 0.06];
      } else {
        size = 0.9 + 4.6 * sizeRoll ** 3.5;
        width = size * 0.62;
        fadeAt = reach * Math.min(0.5, 0.12 + size * 0.09);
        color = [1, 1, 1];
      }
      // Sink roots a little further downhill so no slope shows a floating base.
      const sink = kind === Kind.Rock ? size * 0.16 : 0.12 + size * 0.02 * Math.min(3, Math.sqrt(1 - flat * flat) / flat * 2);
      const rows = out.get(kind) ?? [];
      out.set(kind, rows);
      const wide = kind === Kind.Rock ? 0.85 + 0.5 * tint : 0.9 + 0.24 * tint;
      // Crags are sharper than the grid, so roots never rise above true height.
      const ground = Math.min(h, samplePlanetTerrain(planet, dir).surfaceRadius - planet.radius);
      pos.copy(dir).multiplyScalar(planet.radius + ground - sink);
      const lean = kind === Kind.Rock ? 0.8 : kind === Kind.Bush ? 0.5 : 0.06;
      this.instance(rows, cell, pos, dir, normal, lean, yaw, size * wide, size, color,
        [fadeAt, yaw * 3, kind === Kind.Rock ? size * 0.5 : size * 0.8, width * (kind === Kind.Rock ? 1.15 : 1.2)]);
    }
    this.commit(cell, out);
  };

  /** Trees framing the title pad persist further than ordinary woodland. */
  private nearCanopy(padDistance: number) { return padDistance < 420; }

  private plantMeadow = (cell: Cell, face: number, i: number, j: number, rng: Rng) => {
    const grid = this.cellGrid(this.layers[1], face, i, j);
    const { planet } = this;
    const shore = planet.hasOcean ? planet.seaLevel + 1.2 : -Infinity;
    cell.origin.copy(grid.center).multiplyScalar(planet.radius + Math.max(0, grid.high));
    if (grid.high < shore || grid.snow > 0.4) return;
    const out = new Map<Kind, number[]>();
    const dir = new THREE.Vector3(), pos = new THREE.Vector3(), normal = new THREE.Vector3();
    const reach = this.layers[1].reach;
    const s = planet.seed;
    const attempts = Math.round(grid.size * grid.size / 2.4 * this.density);
    for (let k = 0; k < attempts; k++) {
      const u = rng(), v = rng(), pick = rng(), sizeRoll = rng(), rank = rng(), tint = rng(), yaw = rng() * TWO_PI;
      const h = grid.height(u, v);
      if (h < shore || h > TREE_LINE * (1.05 + 0.3 * tint)) continue;
      grid.place(u, v, dir);
      pos.copy(dir).multiplyScalar(planet.radius + h);
      const patch = valueNoise3D(pos.x / 19, pos.y / 19, pos.z / 19, s + 5001);
      const sward = valueNoise3D(pos.x / 70, pos.y / 70, pos.z / 70, s + 5002);
      if (pick > 0.62 + 0.45 * patch + 0.2 * sward) continue;
      if (!this.clearance(dir)) continue;
      grid.normalAt(u, v, normal);
      if (normal.dot(dir) < 0.6) continue;
      const bloom = valueNoise3D(pos.x / 34, pos.y / 34, pos.z / 34, s + 5003);
      const flower = tint < 0.5 * smooth(0.12, 0.6, bloom) + 0.015;
      const kind = flower ? Kind.Flower : Kind.Grass;
      const size = (flower ? 0.75 : 0.62) + 0.6 * sizeRoll + 0.25 * sward;
      let color: RGB = [0.15 + 0.1 * sizeRoll + 0.06 * sward, 0.27 + 0.07 * sizeRoll, 0.06];
      if (flower) {
        const hue = valueNoise3D(pos.x / 58, pos.y / 58, pos.z / 58, s + 5004) + (sizeRoll - 0.5) * 0.35;
        color = hue < -0.25 ? [0.42, 0.24, 0.72] : hue < 0.05 ? [0.86, 0.84, 0.76] : hue < 0.32 ? [0.9, 0.62, 0.08] : [0.8, 0.13, 0.07];
      }
      const rows = out.get(kind) ?? [];
      out.set(kind, rows);
      this.instance(rows, cell, pos, dir, normal, 0.6, yaw, size * 1.25, size, color,
        [reach * mix(0.42, 1, rank ** 2), yaw * 2, 0, 0]);
    }
    this.commit(cell, out);
  };

  private instance(
    rows: number[], cell: Cell, pos: THREE.Vector3, up: THREE.Vector3, normal: THREE.Vector3, lean: number,
    yaw: number, width: number, height: number, color: RGB, info: number[]
  ) {
    const y = new THREE.Vector3().copy(up).lerp(normal, lean).normalize();
    const x = new THREE.Vector3(0, 0, 1).cross(y);
    if (x.lengthSq() < 0.01) x.set(1, 0, 0).cross(y);
    x.normalize().applyAxisAngle(y, yaw);
    const z = new THREE.Vector3().crossVectors(x, y);
    rows.push(
      x.x * width, x.y * width, x.z * width, normal.x,
      y.x * height, y.y * height, y.z * height, normal.y,
      z.x * width, z.y * width, z.z * width, normal.z,
      pos.x - cell.origin.x, pos.y - cell.origin.y, pos.z - cell.origin.z, 1,
      color[0], color[1], color[2], info[0], info[1], info[2], info[3],
    );
  }

  private commit(cell: Cell, groups: Map<Kind, number[]>) {
    for (const [kind, rows] of groups) {
      const count = rows.length / STRIDE;
      const batch: Batch = {
        kind, count,
        matrices: new Float32Array(count * 16),
        colors: new Float32Array(count * 3),
        info: new Float32Array(count * 4),
      };
      // Furthest-reaching plants first, for the early exit in pack().
      const order = Array.from({ length: count }, (_, k) => k * STRIDE).sort((a, b) => rows[b + 19] - rows[a + 19]);
      for (let k = 0; k < count; k++) {
        const at = order[k];
        for (let n = 0; n < 16; n++) batch.matrices[k * 16 + n] = rows[at + n];
        for (let n = 0; n < 3; n++) batch.colors[k * 3 + n] = rows[at + 16 + n];
        for (let n = 0; n < 4; n++) batch.info[k * 4 + n] = rows[at + 19 + n];
      }
      cell.batches.push(batch);
    }
  }
}
