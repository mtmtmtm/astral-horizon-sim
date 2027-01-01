import * as THREE from 'three';
import {
  createDefaultBlueprint,
  sanitizeBlueprint,
  type BlockShipBlueprint,
} from '../core/blockShip.ts';
import { SHIP_CONSTANTS } from '../core/constants.ts';
import type { CameraMode, JumpState, ShipState, Vec3 } from '../core/types.ts';
import { assembleBlockShip, type AssembledBlockShip } from './blocks/BlockShipAssembler.ts';
import { SHIP_SOCKETS } from './modular/sockets.ts';
import {
  PartBatch,
  v3,
  type HullMaterials,
  type PartOptions,
  type Triple,
} from './shipParts.ts';
import {
  BridgeDisplay,
  createCanopyGlareTexture,
  createContactShadowTexture,
  createGlowTexture,
  createReflectionEnvironment,
  createSurfaceMaps,
  type BridgeDisplayKind,
  type SurfaceMaps,
} from './shipTextures.ts';

const { clamp, lerp, smoothstep } = THREE.MathUtils;
const TAU = Math.PI * 2;

function disposeTree(
  root: THREE.Object3D,
  keepMaterials?: ReadonlySet<THREE.Material>,
  keepGeometries?: ReadonlySet<THREE.BufferGeometry>
): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry && !(obj as THREE.Sprite).isSprite && !keepGeometries?.has(mesh.geometry)) {
      geometries.add(mesh.geometry);
    }
    if (mesh.material) {
      for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        if (!keepMaterials?.has(m)) materials.add(m);
      }
    }
    if (obj instanceof THREE.InstancedMesh) obj.dispose();
    const light = obj as THREE.Light;
    if (light.isLight && obj.parent === root) light.dispose();
  });
  for (const m of materials) {
    for (const value of Object.values(m)) {
      if (value instanceof THREE.Texture) textures.add(value);
    }
    m.dispose();
  }
  for (const g of geometries) g.dispose();
  // Canopy glass borrows the hull's environment during blueprint swaps.
  for (const shared of keepMaterials ?? []) {
    if (shared instanceof THREE.MeshStandardMaterial && shared.envMap) textures.delete(shared.envMap);
  }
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
    float fade = pow(clamp(1.0 - vT, 0.0, 1.0), uFall) * smoothstep(0.0, 0.015, vT + 0.006);
    float n = vnoise(vec2(vAngle * 2.2 + uSeed, vT * 7.0 - uTime * 17.0));
    float turbulence = mix(1.0, 0.55 + 0.9 * n, smoothstep(0.04, 0.8, vT));
    float beads = uDiamonds > 0.0 ? 0.35 + 1.5 * pow(abs(cos(vT * uDiamonds * PI)), 5.0) : 1.0;
    vec3 col = mix(uHot, uCool, smoothstep(0.0, 0.55, vT + (1.0 - facing) * 0.35));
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
    this.mesh.frustumCulled = false;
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
    float a = pow(facing, 1.8) * fade * uPower * mix(1.0, 0.04, vEndOn * vEndOn);
    gl_FragColor = vec4(uHot * a, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export const SHIP_SPOTLIGHT_UNIFORMS = {
  uShipSpotPos: { value: [v3(0, 0, 0), v3(0, 0, 0)] },
  uShipSpotDir: { value: [v3(0, -1, 0), v3(0, -1, 0)] },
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
    float falloff = (1.0 - range * range) / (1.0 + pow(d / 90.0, 1.6));
    float ndl = dot(n, l);
    sum += uShipSpotCone[i].z * cone * falloff * smoothstep(-0.12, 0.1, ndl) * (0.3 + 0.7 * max(ndl, 0.0));
  }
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
    float wrapAng = abs(ang) * 3.4;
    float streak = vnoise(vec2(wrapAng * 2.2, along * 0.55 + uTime * 11.0));
    float fine = vnoise(vec2(wrapAng * 6.5, along * 1.4 + uTime * 23.0));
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

const RING_RADIUS = 2.25;
const SUB_ENGINE_TRIM = 0.14;
const BELLY_Y = SHIP_SOCKETS.BELLY_Y;

const SPOT_COLOR = 0xffe4bd;
const SPOT_RANGE = 420;
const SPOT_DECAY = 1.35;
const SPOT_PENUMBRA = 0.55;
const NOSE_SPOT = { pos: v3(0, -0.12, -6.5), dir: v3(0, -0.469, -0.883), angle: 0.72, surfacePower: 1.65 };
const BELLY_SPOT = { pos: v3(0, BELLY_Y - 0.3, -1), dir: v3(0, -0.993, -0.12), angle: 0.95, surfacePower: 0.95 };

export const COCKPIT_EYE = SHIP_SOCKETS.COCKPIT_EYE;

const TINT = {
  steel: 0x9aa6b2,
  slate: 0x66727e,
  dark: 0x3b434c,
  orange: 0xe2672a,
} as const;

interface SubEngine {
  pivot: THREE.Group;
  front: boolean;
  outer: Plume;
  mid: Plume;
  core: Plume;
  halo: THREE.Sprite;
}

function createSpotLight(angle: number): THREE.SpotLight {
  return new THREE.SpotLight(SPOT_COLOR, 0, SPOT_RANGE, angle, SPOT_PENUMBRA, SPOT_DECAY);
}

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
  private readonly blockRoot = new THREE.Group();
  private readonly canopy = new THREE.Group();
  private readonly colliderRoot = new THREE.Group();
  private readonly dynamicVfxRoot = new THREE.Group();

  private readonly time: THREE.IUniform<number> = { value: 0 };
  private readonly spin: THREE.IUniform<number> = { value: 0 };
  private readonly jumpLevel: THREE.IUniform<number> = { value: 0 };
  private readonly charge: THREE.IUniform<number> = { value: 0 };
  private readonly mats: HullMaterials;
  private readonly sharedMaterials: Set<THREE.Material>;
  private readonly sharedGeometries: Set<THREE.BufferGeometry>;
  private readonly plumeGeometry: THREE.BufferGeometry;
  private readonly conductorMat: THREE.ShaderMaterial;
  private readonly membraneMat: THREE.ShaderMaterial;

  private readonly contactShadow = new THREE.Mesh(
    new THREE.PlaneGeometry(22, 22).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({
      color: 0x070a10,
      transparent: true,
      depthWrite: false,
      map: createContactShadowTexture(22, SHIP_CONSTANTS.REAR_AXLE),
    })
  );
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
  private readonly subColors = {
    outerHot: new THREE.Color(),
    outerCool: new THREE.Color(),
    midHot: new THREE.Color(),
    midCool: new THREE.Color(),
    coreCool: new THREE.Color(),
  };
  private subTrim = 0;
  private subRetro = 0;

  private readonly jumpFields: Array<{ group: THREE.Group; membrane: THREE.Mesh; halo: THREE.Sprite; rotor: THREE.Group }> = [];
  private readonly coreMat = new THREE.MeshBasicMaterial({ color: 0x000000 });
  private readonly ringCoilMat: THREE.MeshStandardMaterial;
  private readonly driveCyan = new THREE.Color(0x5fd8ff);
  private readonly driveViolet = new THREE.Color(0x7a3cff);

  private rig!: AssembledBlockShip;
  private currentBlueprint: BlockShipBlueprint;
  private gearCompression = 0;
  private gearCompressionVel = 0;

  private readonly strobes: THREE.Sprite[] = [];
  private readonly noseSpot = createSpotLight(NOSE_SPOT.angle);
  private readonly bellySpot = createSpotLight(BELLY_SPOT.angle);
  private readonly spotLensMat = new THREE.MeshBasicMaterial({ color: 0x000000 });
  private readonly spotBeams: Array<{ mesh: THREE.Mesh; power: THREE.IUniform<number>; strength: number }> = [];
  private readonly spotHalos: THREE.Sprite[] = [];
  private spotLevel = 0;

  private readonly shockGroup = new THREE.Group();
  private readonly shockHeat: THREE.IUniform<number> = { value: 0 };
  private readonly shockWind: THREE.IUniform<THREE.Vector3> = { value: v3(0, -0.45, -0.89) };

  private readonly cockpitFloodlight = createSpotLight(NOSE_SPOT.angle);
  private readonly cockpitBellySpot = createSpotLight(BELLY_SPOT.angle);
  private readonly cockpitGlow = new THREE.PointLight(0x59dcff, 0.5, 4, 1.6);
  private readonly cockpitDome = new THREE.PointLight(0xffc48a, 0.35, 4, 1.6);
  private readonly displays: BridgeDisplay[] = [];
  private readonly statusLeds: THREE.MeshBasicMaterial[] = [];
  private lastDisplayDraw = -Infinity;

  private lastTime: number | null = null;
  private readonly tmpA = v3(0, 0, 0);
  private readonly tmpQ = new THREE.Quaternion();
  private readonly up = v3(0, 1, 0);

  constructor(initialBlueprint?: Partial<BlockShipBlueprint>) {
    this.currentBlueprint = sanitizeBlueprint(initialBlueprint ?? createDefaultBlueprint());
    this.group = new THREE.Group();
    this.group.name = 'ShipExterior';
    this.cockpitGroup = new THREE.Group();
    this.cockpitGroup.name = 'ShipCockpit';
    this.cockpitGroup.visible = false;
    this.group.add(this.hull, this.contactShadow);
    this.hull.add(this.blockRoot, this.canopy, this.colliderRoot, this.dynamicVfxRoot);

    this.mats = this.createMaterials();
    this.coilMat = this.mats.cyan.clone();
    this.subCoilMat = this.mats.cyan.clone();
    this.gimbalMat = this.mats.cyan.clone();
    this.ringCoilMat = this.mats.cyan.clone();

    this.conductorMat = new THREE.ShaderMaterial({
      uniforms: { uTime: this.time, uJump: this.jumpLevel, uSpin: this.spin, uCharge: this.charge },
      vertexShader: SURFACE_VERTEX,
      fragmentShader: RING_FRAGMENT,
    });
    this.membraneMat = additiveShader(
      { uTime: this.time, uJump: this.jumpLevel, uSpin: this.spin },
      SURFACE_VERTEX,
      MEMBRANE_FRAGMENT
    );

    this.sharedMaterials = new Set<THREE.Material>([
      this.mats.armor,
      this.mats.mech,
      this.mats.thermal,
      this.mats.metal,
      this.mats.chrome,
      this.mats.void,
      this.mats.cyan,
      this.mats.vent,
      this.mats.warm,
      this.coilMat,
      this.subCoilMat,
      this.gimbalMat,
      this.ringCoilMat,
      this.throatMat,
      this.subThroatMat,
      this.coreMat,
      this.spotLensMat,
      this.conductorMat,
      this.membraneMat,
    ]);

    this.plumeGeometry = new THREE.CylinderGeometry(1, 1, 1, 24, 24, true);
    this.plumeGeometry.translate(0, 0.5, 0);
    this.sharedGeometries = new Set<THREE.BufferGeometry>([this.plumeGeometry]);

    this.hull.add(this.engineLight, this.subLight);
    mountSpotLight(this.noseSpot, NOSE_SPOT, this.hull);
    mountSpotLight(this.bellySpot, BELLY_SPOT, this.hull);
    this.buildShockwave();
    this.buildCockpit();

    this.rebuildFromBlueprint(this.currentBlueprint);
  }

  getBlueprint(): BlockShipBlueprint {
    return this.currentBlueprint;
  }

  getCockpitEye(): THREE.Vector3 {
    return this.rig ? this.rig.cockpitEye : COCKPIT_EYE;
  }

  getVerticalOffset(): number {
    return this.rig ? this.rig.verticalOffset : 0;
  }

  /** Returns the invisible 1.6m snap collider boxes for Hangar 3D face-picking. */
  getBlockColliders(): THREE.Mesh[] {
    return this.rig ? this.rig.colliders : [];
  }

  triggerTouchdownCompression(impactSpeed: number): void {
    const impulse = clamp(0.28 + impactSpeed / 12, 0.28, 1.0);
    this.gearCompressionVel = Math.max(this.gearCompressionVel, impulse * 6.5);
  }

  /**
   * Rebuilds the entire 3D spacecraft from any player-constructed BlockShipBlueprint
   * in a single frame with zero memory leaks.
   */
  rebuildFromBlueprint(rawBlueprint: Partial<BlockShipBlueprint>): void {
    this.currentBlueprint = sanitizeBlueprint(rawBlueprint);

    disposeTree(this.blockRoot, this.sharedMaterials, this.sharedGeometries);
    disposeTree(this.canopy, this.sharedMaterials, this.sharedGeometries);
    disposeTree(this.dynamicVfxRoot, this.sharedMaterials, this.sharedGeometries);
    this.blockRoot.clear();
    this.canopy.clear();
    this.colliderRoot.clear();
    this.dynamicVfxRoot.clear();

    this.enginePlumes.length = 0;
    this.subEngines.length = 0;
    this.jumpFields.length = 0;
    this.strobes.length = 0;
    this.spotBeams.length = 0;
    this.spotHalos.length = 0;

    this.rig = assembleBlockShip(
      this.currentBlueprint,
      this.blockRoot,
      this.canopy,
      this.colliderRoot,
      this.mats,
      {
        coilMat: this.coilMat,
        ringCoilMat: this.ringCoilMat,
        gimbalMat: this.gimbalMat,
        subCoilMat: this.subCoilMat,
        subThroatMat: this.subThroatMat,
        throatMat: this.throatMat,
        coreMat: this.coreMat,
        spotLensMat: this.spotLensMat,
      }
    );

    for (const root of [this.blockRoot, this.canopy]) {
      root.traverse(obj => {
        if (obj instanceof THREE.Mesh && obj.material instanceof THREE.MeshStandardMaterial) {
          obj.castShadow = !obj.material.transparent;
          obj.receiveShadow = true;
        }
      });
    }

    // 1. Attach main fusion drive plumes to every placed Furnace Main Drive block
    let seed = 0;
    const nozzles =
      this.rig.mainNozzles.length > 0
        ? this.rig.mainNozzles
        : [{ pos: v3(0, 0, 4.2), dir: v3(0, 0, 1) }];

    for (const n of nozzles) {
      const outer = this.plume(
        { hot: new THREE.Color(0.5, 1.5, 2.3), cool: new THREE.Color(0.08, 0.32, 1.3), tip: 0.3, bulge: 0.28, soft: 1.7, fall: 1.5 },
        seed++,
        this.dynamicVfxRoot
      );
      const mid = this.plume(
        { hot: new THREE.Color(1.1, 2.1, 2.6), cool: new THREE.Color(0.18, 0.75, 1.9), tip: 0.12, soft: 1.3, fall: 1.4 },
        seed++,
        this.dynamicVfxRoot
      );
      const core = this.plume(
        { hot: new THREE.Color(2.5, 2.8, 3), cool: new THREE.Color(0.9, 1.7, 2.5), tip: 0.25, soft: 0.8, fall: 1.1, diamonds: 6 },
        seed++,
        this.dynamicVfxRoot
      );
      for (const p of [outer, mid, core]) {
        p.mesh.position.copy(n.pos);
        p.setDirection(n.dir);
      }
      const halo = this.glow(0x6fdcff, 2.4, [n.pos.x, n.pos.y, n.pos.z + 0.15], this.dynamicVfxRoot);
      this.enginePlumes.push({ outer, mid, core, halo });
    }
    const avgNozzle = nozzles[0].pos;
    this.engineLight.position.set(avgNozzle.x, avgNozzle.y, avgNozzle.z + 1.5);

    // 2. Attach 360-degree vectoring plumes to every placed Vector Pod block
    let subSeed = 31;
    const c = this.subColors;
    for (const { pivot, front } of this.rig.subEnginePivots) {
      const outer = this.plume({ hot: c.outerHot, cool: c.outerCool, tip: 0.35, bulge: 0.2, soft: 1.7, fall: 1.5 }, subSeed++, pivot);
      const mid = this.plume({ hot: c.midHot, cool: c.midCool, tip: 0.15, soft: 1.3, fall: 1.4 }, subSeed++, pivot);
      const core = this.plume({ hot: new THREE.Color(2.5, 2.8, 3), cool: c.coreCool, tip: 0.25, soft: 0.8, fall: 1.1, diamonds: 6 }, subSeed++, pivot);
      for (const p of [outer, mid, core]) {
        p.mesh.position.z = p === outer ? 1.12 : 0.72;
        p.setDirection(v3(0, 0, 1));
      }
      const halo = this.glow(0x9fe4ff, 1.0, [0, 0, 1.2], pivot);
      this.subEngines.push({ pivot, front, outer, mid, core, halo });
    }

    // 3. Attach Jump-Drive conductor ring & warp lensing membrane to every Jump Ring block
    for (const jr of this.rig.jumpRings) {
      const field = new THREE.Group();
      field.position.copy(jr.center);
      const conductor = new THREE.Mesh(new THREE.TorusGeometry(RING_RADIUS, 0.055, 10, 72), this.conductorMat);
      const membrane = new THREE.Mesh(new THREE.RingGeometry(0.3, RING_RADIUS, 48, 4), this.membraneMat);
      field.add(conductor, membrane);
      this.dynamicVfxRoot.add(field);
      const halo = this.glow(0x5fd8ff, 7.6, [jr.center.x, jr.center.y, jr.center.z + 0.18], this.dynamicVfxRoot);
      this.jumpFields.push({ group: field, membrane, halo, rotor: jr.rotor });
    }

    // 4. Attach strobes to placed tail fins
    for (const pos of this.rig.strobes) {
      this.strobes.push(this.glow(0xf2f6ff, 1.6, pos, this.dynamicVfxRoot));
    }

    // 5. Attach volumetric spotlight beams to placed cockpit headlamps
    this.buildDynamicSpotlightBeams();
  }

  update(ship: ShipState, cameraWorldPos: Vec3, cameraMode: CameraMode, elapsedTime: number, jump?: JumpState): void {
    this.group.position.set(
      ship.position.x - cameraWorldPos.x,
      ship.position.y - cameraWorldPos.y,
      ship.position.z - cameraWorldPos.z
    );
    this.group.quaternion.set(ship.orientation.x, ship.orientation.y, ship.orientation.z, ship.orientation.w);

    const cockpit = cameraMode === 'COCKPIT';
    // The flight deck has its own camera-relative mount. Freeform hull
    // blocks can extend across the pilot's eye and obscure the windscreen.
    this.hull.visible = !cockpit;
    this.engineLight.visible = this.subLight.visible = !cockpit;
    this.noseSpot.visible = this.bellySpot.visible = !cockpit;
    this.cockpitGroup.visible = cockpit;

    const dt = this.lastTime === null ? 0 : clamp(elapsedTime - this.lastTime, 0, 0.1);
    this.lastTime = elapsedTime;

    const jumpLevel = this.computeJumpLevel(jump);
    this.time.value = elapsedTime % 1000;
    this.jumpLevel.value = jumpLevel;
    this.charge.value =
      !jump || jump.phase === 'IDLE' ? 0 : jump.phase === 'CHARGING' ? clamp(jump.phaseProgress, 0, 1) : jumpLevel;
    this.spin.value = (this.spin.value + dt * (0.45 + jumpLevel * 24)) % (TAU * 100);

    const throttle = clamp(ship.throttle, 0, 1);
    const sub = clamp(ship.subEngineThrottle, 0, 1);
    for (const fan of this.rig.impellers) {
      fan.rotation.y = (fan.rotation.y + dt * (1.4 + throttle * 13 + sub * 21)) % TAU;
    }
    this.updateSpotlights(ship, dt);

    if (cockpit) {
      this.updateCockpit(ship, throttle, Math.max(sub, clamp(ship.vtolThrottle, 0, 1)), jumpLevel, elapsedTime);
    }

    this.updateEngines(throttle, jumpLevel, elapsedTime);
    this.updateSubEngines(ship, sub, elapsedTime, dt);

    // Live spring-damper touchdown oleo compression
    const restCompression = ship.landed ? 0.18 : 0;
    const accel = (restCompression - this.gearCompression) * 48 - this.gearCompressionVel * 9.5;
    this.gearCompressionVel += accel * dt;
    this.gearCompression = clamp(this.gearCompression + this.gearCompressionVel * dt, 0, 1);

    this.rig.poseGear(ship.gearProgress, ship.gearMode, ship.wheelAngle, this.gearCompression);
    this.rig.poseWings(ship.wingProgress);
    this.rig.poseAirbrakes(ship.airbrakeProgress);

    this.contactShadow.visible = ship.altitudeAGL < 8 && ship.gearDeployed;
    if (this.contactShadow.visible) {
      const normal = this.tmpA.copy(ship.surfaceNormal).applyQuaternion(this.tmpQ.copy(this.group.quaternion).invert());
      const shadow = this.contactShadow;
      shadow.quaternion.setFromUnitVectors(this.up, normal);
      const clearance =
        ship.gearMode === 'WHEELS'
          ? SHIP_CONSTANTS.WHEEL_RADIUS +
            (SHIP_CONSTANTS.GEAR_HEIGHT - SHIP_CONSTANTS.WHEEL_RADIUS) * normal.y -
            SHIP_CONSTANTS.REAR_AXLE * normal.z
          : SHIP_CONSTANTS.GEAR_HEIGHT;
      shadow.position.copy(normal).multiplyScalar(0.085 - clearance - ship.altitudeAGL);
      shadow.material.opacity = 0.88 * (1 - smoothstep(ship.altitudeAGL, 0, 8));
    }

    this.updateShockwave(ship);
    this.updateAmbientSystems(jumpLevel, elapsedTime);
  }

  dispose(): void {
    for (const spot of SHIP_SPOTLIGHT_UNIFORMS.uShipSpotCone.value) spot.z = 0;
    disposeTree(this.group);
    disposeTree(this.cockpitGroup);
    for (const d of this.displays) d.dispose();
    this.glowTexture.dispose();
    this.group.clear();
    this.cockpitGroup.clear();
  }

  // -------------------------------------------------------------------------
  // Per-frame updates
  // -------------------------------------------------------------------------

  private computeJumpLevel(jump: JumpState | undefined): number {
    if (!jump || jump.phase === 'IDLE') return 0;
    const p = clamp(jump.phaseProgress, 0, 1);
    if (jump.phase === 'CHARGING') return p * (0.25 + 0.75 * p);
    return Math.max(jump.phase === 'JUMPING' ? 1 : 1 - p, clamp(jump.tunnelIntensity, 0, 1));
  }

  private updateEngines(throttle: number, jump: number, t: number): void {
    const drive = Math.max(throttle, jump * 0.85);
    this.enginePlumes.forEach((e, i) => {
      const flicker = 0.93 + 0.05 * Math.sin(t * 43 + i * 1.9) + 0.03 * Math.sin(t * 91 + i * 4.1);
      const on = smoothstep(drive, 0.005, 0.12);
      const len = (1.6 + drive * 7.6) * flicker;
      e.outer.set(on * (0.1 + drive * 0.2), len, 0.72 + drive * 0.14);
      e.mid.set(on * (0.14 + drive * 0.26), len * 0.73, 0.52);
      e.core.set(on * (0.3 + drive * 0.55) * flicker, len * 0.64, 0.3);
      e.halo.material.opacity = 0.05 + drive * 0.16 * flicker;
      e.halo.scale.setScalar(2.1 + drive * 2.0);
    });
    const throat = 0.35 + drive * 1.7;
    this.throatMat.color.setRGB(0.28 * throat, 0.85 * throat, 1.1 * throat);
    this.coilMat.emissiveIntensity = 0.52 + drive * 1.05;
    this.engineLight.intensity = 0.85 + drive * 8 + jump * 9;
    this.engineLight.color.copy(this.driveCyan).lerp(this.driveViolet, jump * 0.7);
  }

  private updateSubEngines(ship: ShipState, power: number, t: number, dt: number): void {
    const angle = ship.subEngineAngle;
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
      const length = (0.75 + power * 3.2) * flicker;
      e.outer.set(on * (0.14 + power * 0.26), length, 0.34 + power * 0.06);
      e.mid.set(on * (0.16 + power * 0.28), length * 0.7, 0.24);
      e.core.set(on * (0.3 + power * 0.6) * flicker, length * 0.72, 0.14);
      e.halo.material.opacity = on * (0.05 + power * 0.2) * flicker;
      e.halo.material.color.setRGB(lerp(0.4, 1, retro), lerp(0.85, 0.68, retro), lerp(1, 0.32, retro));
      e.halo.scale.setScalar(1 + power * 1.1);
    });

    const lit = smoothstep(power, 0.02, 0.12);
    const throat = 0.1 + lit * (0.55 + power * 1.4);
    this.subThroatMat.color.setRGB(
      lerp(0.55, 1.6, retro) * throat,
      lerp(0.9, 0.85, retro) * throat,
      lerp(1.15, 0.45, retro) * throat
    );
    this.subCoilMat.emissive.setRGB(lerp(0.22, 1, retro), lerp(0.86, 0.56, retro), lerp(1, 0.16, retro));
    this.subCoilMat.emissiveIntensity = 0.25 + lit * (0.65 + power * 0.9);
    this.gimbalMat.emissiveIntensity = 0.86 + 0.18 * Math.sin(t * 2.1) + power * 0.62;
    this.subLight.intensity = power * 11;
    this.subLight.color.setRGB(lerp(0.35, 1, retro), lerp(0.72, 0.55, retro), lerp(1, 0.22, retro));
    this.subLight.position.set(0, -Math.sin(angle) * 2.6, 0.2 + Math.cos(angle) * 6.5);
  }

  private updateShockwave(ship: ShipState): void {
    const heat = clamp(ship.reentryHeat, 0, 1);
    this.shockGroup.visible = !this.cockpitGroup.visible && heat > 0.02;
    this.shockHeat.value = Math.pow(heat, 0.75);
    this.mats.thermal.emissiveIntensity = heat * 1.6;
    if (!this.shockGroup.visible) return;
    const v = this.tmpA.set(ship.velocity.x, ship.velocity.y, ship.velocity.z);
    if (v.lengthSq() > 25) {
      v.normalize().applyQuaternion(this.tmpQ.copy(this.group.quaternion).invert());
      this.shockWind.value.copy(v);
    }
  }

  private updateSpotlights(ship: ShipState, dt: number): void {
    const wanted = ship.spotlightOn ? 1 : 0;
    this.spotLevel = clamp(this.spotLevel + Math.sign(wanted - this.spotLevel) * dt * 7, 0, 1);
    if (dt === 0) this.spotLevel = wanted;
    const level = this.spotLevel;
    const on = level > 0;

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
      halo.material.opacity = 0.24 * level;
    }
  }

  private updateAmbientSystems(jump: number, t: number): void {
    const breathe = 0.5 + 0.5 * Math.sin(t * 1.7);
    const surge = jump * (0.9 + 0.1 * Math.sin(t * (14 + jump * 30)));
    this.ringCoilMat.emissive.copy(this.driveCyan).lerp(this.driveViolet, jump * 0.6);
    this.ringCoilMat.emissiveIntensity = 0.52 + surge * 2.4;
    const core = 0.9 + breathe * 0.7 + jump * 1.6;
    this.coreMat.color.setRGB(0.3 * core + jump * 0.6, 0.95 * core, 1.2 * core);
    this.mats.vent.emissiveIntensity = 0.8 + breathe * 0.34 + jump * 0.85;

    for (const jf of this.jumpFields) {
      jf.rotor.rotation.z = this.spin.value;
      jf.membrane.visible = jump > 0.01;
      jf.group.visible = this.charge.value > 0.001 || jump > 0.005;
      jf.group.scale.setScalar(0.84 + 0.16 * smoothstep(this.charge.value, 0, 0.4));
      jf.halo.material.opacity = 0.03 + breathe * 0.025 + surge * 0.19;
      jf.halo.material.color.copy(this.driveCyan).lerp(this.driveViolet, jump * 0.9);
      jf.halo.scale.setScalar(6.5 + jump * 8.2);
    }

    const cycle = t % 1.5;
    const strobe = cycle < 0.06 || (cycle > 0.16 && cycle < 0.22) ? 1 : 0;
    for (const s of this.strobes) s.material.opacity = 0.03 + strobe * 0.97;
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
        gearMode: ship.gearMode,
        wings: ship.wingProgress,
        brake: ship.airbrakeProgress,
        jump,
        gForce: ship.gForce,
        speed: ship.speed,
        altitude: ship.altitudeAGL,
      });
    }
  }

  // -------------------------------------------------------------------------
  // Materials & helper builders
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
      armor: surface(createSurfaceMaps('armor', 1024, 11), 0.82, 0.55, 0xf8fbff),
      mech: surface(createSurfaceMaps('mech', 512, 23), 0.96, 0.92, 0xd8e0ea),
      thermal,
      metal: solid(0xb6c0cc, 0.82, 0.34, 1.05),
      chrome: solid(0xe4ebf4, 0.92, 0.22, 0.98),
      void: solid(0x0b0f16, 0.25, 0.85, 0.15),
      cyan: lamp(0x38dcff, 1.25),
      vent: lamp(0x22cfff, 1.5),
      warm: lamp(0xffb765, 1.22),
    };
  }

  private plume(style: PlumeStyle, seed: number, parent: THREE.Object3D): Plume {
    const p = new Plume(this.plumeGeometry, style, this.time, seed);
    parent.add(p.mesh);
    return p;
  }

  private glow(color: number, size: number, pos: Triple, parent: THREE.Object3D): THREE.Sprite {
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

  private buildDynamicSpotlightBeams(): void {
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
      mesh.frustumCulled = false;
      mesh.position.copy(pos);
      mesh.quaternion.setFromUnitVectors(this.up, dir);
      this.dynamicVfxRoot.add(mesh);
      this.spotBeams.push({ mesh, power, strength });
    };

    const lamps = this.rig.headlamps.length > 0 ? this.rig.headlamps : [[-0.54, 0, -5], [0.54, 0, -5]] as Triple[];
    for (const lp of lamps) {
      const side = lp[0] >= 0 ? 1 : -1;
      const dir = v3(side * 0.04, NOSE_SPOT.dir.y, NOSE_SPOT.dir.z).normalize();
      const lens = v3(lp[0], lp[1], lp[2]).addScaledVector(dir, 0.16);
      beam(lens, dir, 38, 0.11, 8, 0.085);
      this.spotHalos.push(this.glow(0xfff0d0, 1.3, [lens.x, lens.y, lens.z], this.dynamicVfxRoot));
    }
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
    shell([8.5, 3.15, 10.4], 0);
    shell([9.5, 4.25, 11.3], 1);
    this.shockGroup.visible = false;
    this.hull.add(this.shockGroup);
  }

  private buildCockpit(): void {
    const { armor, mech, metal } = this.mats;
    const cyan = this.mats.cyan.clone();
    cyan.emissiveIntensity = 0.75;
    const warm = this.mats.warm.clone();
    warm.emissiveIntensity = 0.8;
    const batch = new PartBatch(1.1);
    const m: PartOptions = { mirror: true };

    const foot = v3(1.06, -0.62, -1.16);
    const elbow = v3(1.13, 0.1, -1.18);
    const shoulder = v3(0.86, 0.66, -1.08);
    batch.beam(armor, foot, elbow, 0.08, 0.135, { ...m, tint: TINT.slate });
    batch.beam(armor, elbow, shoulder, 0.08, 0.135, { ...m, tint: TINT.slate });
    batch.beam(mech, v3(1.02, -0.6, -1.13), v3(1.09, 0.1, -1.15), 0.025, 0.1, { ...m, tint: TINT.steel });
    const latch = v3(1.5, 0.16, -0.3);
    const roof = v3(0.95, 0.72, 0.1);
    const sill = v3(1.35, -0.5, -0.1);
    batch.beam(armor, elbow, latch, 0.055, 0.075, { ...m, tint: TINT.slate });
    batch.beam(armor, shoulder, roof, 0.095, 0.085, { ...m, tint: TINT.slate });
    for (const [a, b] of [
      [roof, latch],
      [latch, sill],
      [sill, foot],
      [sill, v3(1.2, -0.5, 1.25)],
    ]) {
      batch.beam(armor, a, b, 0.125, 0.155, { ...m, tint: TINT.slate });
    }
    batch.box(armor, [0.15, 0.17, 0.18], { ...m, pos: [1.49, 0.16, -0.3], tint: TINT.orange });
    const header = [
      v3(0.86, 0.66, -1.08),
      v3(0.45, 0.7, -1.16),
      v3(0, 0.715, -1.19),
      v3(-0.45, 0.7, -1.16),
      v3(-0.86, 0.66, -1.08),
    ];
    for (let i = 0; i < 4; i++) batch.beam(armor, header[i], header[i + 1], 0.105, 0.105, { tint: TINT.slate });

    batch.box(mech, [0.8, 0.05, 0.12], { pos: [0, 0.625, -1.1], rot: [0.5, 0, 0], tint: TINT.dark });
    for (let i = 0; i < 14; i++) {
      const mat = new THREE.MeshBasicMaterial({ color: 0x103038 });
      this.statusLeds.push(mat);
      const led = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.009, 0.006), mat);
      led.position.set(-0.338 + i * 0.052, 0.606, -1.045);
      this.cockpitGroup.add(led);
    }

    batch.box(armor, [1.14, 0.22, 0.46], { pos: [0, -0.7, -1.02], tint: TINT.dark });
    batch.box(cyan, [0.84, 0.006, 0.008], { pos: [0, -0.582, -1.19] });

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
      p.build(panel);
      this.addDisplay(panel, kind, 0.4, 0.267, [0, 0.008, 0.004]);
      this.cockpitGroup.add(panel);
    }

    const repeater = new THREE.Group();
    repeater.position.set(0.96, -0.1, -1.06);
    repeater.rotation.set(-0.08, -0.55, 0, 'YXZ');
    const housing = new PartBatch(1.1);
    housing.box(mech, [0.235, 0.165, 0.025], { pos: [0, 0, -0.016], tint: TINT.dark });
    housing.build(repeater);
    this.addDisplay(repeater, 'hull', 0.21, 0.14, [0, 0, 0.002]);
    this.cockpitGroup.add(repeater);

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
