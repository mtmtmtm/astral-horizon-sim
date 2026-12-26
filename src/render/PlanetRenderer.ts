import * as THREE from 'three';
import { samplePlanetTerrain } from '../core/terrainMath.ts';
import type { PlanetDef, Vec3 } from '../core/types.ts';

const GRID = 13;
const MAX_DEPTH = 6;
const SPLITS_PER_FRAME = 8;
const MERGES_PER_FRAME = 10;
const SPLIT_K = 2.35;
const MERGE_K = 3.15;
const SKIRT_FRAC = 0.045;

interface QuadNode {
  face: number;
  s0: number;
  t0: number;
  s1: number;
  t1: number;
  depth: number;
  children: QuadNode[] | null;
  mesh: THREE.Mesh | null;
  center: Vec3;
  radius: number;
  patchSize: number;
}

function hypot3(x: number, y: number, z: number): number {
  return Math.hypot(x, y, z);
}

function normalize3(x: number, y: number, z: number): Vec3 {
  const len = hypot3(x, y, z) || 1;
  return { x: x / len, y: y / len, z: z / len };
}

function dist3(a: Vec3, b: Vec3): number {
  return hypot3(a.x - b.x, a.y - b.y, a.z - b.z);
}

/** Cube-face (s, t) in [-1, 1] mapped onto the unit cube, then spherified. */
function cubeFaceDir(face: number, s: number, t: number): Vec3 {
  let x = 0;
  let y = 0;
  let z = 0;
  switch (face) {
    case 0:
      x = 1;
      y = t;
      z = -s;
      break;
    case 1:
      x = -1;
      y = t;
      z = s;
      break;
    case 2:
      x = s;
      y = 1;
      z = -t;
      break;
    case 3:
      x = s;
      y = -1;
      z = t;
      break;
    case 4:
      x = s;
      y = t;
      z = 1;
      break;
    default:
      x = -s;
      y = t;
      z = -1;
      break;
  }
  // Analytical cube-to-sphere (Nowell / Philip) for more even vertex spacing.
  const x2 = x * x;
  const y2 = y * y;
  const z2 = z * z;
  const sx = x * Math.sqrt(Math.max(0, 1 - y2 * 0.5 - z2 * 0.5 + (y2 * z2) / 3));
  const sy = y * Math.sqrt(Math.max(0, 1 - z2 * 0.5 - x2 * 0.5 + (z2 * x2) / 3));
  const sz = z * Math.sqrt(Math.max(0, 1 - x2 * 0.5 - y2 * 0.5 + (x2 * y2) / 3));
  return normalize3(sx, sy, sz);
}

function makeColor(rgb: [number, number, number]): THREE.Color {
  return new THREE.Color(rgb[0], rgb[1], rgb[2]);
}

function disposeObject(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    const mat = (mesh as THREE.Mesh).material;
    if (mat) {
      const mats = Array.isArray(mat) ? mat : [mat];
      for (const m of mats) {
        const std = m as THREE.MeshStandardMaterial;
        if (std.map) std.map.dispose();
        m.dispose();
      }
    }
  });
}

const ATMOS_VERT = /* glsl */ `
varying vec3 vWorldPos;
varying vec3 vNormalW;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vNormalW = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const ATMOS_FRAG = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uPlanetCenter;
uniform vec3 uAtmoColor;
uniform vec3 uSunsetColor;
uniform float uRadius;
uniform float uAtmoRadius;
uniform float uDensity;
varying vec3 vWorldPos;
varying vec3 vNormalW;

void main() {
  vec3 planetToFrag = vWorldPos - uPlanetCenter;
  float r = length(planetToFrag);
  vec3 n = planetToFrag / max(r, 1.0);
  vec3 viewDir = normalize(vWorldPos);
  float ndotl = dot(n, uSunDir);
  float day = smoothstep(-0.18, 0.42, ndotl);
  float night = 1.0 - smoothstep(-0.35, 0.08, ndotl);
  float terminator = exp(-pow((ndotl - 0.02) * 4.2, 2.0));

  float heightT = clamp((r - uRadius) / max(uAtmoRadius - uRadius, 1.0), 0.0, 1.0);
  float limb = pow(1.0 - abs(dot(n, -viewDir)), 2.4);
  float optical = pow(1.0 - heightT, 1.35) * (0.35 + limb * 1.15);

  vec3 rayleigh = uAtmoColor * (0.55 + 0.85 * day);
  vec3 sunset = uSunsetColor * terminator * 1.35;
  vec3 col = rayleigh * optical + sunset * optical * 0.95;
  col *= mix(0.08, 1.0, day);
  col += uAtmoColor * 0.04 * (1.0 - night);

  float alpha = clamp(optical * (0.42 + 0.5 * uDensity) * mix(0.18, 1.0, day + terminator * 0.6), 0.0, 0.92);
  gl_FragColor = vec4(col, alpha);
}
`;

const SKY_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const SKY_FRAG = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uAtmoColor;
uniform vec3 uSunsetColor;
uniform float uInside;
uniform float uDayFactor;
varying vec3 vDir;

void main() {
  vec3 dir = normalize(vDir);
  float mu = dot(dir, uSunDir);
  float horizon = pow(1.0 - abs(dir.y) * 0.15, 1.0);
  float zenith = clamp(dir.y * 0.5 + 0.5, 0.0, 1.0);
  float sunGlow = pow(max(mu, 0.0), 8.0);
  float sunsetBand = exp(-pow((mu - 0.05) * 3.4, 2.0)) * (1.0 - zenith * 0.35);

  vec3 daySky = mix(uAtmoColor * 0.55, uAtmoColor * 1.15, zenith);
  daySky += vec3(1.0, 0.92, 0.75) * sunGlow * 0.55;
  daySky = mix(daySky, uSunsetColor, sunsetBand * 0.72);
  vec3 nightSky = uAtmoColor * 0.04;
  vec3 sky = mix(nightSky, daySky, uDayFactor);
  float alpha = uInside * mix(0.18, 0.92, uDayFactor) * (0.55 + 0.45 * horizon);
  gl_FragColor = vec4(sky, alpha);
}
`;

const CLOUD_VERT = /* glsl */ `
varying vec3 vLocal;
varying vec3 vNormalW;
varying vec3 vWorldPos;
void main() {
  vLocal = position;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vNormalW = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const CLOUD_FRAG = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uPlanetCenter;
uniform vec3 uCloudColor;
uniform float uCoverage;
uniform float uTime;
uniform float uSeed;
varying vec3 vLocal;
varying vec3 vNormalW;
varying vec3 vWorldPos;

float hash(vec3 p) {
  p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3) + uSeed * 0.00013);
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
    p = p * 2.07 + vec3(1.7, 9.2, 3.1);
    a *= 0.5;
  }
  return s;
}

void main() {
  vec3 p = normalize(vLocal);
  vec3 drift = vec3(uTime * 0.012, uTime * 0.004, -uTime * 0.009);
  float n = fbm(p * 3.4 + drift);
  float n2 = fbm(p * 8.2 - drift * 1.4);
  float dens = smoothstep(1.0 - uCoverage - 0.18, 1.0 - uCoverage + 0.22, n * 0.72 + n2 * 0.38);
  if (dens < 0.02) discard;

  vec3 planetN = normalize(vWorldPos - uPlanetCenter);
  float ndotl = dot(planetN, uSunDir);
  float light = mix(0.18, 1.0, smoothstep(-0.12, 0.45, ndotl));
  float rim = pow(1.0 - abs(dot(normalize(vNormalW), normalize(-vWorldPos))), 1.6);
  vec3 col = uCloudColor * light * (0.82 + rim * 0.25);
  float alpha = dens * 0.62 * light;
  gl_FragColor = vec4(col, alpha);
}
`;

const OCEAN_VERT = /* glsl */ `
varying vec3 vWorldPos;
varying vec3 vNormalW;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vNormalW = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const OCEAN_FRAG = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uPlanetCenter;
uniform vec3 uOceanColor;
uniform vec3 uDeepColor;
varying vec3 vWorldPos;
varying vec3 vNormalW;

void main() {
  vec3 n = normalize(vWorldPos - uPlanetCenter);
  vec3 viewDir = normalize(-vWorldPos);
  float ndotl = max(dot(n, uSunDir), 0.0);
  float fresnel = pow(1.0 - max(dot(n, viewDir), 0.0), 3.2);
  vec3 halfV = normalize(uSunDir + viewDir);
  float spec = pow(max(dot(n, halfV), 0.0), 96.0);
  vec3 col = mix(uDeepColor, uOceanColor, 0.45 + ndotl * 0.4);
  col += vec3(0.55, 0.75, 1.0) * fresnel * 0.45;
  col += vec3(1.0, 0.97, 0.9) * spec * ndotl * 1.4;
  col *= 0.22 + ndotl * 0.85;
  gl_FragColor = vec4(col, 0.86);
}
`;

const RING_VERT = /* glsl */ `
varying vec3 vLocal;
varying vec3 vWorldPos;
void main() {
  vLocal = position;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const RING_FRAG = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uPlanetCenter;
uniform vec3 uRingColor;
uniform float uInner;
uniform float uOuter;
uniform float uPlanetRadius;
varying vec3 vLocal;
varying vec3 vWorldPos;

void main() {
  float r = length(vLocal.xy);
  float t = clamp((r - uInner) / max(uOuter - uInner, 1.0), 0.0, 1.0);
  float bands = 0.55 + 0.45 * sin(t * 48.0) * sin(t * 17.0 + 1.7);
  float gap1 = smoothstep(0.18, 0.2, t) * (1.0 - smoothstep(0.23, 0.25, t));
  float gap2 = smoothstep(0.51, 0.53, t) * (1.0 - smoothstep(0.56, 0.58, t));
  float gap3 = smoothstep(0.79, 0.805, t) * (1.0 - smoothstep(0.82, 0.84, t));
  float dens = bands * (1.0 - gap1) * (1.0 - gap2 * 0.85) * (1.0 - gap3);
  dens *= smoothstep(0.0, 0.04, t) * (1.0 - smoothstep(0.96, 1.0, t));

  vec3 p = vWorldPos - uPlanetCenter;
  float behind = step(dot(p, uSunDir), 0.0);
  float distAxis = length(cross(normalize(p), uSunDir)) * length(p);
  float shadow = mix(1.0, 0.18, behind * (1.0 - smoothstep(uPlanetRadius * 0.92, uPlanetRadius * 1.08, distAxis)));

  float ndotl = abs(dot(vec3(0.0, 0.0, 1.0), uSunDir));
  vec3 col = uRingColor * (0.35 + 0.65 * ndotl) * shadow;
  float alpha = dens * 0.72 * shadow;
  if (alpha < 0.02) discard;
  gl_FragColor = vec4(col, alpha);
}
`;

export class PlanetRenderer {
  readonly group: THREE.Group;

  private planet: PlanetDef;
  private roots: QuadNode[] = [];
  private terrainMat: THREE.MeshStandardMaterial;
  private sunLight: THREE.DirectionalLight;
  private hemiLight: THREE.HemisphereLight;
  private ambientLight: THREE.AmbientLight;

  private oceanMesh: THREE.Mesh | null = null;
  private atmosMesh: THREE.Mesh | null = null;
  private skyMesh: THREE.Mesh | null = null;
  private cloudMesh: THREE.Mesh | null = null;
  private ringMesh: THREE.Mesh | null = null;
  private launchpadGroup: THREE.Group | null = null;
  private beaconLight: THREE.PointLight | null = null;
  private beaconMat: THREE.MeshStandardMaterial | null = null;
  private ringMats: THREE.MeshStandardMaterial[] = [];

  private atmosUniforms: Record<string, THREE.IUniform> | null = null;
  private skyUniforms: Record<string, THREE.IUniform> | null = null;
  private cloudUniforms: Record<string, THREE.IUniform> | null = null;
  private oceanUniforms: Record<string, THREE.IUniform> | null = null;
  private ringUniforms: Record<string, THREE.IUniform> | null = null;

  constructor(planet: PlanetDef) {
    this.planet = planet;
    this.group = new THREE.Group();
    this.group.name = 'PlanetRenderer';

    this.terrainMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.88,
      metalness: 0.04,
      flatShading: false,
    });

    this.sunLight = new THREE.DirectionalLight(0xffffff, 2.15);
    this.hemiLight = new THREE.HemisphereLight(0x88aacc, 0x1a140c, 0.42);
    this.ambientLight = new THREE.AmbientLight(0x223344, 0.18);
    this.group.add(this.sunLight);
    this.group.add(this.sunLight.target);
    this.group.add(this.hemiLight);
    this.group.add(this.ambientLight);

    this.rebuildPlanet();
  }

  setPlanet(planet: PlanetDef): void {
    this.planet = planet;
    this.rebuildPlanet();
  }

  update(shipPos: Vec3, cameraWorldPos: Vec3, elapsedTime: number, dt: number): void {
    this.updateLod(shipPos);
    this.positionPatches(cameraWorldPos);

    const planetCam = {
      x: -cameraWorldPos.x,
      y: -cameraWorldPos.y,
      z: -cameraWorldPos.z,
    };

    if (this.oceanMesh) {
      this.oceanMesh.position.set(planetCam.x, planetCam.y, planetCam.z);
    }
    if (this.atmosMesh) {
      this.atmosMesh.position.set(planetCam.x, planetCam.y, planetCam.z);
      if (this.atmosUniforms) {
        this.atmosUniforms.uPlanetCenter.value.set(planetCam.x, planetCam.y, planetCam.z);
      }
    }
    if (this.cloudMesh) {
      this.cloudMesh.position.set(planetCam.x, planetCam.y, planetCam.z);
      if (this.cloudUniforms) {
        this.cloudUniforms.uPlanetCenter.value.set(planetCam.x, planetCam.y, planetCam.z);
        this.cloudUniforms.uTime.value = elapsedTime;
      }
    }
    if (this.ringMesh) {
      this.ringMesh.position.set(planetCam.x, planetCam.y, planetCam.z);
      if (this.ringUniforms) {
        this.ringUniforms.uPlanetCenter.value.set(planetCam.x, planetCam.y, planetCam.z);
      }
    }
    if (this.oceanUniforms) {
      this.oceanUniforms.uPlanetCenter.value.set(planetCam.x, planetCam.y, planetCam.z);
    }

    if (this.launchpadGroup) {
      const sample = samplePlanetTerrain(this.planet, this.planet.launchpadDir);
      const r = sample.collisionRadius;
      const lp = this.planet.launchpadDir;
      this.launchpadGroup.position.set(
        lp.x * r - cameraWorldPos.x,
        lp.y * r - cameraWorldPos.y,
        lp.z * r - cameraWorldPos.z
      );
    }

    const camR = hypot3(cameraWorldPos.x, cameraWorldPos.y, cameraWorldPos.z);
    const atmoTop = this.planet.radius + this.planet.atmosphereHeight;
    let inside = 0;
    if (this.planet.hasAtmosphere && this.planet.atmosphereHeight > 0) {
      inside = 1 - THREE.MathUtils.smoothstep(camR, this.planet.radius + 8, atmoTop);
    }
    const camDir = normalize3(cameraWorldPos.x, cameraWorldPos.y, cameraWorldPos.z);
    const sunDot = camDir.x * this.planet.sunDir.x + camDir.y * this.planet.sunDir.y + camDir.z * this.planet.sunDir.z;
    const dayFactor = THREE.MathUtils.clamp(sunDot * 0.5 + 0.55, 0.08, 1);

    if (this.skyMesh && this.skyUniforms) {
      this.skyMesh.visible = inside > 0.01;
      this.skyUniforms.uInside.value = inside;
      this.skyUniforms.uDayFactor.value = dayFactor;
    }

    const sun = this.planet.sunDir;
    this.sunLight.position.set(
      planetCam.x + sun.x * 8000,
      planetCam.y + sun.y * 8000,
      planetCam.z + sun.z * 8000
    );
    this.sunLight.target.position.set(planetCam.x, planetCam.y, planetCam.z);
    this.sunLight.target.updateMatrixWorld();
    this.sunLight.color.copy(makeColor(this.planet.palette.star));

    const skyBoost = this.planet.hasAtmosphere ? 0.22 + inside * 0.55 * dayFactor : 0.08;
    this.hemiLight.intensity = 0.18 + skyBoost;
    this.hemiLight.color.copy(makeColor(this.planet.atmosphereColor));
    this.ambientLight.intensity = 0.08 + inside * 0.22 * dayFactor;

    const pulse = 0.55 + 0.45 * Math.sin(elapsedTime * 3.4);
    if (this.beaconMat) {
      this.beaconMat.emissiveIntensity = 1.4 + pulse * 2.2;
    }
    if (this.beaconLight) {
      this.beaconLight.intensity = 4 + pulse * 8;
    }
    for (const mat of this.ringMats) {
      mat.emissiveIntensity = 1.1 + 0.35 * Math.sin(elapsedTime * 2.2);
    }

    void dt;
  }

  dispose(): void {
    this.clearLod();
    this.clearDecor();
    this.terrainMat.dispose();
    this.group.clear();
  }

  private rebuildPlanet(): void {
    this.clearLod();
    this.clearDecor();
    this.buildLodRoots();
    this.buildDecor();
    this.applySunUniforms();
  }

  private applySunUniforms(): void {
    const s = this.planet.sunDir;
    const setSun = (u: Record<string, THREE.IUniform> | null) => {
      if (u && u.uSunDir) u.uSunDir.value.set(s.x, s.y, s.z);
    };
    setSun(this.atmosUniforms);
    setSun(this.skyUniforms);
    setSun(this.cloudUniforms);
    setSun(this.oceanUniforms);
    setSun(this.ringUniforms);
  }

  private clearLod(): void {
    const walk = (node: QuadNode) => {
      if (node.children) {
        for (const c of node.children) walk(c);
      }
      if (node.mesh) {
        this.group.remove(node.mesh);
        node.mesh.geometry.dispose();
        node.mesh = null;
      }
    };
    for (const root of this.roots) walk(root);
    this.roots = [];
  }

  private clearDecor(): void {
    const drop = (obj: THREE.Object3D | null) => {
      if (!obj) return;
      this.group.remove(obj);
      disposeObject(obj);
    };
    drop(this.oceanMesh);
    drop(this.atmosMesh);
    drop(this.skyMesh);
    drop(this.cloudMesh);
    drop(this.ringMesh);
    drop(this.launchpadGroup);
    this.oceanMesh = null;
    this.atmosMesh = null;
    this.skyMesh = null;
    this.cloudMesh = null;
    this.ringMesh = null;
    this.launchpadGroup = null;
    this.beaconLight = null;
    this.beaconMat = null;
    this.ringMats = [];
    this.atmosUniforms = null;
    this.skyUniforms = null;
    this.cloudUniforms = null;
    this.oceanUniforms = null;
    this.ringUniforms = null;
  }

  private buildLodRoots(): void {
    this.roots = [];
    for (let face = 0; face < 6; face++) {
      const node = this.makeNode(face, -1, -1, 1, 1, 0);
      this.ensureMesh(node);
      this.roots.push(node);
    }
  }

  private makeNode(face: number, s0: number, t0: number, s1: number, t1: number, depth: number): QuadNode {
    const sm = (s0 + s1) * 0.5;
    const tm = (t0 + t1) * 0.5;
    const dir = cubeFaceDir(face, sm, tm);
    const sample = samplePlanetTerrain(this.planet, dir);
    const radius = sample.surfaceRadius;
    const corner = cubeFaceDir(face, s0, t0);
    const patchSize = dist3(
      { x: dir.x * radius, y: dir.y * radius, z: dir.z * radius },
      { x: corner.x * radius, y: corner.y * radius, z: corner.z * radius }
    ) * 2;
    return {
      face,
      s0,
      t0,
      s1,
      t1,
      depth,
      children: null,
      mesh: null,
      center: { x: dir.x * radius, y: dir.y * radius, z: dir.z * radius },
      radius,
      patchSize: Math.max(patchSize, 4),
    };
  }

  private updateLod(shipPos: Vec3): void {
    let splits = 0;
    let merges = 0;
    const visit = (node: QuadNode) => {
      const d = dist3(shipPos, node.center);
      if (node.children) {
        if (d > node.patchSize * MERGE_K && merges < MERGES_PER_FRAME) {
          this.mergeNode(node);
          merges++;
          return;
        }
        for (const child of node.children) visit(child);
        return;
      }
      const nearGround = d < this.planet.radius * 0.55;
      const maxDepth = nearGround ? MAX_DEPTH : Math.min(MAX_DEPTH, 4);
      if (node.depth < maxDepth && d < node.patchSize * SPLIT_K && splits < SPLITS_PER_FRAME) {
        this.splitNode(node);
        splits++;
        const kids = node.children as QuadNode[] | null;
        if (kids) {
          for (const child of kids) visit(child);
        }
      }
    };
    for (const root of this.roots) visit(root);
  }

  private splitNode(node: QuadNode): void {
    if (node.children) return;
    if (node.mesh) {
      this.group.remove(node.mesh);
      node.mesh.geometry.dispose();
      node.mesh = null;
    }
    const sm = (node.s0 + node.s1) * 0.5;
    const tm = (node.t0 + node.t1) * 0.5;
    const d = node.depth + 1;
    node.children = [
      this.makeNode(node.face, node.s0, node.t0, sm, tm, d),
      this.makeNode(node.face, sm, node.t0, node.s1, tm, d),
      this.makeNode(node.face, node.s0, tm, sm, node.t1, d),
      this.makeNode(node.face, sm, tm, node.s1, node.t1, d),
    ];
    for (const child of node.children) this.ensureMesh(child);
  }

  private mergeNode(node: QuadNode): void {
    if (!node.children) return;
    for (const child of node.children) {
      if (child.children) this.mergeNode(child);
      if (child.mesh) {
        this.group.remove(child.mesh);
        child.mesh.geometry.dispose();
        child.mesh = null;
      }
    }
    node.children = null;
    this.ensureMesh(node);
  }

  private ensureMesh(node: QuadNode): void {
    if (node.mesh) return;
    const geo = this.buildPatchGeometry(node);
    const mesh = new THREE.Mesh(geo, this.terrainMat);
    mesh.frustumCulled = true;
    mesh.matrixAutoUpdate = true;
    node.mesh = mesh;
    this.group.add(mesh);
  }

  private positionPatches(cameraWorldPos: Vec3): void {
    const walk = (node: QuadNode) => {
      if (node.children) {
        for (const c of node.children) walk(c);
        return;
      }
      if (node.mesh) {
        node.mesh.position.set(
          node.center.x - cameraWorldPos.x,
          node.center.y - cameraWorldPos.y,
          node.center.z - cameraWorldPos.z
        );
      }
    };
    for (const root of this.roots) walk(root);
  }

  private buildPatchGeometry(node: QuadNode): THREE.BufferGeometry {
    const n = GRID;
    const innerCount = n * n;
    const skirtCount = n * 4;
    const vertCount = innerCount + skirtCount;
    const positions = new Float32Array(vertCount * 3);
    const colors = new Float32Array(vertCount * 3);
    const normals = new Float32Array(vertCount * 3);
    const world = new Float32Array(innerCount * 3);

    const cx = node.center.x;
    const cy = node.center.y;
    const cz = node.center.z;

    for (let j = 0; j < n; j++) {
      const t = node.t0 + ((node.t1 - node.t0) * j) / (n - 1);
      for (let i = 0; i < n; i++) {
        const s = node.s0 + ((node.s1 - node.s0) * i) / (n - 1);
        const dir = cubeFaceDir(node.face, s, t);
        const sample = samplePlanetTerrain(this.planet, dir);
        const r = sample.surfaceRadius;
        const idx = j * n + i;
        const wx = dir.x * r;
        const wy = dir.y * r;
        const wz = dir.z * r;
        world[idx * 3] = wx;
        world[idx * 3 + 1] = wy;
        world[idx * 3 + 2] = wz;
        positions[idx * 3] = wx - cx;
        positions[idx * 3 + 1] = wy - cy;
        positions[idx * 3 + 2] = wz - cz;
        colors[idx * 3] = sample.color[0];
        colors[idx * 3 + 1] = sample.color[1];
        colors[idx * 3 + 2] = sample.color[2];
      }
    }

    const getW = (i: number, j: number, out: Vec3) => {
      const ii = Math.max(0, Math.min(n - 1, i));
      const jj = Math.max(0, Math.min(n - 1, j));
      const k = (jj * n + ii) * 3;
      out.x = world[k];
      out.y = world[k + 1];
      out.z = world[k + 2];
    };
    const a: Vec3 = { x: 0, y: 0, z: 0 };
    const b: Vec3 = { x: 0, y: 0, z: 0 };
    const c: Vec3 = { x: 0, y: 0, z: 0 };
    const d: Vec3 = { x: 0, y: 0, z: 0 };

    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        getW(i - 1, j, a);
        getW(i + 1, j, b);
        getW(i, j - 1, c);
        getW(i, j + 1, d);
        const tx = b.x - a.x;
        const ty = b.y - a.y;
        const tz = b.z - a.z;
        const bx = d.x - c.x;
        const by = d.y - c.y;
        const bz = d.z - c.z;
        let nx = ty * bz - tz * by;
        let ny = tz * bx - tx * bz;
        let nz = tx * by - ty * bx;
        const idx = j * n + i;
        const wx = world[idx * 3];
        const wy = world[idx * 3 + 1];
        const wz = world[idx * 3 + 2];
        if (nx * wx + ny * wy + nz * wz < 0) {
          nx = -nx;
          ny = -ny;
          nz = -nz;
        }
        const len = hypot3(nx, ny, nz) || 1;
        normals[idx * 3] = nx / len;
        normals[idx * 3 + 1] = ny / len;
        normals[idx * 3 + 2] = nz / len;
      }
    }

    const skirtDrop = Math.max(6, node.patchSize * SKIRT_FRAC);
    let skirtWrite = innerCount;
    const writeSkirt = (src: number) => {
      const wx = world[src * 3];
      const wy = world[src * 3 + 1];
      const wz = world[src * 3 + 2];
      const r = hypot3(wx, wy, wz) || 1;
      const scale = Math.max(0.2, (r - skirtDrop) / r);
      const k = skirtWrite;
      positions[k * 3] = wx * scale - cx;
      positions[k * 3 + 1] = wy * scale - cy;
      positions[k * 3 + 2] = wz * scale - cz;
      colors[k * 3] = colors[src * 3];
      colors[k * 3 + 1] = colors[src * 3 + 1];
      colors[k * 3 + 2] = colors[src * 3 + 2];
      normals[k * 3] = normals[src * 3];
      normals[k * 3 + 1] = normals[src * 3 + 1];
      normals[k * 3 + 2] = normals[src * 3 + 2];
      skirtWrite++;
      return k;
    };

    const skirtIndex: number[][] = [[], [], [], []];
    for (let i = 0; i < n; i++) skirtIndex[0].push(writeSkirt(i));
    for (let j = 0; j < n; j++) skirtIndex[1].push(writeSkirt(j * n + (n - 1)));
    for (let i = n - 1; i >= 0; i--) skirtIndex[2].push(writeSkirt((n - 1) * n + i));
    for (let j = n - 1; j >= 0; j--) skirtIndex[3].push(writeSkirt(j * n));

    const indices: number[] = [];
    for (let j = 0; j < n - 1; j++) {
      for (let i = 0; i < n - 1; i++) {
        const i00 = j * n + i;
        const i10 = j * n + i + 1;
        const i01 = (j + 1) * n + i;
        const i11 = (j + 1) * n + i + 1;
        indices.push(i00, i10, i01, i10, i11, i01);
      }
    }

    const addSkirtQuads = (edge: number[], skirts: number[]) => {
      for (let i = 0; i < edge.length - 1; i++) {
        const a0 = edge[i];
        const a1 = edge[i + 1];
        const b0 = skirts[i];
        const b1 = skirts[i + 1];
        indices.push(a0, a1, b0, a1, b1, b0);
      }
    };
    const edge0: number[] = [];
    const edge1: number[] = [];
    const edge2: number[] = [];
    const edge3: number[] = [];
    for (let i = 0; i < n; i++) edge0.push(i);
    for (let j = 0; j < n; j++) edge1.push(j * n + (n - 1));
    for (let i = n - 1; i >= 0; i--) edge2.push((n - 1) * n + i);
    for (let j = n - 1; j >= 0; j--) edge3.push(j * n);
    addSkirtQuads(edge0, skirtIndex[0]);
    addSkirtQuads(edge1, skirtIndex[1]);
    addSkirtQuads(edge2, skirtIndex[2]);
    addSkirtQuads(edge3, skirtIndex[3]);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.setIndex(indices);
    geo.computeBoundingSphere();
    return geo;
  }

  private buildDecor(): void {
    const p = this.planet;
    const segs = 96;

    if (p.hasOcean) {
      const oceanR = p.radius + p.seaLevel;
      const geo = new THREE.SphereGeometry(oceanR, segs, segs / 2);
      this.oceanUniforms = {
        uSunDir: { value: new THREE.Vector3() },
        uPlanetCenter: { value: new THREE.Vector3() },
        uOceanColor: { value: makeColor(p.palette.ocean) },
        uDeepColor: { value: makeColor(p.palette.deep) },
      };
      const mat = new THREE.ShaderMaterial({
        uniforms: this.oceanUniforms,
        vertexShader: OCEAN_VERT,
        fragmentShader: OCEAN_FRAG,
        transparent: true,
        depthWrite: false,
      });
      this.oceanMesh = new THREE.Mesh(geo, mat);
      this.oceanMesh.renderOrder = 1;
      this.group.add(this.oceanMesh);
    }

    if (p.hasAtmosphere && p.atmosphereHeight > 0) {
      const atmoR = p.radius + p.atmosphereHeight * 1.18;
      this.atmosUniforms = {
        uSunDir: { value: new THREE.Vector3() },
        uPlanetCenter: { value: new THREE.Vector3() },
        uAtmoColor: { value: makeColor(p.atmosphereColor) },
        uSunsetColor: { value: makeColor(p.sunsetColor) },
        uRadius: { value: p.radius },
        uAtmoRadius: { value: atmoR },
        uDensity: { value: Math.min(2.2, p.atmosphereDensity) },
      };
      const mat = new THREE.ShaderMaterial({
        uniforms: this.atmosUniforms,
        vertexShader: ATMOS_VERT,
        fragmentShader: ATMOS_FRAG,
        side: THREE.BackSide,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      this.atmosMesh = new THREE.Mesh(new THREE.SphereGeometry(atmoR, 64, 48), mat);
      this.atmosMesh.renderOrder = 3;
      this.group.add(this.atmosMesh);

      this.skyUniforms = {
        uSunDir: { value: new THREE.Vector3() },
        uAtmoColor: { value: makeColor(p.atmosphereColor) },
        uSunsetColor: { value: makeColor(p.sunsetColor) },
        uInside: { value: 0 },
        uDayFactor: { value: 1 },
      };
      const skyMat = new THREE.ShaderMaterial({
        uniforms: this.skyUniforms,
        vertexShader: SKY_VERT,
        fragmentShader: SKY_FRAG,
        side: THREE.BackSide,
        transparent: true,
        depthWrite: false,
        depthTest: false,
      });
      this.skyMesh = new THREE.Mesh(new THREE.SphereGeometry(80, 32, 24), skyMat);
      this.skyMesh.renderOrder = -2;
      this.skyMesh.frustumCulled = false;
      this.group.add(this.skyMesh);

      if (p.cloudCoverage > 0) {
        const cloudR = p.radius + p.atmosphereHeight * 0.34;
        this.cloudUniforms = {
          uSunDir: { value: new THREE.Vector3() },
          uPlanetCenter: { value: new THREE.Vector3() },
          uCloudColor: { value: makeColor(p.palette.clouds) },
          uCoverage: { value: p.cloudCoverage },
          uTime: { value: 0 },
          uSeed: { value: p.seed },
        };
        const cloudMat = new THREE.ShaderMaterial({
          uniforms: this.cloudUniforms,
          vertexShader: CLOUD_VERT,
          fragmentShader: CLOUD_FRAG,
          transparent: true,
          depthWrite: false,
          side: THREE.DoubleSide,
        });
        this.cloudMesh = new THREE.Mesh(new THREE.SphereGeometry(cloudR, 72, 48), cloudMat);
        this.cloudMesh.renderOrder = 2;
        this.group.add(this.cloudMesh);
      }
    }

    if (p.hasRings) {
      const inner = p.radius * p.ringInnerRatio;
      const outer = p.radius * p.ringOuterRatio;
      this.ringUniforms = {
        uSunDir: { value: new THREE.Vector3() },
        uPlanetCenter: { value: new THREE.Vector3() },
        uRingColor: { value: makeColor(p.ringColor) },
        uInner: { value: inner },
        uOuter: { value: outer },
        uPlanetRadius: { value: p.radius },
      };
      const ringMat = new THREE.ShaderMaterial({
        uniforms: this.ringUniforms,
        vertexShader: RING_VERT,
        fragmentShader: RING_FRAG,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const ringGeo = new THREE.RingGeometry(inner, outer, 160, 8);
      this.ringMesh = new THREE.Mesh(ringGeo, ringMat);
      this.ringMesh.rotation.x = Math.PI / 2;
      this.ringMesh.renderOrder = 2;
      this.group.add(this.ringMesh);
    }

    if (p.landable) {
      this.launchpadGroup = this.buildLaunchpad();
      this.group.add(this.launchpadGroup);
    }
  }

  private buildLaunchpad(): THREE.Group {
    const g = new THREE.Group();
    const metal = new THREE.MeshStandardMaterial({
      color: 0x8a9098,
      metalness: 0.82,
      roughness: 0.32,
    });
    const dark = new THREE.MeshStandardMaterial({
      color: 0x2a3038,
      metalness: 0.7,
      roughness: 0.4,
    });
    const cyan = new THREE.MeshStandardMaterial({
      color: 0x38e8ff,
      emissive: 0x38e8ff,
      emissiveIntensity: 1.4,
      metalness: 0.2,
      roughness: 0.35,
    });
    this.ringMats.push(cyan);

    const pad = new THREE.Mesh(new THREE.CylinderGeometry(19, 19.4, 0.55, 8), metal);
    pad.position.y = 0.28;
    g.add(pad);

    const inset = new THREE.Mesh(new THREE.CylinderGeometry(15.2, 15.2, 0.12, 8), dark);
    inset.position.y = 0.58;
    g.add(inset);

    const ring = new THREE.Mesh(new THREE.TorusGeometry(18.4, 0.22, 8, 32), cyan);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.62;
    g.add(ring);

    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
      const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.38, 10, 8), cyan);
      lamp.position.set(Math.cos(a) * 18.4, 0.85, Math.sin(a) * 18.4);
      g.add(lamp);
    }

    const chevronMat = new THREE.MeshStandardMaterial({
      color: 0xd8e4ee,
      emissive: 0x224455,
      emissiveIntensity: 0.35,
      metalness: 0.4,
      roughness: 0.45,
    });
    for (let i = 0; i < 4; i++) {
      const chev = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.06, 0.55), chevronMat);
      chev.position.set(0, 0.66, -4.5 + i * 2.4);
      chev.rotation.y = 0;
      g.add(chev);
      const left = chev.clone();
      left.position.set(-1.5, 0.66, -4.2 + i * 2.4);
      left.rotation.y = 0.55;
      g.add(left);
      const right = chev.clone();
      right.position.set(1.5, 0.66, -4.2 + i * 2.4);
      right.rotation.y = -0.55;
      g.add(right);
    }

    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.28, 9.5, 8), metal);
    mast.position.set(16.6, 5.1, 0);
    g.add(mast);

    this.beaconMat = new THREE.MeshStandardMaterial({
      color: 0x7af6ff,
      emissive: 0x38e8ff,
      emissiveIntensity: 2.4,
      roughness: 0.25,
      metalness: 0.1,
    });
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.55, 12, 10), this.beaconMat);
    beacon.position.set(16.6, 10.1, 0);
    g.add(beacon);

    this.beaconLight = new THREE.PointLight(0x38e8ff, 8, 90, 2);
    this.beaconLight.position.set(16.6, 10.1, 0);
    g.add(this.beaconLight);

    const up = new THREE.Vector3(this.planet.launchpadDir.x, this.planet.launchpadDir.y, this.planet.launchpadDir.z);
    g.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), up.normalize());
    return g;
  }
}
