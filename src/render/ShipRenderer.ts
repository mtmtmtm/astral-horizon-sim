import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { SHIP_CONSTANTS } from '../core/constants.ts';
import type { CameraMode, JumpState, ShipState, Vec3 } from '../core/types.ts';
import {
  BridgeDisplay,
  createCabinTexture,
  createCanopyGlareTexture,
  createDecalTexture,
  createGlowTexture,
  createReflectionEnvironment,
  createRng,
  createSurfaceMaps,
  DECAL_REGIONS,
  type BridgeDisplayKind,
  type DecalRegion,
  type Rng,
  type SurfaceMaps,
} from './shipTextures.ts';

const { clamp, lerp, smoothstep } = THREE.MathUtils;
const TAU = Math.PI * 2;

type Point2 = readonly [x: number, z: number];
type Triple = readonly [number, number, number];

const v3 = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x, y, z);

// ---------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------

function signedArea(pts: readonly Point2[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a * 0.5;
}

/** Normalizes winding so that `up x edge` points out of the outline. */
function orient(pts: readonly Point2[]): Point2[] {
  return signedArea(pts) < 0 ? [...pts].reverse() : [...pts];
}

/** Parallel inset of a convex outline (positive = inward). */
function insetOutline(pts: readonly Point2[], d: number): Point2[] {
  const n = pts.length;
  return pts.map((p, i) => {
    const a = pts[(i + n - 1) % n];
    const b = pts[(i + 1) % n];
    const l1 = Math.hypot(p[0] - a[0], p[1] - a[1]) || 1;
    const l2 = Math.hypot(b[0] - p[0], b[1] - p[1]) || 1;
    const n1x = -(p[1] - a[1]) / l1;
    const n1z = (p[0] - a[0]) / l1;
    const n2x = -(b[1] - p[1]) / l2;
    const n2z = (b[0] - p[0]) / l2;
    const k = d / Math.max(0.2, 1 + n1x * n2x + n1z * n2z);
    return [p[0] + (n1x + n2x) * k, p[1] + (n1z + n2z) * k] as const;
  });
}

function geometryFromTriangles(tris: readonly THREE.Vector3[]): THREE.BufferGeometry {
  const pos = new Float32Array(tris.length * 3);
  tris.forEach((p, i) => p.toArray(pos, i * 3));
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  return g;
}

/** Skins matching outlines at rising heights into one faceted shell. */
function skinOutlines(
  rings: ReadonlyArray<{ y: number; pts: readonly Point2[] }>,
  capBottom = true,
  capTop = true
): THREE.BufferGeometry {
  const tris: THREE.Vector3[] = [];
  const at = (r: number, i: number): THREE.Vector3 => {
    const ring = rings[r];
    const p = ring.pts[i % ring.pts.length];
    return v3(p[0], ring.y, p[1]);
  };
  const n = rings[0].pts.length;
  for (let r = 0; r < rings.length - 1; r++) {
    for (let i = 0; i < n; i++) {
      tris.push(at(r, i), at(r + 1, i), at(r, i + 1));
      tris.push(at(r, i + 1), at(r + 1, i), at(r + 1, i + 1));
    }
  }
  for (let i = 1; i < n - 1; i++) {
    if (capBottom) tris.push(at(0, 0), at(0, i), at(0, i + 1));
    if (capTop) tris.push(at(rings.length - 1, 0), at(rings.length - 1, i + 1), at(rings.length - 1, i));
  }
  return geometryFromTriangles(tris);
}

function loft(
  outline: readonly Point2[],
  layers: ReadonlyArray<readonly [y: number, inset: number]>,
  capBottom = true,
  capTop = true
): THREE.BufferGeometry {
  const pts = orient(outline);
  return skinOutlines(
    layers.map(([y, d]) => ({ y, pts: insetOutline(pts, d) })),
    capBottom,
    capTop
  );
}

type Quad = readonly [THREE.Vector3, THREE.Vector3, THREE.Vector3, THREE.Vector3];

function quadNormal(q: Quad, outwardHint: THREE.Vector3): THREE.Vector3 {
  const n = q[2].clone().sub(q[0]).cross(q[3].clone().sub(q[1])).normalize();
  return n.dot(outwardHint) < 0 ? n.negate() : n;
}

/** A beveled armor slab standing proud of a quad, separated from neighbours by `gap`. */
function slabGeometry(quad: Quad, outwardHint: THREE.Vector3, thickness: number, gap: number, bevel: number): THREE.BufferGeometry {
  const n = quadNormal(quad, outwardHint);
  const flipped = quad[2].clone().sub(quad[0]).cross(quad[3].clone().sub(quad[1])).dot(n) < 0;
  const q = flipped ? [quad[3], quad[2], quad[1], quad[0]] : [...quad];
  const shrink = (d: number, lift: number): THREE.Vector3[] =>
    q.map((p, i) => {
      const next = q[(i + 1) % 4].clone().sub(p).normalize();
      const prev = q[(i + 3) % 4].clone().sub(p).normalize();
      return p.clone().addScaledVector(next, d).addScaledVector(prev, d).addScaledVector(n, lift);
    });
  const base = shrink(gap, -0.01);
  const mid = shrink(gap, thickness * 0.55);
  const top = shrink(gap + bevel, thickness);
  const tris: THREE.Vector3[] = [];
  for (const [lo, hi] of [[base, mid], [mid, top]]) {
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      tris.push(lo[i], lo[j], hi[j], lo[i], hi[j], hi[i]);
    }
  }
  tris.push(top[0], top[1], top[2], top[0], top[2], top[3]);
  return geometryFromTriangles(tris);
}

function latheZ(profile: ReadonlyArray<readonly [radius: number, z: number]>, segments: number): THREE.BufferGeometry {
  const g = new THREE.LatheGeometry(profile.map(([r, z]) => new THREE.Vector2(r, z)), segments);
  g.rotateX(Math.PI / 2);
  return g;
}

interface PartOptions {
  pos?: Triple;
  rot?: Triple;
  quat?: THREE.Quaternion;
  scale?: Triple;
  tint?: number;
  /** Keep authored vertex normals instead of faceting. */
  smooth?: boolean;
  /** Also add a copy mirrored across the ship centreline (x -> -x). */
  mirror?: boolean;
}

/**
 * Collects static parts per material, box-projects hull UVs at a constant texel
 * density, and merges everything so the detailed hull costs only a few draw calls.
 */
class PartBatch {
  private readonly buckets = new Map<THREE.Material, THREE.BufferGeometry[]>();

  constructor(private readonly uvMeters = 4) {}

  add(mat: THREE.Material, source: THREE.BufferGeometry, o: PartOptions = {}): void {
    const q = o.quat ?? new THREE.Quaternion().setFromEuler(new THREE.Euler(...(o.rot ?? [0, 0, 0])));
    const m = new THREE.Matrix4().compose(v3(...(o.pos ?? [0, 0, 0])), q, v3(...(o.scale ?? [1, 1, 1])));
    this.push(mat, source, m, o);
    if (o.mirror) this.push(mat, source, new THREE.Matrix4().makeScale(-1, 1, 1).multiply(m), o);
    source.dispose();
  }

  box(mat: THREE.Material, size: Triple, o: PartOptions = {}): void {
    this.add(mat, new THREE.BoxGeometry(...size), o);
  }

  /** Square-section beam between two points. */
  beam(mat: THREE.Material, a: THREE.Vector3, b: THREE.Vector3, w: number, d: number, o: PartOptions = {}): void {
    const dir = b.clone().sub(a);
    const len = dir.length();
    const quat = new THREE.Quaternion().setFromUnitVectors(v3(0, 1, 0), dir.normalize());
    const mid = a.clone().add(b).multiplyScalar(0.5);
    this.add(mat, new THREE.BoxGeometry(w, len, d), { ...o, quat, pos: [mid.x, mid.y, mid.z] });
  }

  /** Round pipe between two points. */
  pipe(mat: THREE.Material, a: THREE.Vector3, b: THREE.Vector3, r: number, o: PartOptions = {}): void {
    const dir = b.clone().sub(a);
    const len = dir.length();
    const quat = new THREE.Quaternion().setFromUnitVectors(v3(0, 1, 0), dir.normalize());
    const mid = a.clone().add(b).multiplyScalar(0.5);
    this.add(mat, new THREE.CylinderGeometry(r, r, len, 8), { smooth: true, ...o, quat, pos: [mid.x, mid.y, mid.z] });
  }

  build(parent: THREE.Object3D): void {
    for (const [mat, geos] of this.buckets) {
      const merged = mergeGeometries(geos, false);
      for (const g of geos) g.dispose();
      if (merged) parent.add(new THREE.Mesh(merged, mat));
    }
    this.buckets.clear();
  }

  private push(mat: THREE.Material, source: THREE.BufferGeometry, m: THREE.Matrix4, o: PartOptions): void {
    const g = source.index ? source.toNonIndexed() : source.clone();
    if (!o.smooth) g.deleteAttribute('normal');
    g.applyMatrix4(m);
    const pos = g.getAttribute('position') as THREE.BufferAttribute;
    if (m.determinant() < 0) {
      // Mirroring reverses winding; swap two corners of each triangle to restore it.
      const attrs = [pos, g.getAttribute('normal') as THREE.BufferAttribute | undefined];
      for (const attr of attrs) {
        if (!attr) continue;
        for (let i = 0; i < attr.count; i += 3) {
          const [x, y, z] = [attr.getX(i + 1), attr.getY(i + 1), attr.getZ(i + 1)];
          attr.setXYZ(i + 1, attr.getX(i + 2), attr.getY(i + 2), attr.getZ(i + 2));
          attr.setXYZ(i + 2, x, y, z);
        }
      }
    }
    if (!g.getAttribute('normal')) g.computeVertexNormals();

    const uv = new Float32Array(pos.count * 2);
    const color = new Float32Array(pos.count * 3);
    const c = new THREE.Color(o.tint ?? 0xffffff);
    const [a, b, d] = [v3(0, 0, 0), v3(0, 0, 0), v3(0, 0, 0)];
    for (let i = 0; i < pos.count; i += 3) {
      a.fromBufferAttribute(pos, i);
      b.fromBufferAttribute(pos, i + 1).sub(a);
      d.fromBufferAttribute(pos, i + 2).sub(a);
      b.cross(d);
      const [ax, ay, az] = [Math.abs(b.x), Math.abs(b.y), Math.abs(b.z)];
      for (let k = i; k < i + 3; k++) {
        const [x, y, z] = [pos.getX(k), pos.getY(k), pos.getZ(k)];
        const [u, w] = ay >= ax && ay >= az ? [x, z] : ax >= az ? [z, y] : [x, y];
        uv[k * 2] = u / this.uvMeters;
        uv[k * 2 + 1] = w / this.uvMeters;
        c.toArray(color, k * 3);
      }
    }
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setAttribute('color', new THREE.BufferAttribute(color, 3));
    const bucket = this.buckets.get(mat);
    if (bucket) bucket.push(g);
    else this.buckets.set(mat, [g]);
  }
}

function disposeTree(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    // Sprites share one module-wide geometry inside three.js; leave it alone.
    if (mesh.geometry && !(obj as THREE.Sprite).isSprite) geometries.add(mesh.geometry);
    if (mesh.material) for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) materials.add(m);
    const light = obj as THREE.Light;
    if (light.isLight) light.dispose();
  });
  for (const m of materials) {
    for (const value of Object.values(m)) if (value instanceof THREE.Texture) textures.add(value);
    m.dispose();
  }
  for (const g of geometries) g.dispose();
  for (const t of textures) t.dispose();
}

// ---------------------------------------------------------------------------
// Shaders (all include log-depth chunks: the engine renders with a logarithmic depth buffer)
// ---------------------------------------------------------------------------

const NOISE_GLSL = /* glsl */ `
  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 345.45));
    p += dot(p, p + 34.345);
    return fract(p.x * p.y);
  }
  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
               mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x), f.y);
  }
`;

function additiveShader(
  uniforms: Record<string, THREE.IUniform>,
  vertexShader: string,
  fragmentShader: string
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms,
    vertexShader,
    fragmentShader,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
}

const PLUME_VERTEX = /* glsl */ `
  #include <common>
  #include <logdepthbuf_pars_vertex>
  uniform float uLength;
  uniform float uRadius;
  uniform float uTip;
  uniform float uBulge;
  uniform float uDiamonds;
  varying float vT;
  varying float vAngle;
  varying vec2 vRadial;
  varying vec2 vToEye;
  varying float vEndOn;
  void main() {
    float t = clamp(position.y, 0.0, 1.0);
    float r = uRadius * mix(1.0, uTip, pow(t, 1.25)) * (1.0 + uBulge * sin(PI * min(t * 1.8, 1.0)));
    if (uDiamonds > 0.0) r *= 0.3 + 0.7 * abs(cos(t * uDiamonds * PI));
    vec3 p = vec3(position.x * r, t * uLength, position.z * r);
    vT = t;
    vAngle = atan(position.z, position.x);
    vRadial = position.xz;
    // Eye direction with the plume axis removed, so plumes stay solid when seen from astern.
    vec3 eye = (inverse(modelViewMatrix) * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
    vToEye = eye.xz - p.xz;
    vEndOn = abs(normalize(eye - p).y);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
    #include <logdepthbuf_vertex>
  }
`;

const PLUME_FRAGMENT = /* glsl */ `
  #include <common>
  #include <logdepthbuf_pars_fragment>
  uniform float uTime;
  uniform float uPower;
  uniform float uSoft;
  uniform float uFall;
  uniform float uDiamonds;
  uniform float uSeed;
  uniform vec3 uHot;
  uniform vec3 uCool;
  varying float vT;
  varying float vAngle;
  varying vec2 vRadial;
  varying vec2 vToEye;
  varying float vEndOn;
  ${NOISE_GLSL}
  void main() {
    #include <logdepthbuf_fragment>
    float facing = clamp(abs(dot(normalize(vRadial), normalize(vToEye + 1e-5))), 0.0, 1.0);
    float body = pow(facing, uSoft);
    // Interpolated varyings can overshoot at edges; pow() of a negative is NaN, which bloom would smear screen-wide.
    float fade = pow(clamp(1.0 - vT, 0.0, 1.0), uFall) * smoothstep(0.0, 0.015, vT + 0.006);
    float n = vnoise(vec2(vAngle * 2.2 + uSeed, vT * 7.0 - uTime * 17.0));
    float turbulence = mix(1.0, 0.55 + 0.9 * n, smoothstep(0.04, 0.8, vT));
    float beads = uDiamonds > 0.0 ? 0.35 + 1.5 * pow(abs(cos(vT * uDiamonds * PI)), 5.0) : 1.0;
    vec3 col = mix(uHot, uCool, smoothstep(0.0, 0.55, vT + (1.0 - facing) * 0.35));
    // Looking down the axis stacks many additive layers; ease off so the bells stay readable from astern.
    float a = body * fade * turbulence * beads * uPower * mix(1.0, 0.3, vEndOn * vEndOn);
    gl_FragColor = vec4(col * a, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

interface PlumeStyle {
  hot: THREE.Color;
  cool: THREE.Color;
  tip: number;
  bulge?: number;
  soft: number;
  fall: number;
  diamonds?: number;
}

/** Shader exhaust cone running along its local +Y axis. */
class Plume {
  readonly mesh: THREE.Mesh;
  private readonly u: Record<string, THREE.IUniform>;

  constructor(geometry: THREE.BufferGeometry, style: PlumeStyle, time: THREE.IUniform<number>, seed: number) {
    this.u = {
      uTime: time,
      uPower: { value: 0 },
      uLength: { value: 1 },
      uRadius: { value: 0.1 },
      uTip: { value: style.tip },
      uBulge: { value: style.bulge ?? 0 },
      uSoft: { value: style.soft },
      uFall: { value: style.fall },
      uDiamonds: { value: style.diamonds ?? 0 },
      uSeed: { value: seed * 3.7 },
      uHot: { value: style.hot },
      uCool: { value: style.cool },
    };
    this.mesh = new THREE.Mesh(geometry, additiveShader(this.u, PLUME_VERTEX, PLUME_FRAGMENT));
    this.mesh.frustumCulled = false; // Vertex shader stretches the unit cone.
    this.mesh.visible = false;
  }

  set(power: number, length: number, radius: number): void {
    this.mesh.visible = power > 0.004;
    this.u.uPower.value = power;
    this.u.uLength.value = length;
    this.u.uRadius.value = radius;
  }

  setDirection(dir: THREE.Vector3): void {
    this.mesh.quaternion.setFromUnitVectors(v3(0, 1, 0), dir);
  }
}

/** Light shaft along local +Y, brightest at the lamp and gone well before its open end. */
const BEAM_FRAGMENT = /* glsl */ `
  #include <common>
  #include <logdepthbuf_pars_fragment>
  uniform float uPower;
  uniform vec3 uHot;
  varying float vT;
  varying vec2 vRadial;
  varying vec2 vToEye;
  varying float vEndOn;
  void main() {
    #include <logdepthbuf_fragment>
    float facing = clamp(abs(dot(normalize(vRadial), normalize(vToEye + 1e-5))), 0.0, 1.0);
    float fade = pow(clamp(1.0 - vT, 0.0, 1.0), 2.2) / (1.0 + 7.0 * vT);
    // Looking along the shaft both walls cover the view, so they have to thin out.
    float a = pow(facing, 1.8) * fade * uPower * mix(1.0, 0.04, vEndOn * vEndOn);
    gl_FragColor = vec4(uHot * a, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/**
 * The planet's surface shaders do their own lighting and never see THREE lights. They can
 * spread these uniforms into their materials, include SHIP_SPOTLIGHT_GLSL and add
 * `albedo * shipSpotlight(vEyePos, n, daylight)` to be lit by the ship. Positions and directions are
 * in scene space (world axes, camera at the origin). ShipRenderer.update() keeps them current.
 */
export const SHIP_SPOTLIGHT_UNIFORMS = {
  uShipSpotPos: { value: [v3(0, 0, 0), v3(0, 0, 0)] },
  uShipSpotDir: { value: [v3(0, -1, 0), v3(0, -1, 0)] },
  /** x: cosine at the edge of the cone, y: cosine where it reaches full strength, z: power */
  uShipSpotCone: { value: [v3(0, 1, 0), v3(0, 1, 0)] },
};

export const SHIP_SPOTLIGHT_GLSL = /* glsl */ `
uniform vec3 uShipSpotPos[2];
uniform vec3 uShipSpotDir[2];
uniform vec3 uShipSpotCone[2];
vec3 shipSpotlight(vec3 p, vec3 n, float daylight) {
  float sum = 0.0;
  for (int i = 0; i < 2; i++) {
    if (uShipSpotCone[i].z <= 0.0) continue;
    vec3 toLamp = uShipSpotPos[i] - p;
    float d = length(toLamp);
    if (d > 420.0) continue;
    vec3 l = toLamp / max(d, 0.001);
    float cone = smoothstep(uShipSpotCone[i].x, uShipSpotCone[i].y, dot(-l, uShipSpotDir[i]));
    float range = d / 420.0;
    range *= range;
    // Eased falloff and grazing angles: flat ground stays readable from 5 m to 250 m.
    float falloff = (1.0 - range * range) / (1.0 + pow(d / 90.0, 1.6));
    float ndl = dot(n, l);
    sum += uShipSpotCone[i].z * cone * falloff * smoothstep(-0.12, 0.1, ndl) * (0.3 + 0.7 * max(ndl, 0.0));
  }
  // Smoothly compress overlapping beams and let direct sunlight dominate by day.
  float pool = sum / (1.0 + sum) * mix(1.0, 0.18, daylight);
  return pool * vec3(1.0, 0.65, 0.36);
}
`;

const SURFACE_VERTEX = /* glsl */ `
  #include <common>
  #include <logdepthbuf_pars_vertex>
  varying vec3 vLocal;
  varying vec3 vNormalLocal;
  varying vec3 vNormalView;
  varying vec3 vViewPos;
  varying vec2 vUvw;
  void main() {
    vLocal = position;
    vNormalLocal = normal;
    vUvw = uv;
    vNormalView = normalMatrix * normal;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vViewPos = mv.xyz;
    gl_Position = projectionMatrix * mv;
    #include <logdepthbuf_vertex>
  }
`;

const SURFACE_FRAGMENT_HEAD = /* glsl */ `
  #include <common>
  #include <logdepthbuf_pars_fragment>
  uniform float uTime;
  varying vec3 vLocal;
  varying vec3 vNormalLocal;
  varying vec3 vNormalView;
  varying vec3 vViewPos;
  varying vec2 vUvw;
  ${NOISE_GLSL}
`;

/** Plasma sheath: glows where the shell faces the oncoming airflow and streaks downstream. */
const SHOCK_FRAGMENT = /* glsl */ `
  ${SURFACE_FRAGMENT_HEAD}
  uniform vec3 uWind;
  uniform float uHeat;
  uniform float uLayer;
  void main() {
    #include <logdepthbuf_fragment>
    float ram = dot(normalize(vNormalLocal), uWind);
    float front = smoothstep(-0.35, 0.96, ram);
    float rim = clamp(1.0 - abs(dot(normalize(vNormalView), normalize(vViewPos))), 0.0, 1.0);
    vec3 across = vLocal - uWind * dot(vLocal, uWind);
    vec3 side = normalize(cross(uWind, abs(uWind.y) > 0.8 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0)));
    float ang = atan(dot(across, side), dot(across, cross(side, uWind)));
    float along = dot(vLocal, uWind);
    // Triangle-wave angle keeps the noise continuous across the atan seam.
    float wrapAng = abs(ang) * 3.4;
    float streak = vnoise(vec2(wrapAng * 2.2, along * 0.55 + uTime * 11.0));
    float fine = vnoise(vec2(wrapAng * 6.5, along * 1.4 + uTime * 23.0));
    // Limb-brightened, but dissolving at the very edge so the shell never shows a hard outline.
    float soft = smoothstep(0.0, mix(0.34, 0.62, uLayer), 1.0 - rim);
    float body = pow(front, 2.6) * (0.1 + 1.0 * pow(rim, 1.8)) * soft;
    float wake = pow(front, 1.1) * (1.0 - front) * streak * fine * soft * 1.5;
    float a = (body * (0.6 + 0.6 * streak) + wake) * uHeat;
    vec3 hot = vec3(2.6, 1.85, 1.25);
    vec3 mid = vec3(2.3, 0.72, 0.16);
    vec3 cool = vec3(1.2, 0.16, 0.05);
    vec3 col = mix(cool, mid, smoothstep(0.1, 0.6, front));
    col = mix(col, hot, smoothstep(0.65, 1.0, front) * (0.35 + 0.65 * uHeat) * (1.0 - uLayer * 0.6));
    gl_FragColor = vec4(col * a * mix(0.62, 0.18, uLayer), 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/**
 * Rotating charge arcs that run around the jump ring's inner conductor. While the
 * drive charges, a violet front climbs both sides of the ring and closes at 100%.
 */
const RING_FRAGMENT = /* glsl */ `
  ${SURFACE_FRAGMENT_HEAD}
  uniform float uJump;
  uniform float uSpin;
  uniform float uCharge;
  void main() {
    #include <logdepthbuf_fragment>
    float ang = atan(vLocal.y, vLocal.x);
    float wave = clamp(0.5 + 0.5 * cos(ang * 3.0 - uSpin * 2.0), 0.0, 1.0);
    float cells = smoothstep(0.12, 0.2, abs(fract(ang * 24.0 / PI2) - 0.5));
    float idle = 0.55 + 0.25 * sin(uTime * 1.7) + 0.6 * pow(wave, 4.0);
    float arcs = pow(vnoise(vec2(abs(ang) * 9.0, uSpin * 2.4)), 3.0) * 3.5 * uJump;
    vec3 col = mix(vec3(0.12, 0.85, 1.25), vec3(1.15, 1.7, 2.3), clamp(uJump * 0.8 + pow(wave, 6.0) * 0.35, 0.0, 1.0));
    float k = idle * (0.45 + 0.55 * cells) + uJump * 0.9 + arcs;
    // 0 at the bottom of the ring, 1 at the top, the same on both sides
    float climb = 1.0 - abs(atan(vLocal.x, vLocal.y)) / PI;
    float front = uCharge * 1.08;
    float filled = 1.0 - smoothstep(front - 0.05, front, climb);
    float edge = filled * smoothstep(front - 0.2, front - 0.04, climb) * (1.0 - uJump);
    vec3 violet = mix(vec3(0.85, 0.2, 2.3), vec3(0.2, 1.3, 2.2), pow(wave, 3.0));
    vec3 charged = violet * (0.9 + 2.0 * uJump + 0.35 * arcs) * (0.6 + 0.4 * cells) + vec3(1.8, 1.7, 2.6) * edge;
    gl_FragColor = vec4(mix(col * k, charged, filled * step(0.001, uCharge)), 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/** Lensing membrane stretched across the ring aperture while the drive is spooling. */
const MEMBRANE_FRAGMENT = /* glsl */ `
  ${SURFACE_FRAGMENT_HEAD}
  uniform float uJump;
  uniform float uSpin;
  void main() {
    #include <logdepthbuf_fragment>
    float r = length(vLocal.xy) / 1.85;
    float ang = atan(vLocal.y, vLocal.x);
    float swirl = clamp(sin(ang * 5.0 + r * 9.0 - uSpin * 3.0) * 0.5 + 0.5, 0.0, 1.0);
    float fil = pow(vnoise(vec2(abs(ang) * 5.0 + r * 3.0, r * 6.0 - uTime * 5.0)), 2.0);
    float a = uJump * (pow(swirl, 3.0) * 0.55 + fil * 0.9) * (0.25 + 0.9 * r * r) * smoothstep(1.02, 0.94, r);
    vec3 col = mix(vec3(0.75, 0.5, 2.0), vec3(0.35, 1.5, 2.2), r);
    gl_FragColor = vec4(col * a * 0.75, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

// ---------------------------------------------------------------------------
// Ship layout
// ---------------------------------------------------------------------------

/** Faceted saucer-corvette plan outline (x, z). */
const CORE_OUTLINE: readonly Point2[] = orient([
  [1.8, -3.7],
  [4.0, -1.4],
  [4.0, 2.2],
  [2.2, 4.6],
  [-2.2, 4.6],
  [-4.0, 2.2],
  [-4.0, -1.4],
  [-1.8, -3.7],
]);

/** Starboard forward mandible (mirrored to port). */
const MANDIBLE_OUTLINE: readonly Point2[] = orient([
  [0.9, -2.4],
  [3.0, -2.4],
  [2.75, -4.2],
  [2.3, -6.5],
  [1.85, -7.1],
  [1.2, -7.1],
  [0.9, -6.7],
]);

const AFT_Y = 0.15;
const RING_Z = 5.35;
const RING_RADIUS = 2.1;
/**
 * Shoulder drums of the solar wings, mirrored to port: above the outrigger pylons, between
 * the lidar turrets and the tracking dish. The wings turn about this axis (local X).
 */
const SOLAR_AXIS: Triple = [2.05, 1.22, 0.5];
/** Inner end of the drum to its outboard hatch; everything stows within this length. */
const SOLAR_DRUM_LENGTH = 1.65;
const SOLAR_DRUM_RADIUS = 0.43;
/** Distance of the blanket hinge from the axis origin: folded in the drum, and clear of the nacelles. */
const SOLAR_HINGE_STOWED = 1.38;
const SOLAR_HINGE_OUT = 4.3;
/** Each wing carries two blankets of this many hinged panels. */
const SOLAR_PANELS = 14;
const SOLAR_PANEL_LENGTH = 0.52;
/** Chordwise start and width of a blanket, measured from its hinge. */
const SOLAR_CHORD_START = 0.13;
const SOLAR_CHORD = 1.3;
/** Hinge line of a blanket, either side of the mast. */
const SOLAR_HINGE_OFFSET = 0.1;
/** First panel hinge outboard of the blanket hinge, just past the lid of the box. */
const SOLAR_STACK_START = 0.05;
/** Accordion pitch per panel: a closed stack, and drawn out with a slight zigzag left. */
const SOLAR_PITCH_STOWED = 0.007;
const SOLAR_PITCH_OUT = SOLAR_PANEL_LENGTH * Math.cos(0.09);
const ENGINE_EXIT_Z = 6.3;
const ENGINE_POSITIONS: readonly Point2[] = [
  [0.86, AFT_Y + 0.72],
  [-0.86, AFT_Y + 0.72],
  [0.86, AFT_Y - 0.72],
  [-0.86, AFT_Y - 0.72],
];
/**
 * Gimbal centres of the four vectoring sub-engines, mirrored to port. The aft pair sits
 * further outboard, so its reverse exhaust passes outside the forward nacelles.
 */
const SUB_ENGINE_MOUNTS = [
  { pos: [4.72, -0.1, -1.9], root: [3.2, -0.04, -1.72], front: true },
  { pos: [5.45, -0.05, 2.35], root: [3.5, -0.02, 2.1], front: false },
] as const satisfies ReadonlyArray<{ pos: Triple; root: Triple; front: boolean }>;
/** Distance from the gimbal axis to the nozzle lip; nothing on a nacelle reaches further out. */
const SUB_ENGINE_REACH = 1.14;
/** Half-width of a nacelle along its gimbal axis. */
const SUB_ENGINE_HALF_WIDTH = 0.38;
/** Differential pitch trim of the front against the rear pair at full pitch command (rad). */
const SUB_ENGINE_TRIM = 0.14;
const BELLY_Y = -1.25;

/** Headlamp pods on the prow of each mandible, mirrored to port. */
const HEADLAMP: Triple = [1.5, 0.37, -6.98];
/** Both beams, in ship axes. The headlamps share one light, centred between them. */
const SPOT_COLOR = 0xffe4bd;
const SPOT_RANGE = 420;
const SPOT_DECAY = 1.35;
const SPOT_PENUMBRA = 0.55;
const NOSE_SPOT = { pos: v3(0, 0.3, -7.3), dir: v3(0, -0.469, -0.883), angle: 0.72, surfacePower: 1.65 };
const BELLY_SPOT = { pos: v3(0, BELLY_Y - 0.3, -1), dir: v3(0, -0.993, -0.12), angle: 0.95, surfacePower: 0.95 };
/** The pilot's eye, where the cockpit group sits. */
const COCKPIT_EYE = v3(0, 1.15, -1.9);

/** Height of the ankle joint above the bottom face of the footpad. */
const ANKLE_HEIGHT = 0.3;

const TINT = {
  white: 0xffffff,
  bone: 0xe9e6dd,
  steel: 0x9aa6b2,
  slate: 0x66727e,
  dark: 0x3b434c,
  orange: 0xe2672a,
  bronze: 0xb08a5c,
} as const;

interface GearLeg {
  hinge: THREE.Vector3;
  /** Hinge-to-ankle vector when fully deployed. */
  reach: THREE.Vector3;
  direction: THREE.Vector3;
  foldAngle: number;
  leg: THREE.Group;
  piston: THREE.Mesh;
  foot: THREE.Group;
  brace: THREE.Mesh;
  braceAnchor: THREE.Vector3;
  /** `recloses` marks the long bay doors that shut again once the strut is down and locked. */
  doors: Array<{ pivot: THREE.Group; sign: number; recloses: boolean }>;
}

interface RcsJet {
  plume: Plume;
  /** Unit torque this jet applies to the ship, compared against the commanded torque. */
  torque: THREE.Vector3;
}

interface SubEngine {
  /** rotation.x is the gimbal angle; nozzle and exhaust run along the pivot's +Z. */
  pivot: THREE.Group;
  front: boolean;
  outer: Plume;
  mid: Plume;
  core: Plume;
  halo: THREE.Sprite;
}

/** Face of one blanket panel: 8 x 3 sapphire cells, silver contact fingers and gold busbars. */
function createSolarCellTexture(): THREE.Texture {
  const [cols, rows, cell] = [8, 3, 128];
  const canvas = document.createElement('canvas');
  canvas.width = cols * cell;
  canvas.height = rows * cell;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas is not available');
  const rng = createRng(77);
  ctx.fillStyle = '#8c97a8';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const [x, y, s] = [col * cell + 3, row * cell + 3, cell - 6];
      const hue = 224 + rng() * 12;
      const light = 15 + rng() * 6;
      const fill = ctx.createLinearGradient(x, y, x + s, y + s);
      fill.addColorStop(0, `hsl(${hue - 8}, 84%, ${light + 10}%)`);
      fill.addColorStop(0.5, `hsl(${hue}, 84%, ${light}%)`);
      fill.addColorStop(1, `hsl(${hue + 12}, 74%, ${light - 5}%)`);
      ctx.fillStyle = fill;
      ctx.fillRect(x, y, s, s);
      ctx.fillStyle = 'rgba(176, 200, 245, 0.2)';
      for (let k = 1; k < 14; k++) ctx.fillRect(x + (k * s) / 14, y, 1, s);
    }
  }
  // Busbars run along the blanket, across every hinge
  for (let row = 0; row < rows; row++) {
    for (const f of [0.28, 0.72]) {
      ctx.fillStyle = '#d9a94a';
      ctx.fillRect(0, (row + f) * cell - 1.5, canvas.width, 3);
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** The moving parts of one solar wing; both wings always hold the same pose. */
interface SolarWing {
  /** Alpha gimbal: rotation.x tracks the sun, carrying everything outboard of the drum. */
  gimbal: THREE.Group;
  /** Toothed ring of the alpha joint, visible around the drum. */
  race: THREE.Object3D;
  /** The port wing is the starboard one turned round, so it has to turn the other way. */
  spin: number;
  /** Telescoping root tubes, unit length along +X. */
  tubes: THREE.Object3D[];
  /** Mast canister and hinge block at the end of the root tubes. */
  canister: THREE.Object3D;
  /** Crossbar at the far end of the lattice mast. */
  tip: THREE.Object3D;
  /** Blanket boxes: rotation.y swings them from along the mast to square with it. */
  blankets: Array<{ swing: THREE.Group; lid: THREE.Object3D }>;
  hatches: Array<{ pivot: THREE.Object3D; sign: number }>;
}

interface HullMaterials {
  armor: THREE.MeshStandardMaterial;
  mech: THREE.MeshStandardMaterial;
  thermal: THREE.MeshStandardMaterial;
  metal: THREE.MeshStandardMaterial;
  chrome: THREE.MeshStandardMaterial;
  void: THREE.MeshStandardMaterial;
  cyan: THREE.MeshStandardMaterial;
  vent: THREE.MeshStandardMaterial;
  warm: THREE.MeshStandardMaterial;
}

function createSpotLight(angle: number): THREE.SpotLight {
  return new THREE.SpotLight(SPOT_COLOR, 0, SPOT_RANGE, angle, SPOT_PENUMBRA, SPOT_DECAY);
}

/** Adds a light and its target to `parent`, whose origin lies at `origin` in ship axes. */
function mountSpotLight(
  light: THREE.SpotLight,
  spot: { pos: THREE.Vector3; dir: THREE.Vector3 },
  parent: THREE.Object3D,
  origin = v3(0, 0, 0)
): void {
  light.position.copy(spot.pos).sub(origin);
  light.target.position.copy(light.position).addScaledVector(spot.dir, 30);
  parent.add(light, light.target);
}

export class ShipRenderer {
  readonly group: THREE.Group;
  readonly cockpitGroup: THREE.Group;

  private readonly hull = new THREE.Group();
  private readonly rng: Rng = createRng(2001);
  private readonly time: THREE.IUniform<number> = { value: 0 };
  private readonly spin: THREE.IUniform<number> = { value: 0 };
  private readonly jumpLevel: THREE.IUniform<number> = { value: 0 };
  private readonly mats: HullMaterials;
  private readonly plumeGeometry: THREE.BufferGeometry;
  private readonly glowTexture = createGlowTexture();

  private readonly enginePlumes: Array<{ outer: Plume; mid: Plume; core: Plume; halo: THREE.Sprite }> = [];
  private readonly throatMat = new THREE.MeshBasicMaterial({ color: 0x000000 });
  private readonly coilMat: THREE.MeshStandardMaterial;
  private readonly engineLight = new THREE.PointLight(0x66dcff, 0, 46, 1.8);

  private readonly subEngines: SubEngine[] = [];
  private readonly subThroatMat = new THREE.MeshBasicMaterial({ color: 0x000000 });
  private readonly subCoilMat: THREE.MeshStandardMaterial;
  private readonly gimbalMat: THREE.MeshStandardMaterial;
  private readonly subLight = new THREE.PointLight(0x9fdcff, 0, 34, 1.8);
  /** Shared by the exhausts of all four sub-engines and tinted while they brake */
  private readonly subColors = {
    outerHot: new THREE.Color(),
    outerCool: new THREE.Color(),
    midHot: new THREE.Color(),
    midCool: new THREE.Color(),
    coreCool: new THREE.Color(),
  };
  private subTrim = 0;
  /** 0..1 smoothed reverse-braking tint */
  private subRetro = 0;

  private readonly rcsJets: RcsJet[] = [];
  private readonly gearLegs: GearLeg[] = [];

  private readonly ringRotor = new THREE.Group();
  private readonly ringMembrane: THREE.Mesh;
  private readonly ringHalo: THREE.Sprite;
  private readonly coreMat = new THREE.MeshBasicMaterial({ color: 0x000000 });
  /** 0..1 how far the jump drive is charged, linear in time */
  private readonly charge: THREE.IUniform<number> = { value: 0 };
  private readonly ringCoilMat: THREE.MeshStandardMaterial;
  private readonly driveCyan = new THREE.Color(0x5fd8ff);
  private readonly driveViolet = new THREE.Color(0x7a3cff);

  private readonly solarWings: SolarWing[] = [];
  /** Accordion panels and mast bays; every wing shares one set of instance matrices per kind */
  private readonly solarPanels: THREE.InstancedMesh[] = [];
  private readonly solarBays: THREE.InstancedMesh[] = [];
  private readonly solarPanelPoses = new THREE.InstancedBufferAttribute(new Float32Array(SOLAR_PANELS * 16), 16);
  private readonly solarBayPoses = new THREE.InstancedBufferAttribute(new Float32Array(SOLAR_PANELS * 16), 16);
  private readonly solarTrimMat: THREE.MeshStandardMaterial;
  private solarPose = -1;
  /** Whole turns to discount, so that the wings stow by the shortest way round */
  private solarTurns = 0;

  private readonly dishYaw = new THREE.Group();
  private readonly dishPitch = new THREE.Group();
  private readonly scanners: THREE.Mesh[] = [];
  private readonly navGlows: THREE.Sprite[] = [];
  private readonly strobes: THREE.Sprite[] = [];

  private readonly noseSpot = createSpotLight(NOSE_SPOT.angle);
  private readonly bellySpot = createSpotLight(BELLY_SPOT.angle);
  private readonly spotLensMat = new THREE.MeshBasicMaterial({ color: 0x000000 });
  private readonly spotBeams: Array<{ mesh: THREE.Mesh; power: THREE.IUniform<number>; strength: number }> = [];
  private readonly spotHalos: THREE.Sprite[] = [];
  /** 0..1 lamp warm-up, so that switching reads as a lamp and not as a cut */
  private spotLevel = 0;

  private readonly shockGroup = new THREE.Group();
  private readonly shockHeat: THREE.IUniform<number> = { value: 0 };
  private readonly shockWind: THREE.IUniform<THREE.Vector3> = { value: v3(0, -0.45, -0.89) };

  /** The same two beams again, for when the exterior and its lights are hidden */
  private readonly cockpitFloodlight = createSpotLight(NOSE_SPOT.angle);
  private readonly cockpitBellySpot = createSpotLight(BELLY_SPOT.angle);
  private readonly cockpitGlow = new THREE.PointLight(0x59dcff, 0.5, 4, 1.6);
  private readonly cockpitDome = new THREE.PointLight(0xffc48a, 0.35, 4, 1.6);
  private readonly displays: BridgeDisplay[] = [];
  private readonly statusLeds: THREE.MeshBasicMaterial[] = [];
  private lastDisplayDraw = -Infinity;

  private lastTime: number | null = null;
  private readonly tmpA = v3(0, 0, 0);
  private readonly tmpB = v3(0, 0, 0);
  private readonly tmpQ = new THREE.Quaternion();
  private readonly tmpQ2 = new THREE.Quaternion();
  private readonly tmpM = new THREE.Matrix4();
  private readonly up = v3(0, 1, 0);

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'ShipExterior';
    this.cockpitGroup = new THREE.Group();
    this.cockpitGroup.name = 'ShipCockpit';
    this.cockpitGroup.visible = false;
    this.group.add(this.hull);

    this.mats = this.createMaterials();
    this.coilMat = this.mats.cyan.clone();
    this.subCoilMat = this.mats.cyan.clone();
    this.gimbalMat = this.mats.cyan.clone();
    this.ringCoilMat = this.mats.cyan.clone();
    this.solarTrimMat = this.mats.cyan.clone();
    this.plumeGeometry = new THREE.CylinderGeometry(1, 1, 1, 28, 28, true);
    this.plumeGeometry.translate(0, 0.5, 0);

    const batch = new PartBatch();
    this.buildCoreHull(batch);
    this.buildMandibles(batch);
    this.buildBridge(batch);
    this.buildDorsalSystems(batch);
    this.buildAftBlock(batch);
    this.buildSolarWings(batch);
    this.buildSubEngines(batch);
    this.buildLandingGear(batch);
    this.buildRcs(batch);
    this.buildLamps(batch);
    batch.build(this.hull);
    this.buildDecals();

    const membraneMat = additiveShader(
      { uTime: this.time, uJump: this.jumpLevel, uSpin: this.spin },
      SURFACE_VERTEX,
      MEMBRANE_FRAGMENT
    );
    this.ringMembrane = new THREE.Mesh(new THREE.RingGeometry(0.3, 1.86, 64, 6), membraneMat);
    this.ringMembrane.position.set(0, AFT_Y, RING_Z);
    this.hull.add(this.ringMembrane);
    this.ringHalo = this.glow(0x5fd8ff, 9, [0, AFT_Y, RING_Z + 0.2]);

    this.engineLight.position.set(0, AFT_Y, ENGINE_EXIT_Z + 1.5);
    this.hull.add(this.engineLight, this.subLight);

    this.buildSpotlights();

    this.buildShockwave();
    this.buildCockpit();
  }

  update(ship: ShipState, cameraWorldPos: Vec3, cameraMode: CameraMode, elapsedTime: number, jump?: JumpState): void {
    this.group.position.set(
      ship.position.x - cameraWorldPos.x,
      ship.position.y - cameraWorldPos.y,
      ship.position.z - cameraWorldPos.z
    );
    this.group.quaternion.set(ship.orientation.x, ship.orientation.y, ship.orientation.z, ship.orientation.w);

    const cockpit = cameraMode === 'COCKPIT';
    this.group.visible = !cockpit;
    this.cockpitGroup.visible = cockpit;

    const dt = this.lastTime === null ? 0 : clamp(elapsedTime - this.lastTime, 0, 0.1);
    this.lastTime = elapsedTime;

    const jumpLevel = this.computeJumpLevel(jump);
    this.time.value = elapsedTime % 1000;
    this.jumpLevel.value = jumpLevel;
    this.charge.value = !jump || jump.phase === 'IDLE' ? 0 : jump.phase === 'CHARGING' ? clamp(jump.phaseProgress, 0, 1) : jumpLevel;
    this.spin.value = (this.spin.value + dt * (0.45 + jumpLevel * 24)) % (TAU * 100);

    const throttle = clamp(ship.throttle, 0, 1);
    const sub = clamp(ship.subEngineThrottle, 0, 1);
    this.updateSpotlights(ship, dt);

    if (cockpit) {
      this.updateCockpit(ship, throttle, Math.max(sub, clamp(ship.vtolThrottle, 0, 1)), jumpLevel, elapsedTime);
      return;
    }
    this.cockpitGroup.position.set(0, 0, 0);
    this.cockpitGroup.rotation.set(0, 0, 0);

    this.updateEngines(throttle, jumpLevel, elapsedTime);
    this.updateSubEngines(ship, sub, elapsedTime, dt);
    this.updateRcs(ship.rcsThrust, elapsedTime);
    this.updateGear(clamp(ship.gearProgress, 0, 1));
    this.updateShockwave(ship);
    this.updateSolarWings(clamp(ship.solarPanelProgress, 0, 1), ship.solarPanelAngle, elapsedTime);
    this.updateAmbientSystems(jumpLevel, elapsedTime);
  }

  dispose(): void {
    // Frees the instance buffers; the shared tree walk below frees the rest.
    for (const mesh of [...this.solarPanels, ...this.solarBays]) mesh.dispose();
    for (const spot of SHIP_SPOTLIGHT_UNIFORMS.uShipSpotCone.value) spot.z = 0;
    disposeTree(this.group);
    disposeTree(this.cockpitGroup);
    for (const d of this.displays) d.dispose();
    this.glowTexture.dispose();
    this.group.clear();
    this.cockpitGroup.clear();
  }

  // -------------------------------------------------------------------------
  // Per-frame animation
  // -------------------------------------------------------------------------

  private computeJumpLevel(jump: JumpState | undefined): number {
    if (!jump || jump.phase === 'IDLE') return 0;
    const p = clamp(jump.phaseProgress, 0, 1);
    // Visible from the first moment, then building up to a surge at the end of the charge.
    if (jump.phase === 'CHARGING') return p * (0.25 + 0.75 * p);
    return Math.max(jump.phase === 'JUMPING' ? 1 : 1 - p, clamp(jump.tunnelIntensity, 0, 1));
  }

  private updateEngines(throttle: number, jump: number, t: number): void {
    const drive = Math.max(throttle, jump * 0.85);
    this.enginePlumes.forEach((e, i) => {
      const flicker = 0.93 + 0.05 * Math.sin(t * 43 + i * 1.9) + 0.03 * Math.sin(t * 91 + i * 4.1);
      const on = smoothstep(drive, 0.005, 0.12);
      const len = (1.1 + drive * 5.4) * flicker;
      e.outer.set(on * (0.1 + drive * 0.2), len, 0.5 + drive * 0.1);
      e.mid.set(on * (0.14 + drive * 0.26), len * 0.66, 0.36);
      e.core.set(on * (0.3 + drive * 0.55) * flicker, len * 0.62, 0.17);
      e.halo.material.opacity = 0.05 + drive * 0.16 * flicker;
      e.halo.scale.setScalar(1.3 + drive * 1.7);
    });
    const throat = 0.35 + drive * 1.7;
    this.throatMat.color.setRGB(0.28 * throat, 0.85 * throat, 1.1 * throat);
    this.coilMat.emissiveIntensity = 0.52 + drive * 1.05;
    this.engineLight.intensity = 0.85 + drive * 8 + jump * 9;
    this.engineLight.color.copy(this.driveCyan).lerp(this.driveViolet, jump * 0.7);
  }

  /** Swivels the four nacelles and drives their exhaust, which turns amber while braking. */
  private updateSubEngines(ship: ShipState, power: number, t: number, dt: number): void {
    const angle = ship.subEngineAngle;
    // At full thrust all four line up exactly with the commanded direction.
    const trim = clamp(ship.rcsThrust.x, -1, 1) * SUB_ENGINE_TRIM * (1 - power);
    this.subTrim += (trim - this.subTrim) * (1 - Math.exp(-dt * 9));
    this.subRetro += ((ship.retroBrake ? 1 : 0) - this.subRetro) * (1 - Math.exp(-dt * 7));
    const retro = this.subRetro;

    const c = this.subColors;
    c.outerHot.setRGB(lerp(0.6, 2.3, retro), lerp(1.55, 1.15, retro), lerp(2.3, 0.5, retro));
    c.outerCool.setRGB(lerp(0.1, 1.5, retro), lerp(0.4, 0.42, retro), lerp(1.4, 0.06, retro));
    c.midHot.setRGB(lerp(1.1, 0.9, retro), lerp(2.1, 1.9, retro), lerp(2.6, 2.3, retro));
    c.midCool.setRGB(lerp(0.18, 1.3, retro), lerp(0.75, 0.8, retro), lerp(1.9, 0.7, retro));
    c.coreCool.setRGB(lerp(0.85, 1.1, retro), lerp(1.65, 1.8, retro), lerp(2.5, 2.2, retro));

    const on = smoothstep(power, 0.005, 0.1);
    this.subEngines.forEach((e, i) => {
      const a = angle + (e.front ? this.subTrim : -this.subTrim);
      e.pivot.rotation.x = a;
      const flicker = 0.93 + 0.05 * Math.sin(t * 51 + i * 2.3) + 0.03 * Math.sin(t * 97 + i * 4.7);
      let length = (0.8 + power * 3.4) * flicker;
      // Firing aft, the front pair stops short of the rear pylons.
      const aftStop = e.front ? 2.0 : Infinity;
      const aft = Math.cos(a);
      if (aft > 0.05) length = Math.min(length, (aftStop - e.pivot.position.z) / aft - SUB_ENGINE_REACH);
      e.outer.set(on * (0.14 + power * 0.26), length, 0.3 + power * 0.05);
      e.mid.set(on * (0.16 + power * 0.28), length * 0.7, 0.22);
      e.core.set(on * (0.3 + power * 0.6) * flicker, length * 0.72, 0.13);
      e.halo.material.opacity = on * (0.05 + power * 0.2) * flicker;
      e.halo.material.color.setRGB(lerp(0.4, 1, retro), lerp(0.85, 0.68, retro), lerp(1, 0.32, retro));
      e.halo.scale.setScalar(1 + power * 1.1);
    });

    // The nozzles keep a faint pilot glow and light up warm at the first whiff of thrust.
    const lit = smoothstep(power, 0.02, 0.12);
    const throat = 0.1 + lit * (0.55 + power * 1.4);
    this.subThroatMat.color.setRGB(lerp(0.55, 1.6, retro) * throat, lerp(0.9, 0.85, retro) * throat, lerp(1.15, 0.45, retro) * throat);
    this.subCoilMat.emissive.setRGB(lerp(0.22, 1, retro), lerp(0.86, 0.56, retro), lerp(1, 0.16, retro));
    this.subCoilMat.emissiveIntensity = 0.25 + lit * (0.65 + power * 0.9);
    this.gimbalMat.emissiveIntensity = 0.86 + 0.18 * Math.sin(t * 2.1) + power * 0.62;
    this.subLight.intensity = power * 11;
    this.subLight.color.setRGB(lerp(0.35, 1, retro), lerp(0.72, 0.55, retro), lerp(1, 0.22, retro));
    // Outside the hull on whichever side the exhaust leaves
    this.subLight.position.set(0, -Math.sin(angle) * 2.6, 0.2 + Math.cos(angle) * 7.4);
  }

  private updateRcs(command: Vec3, t: number): void {
    this.rcsJets.forEach((jet, i) => {
      const drive = jet.torque.x * command.x + jet.torque.y * command.y + jet.torque.z * command.z;
      const a = smoothstep(drive, 0.1, 0.6);
      const pulse = 0.78 + 0.22 * Math.sin(t * 74 + i * 2.7);
      jet.plume.set(a * 0.75 * pulse, 0.7 + a * 1.15 * pulse, 0.075);
    });
  }

  private updateGear(progress: number): void {
    // Doors lead the struts on the way out and trail them on the way in.
    const door = smoothstep(progress, 0, 0.32);
    const travel = smoothstep(progress, 0.16, 1);
    const locked = smoothstep(progress, 0.78, 1);
    for (const g of this.gearLegs) {
      for (const d of g.doors) d.pivot.rotation.z = d.sign * 1.72 * (d.recloses ? door * (1 - locked) : door);
      const visible = progress > 0.01;
      g.leg.visible = g.foot.visible = g.brace.visible = visible;
      if (!visible) continue;

      const angle = (1 - travel) * g.foldAngle;
      const full = g.reach.length();
      const length = lerp(1.72, full, travel);
      this.tmpQ.setFromAxisAngle(this.tmpA.set(1, 0, 0), angle);
      const dir = this.tmpB.copy(g.direction).applyQuaternion(this.tmpQ);
      g.leg.quaternion.setFromUnitVectors(this.tmpA.set(0, -1, 0), dir);
      g.piston.position.y = -(length - 0.55);
      // Feet stay level through the whole arc, so pads lie flat both stowed and on the ground.
      g.foot.position.copy(g.hinge).addScaledVector(dir, length);

      const knee = this.tmpA.copy(g.hinge).addScaledVector(dir, length * 0.46);
      const span = knee.sub(g.braceAnchor);
      const spanLength = span.length();
      g.brace.position.copy(g.braceAnchor).addScaledVector(span, 0.5);
      g.brace.scale.set(1, spanLength, 1);
      g.brace.quaternion.setFromUnitVectors(this.up, span.divideScalar(spanLength || 1));
    }
  }

  private updateShockwave(ship: ShipState): void {
    const heat = clamp(ship.reentryHeat, 0, 1);
    this.shockGroup.visible = heat > 0.02;
    this.shockHeat.value = Math.pow(heat, 0.75);
    this.mats.thermal.emissiveIntensity = heat * 1.6;
    if (!this.shockGroup.visible) return;
    const v = this.tmpA.set(ship.velocity.x, ship.velocity.y, ship.velocity.z);
    if (v.lengthSq() > 25) {
      // Orient the bow shock into the actual airflow, in ship-local space.
      v.normalize().applyQuaternion(this.tmpQ.copy(this.group.quaternion).invert());
      this.shockWind.value.copy(v);
    }
  }

  /** Hatches open, the root tubes run out, the blanket boxes swing square, then the accordion draws out. */
  private updateSolarWings(progress: number, angle: number, t: number): void {
    const live = smoothstep(progress, 0.8, 1);
    this.solarTrimMat.emissiveIntensity = live * (0.75 + 0.2 * Math.sin(t * 2.4));

    // The wings only turn once the boxes are square, and are level again before they fold
    const tracking = smoothstep(progress, 0.56, 1);
    if (tracking === 0 || tracking === 1) this.solarTurns = Math.round(angle / TAU);
    const alpha = (angle - this.solarTurns * TAU) * tracking;
    for (const wing of this.solarWings) wing.gimbal.rotation.x = wing.race.rotation.x = alpha * wing.spin;

    if (progress === this.solarPose) return;
    this.solarPose = progress;

    const hatch = smoothstep(progress, 0, 0.14) * 1.75;
    const hinge = lerp(SOLAR_HINGE_STOWED, SOLAR_HINGE_OUT, smoothstep(progress, 0.06, 0.42));
    const swing = (1 - smoothstep(progress, 0.3, 0.54)) * (-Math.PI / 2);
    const pitch = lerp(SOLAR_PITCH_STOWED, SOLAR_PITCH_OUT, smoothstep(progress, 0.5, 1));
    const reach = pitch * SOLAR_PANELS;
    const deployed = progress > 0.002;

    for (const wing of this.solarWings) {
      wing.gimbal.visible = deployed;
      for (const { pivot, sign } of wing.hatches) pivot.rotation.z = sign * hatch;
      wing.tubes.forEach((tube, i) => {
        // The inner tube starts half way along the outer one
        const from = i === 0 ? 0.1 : hinge * 0.5;
        tube.position.x = from;
        tube.scale.x = i === 0 ? hinge * 0.56 - from : hinge - from;
      });
      wing.canister.position.x = hinge;
      wing.tip.position.x = hinge + 0.1 + reach;
      for (const { swing: pivot, lid } of wing.blankets) {
        pivot.position.x = hinge;
        pivot.rotation.y = swing;
        lid.position.x = SOLAR_STACK_START + reach;
      }
    }
    if (!deployed) return;

    // Panels stand on edge in the stack and tip alternately flat as the pitch grows
    const tilt = Math.acos(Math.min(1, pitch / SOLAR_PANEL_LENGTH));
    for (let i = 0; i < SOLAR_PANELS; i++) {
      const centre = SOLAR_STACK_START + (i + 0.5) * pitch;
      this.tmpQ.setFromAxisAngle(this.tmpA.set(0, 0, 1), i % 2 ? tilt : -tilt);
      this.tmpM.compose(this.tmpA.set(centre, 0, 0), this.tmpQ, this.tmpB.set(1, 1, 1));
      this.tmpM.toArray(this.solarPanelPoses.array, i * 16);
      this.tmpM.makeScale(pitch, 1, 1).setPosition(hinge + 0.1 + i * pitch, 0, 0);
      this.tmpM.toArray(this.solarBayPoses.array, i * 16);
    }
    this.solarPanelPoses.needsUpdate = true;
    this.solarBayPoses.needsUpdate = true;
  }

  /** Drives both sets of lamps, the visible beams and the light on the planet's surface. */
  private updateSpotlights(ship: ShipState, dt: number): void {
    const wanted = ship.spotlightOn ? 1 : 0;
    this.spotLevel = clamp(this.spotLevel + Math.sign(wanted - this.spotLevel) * dt * 7, 0, 1);
    if (dt === 0) this.spotLevel = wanted;
    const level = this.spotLevel;
    const on = level > 0;

    // PBR lamps only light nearby hardware. The surface shader handles long range.
    // Ground clearance can be kilometres even when a station is metres away.
    const intensity = level * 38;
    this.noseSpot.intensity = this.cockpitFloodlight.intensity = intensity;
    this.bellySpot.intensity = this.cockpitBellySpot.intensity = intensity * 0.6;

    const { uShipSpotPos, uShipSpotDir, uShipSpotCone } = SHIP_SPOTLIGHT_UNIFORMS;
    [NOSE_SPOT, BELLY_SPOT].forEach((spot, i) => {
      uShipSpotPos.value[i].copy(spot.pos).applyQuaternion(this.group.quaternion).add(this.group.position);
      uShipSpotDir.value[i].copy(spot.dir).applyQuaternion(this.group.quaternion);
      uShipSpotCone.value[i].set(Math.cos(spot.angle), Math.cos(spot.angle * (1 - SPOT_PENUMBRA)), spot.surfacePower * level);
    });

    this.spotLensMat.color.setRGB(0.05 + 1.5 * level, 0.055 + 1.2 * level, 0.065 + 0.8 * level);
    for (const beam of this.spotBeams) {
      beam.mesh.visible = on;
      beam.power.value = beam.strength * level;
    }
    for (const halo of this.spotHalos) {
      halo.visible = on;
      halo.material.opacity = 0.26 * level;
    }
  }

  private updateAmbientSystems(jump: number, t: number): void {
    this.ringRotor.rotation.z = this.spin.value;
    this.ringMembrane.visible = jump > 0.01;
    const breathe = 0.5 + 0.5 * Math.sin(t * 1.7);
    const surge = jump * (0.9 + 0.1 * Math.sin(t * (14 + jump * 30)));
    this.ringHalo.material.opacity = 0.03 + breathe * 0.025 + surge * 0.19;
    this.ringHalo.material.color.copy(this.driveCyan).lerp(this.driveViolet, jump * 0.9);
    this.ringHalo.scale.setScalar(7 + jump * 9);
    this.ringCoilMat.emissive.copy(this.driveCyan).lerp(this.driveViolet, jump * 0.6);
    this.ringCoilMat.emissiveIntensity = 0.52 + surge * 2.4;
    const core = 0.9 + breathe * 0.7 + jump * 1.6;
    this.coreMat.color.setRGB(0.3 * core + jump * 0.6, 0.95 * core, 1.2 * core);
    this.mats.vent.emissiveIntensity = 0.8 + breathe * 0.34 + jump * 0.85;

    this.dishYaw.rotation.y = Math.sin(t * 0.19) * 1.1 + Math.sin(t * 0.053) * 0.8 - 0.5;
    this.dishPitch.rotation.x = 0.55 + Math.sin(t * 0.27 + 1.2) * 0.28;

    this.scanners.forEach((s, i) => {
      s.position.z = -5.25 + Math.sin(t * 1.35 + i * Math.PI) * 1.2;
    });

    // Double-flash strobe, as on real spacecraft and airliners.
    const cycle = t % 1.5;
    const strobe = cycle < 0.06 || (cycle > 0.16 && cycle < 0.22) ? 1 : 0;
    for (const s of this.strobes) s.material.opacity = 0.03 + strobe * 0.97;
    for (const n of this.navGlows) n.material.opacity = 0.62 + 0.18 * Math.sin(t * 2.2);
  }

  private updateCockpit(ship: ShipState, throttle: number, vtol: number, jump: number, t: number): void {
    const vib = (throttle * 0.55 + vtol * 0.45) * 0.0055 + jump * 0.008 + clamp(ship.reentryHeat, 0, 1) * 0.007;
    this.cockpitGroup.position.set(
      Math.sin(t * 41) * vib * 0.6,
      (Math.sin(t * 37) + 0.5 * Math.sin(t * 67)) * vib,
      Math.sin(t * 29) * vib * 0.4
    );
    this.cockpitGroup.rotation.set(Math.sin(t * 19) * vib * 0.22, 0, Math.sin(t * 23) * vib * 0.35);
    this.cockpitGlow.intensity = 0.5 + jump * 2.2;

    const alarms = [
      ship.fuel < 0.2 ? 2 : 1,
      ship.reentryHeat > 0.05 ? 2 : 1,
      ship.gearProgress > 0.98 ? 1 : ship.gearProgress > 0.02 ? 2 : 0,
      ship.hoverAssist ? 1 : 0,
      ship.sasMode !== 'OFF' ? 1 : 0,
      jump > 0.01 ? 2 : 1,
      ship.landed ? 1 : 0,
    ];
    this.statusLeds.forEach((m, i) => {
      const state = alarms[i % alarms.length];
      const blink = state === 2 ? (Math.sin(t * 9) > 0 ? 1 : 0.2) : 1;
      if (state === 0) m.color.setRGB(0.05, 0.08, 0.1);
      else if (state === 1) m.color.setRGB(0.25, 1.35, 1.0);
      else m.color.setRGB(1.9 * blink, 0.75 * blink, 0.12 * blink);
    });

    if (Math.abs(t - this.lastDisplayDraw) < 0.08) return;
    this.lastDisplayDraw = t;
    for (const d of this.displays) {
      d.draw({
        time: t,
        throttle,
        vtol,
        fuel: ship.fuel,
        heat: ship.reentryHeat,
        gear: ship.gearProgress,
        jump,
        gForce: ship.gForce,
        speed: ship.speed,
        altitude: ship.altitudeAGL,
      });
    }
  }

  // -------------------------------------------------------------------------
  // Materials & small factories
  // -------------------------------------------------------------------------

  private createMaterials(): HullMaterials {
    const envMap = createReflectionEnvironment();
    const surface = (maps: SurfaceMaps, normal: number, env: number, color = 0xffffff): THREE.MeshStandardMaterial =>
      new THREE.MeshStandardMaterial({
        color,
        map: maps.map,
        normalMap: maps.normalMap,
        normalScale: new THREE.Vector2(normal, normal),
        roughnessMap: maps.ormMap,
        metalnessMap: maps.ormMap,
        aoMap: maps.ormMap,
        roughness: 1,
        metalness: 0.86,
        vertexColors: true,
        envMap,
        envMapIntensity: env,
      });
    const solid = (color: number, metalness: number, roughness: number, env = 0.6): THREE.MeshStandardMaterial =>
      new THREE.MeshStandardMaterial({ color, metalness, roughness, vertexColors: true, envMap, envMapIntensity: env });
    const lamp = (emissive: number, intensity: number): THREE.MeshStandardMaterial =>
      new THREE.MeshStandardMaterial({ color: 0x05080a, emissive, emissiveIntensity: intensity, roughness: 0.4 });

    const thermal = surface(createSurfaceMaps('thermal', 512, 31), 0.7, 0.7, 0xa4a9b2);
    thermal.emissive.set(0xff4a12);
    thermal.emissiveMap = thermal.map;
    thermal.emissiveIntensity = 0;
    return {
      armor: surface(createSurfaceMaps('armor', 1024, 11), 0.85, 0.6),
      mech: surface(createSurfaceMaps('mech', 512, 23), 1, 0.78, 0xd4dae2),
      thermal,
      metal: solid(0x8b8f96, 0.84, 0.4, 0.65),
      chrome: solid(0xd8dee6, 0.93, 0.28, 0.72),
      void: solid(0x0a0c0f, 0.3, 0.85, 0.15),
      cyan: lamp(0x38dcff, 1.25),
      vent: lamp(0x22cfff, 1.5),
      warm: lamp(0xffb765, 1.22),
    };
  }

  private plume(style: PlumeStyle, seed: number, parent: THREE.Object3D = this.hull): Plume {
    const p = new Plume(this.plumeGeometry, style, this.time, seed);
    parent.add(p.mesh);
    return p;
  }

  private glow(color: number, size: number, pos: Triple, parent: THREE.Object3D = this.hull): THREE.Sprite {
    const s = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.glowTexture,
        color,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
    );
    s.position.set(...pos);
    s.scale.setScalar(size);
    parent.add(s);
    return s;
  }

  // -------------------------------------------------------------------------
  // Hull construction
  // -------------------------------------------------------------------------

  /** Covers each facet between two inset levels of an outline with separate armor slabs. */
  private armorRing(
    batch: PartBatch,
    mat: THREE.Material,
    outline: readonly Point2[],
    lower: readonly [y: number, inset: number],
    upper: readonly [y: number, inset: number],
    o: { thickness: number; pitch: number; skipChance: number; tints: readonly number[]; skipEdge?: (mid: Point2) => boolean }
  ): void {
    const lo = insetOutline(outline, lower[1]);
    const hi = insetOutline(outline, upper[1]);
    const point = (pts: readonly Point2[], y: number, i: number, f: number): THREE.Vector3 => {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      return v3(lerp(a[0], b[0], f), y, lerp(a[1], b[1], f));
    };
    for (let i = 0; i < outline.length; i++) {
      const a = lo[i];
      const b = lo[(i + 1) % lo.length];
      if (o.skipEdge?.([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2])) continue;
      const n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / o.pitch));
      const cuts = [0];
      for (let k = 1; k < n; k++) cuts.push((k + (this.rng() - 0.5) * 0.34) / n);
      cuts.push(1);
      for (let k = 0; k < n; k++) {
        const quad: Quad = [
          point(lo, lower[0], i, cuts[k]),
          point(lo, lower[0], i, cuts[k + 1]),
          point(hi, upper[0], i, cuts[k + 1]),
          point(hi, upper[0], i, cuts[k]),
        ];
        const centre = quad[0].clone().add(quad[1]).add(quad[2]).add(quad[3]).multiplyScalar(0.25);
        const hint = v3(centre.x, upper[0] > 0 ? 3 : -3, centre.z);
        if (this.rng() < o.skipChance) {
          this.machineryBay(batch, quad, hint);
          continue;
        }
        const tint = o.tints[Math.floor(this.rng() * o.tints.length)];
        batch.add(mat, slabGeometry(quad, hint, o.thickness * (0.8 + this.rng() * 0.5), 0.022, 0.03), { tint });
      }
    }
  }

  /** Exposed pipes and equipment boxes filling a gap left between armor slabs. */
  private machineryBay(batch: PartBatch, quad: Quad, hint: THREE.Vector3): void {
    const n = quadNormal(quad, hint);
    const along = quad[1].clone().sub(quad[0]).normalize();
    const basis = new THREE.Matrix4().makeBasis(along, n, along.clone().cross(n).normalize());
    const quat = new THREE.Quaternion().setFromRotationMatrix(basis);
    const at = (u: number, w: number, lift: number): THREE.Vector3 =>
      quad[0].clone().lerp(quad[1], u).lerp(quad[3].clone().lerp(quad[2], u), w).addScaledVector(n, lift);
    for (let i = 0; i < 9; i++) {
      const p = at(0.14 + this.rng() * 0.72, 0.16 + this.rng() * 0.68, 0.02);
      const tint = this.rng() < 0.2 ? TINT.bronze : this.rng() < 0.5 ? TINT.steel : TINT.slate;
      batch.box(this.mats.mech, [0.1 + this.rng() * 0.26, 0.05 + this.rng() * 0.09, 0.08 + this.rng() * 0.2], {
        quat,
        pos: [p.x, p.y, p.z],
        tint,
      });
    }
    for (const w of [0.28, 0.5, 0.74]) {
      batch.pipe(this.mats.metal, at(0.06, w, 0.045), at(0.94, w, 0.045), 0.028, { tint: w === 0.5 ? TINT.bronze : TINT.steel });
    }
  }

  private buildCoreHull(batch: PartBatch): void {
    const { armor, mech, thermal, metal, void: dark, warm, cyan } = this.mats;
    const o = CORE_OUTLINE;

    // Dark thermal keel, recessed equatorial machinery trench, armored upper carapace.
    batch.add(thermal, loft(o, [[BELLY_Y, 1.2], [-0.92, 0.65], [-0.36, 0.02], [-0.22, 0.02], [-0.2, 0.42]], true, false), { tint: TINT.steel });
    batch.add(mech, loft(o, [[-0.24, 0.42], [0.24, 0.42]], false, false), { tint: TINT.slate });
    batch.add(mech, loft(o, [[0.2, 0.42], [0.22, 0.04], [0.4, 0.04], [0.86, 1.0], [1.14, 1.95]], false, true), { tint: TINT.dark });

    const isFront = (m: Point2): boolean => m[1] < -2.6 && Math.abs(m[0]) < 0.5;
    this.armorRing(batch, armor, o, [0.2, 0], [0.41, 0], {
      thickness: 0.06, pitch: 1.5, skipChance: 0, tints: [TINT.steel, TINT.bone, TINT.steel],
    });
    this.armorRing(batch, armor, o, [0.42, 0.06], [0.86, 1.0], {
      thickness: 0.075, pitch: 1.05, skipChance: 0.12, tints: [TINT.white, TINT.white, TINT.bone, TINT.bone, 0xc9d0d8], skipEdge: isFront,
    });
    this.armorRing(batch, armor, o, [0.87, 1.02], [1.14, 1.95], {
      thickness: 0.07, pitch: 0.92, skipChance: 0.16, tints: [TINT.white, TINT.bone, 0xcfd5db, TINT.steel], skipEdge: isFront,
    });
    this.armorRing(batch, thermal, o, [-0.36, 0], [-0.92, 0.64], {
      thickness: 0.05, pitch: 1.3, skipChance: 0, tints: [TINT.white, TINT.steel],
    });
    this.armorRing(batch, armor, o, [-0.36, 0], [-0.21, 0], {
      thickness: 0.05, pitch: 1.9, skipChance: 0, tints: [TINT.slate, TINT.steel],
    });

    // Structural ribs crossing the octagon corners.
    const ribLow = insetOutline(o, 0.02);
    const ribMid = insetOutline(o, 1.0);
    const ribHigh = insetOutline(o, 1.95);
    o.forEach((_, i) => {
      if (ribLow[i][1] < -3) return;
      const a = v3(ribLow[i][0], 0.45, ribLow[i][1]);
      const b = v3(ribMid[i][0], 0.93, ribMid[i][1]);
      const c = v3(ribHigh[i][0], 1.21, ribHigh[i][1]);
      batch.beam(armor, a, b, 0.2, 0.12, { tint: TINT.slate });
      batch.beam(armor, b, c, 0.17, 0.1, { tint: TINT.slate });
    });

    // Trench greebles, conduits and lit viewports.
    const wall = insetOutline(o, 0.42);
    wall.forEach((a, i) => {
      const b = wall[(i + 1) % wall.length];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const yaw = -Math.atan2(b[1] - a[1], b[0] - a[0]);
      const mid: Point2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      if (mid[1] < -2.6 && Math.abs(mid[0]) < 0.5) return;
      const out = v3((b[1] - a[1]) / len, 0, -(b[0] - a[0]) / len);
      const at = (f: number, y: number, d: number): Triple => [
        lerp(a[0], b[0], f) + out.x * d,
        y,
        lerp(a[1], b[1], f) + out.z * d,
      ];
      const count = Math.floor(len / 0.2);
      for (let k = 0; k < count; k++) {
        const f = (k + 0.5) / count;
        if (this.rng() < 0.17) {
          batch.box(this.rng() < 0.75 ? warm : cyan, [0.13, 0.055, 0.05], { pos: at(f, 0.05, 0.06), rot: [0, yaw, 0] });
        } else {
          const depth = 0.08 + this.rng() * 0.24;
          batch.box(mech, [0.09 + this.rng() * 0.12, 0.1 + this.rng() * 0.28, depth], {
            pos: at(f, (this.rng() - 0.5) * 0.12, depth / 2),
            rot: [0, yaw, 0],
            tint: this.rng() < 0.15 ? TINT.bronze : this.rng() < 0.5 ? TINT.white : TINT.steel,
          });
        }
      }
      for (const [y, r] of [[-0.14, 0.035], [0.15, 0.028]] as const) {
        batch.pipe(metal, v3(...at(0.02, y, 0.24)), v3(...at(0.98, y, 0.24)), r, { tint: TINT.steel });
      }
    });

    // Lateral docking collars.
    const collar: PartOptions = { rot: [0, 0, -Math.PI / 2], mirror: true };
    batch.add(armor, new THREE.CylinderGeometry(0.5, 0.62, 0.78, 12), { ...collar, pos: [4.0, 0, 0.4], tint: TINT.bone });
    batch.add(mech, new THREE.CylinderGeometry(0.56, 0.56, 0.12, 12), { ...collar, pos: [4.2, 0, 0.4], tint: TINT.slate });
    batch.add(metal, new THREE.TorusGeometry(0.4, 0.06, 6, 20), { rot: [0, Math.PI / 2, 0], pos: [4.4, 0, 0.4], mirror: true, smooth: true });
    batch.add(dark, new THREE.CylinderGeometry(0.36, 0.36, 0.05, 16), { ...collar, pos: [4.38, 0, 0.4] });
    batch.add(cyan, new THREE.TorusGeometry(0.27, 0.014, 6, 24), { rot: [0, Math.PI / 2, 0], pos: [4.415, 0, 0.4], mirror: true });
    batch.box(metal, [0.05, 0.62, 0.06], { pos: [4.41, 0, 0.4], mirror: true, tint: TINT.slate });

    // Ventral keel spine and heat exchangers between the gear bays.
    batch.add(thermal, loft([[-0.75, -2.35], [0.75, -2.35], [0.9, 3.2], [-0.9, 3.2]], [[-1.46, 0.16], [-1.38, 0.05], [-1.2, 0]]), { tint: TINT.white });
    for (let i = 0; i < 9; i++) {
      batch.box(metal, [0.95, 0.07, 0.06], { pos: [0, -1.48, 0.6 + i * 0.24], tint: TINT.slate });
    }
  }

  private buildMandibles(batch: PartBatch): void {
    const { armor, mech, thermal, metal, chrome, void: dark, cyan } = this.mats;
    const o = MANDIBLE_OUTLINE;
    const m: PartOptions = { mirror: true };
    batch.add(thermal, loft(o, [[-0.74, 0.4], [-0.52, 0.12], [-0.32, 0], [-0.14, 0], [-0.13, 0.17]], true, false), { ...m, tint: TINT.steel });
    batch.add(mech, loft(o, [[-0.16, 0.17], [0.14, 0.17]], false, false), { ...m, tint: TINT.slate });
    batch.add(armor, loft(o, [[0.11, 0.17], [0.12, 0], [0.3, 0], [0.58, 0.38]], false, true), { ...m, tint: 0xcfd5db });

    // Raised top armor in three staggered lengths, the forward one in expedition orange.
    const topPlate = (z0: number, z1: number, tint: number, x0 = 1.3): void => {
      const edge = (z: number): number => (z > -4.2 ? lerp(2.35, 2.55, (z + 4.2) / 1.8) : lerp(1.92, 2.35, (z + 6.5) / 2.3));
      const y = 0.575;
      const quad: Quad = [v3(x0, y, z0), v3(edge(z0), y, z0), v3(edge(z1), y, z1), v3(x0, y, z1)];
      batch.add(armor, slabGeometry(quad, v3(0, 1, 0), 0.075, 0.02, 0.035), { ...m, tint });
    };
    topPlate(-2.6, -3.75, TINT.bone);
    topPlate(-3.75, -5.45, TINT.white);
    topPlate(-5.45, -5.72, TINT.dark);
    topPlate(-5.72, -6.5, TINT.orange);

    // Outer bevel armor scales.
    const outer = (z: number): number => (z > -4.2 ? lerp(2.75, 3.0, (z + 4.2) / 1.8) : lerp(2.3, 2.75, (z + 6.5) / 2.3));
    for (let i = 0; i < 4; i++) {
      const [z0, z1] = [-3.2 - i * 0.8, -4.0 - i * 0.8];
      const q: Quad = [v3(outer(z0), 0.3, z0), v3(outer(z1), 0.3, z1), v3(outer(z1) - 0.36, 0.565, z1), v3(outer(z0) - 0.36, 0.565, z0)];
      batch.add(armor, slabGeometry(q, v3(1, 1, 0), 0.05, 0.018, 0.02), { ...m, tint: i % 2 ? TINT.steel : TINT.bone });
    }

    // Trench machinery, outer and inner faces.
    for (let i = 0; i < 13; i++) {
      const z = -3.5 - i * 0.24;
      const w = 0.08 + this.rng() * 0.1;
      batch.box(mech, [w, 0.16 + this.rng() * 0.08, 0.13], { ...m, pos: [outer(z) - 0.15, 0, z], tint: i % 4 === 0 ? TINT.bronze : TINT.steel });
      if (i % 2 === 0) batch.box(mech, [0.1, 0.2, 0.14], { ...m, pos: [1.04, 0, z], tint: TINT.steel });
    }
    batch.box(cyan, [0.02, 0.025, 2.7], { ...m, pos: [0.985, 0.135, -5.1] });

    // Armored prow caps with forward sensor eyes and probe masts.
    batch.box(mech, [0.62, 0.3, 0.16], { ...m, pos: [1.52, 0, -7.02], tint: TINT.slate });
    batch.add(chrome, new THREE.CylinderGeometry(0.115, 0.115, 0.1, 16), { ...m, smooth: true, rot: [Math.PI / 2, 0, 0], pos: [1.4, 0.0, -7.11] });
    batch.add(cyan, new THREE.CylinderGeometry(0.075, 0.075, 0.03, 16), { ...m, rot: [Math.PI / 2, 0, 0], pos: [1.4, 0.0, -7.165] });
    batch.box(cyan, [0.22, 0.03, 0.03], { ...m, pos: [1.68, 0.04, -7.1] });
    batch.pipe(metal, v3(1.72, -0.2, -6.7), v3(1.72, -0.2, -7.75), 0.022, { ...m, tint: TINT.steel });
    batch.pipe(metal, v3(1.6, -0.28, -6.7), v3(1.6, -0.28, -7.45), 0.014, { ...m, tint: TINT.steel });

    // Recessed docking and sensor notch between the prongs.
    batch.box(mech, [1.9, 0.72, 0.3], { pos: [0, -0.18, -3.68], tint: TINT.slate });
    batch.add(armor, new THREE.CylinderGeometry(0.5, 0.58, 0.32, 12), { rot: [-Math.PI / 2, 0, 0], pos: [0, -0.14, -3.95], tint: TINT.steel });
    batch.add(metal, new THREE.TorusGeometry(0.42, 0.055, 6, 24), { smooth: true, pos: [0, -0.14, -4.12] });
    batch.add(dark, new THREE.CylinderGeometry(0.38, 0.38, 0.04, 16), { rot: [Math.PI / 2, 0, 0], pos: [0, -0.14, -4.1] });
    batch.add(cyan, new THREE.TorusGeometry(0.28, 0.018, 6, 24), { pos: [0, -0.14, -4.13] });
    for (const a of [0, 1, 2]) {
      const q = new THREE.Quaternion().setFromAxisAngle(v3(0, 0, 1), (a * TAU) / 3);
      const p = v3(0, 0.34, 0).applyQuaternion(q);
      batch.box(metal, [0.1, 0.16, 0.1], { quat: q, pos: [p.x, p.y - 0.14, -4.17], tint: TINT.bronze });
    }
    for (const x of [0.62, 0.78]) batch.pipe(metal, v3(x, -0.32, -3.6), v3(x, -0.32, -4.5), 0.035, { ...m, tint: TINT.steel });

    for (const side of [1, -1]) {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.2, 0.05), this.coilBarMaterial());
      bar.position.set(side * 0.975, 0, -5);
      this.hull.add(bar);
      this.scanners.push(bar);
    }
  }

  private coilBarMaterial(): THREE.MeshBasicMaterial {
    return new THREE.MeshBasicMaterial({ color: new THREE.Color(0.5, 2.2, 2.8) });
  }

  private buildBridge(batch: PartBatch): void {
    const { armor, mech, void: dark, warm } = this.mats;
    const PANES = 9;
    const SWEEP = 1.83;
    const arc = (rx: number, rz: number, cz: number): Point2[] =>
      Array.from({ length: PANES + 1 }, (_, i) => {
        const a = lerp(-SWEEP, SWEEP, i / PANES);
        return [Math.sin(a) * rx, cz - Math.cos(a) * rz] as const;
      });

    // Plinth fairs the bridge into the carapace and overhangs the docking notch.
    const plinth: Point2[] = [...arc(1.46, 2.24, -1.3), [1.42, 0.7], [-1.42, 0.7]];
    batch.add(armor, loft(plinth, [[0.22, 0.1], [0.5, 0], [0.9, 0], [1.04, 0.14]]), { tint: TINT.bone });
    batch.add(armor, loft(arc(1.52, 2.3, -1.3), [[0.6, 0.04], [0.63, 0], [0.74, 0], [0.77, 0.04]]), { tint: TINT.slate });

    const sill = arc(1.32, 2.1, -1.3);
    const brow = arc(0.98, 1.12, -1.18);
    const SILL_Y = 1.0;
    const BROW_Y = 1.84;
    const low = (i: number): THREE.Vector3 => v3(sill[i][0], SILL_Y, sill[i][1]);
    const high = (i: number): THREE.Vector3 => v3(brow[i][0], BROW_Y, brow[i][1]);
    const axis = v3(0, 1.3, -1.1);

    // Glass panes over a warm emissive cabin backdrop, split by armored mullions.
    const glassTris: THREE.Vector3[] = [];
    const cabinTris: THREE.Vector3[] = [];
    const cabinUv: number[] = [];
    for (let i = 0; i < PANES; i++) {
      const q: Quad = [low(i), low(i + 1), high(i + 1), high(i)];
      if (i === 0 || i === PANES - 1) {
        const mid = q[0].clone().add(q[2]).multiplyScalar(0.5).sub(axis);
        batch.add(armor, slabGeometry(q, mid, 0.05, 0.01, 0.03), { tint: TINT.steel });
      } else {
        glassTris.push(q[0], q[2], q[1], q[0], q[3], q[2]);
        const inner = q.map((p) => p.clone().sub(axis).multiplyScalar(0.86).add(axis));
        cabinTris.push(inner[0], inner[2], inner[1], inner[0], inner[3], inner[2]);
        const [u0, u1] = [(i - 1) / (PANES - 2), i / (PANES - 2)];
        cabinUv.push(u0, 0, u1, 1, u1, 0, u0, 0, u0, 1, u1, 1);
      }
    }
    for (let i = 1; i < PANES; i++) batch.beam(armor, low(i), high(i), 0.07, 0.07, { tint: TINT.dark });
    for (let i = 0; i < PANES; i++) {
      batch.beam(armor, low(i), low(i + 1), 0.09, 0.09, { tint: TINT.dark });
      batch.beam(armor, high(i), high(i + 1), 0.07, 0.07, { tint: TINT.dark });
    }

    const cabinGeo = geometryFromTriangles(cabinTris);
    cabinGeo.setAttribute('uv', new THREE.Float32BufferAttribute(cabinUv, 2));
    this.hull.add(
      new THREE.Mesh(cabinGeo, new THREE.MeshBasicMaterial({ map: createCabinTexture(), side: THREE.DoubleSide, color: new THREE.Color(1.5, 1.4, 1.3) }))
    );
    const glassGeo = geometryFromTriangles(glassTris);
    glassGeo.computeVertexNormals();
    const glass = new THREE.MeshStandardMaterial({
      color: 0x0c1c28,
      metalness: 0.9,
      roughness: 0.06,
      transparent: true,
      opacity: 0.5,
      envMap: this.mats.armor.envMap,
      envMapIntensity: 1.6,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.hull.add(new THREE.Mesh(glassGeo, glass));

    // Rear bulkhead, brow visor and layered roof armor.
    batch.add(armor, loft([[-1.3, -0.95], [1.3, -0.95], [1.12, 0.75], [-1.12, 0.75]], [[0.95, 0], [1.4, 0.04], [1.86, 0.34]]), { tint: TINT.bone });
    const roof: Point2[] = [...arc(1.06, 1.26, -1.16), [0.94, 0.42], [-0.94, 0.42]];
    batch.add(armor, loft(roof, [[1.82, 0.03], [1.86, 0], [1.93, 0], [2.02, 0.2]]), { tint: TINT.white });
    batch.add(armor, loft([[-0.42, -1.75], [0.42, -1.75], [0.5, 0.1], [-0.5, 0.1]], [[2.0, 0], [2.07, 0], [2.11, 0.06]]), { tint: TINT.orange });
    for (const z of [-0.55, -0.2, 0.15]) {
      batch.box(warm, [0.03, 0.09, 0.2], { pos: [1.265, 1.22, z], rot: [0, -0.1, 0.05], mirror: true });
    }
    batch.box(mech, [0.3, 0.16, 0.42], { pos: [0.72, 2.04, -0.35], tint: TINT.steel, mirror: true });
    batch.box(dark, [0.7, 0.32, 0.05], { pos: [0, 1.42, 0.68] });
  }

  private buildDorsalSystems(batch: PartBatch): void {
    const { armor, mech, metal, chrome, vent, cyan, void: dark } = this.mats;

    // Raised reactor spine running aft from the bridge.
    batch.add(armor, loft([[-0.5, 0.5], [0.5, 0.5], [0.72, 4.3], [-0.72, 4.3]], [[1.05, 0], [1.42, 0], [1.6, 0.2]]), { tint: TINT.bone });
    for (let i = 0; i < 4; i++) {
      const z = 1.15 + i * 0.78;
      batch.box(dark, [0.62, 0.05, 0.5], { pos: [0, 1.6, z] });
      batch.box(vent, [0.54, 0.04, 0.42], { pos: [0, 1.612, z] });
      for (let k = 0; k < 4; k++) {
        batch.box(armor, [0.6, 0.06, 0.055], { pos: [0, 1.65, z - 0.165 + k * 0.11], rot: [0.5, 0, 0], tint: TINT.slate });
      }
    }

    // Radiator fin stacks over glowing exchanger troughs.
    batch.box(vent, [0.62, 0.03, 2.5], { pos: [1.22, 1.17, 1.9], mirror: true });
    for (let i = 0; i < 15; i++) {
      batch.box(metal, [0.78, 0.36, 0.045], { pos: [1.22, 1.33, 0.72 + i * 0.17], rot: [0.16, 0, 0], tint: i % 5 === 0 ? TINT.bronze : TINT.slate, mirror: true });
    }
    for (const x of [0.83, 1.61]) batch.box(armor, [0.07, 0.24, 2.66], { pos: [x, 1.26, 1.9], tint: TINT.steel, mirror: true });

    // Port tracking dish on a two-axis gimbal.
    const [dx, dy, dz] = [-2.62, 1.02, 2.0];
    batch.add(armor, new THREE.CylinderGeometry(0.34, 0.46, 0.28, 8), { pos: [dx, dy, dz], tint: TINT.steel });
    this.dishYaw.position.set(dx, dy + 0.16, dz);
    this.hull.add(this.dishYaw);
    const mount = new PartBatch();
    mount.add(mech, new THREE.CylinderGeometry(0.2, 0.26, 0.22, 10), { pos: [0, 0.1, 0], tint: TINT.steel });
    mount.box(armor, [0.07, 0.6, 0.2], { pos: [0.27, 0.42, 0], mirror: true, tint: TINT.bone });
    mount.box(mech, [0.6, 0.08, 0.2], { pos: [0, 0.17, 0], tint: TINT.slate });
    mount.build(this.dishYaw);
    this.dishPitch.position.set(0, 0.62, 0);
    this.dishYaw.add(this.dishPitch);
    const dish = new PartBatch(2);
    const bowl: Array<readonly [number, number]> = [];
    for (let i = 0; i <= 8; i++) bowl.push([0.06 + i * 0.105, 0.36 * (i / 8) ** 2]);
    for (let i = 8; i >= 0; i--) bowl.push([0.06 + i * 0.105, 0.36 * (i / 8) ** 2 + 0.035]);
    const bowlGeo = new THREE.LatheGeometry(bowl.map(([r, y]) => new THREE.Vector2(r, y)), 24);
    dish.add(armor, bowlGeo, { rot: [-Math.PI / 2, 0, 0], pos: [0, 0, -0.12], tint: TINT.white });
    dish.add(metal, new THREE.TorusGeometry(0.905, 0.028, 6, 32), { pos: [0, 0, -0.5], smooth: true, tint: TINT.steel });
    dish.add(mech, new THREE.CylinderGeometry(0.15, 0.2, 0.26, 8), { rot: [Math.PI / 2, 0, 0], pos: [0, 0, 0], tint: TINT.slate });
    dish.pipe(metal, v3(-0.28, 0, 0), v3(0.28, 0, 0), 0.05, { tint: TINT.slate });
    for (let i = 0; i < 3; i++) {
      const a = (i * TAU) / 3 + 0.5;
      dish.pipe(metal, v3(Math.cos(a) * 0.62, Math.sin(a) * 0.62, -0.3), v3(0, 0, -0.82), 0.016, { tint: TINT.steel });
    }
    dish.add(chrome, new THREE.CylinderGeometry(0.06, 0.04, 0.12, 10), { rot: [Math.PI / 2, 0, 0], pos: [0, 0, -0.82] });
    dish.add(cyan, new THREE.SphereGeometry(0.035, 10, 8), { pos: [0, 0, -0.9] });
    dish.build(this.dishPitch);

    // Starboard comms array.
    batch.add(armor, loft([[2.25, 1.65], [2.95, 1.65], [2.85, 2.6], [2.25, 2.6]], [[0.8, -0.05], [1.12, 0], [1.2, 0.08]]), { tint: TINT.steel });
    const mast = (x: number, z: number, h: number, tines: number): void => {
      batch.pipe(metal, v3(x, 1.15, z), v3(x, 1.15 + h, z), 0.026, { tint: TINT.steel });
      batch.add(mech, new THREE.CylinderGeometry(0.05, 0.075, 0.24, 8), { pos: [x, 1.28, z], tint: TINT.slate });
      for (let i = 0; i < tines; i++) {
        const y = 1.15 + h * (0.55 + (i * 0.4) / tines);
        const w = 0.27 - i * 0.05;
        batch.pipe(metal, v3(x - w, y, z), v3(x + w, y, z), 0.011, { tint: TINT.steel });
      }
    };
    mast(2.45, 1.9, 1.7, 4);
    mast(2.72, 2.2, 1.15, 0);
    mast(2.45, 2.42, 0.8, 2);

    // Forward lidar turret and astrogation dome.
    batch.add(mech, new THREE.CylinderGeometry(0.27, 0.33, 0.2, 10), { pos: [2.45, 1.05, -0.5], tint: TINT.slate });
    batch.add(chrome, new THREE.SphereGeometry(0.21, 18, 10, 0, TAU, 0, Math.PI / 2), { pos: [2.45, 1.14, -0.5], smooth: true, tint: TINT.dark });
    batch.add(mech, new THREE.CylinderGeometry(0.27, 0.33, 0.18, 10), { pos: [-2.45, 1.04, -0.5], tint: TINT.slate });
    batch.box(armor, [0.34, 0.2, 0.42], { pos: [-2.45, 1.2, -0.54], tint: TINT.bone });
    batch.box(cyan, [0.22, 0.05, 0.02], { pos: [-2.45, 1.22, -0.76] });
  }

  private buildAftBlock(batch: PartBatch): void {
    const { armor, mech, metal, void: dark, cyan } = this.mats;
    const forwardZ: Triple = [Math.PI / 2, 0, 0];

    // Octagonal reactor barrel.
    const oct = (rTop: number, rBottom: number, len: number): THREE.BufferGeometry => {
      const g = new THREE.CylinderGeometry(rTop, rBottom, len, 8);
      g.rotateY(Math.PI / 8);
      return g;
    };
    batch.add(mech, oct(1.58, 1.62, 1.2), { rot: forwardZ, pos: [0, AFT_Y, 4.5], tint: TINT.slate });
    batch.add(armor, oct(1.68, 1.78, 0.42), { rot: forwardZ, pos: [0, AFT_Y, 4.62], tint: TINT.bone });
    batch.add(dark, oct(1.5, 1.5, 0.04), { rot: forwardZ, pos: [0, AFT_Y, 5.1] });

    // Four sculpted thruster bells with nested coils.
    ENGINE_POSITIONS.forEach(([x, y], i) => {
      batch.add(mech, new THREE.CylinderGeometry(0.4, 0.46, 0.5, 12), { rot: forwardZ, pos: [x, y, 5.1], tint: TINT.steel });
      batch.add(
        metal,
        latheZ([[0.34, 5.25], [0.42, 5.38], [0.44, 5.55], [0.52, 5.85], [0.585, 6.18], [0.6, ENGINE_EXIT_Z], [0.545, ENGINE_EXIT_Z + 0.02], [0.52, 6.12], [0.42, 5.75], [0.3, 5.5], [0.26, 5.42]], 28),
        { smooth: true, pos: [x, y, 0], tint: 0x8a8079 }
      );
      for (const [r, z] of [[0.48, 5.62], [0.56, 5.94]] as const) {
        batch.add(armor, new THREE.TorusGeometry(r, 0.04, 6, 20), { pos: [x, y, z], tint: TINT.slate });
      }
      // Armored petals wrap the outboard side of each bell.
      for (let k = 0; k < 6; k++) {
        const a = (k * TAU) / 6 + 0.26;
        const quat = new THREE.Quaternion().setFromAxisAngle(v3(0, 0, 1), a - Math.PI / 2);
        batch.box(armor, [0.26, 0.05, 0.62], { quat, pos: [x + Math.cos(a) * 0.57, y + Math.sin(a) * 0.57, 5.7], tint: k % 2 ? TINT.steel : TINT.bone });
      }
      const throat = new THREE.Mesh(new THREE.CircleGeometry(0.31, 24), this.throatMat);
      throat.position.set(x, y, 5.5);
      this.hull.add(throat);
      const coils = new PartBatch();
      for (const [r, z] of [[0.33, 5.56], [0.43, 5.82], [0.5, 6.08]] as const) {
        coils.add(this.coilMat, new THREE.TorusGeometry(r, 0.016, 6, 28), { pos: [x, y, z], smooth: true });
      }
      coils.build(this.hull);

      const outer = this.plume({ hot: new THREE.Color(0.5, 1.5, 2.3), cool: new THREE.Color(0.08, 0.32, 1.3), tip: 0.3, bulge: 0.28, soft: 1.7, fall: 1.5 }, i);
      const mid = this.plume({ hot: new THREE.Color(1.1, 2.1, 2.6), cool: new THREE.Color(0.18, 0.75, 1.9), tip: 0.12, soft: 1.3, fall: 1.4 }, i + 11);
      const core = this.plume({ hot: new THREE.Color(2.5, 2.8, 3), cool: new THREE.Color(0.9, 1.7, 2.5), tip: 0.25, soft: 0.8, fall: 1.1, diamonds: 6 }, i + 23);
      for (const p of [outer, mid, core]) {
        p.mesh.position.set(x, y, p === outer ? ENGINE_EXIT_Z - 0.06 : 5.62);
        p.setDirection(v3(0, 0, 1));
      }
      this.enginePlumes.push({ outer, mid, core, halo: this.glow(0x6fdcff, 1.4, [x, y, ENGINE_EXIT_Z + 0.12]) });
    });

    // Fusion core lens in the middle of the cluster.
    batch.add(metal, new THREE.TorusGeometry(0.3, 0.07, 8, 24), { pos: [0, AFT_Y, 5.2], smooth: true, tint: TINT.steel });
    const lens = new THREE.Mesh(new THREE.SphereGeometry(0.25, 20, 12), this.coreMat);
    lens.position.set(0, AFT_Y, 5.14);
    this.hull.add(lens);

    // Jump ring: segmented armor housing, clamps, pylons, live conductor and spinning coil rotor.
    const SEGMENTS = 8;
    for (let i = 0; i < SEGMENTS; i++) {
      const a = (i * TAU) / SEGMENTS;
      const span = (TAU / SEGMENTS) * 0.8;
      const quat = new THREE.Quaternion().setFromAxisAngle(v3(0, 0, 1), a - span / 2);
      const housing = new THREE.TorusGeometry(RING_RADIUS, 0.21, 6, 5, span);
      housing.scale(1, 1, 1.35);
      batch.add(armor, housing, { quat, pos: [0, AFT_Y, RING_Z], tint: i % 4 === 2 ? TINT.orange : i % 2 ? TINT.bone : TINT.white });
      const c = a + TAU / SEGMENTS / 2;
      const clampQuat = new THREE.Quaternion().setFromAxisAngle(v3(0, 0, 1), c);
      batch.box(mech, [0.4, 0.34, 0.6], { quat: clampQuat, pos: [Math.cos(c) * RING_RADIUS, AFT_Y + Math.sin(c) * RING_RADIUS, RING_Z], tint: TINT.slate });
      batch.box(cyan, [0.03, 0.16, 0.3], { quat: clampQuat, pos: [Math.cos(c) * (RING_RADIUS + 0.2), AFT_Y + Math.sin(c) * (RING_RADIUS + 0.2), RING_Z] });
    }
    for (let i = 0; i < 4; i++) {
      const a = (i * TAU) / 4;
      const [c, s] = [Math.cos(a), Math.sin(a)];
      batch.beam(armor, v3(c * 1.45, AFT_Y + s * 1.45, 4.55), v3(c * 1.98, AFT_Y + s * 1.98, 5.25), 0.34, 0.3, { tint: TINT.steel });
      batch.pipe(metal, v3(c * 1.3, AFT_Y + s * 1.3, 5.0), v3(c * 1.9, AFT_Y + s * 1.9, 5.45), 0.05, { tint: TINT.bronze });
    }

    const conductorMat = new THREE.ShaderMaterial({
      uniforms: { uTime: this.time, uJump: this.jumpLevel, uSpin: this.spin, uCharge: this.charge },
      vertexShader: SURFACE_VERTEX,
      fragmentShader: RING_FRAGMENT,
    });
    const conductor = new THREE.Mesh(new THREE.TorusGeometry(1.89, 0.055, 10, 96), conductorMat);
    conductor.position.set(0, AFT_Y, RING_Z);
    this.hull.add(conductor);
    const rearConductor = new THREE.Mesh(new THREE.TorusGeometry(RING_RADIUS, 0.03, 8, 96), conductorMat);
    rearConductor.position.set(0, AFT_Y, RING_Z + 0.29);
    this.hull.add(rearConductor);

    this.ringRotor.position.set(0, AFT_Y, RING_Z);
    this.hull.add(this.ringRotor);
    const rotor = new PartBatch();
    for (let i = 0; i < 18; i++) {
      const a = (i * TAU) / 18;
      const quat = new THREE.Quaternion().setFromAxisAngle(v3(0, 0, 1), a);
      rotor.box(i % 3 === 0 ? this.ringCoilMat : metal, [0.07, 0.16, 0.3], { quat, pos: [Math.cos(a) * 1.82, Math.sin(a) * 1.82, 0], tint: TINT.steel });
    }
    rotor.build(this.ringRotor);
  }

  /** Twin accordion wings on shoulder drums; stowed, only the closed drums show. */
  private buildSolarWings(batch: PartBatch): void {
    const { armor, mech, metal, chrome, void: dark } = this.mats;
    const [ax, ay, az] = SOLAR_AXIS;
    const R = SOLAR_DRUM_RADIUS;
    const end = SOLAR_DRUM_LENGTH;
    const axial: PartOptions = { rot: [0, 0, -Math.PI / 2], mirror: true };
    /** Open tube along X, given as [radius, x] from the inner end of the drum. */
    const tube = (profile: ReadonlyArray<readonly [number, number]>, segments = 32): THREE.BufferGeometry => {
      const g = latheZ(profile.map(([r, x]) => [r, x] as const), segments);
      g.rotateY(Math.PI / 2);
      return g;
    };
    const at: PartOptions = { pos: [ax, ay, az], mirror: true };

    // Fixed half: the drum in its saddle, faired into the shoulder of the carapace
    batch.add(armor, tube([[0.3, 0], [R - 0.05, 0], [R, 0.06], [R, 0.62], [R - 0.04, 0.64]], 20), { ...at, tint: TINT.bone });
    batch.add(armor, tube([[R - 0.04, 0.98], [R, 1.0], [R, end - 0.05], [R - 0.02, end], [R - 0.06, end], [R - 0.06, 0.98]], 20), { ...at, tint: TINT.white });
    batch.add(armor, tube([[R + 0.005, 1.3], [R + 0.012, 1.31], [R + 0.012, 1.42], [R + 0.005, 1.43]], 20), { ...at, tint: TINT.orange });
    batch.add(dark, new THREE.CylinderGeometry(0.31, 0.31, 0.04, 20), { ...axial, pos: [ax + 0.03, ay, az] });
    batch.add(mech, new THREE.CylinderGeometry(0.16, 0.2, 0.1, 12), { ...axial, pos: [ax - 0.03, ay, az], tint: TINT.steel });
    for (const x of [0.36, 1.2]) {
      batch.add(armor, loft([[-0.12, -0.36], [0.12, -0.36], [0.12, 0.36], [-0.12, 0.36]], [[-0.75, -0.08], [-0.2, 0]]), {
        pos: [ax + x, ay, az], mirror: true, tint: TINT.steel,
      });
    }

    const stage = (parent: THREE.Object3D, build: (parts: PartBatch) => void): THREE.Group => {
      const group = new THREE.Group();
      const parts = new PartBatch(2);
      build(parts);
      parts.build(group);
      parent.add(group);
      return group;
    };
    /** The merged meshes of a part, repeated once per panel with shared poses. */
    const repeat = (source: THREE.Group, poses: THREE.InstancedBufferAttribute, parent: THREE.Object3D, target: THREE.InstancedMesh[]): void => {
      for (const child of source.children) {
        const { geometry, material } = child as THREE.Mesh;
        const mesh = new THREE.InstancedMesh(geometry, material, SOLAR_PANELS);
        mesh.instanceMatrix = poses;
        mesh.frustumCulled = false; // Instances move, so cached bounds would go stale.
        parent.add(mesh);
        target.push(mesh);
      }
    };
    this.solarPanelPoses.setUsage(THREE.DynamicDrawUsage);
    this.solarBayPoses.setUsage(THREE.DynamicDrawUsage);

    // One hinged panel: a cell sheet, stiffened along its two hinge lines and its edges
    const panel = new THREE.Group();
    const frame = new PartBatch();
    const middle = SOLAR_CHORD_START + SOLAR_CHORD / 2;
    for (const x of [-0.5, 0.5]) {
      frame.box(metal, [0.016, 0.018, SOLAR_CHORD + 0.03], { pos: [x * SOLAR_PANEL_LENGTH, 0, middle], tint: TINT.white });
    }
    for (const z of [0, SOLAR_CHORD]) {
      frame.box(metal, [SOLAR_PANEL_LENGTH, 0.014, 0.022], { pos: [0, 0, SOLAR_CHORD_START + z], tint: TINT.steel });
    }
    frame.build(panel);
    const cellMap = createSolarCellTexture();
    const cellMat = new THREE.MeshStandardMaterial({
      map: cellMap,
      metalness: 0.55,
      roughness: 0.36,
      envMap: metal.envMap,
      envMapIntensity: 0.76,
      // A trace of glow keeps the cells blue instead of black on the night side
      emissive: 0xffffff,
      emissiveMap: cellMap,
      emissiveIntensity: 0.1,
    });
    const sheet = new THREE.BoxGeometry(SOLAR_CHORD, SOLAR_PANEL_LENGTH, 0.008);
    // Texture U along the chord, V along the wing
    sheet.rotateX(-Math.PI / 2).rotateY(-Math.PI / 2).translate(0, 0, middle);
    panel.add(new THREE.Mesh(sheet, cellMat));

    // One bay of the coilable mast, unit length along X and squashed flat while it is stowed
    const bay = new THREE.Group();
    const lattice = new PartBatch();
    const corners: ReadonlyArray<Point2> = [[-0.1, -0.1], [-0.1, 0.1], [0.1, 0.1], [0.1, -0.1]];
    corners.forEach(([y, z], i) => {
      const [ny, nz] = corners[(i + 1) % 4];
      lattice.box(metal, [1, 0.022, 0.022], { pos: [0.5, y, z], tint: TINT.white });
      lattice.box(metal, [0.03, Math.abs(ny - y) + 0.018, Math.abs(nz - z) + 0.018], { pos: [0, (y + ny) / 2, (z + nz) / 2], tint: TINT.steel });
      lattice.beam(metal, v3(0, y, z), v3(1, ny, nz), 0.01, 0.01, { tint: TINT.bronze });
    });
    lattice.build(bay);

    for (const side of [1, -1]) {
      const mount = new THREE.Group();
      mount.name = `SolarWing${side > 0 ? 'Starboard' : 'Port'}`;
      mount.position.set(ax * side, ay, az);
      if (side < 0) mount.rotation.y = Math.PI;
      const gimbal = new THREE.Group();
      mount.add(gimbal);
      this.hull.add(mount);

      // Alpha joint: a toothed race turning in the gap of the drum
      const race = stage(mount, (p) => {
        p.add(metal, tube([[R - 0.07, 0.65], [R - 0.035, 0.66], [R - 0.035, 0.96], [R - 0.07, 0.97]]), { smooth: true, tint: TINT.slate });
        for (let k = 0; k < 16; k++) {
          const a = (k * TAU) / 16;
          p.box(k % 4 === 0 ? this.solarTrimMat : mech, [0.2, 0.05, 0.07], {
            pos: [0.81, Math.cos(a) * (R - 0.03), Math.sin(a) * (R - 0.03)], rot: [a, 0, 0], tint: k % 2 ? TINT.bronze : TINT.steel,
          });
        }
      });

      const hatches = [1, -1].map((sign) => {
        const pivot = stage(mount, (p) => {
          // Half disc facing outboard, reaching from the hinge on its rim to the drum's axis
          const half = new THREE.ExtrudeGeometry(new THREE.Shape().absarc(0, 0, R - 0.07, 0, Math.PI, false), {
            depth: 0.035, bevelEnabled: false, curveSegments: 18,
          });
          half.rotateY(Math.PI / 2);
          p.add(armor, half, { rot: [sign > 0 ? 0 : Math.PI, 0, 0], pos: [0, -sign * (R - 0.07), 0], tint: TINT.steel });
          p.box(mech, [0.05, 0.05, 0.3], { tint: TINT.slate });
        });
        pivot.position.set(end - 0.02, sign * (R - 0.07), 0);
        return { pivot, sign };
      });

      const tubes = [0.105, 0.075].map((r, i) =>
        stage(gimbal, (p) => {
          p.add(i ? chrome : metal, new THREE.CylinderGeometry(r, r, 1, 16), { smooth: true, rot: [0, 0, -Math.PI / 2], pos: [0.5, 0, 0], tint: i ? TINT.white : TINT.steel });
        })
      );
      const canister = stage(gimbal, (p) => {
        p.add(mech, new THREE.CylinderGeometry(0.15, 0.15, 0.24, 12), { rot: [0, 0, Math.PI / 2], tint: TINT.steel });
        p.add(armor, new THREE.CylinderGeometry(0.165, 0.165, 0.05, 12), { rot: [0, 0, Math.PI / 2], pos: [0.08, 0, 0], tint: TINT.orange });
        for (const z of [-SOLAR_HINGE_OFFSET, SOLAR_HINGE_OFFSET]) {
          p.add(metal, new THREE.CylinderGeometry(0.05, 0.05, 0.42, 10), { pos: [0, 0, z], tint: TINT.steel });
        }
      });
      const tip = stage(gimbal, (p) => {
        p.box(metal, [0.05, 0.24, 0.24], { tint: TINT.steel });
        p.box(armor, [0.035, 0.07, 0.62], { pos: [0.02, 0, 0], tint: TINT.bone });
        p.box(this.solarTrimMat, [0.02, 0.03, 0.12], { pos: [0.045, 0, 0] });
      });
      repeat(bay, this.solarBayPoses, gimbal, this.solarBays);

      const blankets = [1, -1].map((edge) => {
        // Half a turn about the mast makes the second blanket out of the first
        const holder = new THREE.Group();
        if (edge < 0) holder.rotation.x = Math.PI;
        gimbal.add(holder);
        const swing = new THREE.Group();
        swing.position.z = SOLAR_HINGE_OFFSET;
        holder.add(swing);
        const box = (p: PartBatch, x: number, tint: number): void => {
          p.box(armor, [0.05, 0.5, SOLAR_CHORD + 0.06], { pos: [x, 0, middle], tint });
          for (const z of [-0.5, 0, 0.5]) p.box(mech, [0.07, 0.1, 0.07], { pos: [x, 0, middle + z * SOLAR_CHORD], tint: TINT.slate });
        };
        stage(swing, (p) => {
          box(p, 0.02, TINT.bone);
          p.box(metal, [0.06, 0.08, 0.2], { pos: [0.02, 0, 0.06], tint: TINT.steel });
        });
        const lid = stage(swing, (p) => {
          // Slimmer than the box: it is the end-cap of the drawn-out blanket
          p.box(armor, [0.035, 0.16, SOLAR_CHORD + 0.06], { pos: [0.02, 0, middle], tint: TINT.bone });
          p.box(metal, [0.05, 0.05, SOLAR_CHORD + 0.1], { pos: [0.03, 0, middle], tint: TINT.steel });
          p.box(this.solarTrimMat, [0.02, 0.022, SOLAR_CHORD * 0.72], { pos: [0.058, 0, middle] });
        });
        repeat(panel, this.solarPanelPoses, swing, this.solarPanels);
        return { swing, lid };
      });
      this.solarWings.push({ gimbal, race, tubes, canister, tip, blankets, hatches, spin: side });
    }
  }

  /** Headlamps on both mandibles, the belly floodlight, and their light shafts. */
  private buildSpotlights(): void {
    mountSpotLight(this.noseSpot, NOSE_SPOT, this.hull);
    mountSpotLight(this.bellySpot, BELLY_SPOT, this.hull);

    const beam = (pos: THREE.Vector3, dir: THREE.Vector3, length: number, radius: number, spread: number, strength: number): void => {
      const power = { value: 0 };
      const material = additiveShader(
        {
          uPower: power,
          uHot: { value: new THREE.Color(1, 0.93, 0.78) },
          uLength: { value: length },
          uRadius: { value: radius },
          uTip: { value: spread / radius },
          uBulge: { value: 0 },
          uDiamonds: { value: 0 },
        },
        PLUME_VERTEX,
        BEAM_FRAGMENT
      );
      const mesh = new THREE.Mesh(this.plumeGeometry, material);
      mesh.frustumCulled = false; // Vertex shader stretches the unit cone.
      mesh.position.copy(pos);
      mesh.quaternion.setFromUnitVectors(this.up, dir);
      this.hull.add(mesh);
      this.spotBeams.push({ mesh, power, strength });
    };
    for (const side of [1, -1]) {
      // Slightly toed out, so that the two shafts read as separate headlamps
      const dir = v3(side * 0.05, NOSE_SPOT.dir.y, NOSE_SPOT.dir.z).normalize();
      const lens = v3(HEADLAMP[0] * side, HEADLAMP[1], HEADLAMP[2]).addScaledVector(dir, 0.2);
      beam(lens, dir, 42, 0.13, 9, 0.095);
      this.spotHalos.push(this.glow(0xfff0d0, 1.5, [lens.x, lens.y, lens.z]));
    }
    beam(v3(0, BELLY_Y - 0.28, -1), BELLY_SPOT.dir, 22, 0.24, 9, 0.055);
    this.spotHalos.push(this.glow(0xfff0d0, 1.3, [0, BELLY_Y - 0.34, -1]));
  }

  /** Four nacelles on outrigger pylons; each turns through 360 degrees about its own X axis. */
  private buildSubEngines(batch: PartBatch): void {
    const nacelle = new THREE.Group();
    this.buildNacelle(nacelle);
    const throatGeometry = new THREE.CircleGeometry(0.17, 20);

    let seed = 31;
    for (const { pos, root, front } of SUB_ENGINE_MOUNTS) {
      this.buildOutrigger(batch, new THREE.Vector3(...pos), new THREE.Vector3(...root));
      for (const side of [1, -1]) {
        const pivot = new THREE.Group();
        pivot.name = `SubEngine${front ? 'Front' : 'Rear'}${side > 0 ? 'Starboard' : 'Port'}`;
        pivot.position.set(pos[0] * side, pos[1], pos[2]);
        this.hull.add(pivot);
        // The nacelle is symmetric, so all four share the same geometry.
        for (const part of nacelle.children) pivot.add(part.clone());
        const throat = new THREE.Mesh(throatGeometry, this.subThroatMat);
        throat.position.z = 0.62;
        pivot.add(throat);

        const c = this.subColors;
        const outer = this.plume({ hot: c.outerHot, cool: c.outerCool, tip: 0.35, bulge: 0.2, soft: 1.7, fall: 1.5 }, seed++, pivot);
        const mid = this.plume({ hot: c.midHot, cool: c.midCool, tip: 0.15, soft: 1.3, fall: 1.4 }, seed++, pivot);
        const core = this.plume({ hot: new THREE.Color(2.5, 2.8, 3), cool: c.coreCool, tip: 0.25, soft: 0.8, fall: 1.1, diamonds: 6 }, seed++, pivot);
        for (const p of [outer, mid, core]) {
          p.mesh.position.z = p === outer ? SUB_ENGINE_REACH - 0.06 : 0.66;
          p.setDirection(v3(0, 0, 1));
        }
        const halo = this.glow(0x9fe4ff, 1, [0, 0, SUB_ENGINE_REACH + 0.06], pivot);
        this.subEngines.push({ pivot, front, outer, mid, core, halo });
      }
    }
  }

  /** Fixed half of a sub-engine mount: armored pylon, bracing, hydraulics and gimbal collar. */
  private buildOutrigger(batch: PartBatch, pivot: THREE.Vector3, root: THREE.Vector3): void {
    const { armor, mech, metal, chrome } = this.mats;
    const m: PartOptions = { mirror: true };
    const inboard = pivot.x - SUB_ENGINE_HALF_WIDTH;
    const collar = v3(inboard - 0.2, pivot.y, pivot.z);
    const at = (f: number, dy: number, dz: number): THREE.Vector3 => root.clone().lerp(collar, f).add(v3(0, dy, dz));

    // Main spar with a raised armor sleeve, and a lower strut carrying the lift loads.
    batch.beam(mech, root, collar, 0.22, 0.44, { ...m, tint: TINT.slate });
    batch.beam(armor, at(0.42, 0.02, 0), at(0.86, 0.02, 0), 0.32, 0.54, { ...m, tint: TINT.bone });
    batch.beam(armor, at(0.58, 0.03, 0), at(0.7, 0.03, 0), 0.34, 0.56, { ...m, tint: TINT.orange });
    batch.beam(armor, at(0.1, -0.46, 0), at(0.93, -0.17, 0), 0.13, 0.26, { ...m, tint: TINT.steel });
    // Twin hydraulic rams and a coolant line
    for (const dz of [-0.33, 0.33]) {
      batch.pipe(metal, at(0.2, 0.04, dz), at(0.66, 0.02, dz), 0.055, { ...m, tint: TINT.slate });
      batch.pipe(chrome, at(0.6, 0.02, dz), at(0.99, 0, dz * 0.7), 0.03, { ...m, tint: TINT.white });
    }
    batch.pipe(metal, at(0.1, 0.17, 0.12), at(0.98, 0.2, 0.12), 0.028, { ...m, tint: TINT.bronze });

    // Rotary collar around the gimbal axis, ringed by actuator lights
    const axial: PartOptions = { ...m, rot: [0, 0, -Math.PI / 2] };
    batch.add(armor, new THREE.CylinderGeometry(0.31, 0.36, 0.22, 12), { ...axial, pos: [inboard - 0.25, pivot.y, pivot.z], tint: TINT.steel });
    batch.add(mech, new THREE.CylinderGeometry(0.25, 0.25, 0.16, 16), { ...axial, pos: [inboard - 0.08, pivot.y, pivot.z], tint: TINT.slate });
    const ring: PartOptions = { ...m, rot: [0, Math.PI / 2, 0], smooth: true };
    batch.add(this.gimbalMat, new THREE.TorusGeometry(0.262, 0.024, 8, 32), { ...ring, pos: [inboard - 0.105, pivot.y, pivot.z] });
    batch.add(metal, new THREE.TorusGeometry(0.262, 0.026, 8, 32), { ...ring, pos: [inboard - 0.05, pivot.y, pivot.z], tint: TINT.steel });
    for (let k = 0; k < 8; k++) {
      const a = ((k + 0.5) * TAU) / 8;
      batch.box(k % 2 ? this.gimbalMat : mech, [0.1, 0.07, 0.07], {
        ...m,
        pos: [inboard - 0.25, pivot.y + Math.cos(a) * 0.34, pivot.z + Math.sin(a) * 0.34],
        rot: [a, 0, 0],
        tint: TINT.bronze,
      });
    }
  }

  /** Rotating half of a sub-engine, around the gimbal axis with its nozzle along +Z. */
  private buildNacelle(parent: THREE.Object3D): void {
    const { armor, mech, metal, vent, cyan } = this.mats;
    const parts = new PartBatch(2);
    // Eight-sided shells with flats facing up, down, inboard and outboard
    const shell = (profile: ReadonlyArray<readonly [number, number]>): THREE.BufferGeometry => {
      const g = latheZ(profile, 8);
      g.rotateZ(Math.PI / 8);
      return g;
    };

    // Dark inner body showing through the gaps between three armor shells
    parts.add(mech, shell([[0.24, -0.74], [0.35, -0.6], [0.355, 0.4], [0.27, 0.56], [0.2, 0.56]]), { tint: TINT.dark });
    parts.add(armor, shell([[0.2, -0.86], [0.27, -0.86], [0.375, -0.62], [0.4, -0.3], [0.34, -0.29]]), { tint: TINT.white });
    parts.add(armor, shell([[0.34, -0.22], [0.41, -0.2], [0.41, 0.2], [0.34, 0.22]]), { tint: TINT.steel });
    parts.add(armor, shell([[0.34, 0.27], [0.4, 0.28], [0.37, 0.46], [0.29, 0.55], [0.25, 0.55]]), { tint: TINT.bone });
    parts.add(metal, shell([[0.34, -0.27], [0.385, -0.27], [0.385, -0.24], [0.34, -0.24]]), { tint: TINT.steel });

    // Reactant intake in the nose
    parts.add(metal, new THREE.TorusGeometry(0.225, 0.03, 8, 24), { pos: [0, 0, -0.86], smooth: true, tint: TINT.steel });
    parts.add(mech, new THREE.CylinderGeometry(0.21, 0.21, 0.04, 16), { rot: [Math.PI / 2, 0, 0], pos: [0, 0, -0.79], tint: 0x14181d });
    parts.add(cyan, new THREE.TorusGeometry(0.13, 0.012, 6, 24), { pos: [0, 0, -0.82] });
    for (let k = 0; k < 6; k++) {
      const a = (k * TAU) / 6;
      parts.box(metal, [0.2, 0.022, 0.05], { pos: [Math.cos(a) * 0.11, Math.sin(a) * 0.11, -0.83], rot: [0, 0, a], tint: TINT.slate });
    }

    // Dorsal and ventral heat vents: glowing troughs behind dark louvres
    for (const s of [1, -1]) {
      parts.box(mech, [0.27, 0.07, 0.4], { pos: [0, s * 0.375, 0], tint: 0x1a1f25 });
      parts.box(vent, [0.19, 0.02, 0.32], { pos: [0, s * 0.406, 0] });
      for (let k = 0; k < 5; k++) {
        parts.box(metal, [0.22, 0.045, 0.026], { pos: [0, s * 0.418, -0.13 + k * 0.065], rot: [s * 0.6, 0, 0], tint: TINT.dark });
      }
      parts.box(armor, [0.17, 0.04, 0.28], { pos: [0, s * 0.37, -0.45], rot: [s * -0.07, 0, 0], tint: TINT.orange });
      // Trunnion caps on the gimbal axis, inboard and outboard
      parts.add(metal, new THREE.CylinderGeometry(0.19, 0.21, 0.03, 16), { rot: [0, 0, s * -Math.PI / 2], pos: [s * 0.388, 0, 0], tint: TINT.steel });
      parts.add(cyan, new THREE.TorusGeometry(0.13, 0.012, 6, 24), { rot: [0, Math.PI / 2, 0], pos: [s * 0.403, 0, 0] });
    }

    // Sculpted bell with cooling hoops, armored petals and glowing inner coils
    const lip = SUB_ENGINE_REACH;
    parts.add(
      metal,
      latheZ([[0.2, 0.52], [0.24, 0.58], [0.23, 0.66], [0.28, 0.84], [0.325, 1.02], [0.335, lip - 0.01], [0.3, lip], [0.285, 1.0], [0.225, 0.8], [0.165, 0.64], [0.14, 0.6]], 28),
      { smooth: true, tint: 0x8a8079 }
    );
    for (const [r, z] of [[0.265, 0.74], [0.312, 0.93]] as const) {
      parts.add(armor, new THREE.TorusGeometry(r, 0.024, 6, 20), { pos: [0, 0, z], tint: TINT.slate });
    }
    for (let k = 0; k < 4; k++) {
      const a = (k * TAU) / 4 + Math.PI / 4;
      const quat = new THREE.Quaternion().setFromAxisAngle(v3(0, 0, 1), a - Math.PI / 2);
      parts.box(armor, [0.2, 0.035, 0.42], { quat, pos: [Math.cos(a) * 0.335, Math.sin(a) * 0.335, 0.72], tint: k % 2 ? TINT.steel : TINT.bone });
    }
    for (const [r, z] of [[0.185, 0.69], [0.24, 0.86], [0.282, 1.02]] as const) {
      parts.add(this.subCoilMat, new THREE.TorusGeometry(r, 0.011, 6, 28), { pos: [0, 0, z], smooth: true });
    }
    parts.build(parent);
  }

  private buildLandingGear(batch: PartBatch): void {
    const { armor, mech, thermal, metal, chrome, void: dark } = this.mats;
    const hingeY = -0.85;
    const reachY = -SHIP_CONSTANTS.GEAR_HEIGHT + ANKLE_HEIGHT - hingeY;
    for (const side of [1, -1]) {
      for (const end of [-1, 1]) {
        // Front legs fold aft and rear legs fold forward, so all four stow under the belly.
        const hinge = v3(side * 1.6, hingeY, end < 0 ? -2.05 : 2.95);
        const reach = v3(side * 0.68, reachY, end * 0.38);
        const fold = end * (Math.PI / 2 + Math.atan2(0.38, -reachY) - 0.03);

        const leg = new THREE.Group();
        leg.position.copy(hinge);
        const upper = new PartBatch(2);
        upper.add(mech, new THREE.CylinderGeometry(0.17, 0.17, 0.5, 12), { rot: [0, 0, Math.PI / 2], tint: TINT.steel });
        upper.add(armor, new THREE.CylinderGeometry(0.15, 0.125, 1.3, 8), { pos: [0, -0.72, 0], tint: TINT.bone });
        upper.add(mech, new THREE.CylinderGeometry(0.17, 0.17, 0.12, 8), { pos: [0, -1.34, 0], tint: TINT.slate });
        upper.box(armor, [0.2, 0.8, 0.07], { pos: [0, -0.66, end * 0.15], tint: TINT.steel });
        for (const x of [-0.17, 0.17]) upper.pipe(metal, v3(x, -0.1, 0), v3(x, -1.3, 0), 0.03, { tint: TINT.bronze });
        upper.build(leg);

        // Chrome shock strut: its lower end sits at the ankle whatever the extension.
        const pistonGeo = new THREE.CylinderGeometry(0.075, 0.075, 1.1, 14);
        const piston = new THREE.Mesh(this.withWhiteVertexColors(pistonGeo), chrome);
        leg.add(piston);
        this.hull.add(leg);

        const foot = new THREE.Group();
        const pad = new PartBatch(2);
        const sole = -ANKLE_HEIGHT;
        pad.add(metal, new THREE.CylinderGeometry(0.56, 0.52, 0.06, 6), { pos: [0, sole + 0.03, 0], tint: TINT.slate });
        pad.add(armor, new THREE.CylinderGeometry(0.36, 0.56, 0.1, 6), { pos: [0, sole + 0.11, 0], tint: TINT.steel });
        pad.add(mech, new THREE.CylinderGeometry(0.17, 0.26, 0.12, 8), { pos: [0, sole + 0.21, 0], tint: TINT.slate });
        pad.add(chrome, new THREE.SphereGeometry(0.12, 14, 10), { smooth: true });
        pad.build(foot);
        foot.rotation.y = Math.PI / 6;
        this.hull.add(foot);

        const braceAnchor = hinge.clone().add(v3(0, 0.02, -end * 1.05));
        const brace = new THREE.Mesh(this.withWhiteVertexColors(new THREE.CylinderGeometry(0.055, 0.055, 1, 10)), metal);
        this.hull.add(brace);

        // Bay recess and paired clamshell doors.
        const bayZ = hinge.z - end * 1.0;
        const bayX = side * 1.86;
        batch.box(dark, [1.36, 0.02, 2.5], { pos: [bayX, BELLY_Y - 0.004, bayZ] });
        for (const z of [-1.27, 1.27]) batch.box(mech, [1.46, 0.07, 0.07], { pos: [bayX, BELLY_Y - 0.01, bayZ + z], tint: TINT.steel });
        const doors: GearLeg['doors'] = [];
        // Short flaps stay open around the strut; the long doors cover the rest of the bay.
        for (const [offset, length, recloses] of [[0.93 * end, 0.6, false], [-0.31 * end, 1.86, true]] as const) {
          for (const edge of [-1, 1]) {
            const pivot = new THREE.Group();
            pivot.position.set(bayX + edge * 0.7, BELLY_Y - 0.035, bayZ + offset);
            const panel = new PartBatch();
            const h = length / 2;
            panel.add(thermal, slabGeometry(
              [v3(0, 0, -h), v3(-edge * 0.7, 0, -h), v3(-edge * 0.7, 0, h), v3(0, 0, h)],
              v3(0, -1, 0), 0.045, 0.008, 0.02
            ), { tint: TINT.white });
            panel.box(dark, [0.66, 0.015, length - 0.08], { pos: [-edge * 0.35, 0.008, 0] });
            panel.build(pivot);
            this.hull.add(pivot);
            doors.push({ pivot, sign: edge, recloses });
          }
        }
        this.gearLegs.push({ hinge, reach, direction: reach.clone().normalize(), foldAngle: fold, leg, piston, foot, brace, braceAnchor, doors });
      }
    }
  }

  /** Hull metals multiply by vertex color, so standalone meshes need an explicit white channel. */
  private withWhiteVertexColors(g: THREE.BufferGeometry): THREE.BufferGeometry {
    const n = g.getAttribute('position').count;
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3).fill(1), 3));
    return g;
  }

  private buildRcs(batch: PartBatch): void {
    const { mech, void: dark } = this.mats;
    const hot = new THREE.Color(1.5, 1.8, 2.1);
    const cool = new THREE.Color(0.5, 0.7, 0.95);
    // Quads at bow and stern corners plus amidships roll jets: [position, exhaust directions].
    const blocks: ReadonlyArray<readonly [Triple, ReadonlyArray<Triple>]> = [
      [[2.0, 0.66, -6.05], [[0, 1, 0]]],
      [[1.75, -0.76, -5.9], [[0, -1, 0]]],
      [[2.42, 0.02, -6.2], [[1, 0, 0]]],
      [[2.75, 0.86, 3.35], [[0, 1, 0]]],
      [[2.75, -0.8, 3.35], [[0, -1, 0]]],
      [[3.32, 0.32, 3.55], [[1, 0, 0]]],
      // Forward of the solar wings' masts, which cross above
      [[3.86, 0.62, -0.25], [[0, 1, 0]]],
      [[3.86, -0.62, -0.25], [[0, -1, 0]]],
    ];
    let seed = 50;
    for (const [pos, dirs] of blocks) {
      batch.box(mech, [0.22, 0.14, 0.26], { pos, tint: TINT.white, mirror: true });
      for (const d of dirs) {
        for (const side of [1, -1]) {
          const exhaust = v3(d[0] * side, d[1], d[2]);
          const nozzle = v3(pos[0] * side, pos[1], pos[2]).addScaledVector(exhaust, 0.12);
          const quat = new THREE.Quaternion().setFromUnitVectors(v3(0, 1, 0), exhaust);
          const mouth = nozzle.clone().addScaledVector(exhaust, 0.03);
          batch.add(dark, new THREE.CylinderGeometry(0.09, 0.055, 0.12, 12), { quat, pos: [mouth.x, mouth.y, mouth.z] });
          const plume = this.plume({ hot, cool, tip: 3.4, soft: 1.5, fall: 2.2 }, seed++);
          plume.mesh.position.copy(mouth);
          plume.setDirection(exhaust);
          // Reaction force opposes the exhaust, so torque = r x (-exhaust).
          this.rcsJets.push({ plume, torque: nozzle.clone().cross(exhaust.clone().negate()).normalize() });
        }
      }
    }
  }

  private buildLamps(batch: PartBatch): void {
    const { mech, metal } = this.mats;
    const bulb = (color: THREE.Color, pos: Triple, r = 0.055): void => {
      const m = new THREE.Mesh(new THREE.SphereGeometry(r, 12, 8), new THREE.MeshBasicMaterial({ color }));
      m.position.set(...pos);
      this.hull.add(m);
    };
    // Port red, starboard green, white astern.
    for (const [hex, color, x] of [[0xff2020, new THREE.Color(3, 0.12, 0.1), -4.08], [0x20ff50, new THREE.Color(0.12, 2.6, 0.4), 4.08]] as const) {
      const pos: Triple = [x, 0.33, -1.0];
      batch.box(mech, [0.16, 0.14, 0.3], { pos: [x * 0.99, 0.31, -1.0], tint: TINT.dark });
      bulb(color, [x + Math.sign(x) * 0.09, 0.33, -1.0]);
      this.navGlows.push(this.glow(hex, 0.95, [pos[0] + Math.sign(x) * 0.12, pos[1], pos[2]]));
    }
    for (const pos of [[2.45, 2.92, 1.9], [0, -1.56, 2.9]] as const) {
      bulb(new THREE.Color(1.1, 1.15, 1.25), pos, 0.045);
      this.strobes.push(this.glow(0xf2f6ff, 1.7, pos));
    }

    // Headlamp pods on the prows, tilted along the beam
    const tilt = Math.atan2(-NOSE_SPOT.dir.y, -NOSE_SPOT.dir.z);
    for (const side of [1, -1]) {
      const pod = new THREE.Group();
      pod.position.set(HEADLAMP[0] * side, HEADLAMP[1], HEADLAMP[2]);
      pod.rotation.x = -tilt;
      const parts = new PartBatch(2);
      const forward: PartOptions = { rot: [-Math.PI / 2, 0, 0] };
      parts.add(this.mats.armor, new THREE.CylinderGeometry(0.2, 0.15, 0.34, 12), { ...forward, tint: TINT.steel });
      parts.add(metal, new THREE.TorusGeometry(0.175, 0.026, 8, 24), { pos: [0, 0, -0.17], smooth: true, tint: TINT.white });
      for (const x of [-0.19, 0.19]) parts.box(mech, [0.05, 0.12, 0.22], { pos: [x, 0, 0], tint: TINT.slate });
      parts.build(pod);
      const lens = new THREE.Mesh(new THREE.SphereGeometry(0.155, 20, 8, 0, TAU, 0, Math.PI / 2), this.spotLensMat);
      lens.scale.y = 0.4;
      lens.rotation.x = -Math.PI / 2;
      lens.position.z = -0.17;
      pod.add(lens);
      this.hull.add(pod);
    }

    // Belly landing floodlight cluster.
    batch.box(metal, [0.72, 0.1, 0.34], { pos: [0, BELLY_Y - 0.22, -1.0], tint: TINT.slate });
    for (const x of [-0.2, 0.2]) {
      const lens = new THREE.Mesh(new THREE.CircleGeometry(0.11, 18), this.spotLensMat);
      lens.rotation.x = Math.PI / 2;
      lens.position.set(x, BELLY_Y - 0.275, -1.0);
      this.hull.add(lens);
    }
  }

  private buildDecals(): void {
    const tex = createDecalTexture();
    const mat = new THREE.MeshStandardMaterial({
      map: tex,
      transparent: true,
      roughness: 0.62,
      metalness: 0.1,
      depthWrite: false,
    });
    const place = (region: DecalRegion, w: number, h: number, pos: Triple, normal: THREE.Vector3, textUp: THREE.Vector3): void => {
      const [rx, ry, rw, rh] = DECAL_REGIONS[region];
      const g = new THREE.PlaneGeometry(w, h);
      const uv = g.getAttribute('uv') as THREE.BufferAttribute;
      for (let i = 0; i < uv.count; i++) {
        uv.setXY(i, (rx + uv.getX(i) * rw) / 1024, 1 - (ry + (1 - uv.getY(i)) * rh) / 512);
      }
      const mesh = new THREE.Mesh(g, mat);
      const right = textUp.clone().cross(normal).normalize();
      mesh.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, normal.clone().cross(right), normal));
      mesh.position.set(...pos);
      this.hull.add(mesh);
    };
    const up = v3(0, 1, 0);
    // Mandible tops read outward from the centreline.
    place('registry', 1.45, 0.36, [1.82, 0.664, -4.58], up, v3(-1, 0, 0));
    place('registry', 1.45, 0.36, [-1.82, 0.664, -4.58], up, v3(1, 0, 0));
    place('roundel', 0.5, 0.5, [1.86, 0.664, -3.2], up, v3(0, 0, -1));
    place('roundel', 0.5, 0.5, [-1.86, 0.664, -3.2], up, v3(0, 0, -1));
    place('name', 1.5, 0.15, [1.292, 1.12, -0.12], v3(1, 0.05, 0.1).normalize(), up);
    place('name', 1.5, 0.15, [-1.292, 1.12, -0.12], v3(-1, 0.05, 0.1).normalize(), up);
    place('hazard', 1.0, 0.1, [0, 1.612, 0.8], up, v3(0, 0, -1));
    place('caution', 0.8, 0.09, [0, 1.612, 3.94], up, v3(0, 0, -1));
  }

  private buildShockwave(): void {
    const shell = (scale: Triple, layer: number): void => {
      const g = new THREE.SphereGeometry(1, 48, 32);
      g.scale(...scale);
      g.computeVertexNormals();
      const mat = additiveShader(
        { uTime: this.time, uWind: this.shockWind, uHeat: this.shockHeat, uLayer: { value: layer } },
        SURFACE_VERTEX,
        SHOCK_FRAGMENT
      );
      mat.side = THREE.FrontSide;
      this.shockGroup.add(new THREE.Mesh(g, mat));
    };
    shell([6.5, 2.9, 8.5], 0);
    shell([7.3, 3.7, 9.6], 1);
    this.shockGroup.visible = false;
    this.hull.add(this.shockGroup);
  }

  // -------------------------------------------------------------------------
  // First-person bridge (camera sits at the group origin looking down -Z)
  // -------------------------------------------------------------------------

  private buildCockpit(): void {
    const { armor, mech, metal } = this.mats;
    // Dimmer than the exterior strips: these sit under a metre from the pilot's eyes.
    const cyan = this.mats.cyan.clone();
    cyan.emissiveIntensity = 0.75;
    const warm = this.mats.warm.clone();
    warm.emissiveIntensity = 0.8;
    const batch = new PartBatch(1.1);
    const m: PartOptions = { mirror: true };

    // Panoramic canopy: raked outer pillars, arched header and thin side mullions.
    const foot = v3(1.06, -0.62, -1.16);
    const elbow = v3(1.13, 0.1, -1.18);
    const shoulder = v3(0.86, 0.66, -1.08);
    batch.beam(armor, foot, elbow, 0.075, 0.13, { ...m, tint: TINT.slate });
    batch.beam(armor, elbow, shoulder, 0.075, 0.13, { ...m, tint: TINT.slate });
    batch.beam(mech, v3(1.02, -0.6, -1.13), v3(1.09, 0.1, -1.15), 0.02, 0.1, { ...m, tint: TINT.steel });
    batch.beam(armor, elbow, v3(1.5, 0.16, -0.3), 0.05, 0.07, { ...m, tint: TINT.slate });
    batch.beam(armor, shoulder, v3(0.95, 0.72, 0.1), 0.09, 0.08, { ...m, tint: TINT.slate });
    const header = [v3(0.86, 0.66, -1.08), v3(0.45, 0.7, -1.16), v3(0, 0.715, -1.19), v3(-0.45, 0.7, -1.16), v3(-0.86, 0.66, -1.08)];
    for (let i = 0; i < 4; i++) batch.beam(armor, header[i], header[i + 1], 0.1, 0.1, { tint: TINT.slate });

    // Overhead status rail.
    batch.box(mech, [0.8, 0.05, 0.12], { pos: [0, 0.625, -1.1], rot: [0.5, 0, 0], tint: TINT.dark });
    for (let i = 0; i < 14; i++) {
      const mat = new THREE.MeshBasicMaterial({ color: 0x103038 });
      this.statusLeds.push(mat);
      const led = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.009, 0.006), mat);
      led.position.set(-0.338 + i * 0.052, 0.606, -1.045);
      this.cockpitGroup.add(led);
    }

    // Low central glareshield sweeping up into the angled side consoles.
    batch.add(armor, loft([[-0.5, -1.24], [0.5, -1.24], [0.6, -0.78], [-0.6, -0.78]], [[-0.8, 0], [-0.62, 0], [-0.585, 0.05]]), { tint: TINT.dark });
    batch.box(cyan, [0.84, 0.006, 0.008], { pos: [0, -0.582, -1.19] });
    for (let i = 0; i < 9; i++) {
      batch.box(i % 4 === 1 ? warm : metal, [0.035, 0.014, 0.03], { pos: [(i - 4) * 0.07, -0.58, -1.06], tint: TINT.steel });
    }

    const consoles: ReadonlyArray<readonly [side: number, kind: BridgeDisplayKind]> = [
      [-1, 'radar'],
      [1, 'reactor'],
    ];
    for (const [side, kind] of consoles) {
      const panel = new THREE.Group();
      panel.position.set(side * 0.77, -0.43, -1.02);
      panel.rotation.set(-0.5, -side * 0.62, side * 0.06, 'YXZ');
      const p = new PartBatch(1.1);
      p.box(armor, [0.52, 0.36, 0.06], { pos: [0, 0, -0.035], tint: TINT.dark });
      p.box(mech, [0.56, 0.03, 0.09], { pos: [0, 0.185, -0.02], tint: TINT.slate });
      p.box(mech, [0.56, 0.03, 0.09], { pos: [0, -0.185, -0.02], tint: TINT.slate });
      p.box(cyan, [0.44, 0.005, 0.005], { pos: [0, 0.166, 0.012] });
      for (let i = 0; i < 7; i++) {
        p.box(i % 3 === 0 ? warm : metal, [0.034, 0.014, 0.014], { pos: [-0.18 + i * 0.06, -0.158, 0.004], tint: TINT.steel });
      }
      p.build(panel);
      this.addDisplay(panel, kind, 0.4, 0.267, [0, 0.008, 0.004]);
      this.cockpitGroup.add(panel);
    }
    // Hull status repeater on an arm off the starboard pillar, clear of the HUD's bottom-centre panel.
    const repeater = new THREE.Group();
    repeater.position.set(0.96, -0.1, -1.06);
    repeater.rotation.set(-0.08, -0.55, 0, 'YXZ');
    const housing = new PartBatch(1.1);
    housing.box(mech, [0.235, 0.165, 0.025], { pos: [0, 0, -0.016], tint: TINT.dark });
    housing.box(cyan, [0.16, 0.003, 0.004], { pos: [0, 0.077, -0.002] });
    housing.build(repeater);
    this.addDisplay(repeater, 'hull', 0.21, 0.14, [0, 0, 0.002]);
    this.cockpitGroup.add(repeater);
    batch.beam(metal, v3(0.98, -0.14, -1.09), v3(1.1, -0.2, -1.17), 0.03, 0.03, { tint: TINT.steel });

    // Side sills and seat-side structure visible at wide aspect ratios.
    batch.beam(armor, v3(1.05, -0.62, -1.1), v3(1.35, -0.5, -0.1), 0.24, 0.2, { ...m, tint: TINT.dark });
    batch.build(this.cockpitGroup);

    const glare = new THREE.Mesh(
      new THREE.PlaneGeometry(3.1, 1.7),
      new THREE.MeshBasicMaterial({
        map: createCanopyGlareTexture(),
        transparent: true,
        opacity: 0.11,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
    );
    glare.position.set(0, 0.05, -1.3);
    this.cockpitGroup.add(glare);

    // Two points + two spots mirror the exterior's light count, so switching camera
    // never changes the scene's light totals and never forces a shader recompile.
    this.cockpitGlow.position.set(0, -0.3, -0.7);
    this.cockpitDome.position.set(0, 0.45, -0.3);
    this.cockpitGroup.add(this.cockpitGlow, this.cockpitDome);
    mountSpotLight(this.cockpitFloodlight, NOSE_SPOT, this.cockpitGroup, COCKPIT_EYE);
    mountSpotLight(this.cockpitBellySpot, BELLY_SPOT, this.cockpitGroup, COCKPIT_EYE);
  }

  private addDisplay(parent: THREE.Object3D, kind: BridgeDisplayKind, w: number, h: number, pos: Triple): void {
    const display = new BridgeDisplay(kind);
    this.displays.push(display);
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: display.texture }));
    screen.position.set(...pos);
    parent.add(screen);
  }
}
