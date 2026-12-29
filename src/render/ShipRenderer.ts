import * as THREE from 'three';
import {
  geometryFromTriangles, latheZ, loft, PartBatch, slabGeometry, v3,
  type HullMaterials, type PartOptions, type Point2, type Quad, type Triple,
} from './shipParts.ts';
import { buildGearWheels, buildRivetBooms } from './RivetBooms.ts';
import { buildRivetDrive } from './RivetDrive.ts';
import { buildLockjawWings } from './LockjawWings.ts';
import { SHIP_CONSTANTS } from '../core/constants.ts';
import type { CameraMode, JumpState, ShipState, Vec3 } from '../core/types.ts';
import {
  BridgeDisplay,
  createCabinTexture,
  createCanopyGlareTexture,
  createDecalTexture,
  createGlowTexture,
  createContactShadowTexture,
  createReflectionEnvironment,
  createSurfaceMaps,
  DECAL_REGIONS,
  type BridgeDisplayKind,
  type DecalRegion,
  type SurfaceMaps,
} from './shipTextures.ts';

const { clamp, lerp, smoothstep } = THREE.MathUtils;
const TAU = Math.PI * 2;

function disposeTree(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    // Sprites share one module-wide geometry inside three.js; leave it alone.
    if (mesh.geometry && !(obj as THREE.Sprite).isSprite) geometries.add(mesh.geometry);
    if (mesh.material) for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) materials.add(m);
    if (obj instanceof THREE.InstancedMesh) obj.dispose();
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

const AFT_Y = 0.15;
const ENGINE_EXIT_Z = 7.25;
const RING_Z = ENGINE_EXIT_Z + 0.12;
const RING_RADIUS = 2.55;
/**
 * Gimbal centres of the four vectoring sub-engines, mirrored to port. The aft pair sits
 * further outboard, so its reverse exhaust passes outside the forward nacelles.
 */
const SUB_ENGINE_MOUNTS = [
  { pos: [5.42, -0.38, -4.3], root: [4.03, -0.14, -4.3], front: true },
  { pos: SHIP_CONSTANTS.REAR_NACELLE, root: [4.03, -0.14, 3.45], front: false },
] as const satisfies ReadonlyArray<{ pos: Triple; root: Triple; front: boolean }>;
/** Distance from the gimbal axis to the nozzle lip; nothing on a nacelle reaches further out. */
const SUB_ENGINE_REACH = 1.14;
/** Half-width of a nacelle along its gimbal axis. */
const SUB_ENGINE_SCALE = 1.34;
const SUB_ENGINE_HALF_WIDTH = 0.38 * SUB_ENGINE_SCALE;
/** Differential pitch trim of the front against the rear pair at full pitch command (rad). */
const SUB_ENGINE_TRIM = 0.14;
const BELLY_Y = -1.25;

/** Recessed chine lamps on either side of the docking collar. */
const HEADLAMP: Triple = [0.69, -0.32, -7.96];
/** Both beams, in ship axes. The headlamps share one light, centred between them. */
const SPOT_COLOR = 0xffe4bd;
const SPOT_RANGE = 420;
const SPOT_DECAY = 1.35;
const SPOT_PENUMBRA = 0.55;
const NOSE_SPOT = { pos: v3(0, -0.12, -8.4), dir: v3(0, -0.469, -0.883), angle: 0.72, surfacePower: 1.65 };
const BELLY_SPOT = { pos: v3(0, BELLY_Y - 0.3, -1), dir: v3(0, -0.993, -0.12), angle: 0.95, surfacePower: 0.95 };
/** The pilot's eye, where the cockpit group sits. */
export const COCKPIT_EYE = v3(0, 1.38, -4.88);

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
  pad: THREE.Group;
  wheels: THREE.Group;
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
  private readonly canopy = new THREE.Group();
  private readonly gearWheels: THREE.Group[];
  private readonly time: THREE.IUniform<number> = { value: 0 };
  private readonly spin: THREE.IUniform<number> = { value: 0 };
  private readonly jumpLevel: THREE.IUniform<number> = { value: 0 };
  private readonly mats: HullMaterials;
  private readonly plumeGeometry: THREE.BufferGeometry;
  private readonly contactShadow = new THREE.Mesh(
    new THREE.PlaneGeometry(22, 22).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({
      color: 0x070a10, transparent: true, depthWrite: false,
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

  private readonly updateWings: (sweep: number, brake: number) => void;

  private readonly driveField = new THREE.Group();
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

  private readonly up = v3(0, 1, 0);

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'ShipExterior';
    this.cockpitGroup = new THREE.Group();
    this.cockpitGroup.name = 'ShipCockpit';
    this.cockpitGroup.visible = false;
    this.group.add(this.hull, this.contactShadow);

    this.mats = this.createMaterials();
    this.coilMat = this.mats.cyan.clone();
    this.subCoilMat = this.mats.cyan.clone();
    this.gimbalMat = this.mats.cyan.clone();
    this.ringCoilMat = this.mats.cyan.clone();
    this.plumeGeometry = new THREE.CylinderGeometry(1, 1, 1, 28, 28, true);
    this.plumeGeometry.translate(0, 0.5, 0);

    const batch = new PartBatch();
    buildRivetBooms(batch, this.mats);
    this.buildFuselage(batch);
    this.gearWheels = buildGearWheels(this.hull, this.mats);
    const canopyParts = new PartBatch();
    this.buildBridge(canopyParts);
    canopyParts.build(this.canopy);
    this.hull.add(this.canopy);
    this.buildTail(batch);
    this.buildAftBlock(batch);
    this.updateWings = buildLockjawWings(this.hull, batch, this.mats);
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
    this.ringMembrane = new THREE.Mesh(new THREE.RingGeometry(0.3, RING_RADIUS, 64, 6), membraneMat);
    this.driveField.add(this.ringMembrane);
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
    // The pilot sees the real booms, pivots and moving engines through the windows.
    this.canopy.visible = !cockpit;
    this.engineLight.visible = this.subLight.visible = !cockpit;
    this.noseSpot.visible = this.bellySpot.visible = !cockpit;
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
    }

    this.updateEngines(throttle, jumpLevel, elapsedTime);
    this.updateSubEngines(ship, sub, elapsedTime, dt);
    this.updateRcs(ship.rcsThrust, elapsedTime);
    this.updateGear(ship);
    this.contactShadow.visible = ship.altitudeAGL < 8 && ship.gearDeployed;
    if (this.contactShadow.visible) {
      const normal = this.tmpA.copy(ship.surfaceNormal).applyQuaternion(this.tmpQ.copy(this.group.quaternion).invert());
      const shadow = this.contactShadow;
      shadow.quaternion.setFromUnitVectors(this.up, normal);
      // Project onto the local tangent plane, accounting for rotation about the rear wheels.
      const clearance = ship.gearMode === 'WHEELS'
        ? SHIP_CONSTANTS.WHEEL_RADIUS + (SHIP_CONSTANTS.GEAR_HEIGHT - SHIP_CONSTANTS.WHEEL_RADIUS) * normal.y
          - SHIP_CONSTANTS.REAR_AXLE * normal.z
        : SHIP_CONSTANTS.GEAR_HEIGHT;
      shadow.position.copy(normal).multiplyScalar(0.085 - clearance - ship.altitudeAGL);
      shadow.material.opacity = 0.88 * (1 - smoothstep(ship.altitudeAGL, 0, 8));
    }
    this.updateShockwave(ship);
    this.updateWings(ship.wingProgress, ship.airbrakeProgress);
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
      const len = (1.8 + drive * 8.4) * flicker;
      e.outer.set(on * (0.1 + drive * 0.2), len, 1.03 + drive * 0.18);
      e.mid.set(on * (0.14 + drive * 0.26), len * 0.73, 0.75);
      e.core.set(on * (0.3 + drive * 0.55) * flicker, len * 0.64, 0.43);
      e.halo.material.opacity = 0.05 + drive * 0.16 * flicker;
      e.halo.scale.setScalar(2.6 + drive * 2.4);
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
      const aftStop = e.front ? 2.93 : Infinity;
      const aft = Math.cos(a);
      if (aft > 0.05) length = Math.min(length, (aftStop - e.pivot.position.z) / (aft * SUB_ENGINE_SCALE) - SUB_ENGINE_REACH);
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

  private updateGear(ship: ShipState): void {
    const progress = ship.gearProgress;
    // Doors lead the struts on the way out and trail them on the way in.
    const door = smoothstep(progress, 0, 0.32);
    const travel = smoothstep(progress, 0.16, 1);
    const locked = smoothstep(progress, 0.78, 1);
    for (const wheel of this.gearWheels) wheel.rotation.x = travel * 2.45;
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
      g.wheels.visible = ship.gearMode === 'WHEELS';
      g.pad.visible = !g.wheels.visible;
      g.wheels.rotation.x = ship.wheelAngle;
      // Both assemblies share the same ground contact plane.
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
    this.shockGroup.visible = !this.cockpitGroup.visible && heat > 0.02;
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

    this.driveField.visible = this.charge.value > 0.001;
    this.driveField.scale.setScalar(0.82 + 0.18 * smoothstep(this.charge.value, 0, 0.4));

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
      armor: surface(createSurfaceMaps('armor', 1024, 11), 0.85, 1.18),
      mech: surface(createSurfaceMaps('mech', 512, 23), 1, 1.05, 0xd4dae2),
      thermal,
      metal: solid(0xaeb5bf, 0.84, 0.4, 1.04),
      chrome: solid(0xd8dee6, 0.93, 0.28, 0.9),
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

  /** A suspended pressure hull with a stepped armored nose. The two open
   * channels alongside it leave the load paths out to the booms visible. */
  private buildFuselage(batch: PartBatch): void {
    const { armor, thermal, mech, metal, chrome, warm, void: dark } = this.mats;
    const twin = { mirror: true };
    const gold = 0xe59b34;
    const nose: Point2[] = [[-0.74,-8.24],[0.74,-8.24],[1.28,-6.52],[1.4,-3.92],
      [1.21,1.48],[1.04,3.64],[-1.04,3.64],[-1.21,1.48],[-1.4,-3.92],[-1.28,-6.52]];
    batch.add(thermal, loft(nose, [[-1.45,0.52],[-1.28,0.23],[-0.72,0],[-0.44,0]]));
    batch.add(mech, loft(nose, [[-0.5,0.07],[-0.35,0], [0.41,0],[0.72,0.17]]));
    // Interlocking cheek plates with a continuous dark sensor strip.
    const deck: Point2[] = [[-0.73,-8.31],[0.73,-8.31],[1.37,-6.41],[1.45,-3.54],[-1.45,-3.54],[-1.37,-6.41]];
    batch.add(armor, loft(deck, [[0.04,0.06],[0.16,0],[0.48,0.01],[0.72,0.19]]), { tint:TINT.bone });
    batch.add(armor, loft([[-0.52,-8.04],[0.52,-8.04],[0.82,-6.54],[-0.82,-6.54]],
      [[0.64,0],[0.77,0.07]]), { tint:TINT.slate });
    batch.box(mech, [1.07,0.26,0.24], {pos:[0,-0.1,-8.24], tint:TINT.dark});
    for (let i=0;i<5;i++) batch.box(i===2 ? warm : dark, [0.134,0.076,0.04], {pos:[(i-2)*0.18,-0.1,-8.368]});
    for (let i=0;i<3;i++) {
      const z = -5.94 + i*1.04;
      batch.add(armor, loft([[1.06,z-0.48],[1.38,z-0.48],[1.47,z-0.29],[1.47,z+0.48],[1.06,z+0.48]],
        [[-0.57,0.08],[-0.32,0],[0.04,0],[0.18,0.055]]), {...twin, tint:i===0 ? gold : TINT.steel});
      batch.box(dark,[0.04,0.08,0.43],{...twin,pos:[1.475,-0.18,z]});
    }
    // A narrow, ribbed spine runs from the cockpit bulkhead to the drive.
    batch.add(mech,loft([[-1.32,-3.62],[1.32,-3.62],[1.16,2.97],[-1.16,2.97]],
      [[0.3,0],[1.08,0.06],[1.6,0.39]]),{tint:TINT.steel});
    for (let i=0; i<5; i++) {
      const z=-1.95+i*0.91;
      batch.add(armor,loft([[-0.88,-0.42],[0.88,-0.42],[0.88,0.42],[-0.88,0.42]],
        [[-0.19,0],[0,0],[0.09,0.08]]), {pos:[0,1.63,z],tint:i===4 ? gold : TINT.slate});
      batch.box(dark,[1.12,0.018,0.42],{pos:[0,1.728,z]});
      for (const dz of [-0.14,0,0.14]) batch.box(metal,[1.05,0.09,0.055],{rot:[0.45,0,0],pos:[0,1.76,z+dz]});
    }
    // Two-level Warren trusses, compression sleeves and copper return lines.
    for (const z of [-4.95,-2.9,-0.85,1.2,3.25]) {
      batch.box(mech,[1.46,0.39,0.44],{...twin,pos:[1.8,-0.5,z]});
      batch.beam(armor,v3(1.09,0.78,z),v3(2.58,0.59,z),0.23,0.25,{...twin,tint:TINT.steel});
      batch.beam(metal,v3(1.18,-0.5,z),v3(2.46,0.62,z),0.14,0.18,twin);
      batch.box(armor,[0.31,0.47,0.49],{...twin,pos:[2.2,0.62,z],tint:gold});
      batch.add(chrome,new THREE.CylinderGeometry(0.09,0.09,0.055,8),{...twin,pos:[2.2,0.866,z]});
      if (z<3) {
        batch.beam(metal,v3(1.14,0.78,z),v3(2.37,0.57,z+2.05),0.14,0.16,twin);
        batch.beam(armor,v3(2.4,0.57,z),v3(1.13,0.78,z+2.05),0.115,0.11,{...twin,tint:TINT.steel});
      }
    }
    for (const x of [1.65,1.94]) {
      batch.pipe(armor,v3(x,0.12,-4.98),v3(x,0.12,3.24),0.078,{...twin,tint:x<1.8?0xa6643e:TINT.steel});
      for (let i=0;i<7;i++) batch.pipe(mech,v3(x,0.12,-4.52+i*1.16),v3(x,0.12,-4.37+i*1.16),0.105,twin);
    }
  }

  private buildBridge(batch: PartBatch): void {
    const { armor, mech, metal } = this.mats;
    const PANES = 7;
    // Straight windscreen panels and a deep brow echo the stepped boom armor.
    const belt: Point2[] = [[-1.32,-2.35],[-1.29,-4.8],[-1.04,-6.28],[-0.55,-6.83],
      [0.55,-6.83],[1.04,-6.28],[1.29,-4.8],[1.32,-2.35]];
    const brow: Point2[] = [[-1.02,-2.5],[-1,-4.36],[-0.82,-5.19],[-0.5,-5.59],
      [0.5,-5.59],[0.82,-5.19],[1,-4.36],[1.02,-2.5]];
    batch.add(mech,loft(belt,[[0.47,0],[0.84,0.015]]),{tint:TINT.dark});
    const low = (i:number) => v3(belt[i][0],0.78,belt[i][1]);
    const high = (i:number) => v3(brow[i][0],1.98,brow[i][1]);
    const axis = v3(0,1.32,-4.25);
    const glassTris: THREE.Vector3[] = [];
    const cabinTris: THREE.Vector3[] = [];
    const cabinUv: number[] = [];
    for (let i=0;i<PANES;i++) {
      const q: Quad = [low(i),low(i+1),high(i+1),high(i)];
      if (!i || i===PANES-1) {
        batch.add(armor,slabGeometry(q,q[0].clone().sub(axis),0.09,0.012,0.055),{tint:TINT.steel});
      } else {
        glassTris.push(q[0],q[2],q[1],q[0],q[3],q[2]);
        const inner = q.map(p=>p.clone().lerp(axis,0.14));
        cabinTris.push(inner[0],inner[2],inner[1],inner[0],inner[3],inner[2]);
        const u0 = (i-1)/(PANES-2), u1 = i/(PANES-2);
        cabinUv.push(u0,0,u1,1,u1,0,u0,0,u0,1,u1,1);
      }
      batch.beam(mech,low(i),low(i+1),0.13,0.14);
      batch.beam(armor,high(i),high(i+1),0.13,0.18,{tint:TINT.slate});
      batch.beam(metal,low(i),high(i),0.087,0.095);
    }
    batch.beam(metal,low(PANES),high(PANES),0.087,0.095);
    const cabinGeo = geometryFromTriangles(cabinTris);
    cabinGeo.setAttribute('uv', new THREE.Float32BufferAttribute(cabinUv, 2));
    this.canopy.add(
      new THREE.Mesh(cabinGeo, new THREE.MeshBasicMaterial({ map: createCabinTexture(), side: THREE.DoubleSide, color: new THREE.Color(1.5, 1.4, 1.3) }))
    );
    const glassGeo = geometryFromTriangles(glassTris);
    glassGeo.computeVertexNormals();
    const glass = new THREE.MeshStandardMaterial({
      color: 0x103b54,
      metalness: 0.9,
      roughness: 0.06,
      transparent: true,
      opacity: 0.79,
      envMap: this.mats.armor.envMap,
      envMapIntensity: 1.6,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.canopy.add(new THREE.Mesh(glassGeo, glass));

    batch.add(armor,loft(brow,[[1.91,0],[2.09,0.05],[2.17,0.19]]),{tint:TINT.bone});
    batch.add(armor,loft([[-1.27,-3.25],[1.27,-3.25],[0.96,-1.42],[-0.96,-1.42]],
      [[0.72,0],[1.62,0.1],[2.09,0.3]]),{tint:TINT.slate});
    batch.box(armor,[1.13,0.075,1.38],{pos:[0,2.19,-3.93],tint:0xd89a36});
    batch.box(mech,[0.87,0.035,1.09],{pos:[0,2.237,-3.93]});
    batch.box(armor,[0.8,0.025,1.01],{pos:[0,2.26,-3.93],tint:TINT.steel});
    for (const x of [-0.69,0.69]) batch.pipe(metal,v3(x,2.18,-4.92),v3(x,2.18,-3.1),0.045);
  }

  private buildTail(batch: PartBatch): void {
    const { armor, mech, metal } = this.mats;
    const twin = {mirror:true};
    // Keep the canted fins inboard of the swept wings.
    batch.box(mech,[0.87,0.46,3.02],{...twin,pos:[2.12,0.97,3.65]});
    batch.beam(metal,v3(1.22,0.8,4.28),v3(2.53,0.95,4.28),0.42,0.7,twin);
    const fin = (shape:Point2[],halfWidth:number,tint:number) => {
      batch.add(armor,loft(shape,[[-halfWidth,0.04],[-halfWidth*0.65,0],[halfWidth*0.65,0],[halfWidth,0.04]]),
        {...twin,rot:[0,0,1.32],pos:[1.97,1.13,0],tint});
    };
    fin([[0,1.91],[2.78,4.3],[2.78,5.25],[0,5.08]],0.15,TINT.steel);
    fin([[0.22,2.38],[2.14,4.03],[2.14,5.06],[0.22,4.94]],0.16,TINT.dark);
    fin([[2.18,3.9],[2.72,4.36],[2.72,5.2],[2.18,5.16]],0.161,0xf3a732);
    fin([[1.52,3.55],[1.76,3.75],[1.76,4.64],[1.52,4.63]],0.17,TINT.bone);
    batch.pipe(metal,v3(2,1.22,5.08),v3(2.63,3.75,5.25),0.065,twin);
  }

  private buildAftBlock(batch: PartBatch): void {
    const { metal } = this.mats;
    buildRivetDrive(batch, this.mats, this.coilMat);
    const throat = new THREE.Mesh(new THREE.CircleGeometry(0.755,40),this.throatMat);
    throat.position.set(0,AFT_Y,5.96);
    this.hull.add(throat);
    const lens = new THREE.Mesh(new THREE.SphereGeometry(0.22,20,12),this.coreMat);
    lens.position.set(0,AFT_Y,6.04);
    this.hull.add(lens);
    // Radial injection vanes cross the illuminated main throat.
    for (let k=0;k<16;k++) {
      const a = TAU*k/16;
      batch.box(metal,[0.53,0.046,0.12],{pos:[0.485*Math.cos(a),AFT_Y+0.485*Math.sin(a),6.02],rot:[0,0,a+0.19]});
    }
    batch.add(metal,new THREE.TorusGeometry(0.31,0.08,7,32),{pos:[0,AFT_Y,6.1]});
    const outer = this.plume({ hot: new THREE.Color(0.5,1.5,2.3), cool: new THREE.Color(0.08,0.32,1.3), tip:0.3,bulge:0.28,soft:1.7,fall:1.5 },0);
    const mid = this.plume({ hot: new THREE.Color(1.1,2.1,2.6), cool: new THREE.Color(0.18,0.75,1.9),tip:0.12,soft:1.3,fall:1.4 },11);
    const core = this.plume({ hot: new THREE.Color(2.5,2.8,3),cool: new THREE.Color(0.9,1.7,2.5),tip:0.25,soft:0.8,fall:1.1,diamonds:6 },23);
    for (const p of [outer,mid,core]) {
      p.mesh.position.set(0,AFT_Y,p===outer ? ENGINE_EXIT_Z-0.06 : 6.17);
      p.setDirection(v3(0,0,1));
    }
    this.enginePlumes.push({outer,mid,core,halo:this.glow(0x6fdcff,2.8,[0,AFT_Y,RING_Z])});
    this.driveField.position.set(0, AFT_Y, ENGINE_EXIT_Z + 0.12);
    this.hull.add(this.driveField);

    const conductorMat = new THREE.ShaderMaterial({
      uniforms: { uTime: this.time, uJump: this.jumpLevel, uSpin: this.spin, uCharge: this.charge },
      vertexShader: SURFACE_VERTEX,
      fragmentShader: RING_FRAGMENT,
    });
    const conductor = new THREE.Mesh(new THREE.TorusGeometry(RING_RADIUS, 0.055, 10, 96), conductorMat);
    this.driveField.add(conductor, this.ringRotor);
    const rotor = new PartBatch();
    for (let i = 0; i < 18; i++) {
      const a = (i * TAU) / 18;
      const quat = new THREE.Quaternion().setFromAxisAngle(v3(0, 0, 1), a);
      rotor.box(i % 3 === 0 ? this.ringCoilMat : metal, [0.07, 0.16, 0.3], { quat, pos: [Math.cos(a) * RING_RADIUS, Math.sin(a) * RING_RADIUS, 0], tint: TINT.steel });
    }
    rotor.build(this.ringRotor);
  }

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
        pivot.scale.setScalar(SUB_ENGINE_SCALE);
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
    parts.add(armor, shell([[0.2, -0.86], [0.27, -0.86], [0.375, -0.62], [0.4, -0.3], [0.34, -0.29]]), { tint: 0xbb552a });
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

    // Bolted axle ends turn with the nacelles. Their index marks make
    // diagonal thrust settings visible in profile.
    for (const side of [-1,1]) {
      const pos: Triple = [side*0.417,0,0];
      parts.add(armor,new THREE.TorusGeometry(0.193,0.033,6,18),{pos,rot:[0,Math.PI/2,0],tint:0xd89221});
      for (let i=0;i<8;i++) {
        const a=TAU*i/8;
        parts.box(i ? metal : armor,[0.044,0.046,0.053],{pos:[side*0.44,0.192*Math.cos(a),0.192*Math.sin(a)],rot:[a,0,0],tint:i?TINT.steel:TINT.bone});
      }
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
    // Paired tires, inset hubs, axle and visible orange rotation marks.
    const assembly = new THREE.Group();
    const wheel = new PartBatch(1);
    const radius = SHIP_CONSTANTS.WHEEL_RADIUS;
    const axle: PartOptions = { rot:[0,0,Math.PI / 2], mirror:true, smooth:true };
    wheel.add(metal, new THREE.CylinderGeometry(0.106,0.106,0.85,12), {rot:[0,0,Math.PI / 2]});
    wheel.add(dark, new THREE.TorusGeometry(radius-0.145,0.145,12,32),
      {pos:[0.24,0,0],rot:[0,Math.PI/2,0],mirror:true,smooth:true});
    wheel.add(armor,new THREE.CylinderGeometry(0.235,0.235,0.25,20),{...axle,pos:[0.24,0,0],tint:TINT.steel});
    wheel.add(mech,new THREE.CylinderGeometry(0.167,0.167,0.04,16),{...axle,pos:[0.37,0,0],tint:TINT.dark});
    for (let i=0; i<6; i++) {
      const angle = TAU * i / 6;
      wheel.box(armor,[0.04,0.13,0.049],{mirror:true,rot:[angle,0,0],
        pos:[0.39,0.148*Math.cos(angle),0.148*Math.sin(angle)], tint:i ? TINT.steel : TINT.orange});
    }
    wheel.build(assembly);
    assembly.position.y = radius - ANKLE_HEIGHT;
    const hingeY = -0.85;
    const reachY = -SHIP_CONSTANTS.GEAR_HEIGHT + ANKLE_HEIGHT - hingeY;
    for (const side of [1, -1]) {
      for (const end of [-1, 1]) {
        // Front legs fold aft and rear legs fold forward, so all four stow under the belly.
        const hinge = v3(side * 3.04, hingeY, end < 0 ? -4.19 : SHIP_CONSTANTS.REAR_AXLE - 0.38);
        const reach = v3(side * 0.38, reachY, end * 0.38);
        const fold = end * (Math.PI / 2 + Math.atan2(0.38, -reachY) - 0.03);

        const leg = new THREE.Group();
        leg.position.copy(hinge);
        const upper = new PartBatch(2);
        upper.add(mech, new THREE.CylinderGeometry(0.17, 0.17, 0.5, 12), { rot: [0, 0, Math.PI / 2], tint: TINT.steel });
        upper.add(armor, new THREE.CylinderGeometry(0.15, 0.125, 1.3, 8), { pos: [0, -0.72, 0], tint: TINT.bone });
        upper.add(mech, new THREE.CylinderGeometry(0.17, 0.17, 0.12, 8), { pos: [0, -1.34, 0], tint: TINT.slate });
        upper.box(armor, [0.2, 0.8, 0.07], { pos: [0, -0.66, end * 0.15], tint: TINT.steel });
        for (const x of [-0.17, 0.17]) upper.pipe(metal, v3(x, -0.1, 0), v3(x, -1.3, 0), 0.03, { tint: TINT.bronze });
        upper.box(armor,[0.38,0.21,0.38],{pos:[0,-0.95,0],tint:0xd69226});
        for (const z of [-0.155,0.155]) {
          upper.pipe(chrome,v3(0,-0.25,z),v3(0,-1.11,z),0.045);
        }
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
        const padGroup = new THREE.Group();
        pad.build(padGroup);
        padGroup.rotation.y = Math.PI / 6;
        const wheels = assembly.clone();
        foot.add(padGroup, wheels);
        this.hull.add(foot);

        const braceAnchor = hinge.clone().add(v3(0, 0.02, -end * 1.05));
        const brace = new THREE.Mesh(this.withWhiteVertexColors(new THREE.CylinderGeometry(0.055, 0.055, 1, 10)), metal);
        this.hull.add(brace);

        // Bay recess and paired clamshell doors.
        const bayZ = hinge.z - end * 1.0;
        const bayX = side * 3.22;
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
        this.gearLegs.push({ hinge, reach, direction: reach.clone().normalize(), foldAngle: fold, leg, piston, foot, pad: padGroup, wheels, brace, braceAnchor, doors });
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
      [[3.22, 1.09, -7.62], [[0, 1, 0]]],
      [[3.22, -1.2, -7.62], [[0, -1, 0]]],
      [[4.17, 0.14, -7.7], [[1, 0, 0]]],
      [[2.58, 1.19, 5.22], [[0, 1, 0]]],
      [[3.22, -1.2, 5.22], [[0, -1, 0]]],
      [[4.17, 0.12, 5.12], [[1, 0, 0]]],
      [[4.15, -1.02, -0.25], [[0, -1, 0]]],
    ];
    let seed = 50;
    for (const [pos, dirs] of blocks) {
      batch.box(mech, [0.22, 0.14, 0.26], { pos, tint: TINT.white, mirror: true });
      for (const d of dirs) {
        for (const side of [1, -1]) {
          const exhaust = v3(d[0] * side, d[1], d[2]);
          const mouth = v3(pos[0] * side, pos[1], pos[2]).addScaledVector(exhaust, 0.12);
          const quat = new THREE.Quaternion().setFromUnitVectors(v3(0, 1, 0), exhaust);
          batch.add(dark, new THREE.CylinderGeometry(0.09, 0.055, 0.16, 12), { quat, pos: [mouth.x, mouth.y, mouth.z] });
          const plume = this.plume({ hot, cool, tip: 3.4, soft: 1.5, fall: 2.2 }, seed++);
          plume.mesh.position.copy(mouth);
          plume.setDirection(exhaust);
          // Reaction force opposes the exhaust, so torque = r x (-exhaust).
          this.rcsJets.push({ plume, torque: mouth.clone().cross(exhaust.clone().negate()).normalize() });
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
      const pos: Triple = [x, 0.83, -7.67];
      batch.box(mech, [0.16, 0.14, 0.3], { pos: [x, 0.83, -7.67], tint: TINT.dark });
      bulb(color, [x + Math.sign(x) * 0.13, 0.83, -7.67]);
      this.navGlows.push(this.glow(hex, 0.95, [pos[0] + Math.sign(x) * 0.12, pos[1], pos[2]]));
    }
    for (const pos of [[2.65, 3.82, 5.23], [-2.65, 3.82, 5.23], [0, -1.46, 1.64]] as const) {
      bulb(new THREE.Color(1.1, 1.15, 1.25), pos, 0.045);
      this.strobes.push(this.glow(0xf2f6ff, 1.7, pos));
    }

    // Low-mounted landing lights tilted along the beam.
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
    for (const side of [1,-1]) {
      place('hazard',1.14,0.14,[3.22*side,1.17,-5.64],up,v3(0,0,-1));
      place('registry',1.44,0.32,[3.22*side,1.17,-6.28],up,v3(0,0,-1));
      place('roundel',0.69,0.69,[4.21*side,0.01,-6.87],v3(side,0,0),up);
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
    const latch = v3(1.5, 0.16, -0.3);
    const roof = v3(0.95, 0.72, 0.1);
    const sill = v3(1.35, -0.5, -0.1);
    batch.beam(armor, elbow, latch, 0.05, 0.07, { ...m, tint: TINT.slate });
    batch.beam(armor, shoulder, roof, 0.09, 0.08, { ...m, tint: TINT.slate });
    for (const [a,b] of [[roof,latch],[latch,sill],[sill,foot],[sill,v3(1.2,-0.5,1.25)]]) {
      batch.beam(armor, a, b, 0.12, 0.15, { ...m, tint: TINT.slate });
    }
    batch.box(armor,[0.15,0.17,0.18],{...m,pos:[1.49,0.16,-0.3],tint:TINT.orange});
    batch.add(metal,new THREE.CylinderGeometry(0.053,0.053,0.18,6),
      {...m,pos:[1.49,0.16,-0.3],rot:[0,0,Math.PI/2]});
    const header = [v3(0.86, 0.66, -1.08), v3(0.45, 0.7, -1.16), v3(0, 0.715, -1.19), v3(-0.45, 0.7, -1.16), v3(-0.86, 0.66, -1.08)];
    for (let i = 0; i < 4; i++) batch.beam(armor, header[i], header[i + 1], 0.1, 0.1, { tint: TINT.slate });

    // Reinforced corner gussets and captive bolts frame the side consoles.
    for (const [a,b] of [[foot,elbow],[elbow,shoulder]]) {
      batch.beam(armor, a.clone().lerp(b,0.12), a.clone().lerp(b,0.36), 0.092,0.15,{...m,tint:0xe39a32});
      for (const t of [0.09,0.42,0.83]) {
        const p = a.clone().lerp(b,t);
        batch.add(metal,new THREE.CylinderGeometry(0.025,0.025,0.042,6),
          {...m,pos:[p.x,p.y,p.z+0.067],rot:[Math.PI/2,0,0]});
      }
    }
    batch.pipe(metal,v3(0.96,-0.35,-1.01),v3(1.0,0.04,-1.05),0.027,m);
    batch.pipe(armor,v3(0.96,-0.35,-1.01),v3(0.98,-0.15,-1.03),0.038,{...m,tint:0xe39629});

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
