import * as THREE from 'three';
import {
  geometryFromTriangles,
  latheZ,
  loft,
  PartBatch,
  v3,
  type HullMaterials,
  type PartOptions,
  type Point2,
  type Triple,
} from './shipParts.ts';
import type { FinishDefinition } from '../core/shipConfig.ts';

const TAU = Math.PI * 2;
const UP = v3(0, 1, 0);

/** Active finish color palette passed into every modular component builder. */
export interface MechPalette {
  primary: number;
  secondary: number;
  frame: number;
  accent: number;
  steel: number;
  copper: number;
  thermal: number;
  dark: number;
  bone: number;
  chrome: number;
}

export function buildMechPalette(finish: FinishDefinition, wear: number): MechPalette {
  const grime = THREE.MathUtils.clamp(wear, 0, 1);
  const darken = (hex: number, amount: number): number => {
    const c = new THREE.Color(hex);
    const soot = new THREE.Color(0x282624);
    c.lerp(soot, amount * grime);
    return c.getHex();
  };
  return {
    primary: darken(finish.primary, 0.24),
    secondary: darken(finish.secondary, 0.22),
    frame: darken(finish.frame, 0.16),
    accent: darken(finish.accent, 0.2),
    steel: darken(finish.steel, 0.18),
    copper: darken(finish.copper, 0.22),
    thermal: darken(finish.thermal, 0.2),
    dark: 0x161a20,
    bone: darken(0xdad5c9, 0.25),
    chrome: 0xe6ecf4,
  };
}

/** 2D chamfered rectangle centered at (0,0) in XZ plane. */
export function chamferRect(w: number, d: number, bevel: number): Point2[] {
  const hx = w * 0.5;
  const hz = d * 0.5;
  const c = Math.min(bevel, hx * 0.45, hz * 0.45);
  return [
    [-hx + c, -hz],
    [hx - c, -hz],
    [hx, -hz + c],
    [hx, hz - c],
    [hx - c, hz],
    [-hx + c, hz],
    [-hx, hz - c],
    [-hx, -hz + c],
  ];
}

/**
 * Chamfered armor casting (replaces raw unbeveled boxes for anything > 0.25m).
 * All 12 edges catch specular rim highlights so armor reads as thick machined plate.
 */
export function chamferBox(
  batch: PartBatch,
  mat: THREE.Material,
  size: Triple,
  bevel: number,
  opts: PartOptions = {}
): void {
  const [w, h, d] = size;
  const b = Math.min(bevel, w * 0.35, h * 0.35, d * 0.35);
  const outline = chamferRect(w, d, b);
  const hh = h * 0.5;
  const g = loft(outline, [
    [-hh, b],
    [-hh + b, 0],
    [hh - b, 0],
    [hh, b],
  ]);
  batch.add(mat, g, opts);
}

/**
 * Flanged structural H/I-beam spanning from point `a` to point `b`.
 * Reads unmistakably as heavy industrial steelwork rather than a plain bar.
 */
export function iBeam(
  batch: PartBatch,
  mat: THREE.Material,
  a: THREE.Vector3,
  b: THREE.Vector3,
  height: number,
  flangeWidth: number,
  opts: PartOptions = {}
): void {
  const span = b.clone().sub(a);
  const len = span.length();
  if (len < 1e-4) return;
  const mid = a.clone().add(b).multiplyScalar(0.5);
  const quat = new THREE.Quaternion().setFromUnitVectors(v3(0, 0, 1), span.clone().divideScalar(len));
  const pos: Triple = [mid.x, mid.y, mid.z];
  const flangeT = Math.max(0.03, height * 0.22);
  const webT = Math.max(0.03, flangeWidth * 0.28);

  // Center web + upper & lower flanges
  batch.box(mat, [webT, height - flangeT * 1.4, len], { ...opts, pos, quat });
  const upOffset = v3(0, (height - flangeT) * 0.5, 0).applyQuaternion(quat);
  const topPos: Triple = [mid.x + upOffset.x, mid.y + upOffset.y, mid.z + upOffset.z];
  const botPos: Triple = [mid.x - upOffset.x, mid.y - upOffset.y, mid.z - upOffset.z];
  batch.box(mat, [flangeWidth, flangeT, len], { ...opts, pos: topPos, quat });
  batch.box(mat, [flangeWidth, flangeT, len], { ...opts, pos: botPos, quat });
}

/**
 * Standardized bolted mechanical mating flange (collar + gasket recess + hex lugs).
 * Axis runs along local +Z unless rotated via `opts.rot` or `opts.quat`.
 */
export function boltedFlange(
  batch: PartBatch,
  mats: HullMaterials,
  pal: MechPalette,
  radius: number,
  thickness: number,
  boltCount: number,
  opts: PartOptions = {}
): void {
  const half = thickness * 0.5;
  const outer = radius;
  const inner = radius * 0.78;
  const lip = radius * 0.92;
  const profile: ReadonlyArray<readonly [number, number]> = [
    [inner, -half],
    [lip, -half],
    [outer, -half * 0.55],
    [outer, half * 0.55],
    [lip, half],
    [inner, half],
  ];
  batch.add(mats.metal, latheZ(profile, Math.max(16, boltCount * 2)), { ...opts, smooth: false, tint: pal.steel });
  // Dark recessed gasket seam around the collar center
  batch.add(mats.void, new THREE.TorusGeometry(outer * 0.995, Math.max(0.014, thickness * 0.12), 6, 24), {
    ...opts,
  });

  // Chunky hex bolt lugs readable at Chase camera distance
  const basePos = opts.pos ? v3(...opts.pos) : v3(0, 0, 0);
  const baseQuat = opts.quat
    ? opts.quat.clone()
    : opts.rot
      ? new THREE.Quaternion().setFromEuler(new THREE.Euler(...opts.rot))
      : new THREE.Quaternion();
  const lugSize = Math.max(0.065, radius * 0.11);
  for (let i = 0; i < boltCount; i++) {
    const a = (i / boltCount) * TAU;
    const local = v3(Math.cos(a) * (outer + lugSize * 0.25), Math.sin(a) * (outer + lugSize * 0.25), 0)
      .applyQuaternion(baseQuat)
      .add(basePos);
    const lugQuat = baseQuat.clone().multiply(new THREE.Quaternion().setFromAxisAngle(v3(0, 0, 1), a));
    batch.box(mats.mech, [lugSize, lugSize * 0.85, thickness * 0.72], {
      mirror: opts.mirror,
      pos: [local.x, local.y, local.z],
      quat: lugQuat,
      tint: i % 2 === 0 ? pal.steel : pal.frame,
    });
  }
}

/**
 * Cast-steel U-bracket clevis yoke with a visible chrome cross-pin.
 * Local +Z points outward along the fork arms; pin runs along local X.
 */
export function clevisYoke(
  batch: PartBatch,
  mats: HullMaterials,
  pal: MechPalette,
  width: number,
  depth: number,
  pinRadius: number,
  opts: PartOptions = {}
): void {
  const basePos = opts.pos ? v3(...opts.pos) : v3(0, 0, 0);
  const baseQuat = opts.quat
    ? opts.quat.clone()
    : opts.rot
      ? new THREE.Quaternion().setFromEuler(new THREE.Euler(...opts.rot))
      : new THREE.Quaternion();
  const place = (local: THREE.Vector3, extraQuat?: THREE.Quaternion): PartOptions => {
    const wp = local.clone().applyQuaternion(baseQuat).add(basePos);
    const q = extraQuat ? baseQuat.clone().multiply(extraQuat) : baseQuat.clone();
    return { mirror: opts.mirror, pos: [wp.x, wp.y, wp.z], quat: q };
  };

  const earT = Math.max(0.06, width * 0.24);
  const h = pinRadius * 2.6;
  // Base mounting block
  batch.box(mats.mech, [width, h, depth * 0.38], { ...place(v3(0, 0, -depth * 0.32)), tint: pal.frame });
  // Twin fork ears
  for (const s of [-1, 1]) {
    batch.box(mats.metal, [earT, h, depth * 0.78], {
      ...place(v3(s * (width * 0.5 - earT * 0.5), 0, depth * 0.12)),
      tint: pal.steel,
    });
  }
  // Machined chrome cross-pin
  const pinQuat = new THREE.Quaternion().setFromAxisAngle(v3(0, 0, 1), Math.PI / 2);
  batch.add(mats.chrome, new THREE.CylinderGeometry(pinRadius, pinRadius, width + earT * 0.7, 12), {
    ...place(v3(0, 0, depth * 0.28), pinQuat),
    tint: pal.chrome,
  });
}

/** Triangular structural gusset reinforcement web with thickness along its normal. */
export function gussetPlate(
  batch: PartBatch,
  mat: THREE.Material,
  a: THREE.Vector3,
  b: THREE.Vector3,
  c: THREE.Vector3,
  thickness: number,
  opts: PartOptions = {}
): void {
  const n = b.clone().sub(a).cross(c.clone().sub(a)).normalize();
  const half = n.clone().multiplyScalar(thickness * 0.5);
  const a0 = a.clone().sub(half);
  const b0 = b.clone().sub(half);
  const c0 = c.clone().sub(half);
  const a1 = a.clone().add(half);
  const b1 = b.clone().add(half);
  const c1 = c.clone().add(half);
  const tris: THREE.Vector3[] = [
    a1, b1, c1,
    a0, c0, b0,
    a0, b0, b1, a0, b1, a1,
    b0, c0, c1, b0, c1, b1,
    c0, a0, a1, c0, a1, c1,
  ];
  batch.add(mat, geometryFromTriangles(tris), opts);
}

/** Recessed radiator / heat-vent louver bank facing local +Y. */
export function louverBank(
  batch: PartBatch,
  mats: HullMaterials,
  pal: MechPalette,
  width: number,
  length: number,
  blades: number,
  glowMat: THREE.Material | null,
  opts: PartOptions = {}
): void {
  const basePos = opts.pos ? v3(...opts.pos) : v3(0, 0, 0);
  const baseQuat = opts.quat
    ? opts.quat.clone()
    : opts.rot
      ? new THREE.Quaternion().setFromEuler(new THREE.Euler(...opts.rot))
      : new THREE.Quaternion();
  const place = (local: THREE.Vector3, extraRot?: THREE.Euler): PartOptions => {
    const wp = local.clone().applyQuaternion(baseQuat).add(basePos);
    const q = extraRot ? baseQuat.clone().multiply(new THREE.Quaternion().setFromEuler(extraRot)) : baseQuat.clone();
    return { mirror: opts.mirror, pos: [wp.x, wp.y, wp.z], quat: q };
  };

  // Dark housing surround + recessed floor
  batch.box(mats.void, [width, 0.04, length], place(v3(0, 0, 0)));
  if (glowMat) {
    batch.box(glowMat, [width * 0.84, 0.02, length * 0.86], place(v3(0, 0.022, 0)));
  }
  const frameT = 0.055;
  batch.box(mats.mech, [frameT, 0.09, length + frameT], { ...place(v3(-width * 0.5, 0.03, 0)), tint: pal.frame });
  batch.box(mats.mech, [frameT, 0.09, length + frameT], { ...place(v3(width * 0.5, 0.03, 0)), tint: pal.frame });
  batch.box(mats.mech, [width + frameT, 0.09, frameT], { ...place(v3(0, 0.03, -length * 0.5)), tint: pal.frame });
  batch.box(mats.mech, [width + frameT, 0.09, frameT], { ...place(v3(0, 0.03, length * 0.5)), tint: pal.frame });

  for (let i = 0; i < blades; i++) {
    const z = ((i + 0.5) / blades - 0.5) * (length * 0.88);
    batch.box(mats.metal, [width * 0.9, 0.07, 0.028], {
      ...place(v3(0, 0.052, z), new THREE.Euler(0.55, 0, 0)),
      tint: pal.steel,
    });
  }
}

/**
 * Live 2-point telescoping hydraulic ram (heavy cast barrel + seal collar + bright chrome rod).
 * Guaranteed non-popout when anchor distance stays in (rodLength, barrelLength + rodLength).
 */
export class HydraulicRam {
  readonly barrelGroup = new THREE.Group();
  readonly rodGroup = new THREE.Group();
  private readonly dir = new THREE.Vector3();

  constructor(
    parent: THREE.Object3D,
    mats: HullMaterials,
    pal: MechPalette,
    barrelLength: number,
    barrelRadius: number,
    rodLength: number,
    rodRadius: number,
    accentTint?: number
  ) {
    const bBatch = new PartBatch(1.5);
    // Cast rear clevis eye + heavy cylinder + machined brass/ochre seal gland
    bBatch.add(mats.mech, new THREE.CylinderGeometry(barrelRadius * 1.15, barrelRadius * 1.15, barrelRadius * 1.6, 12), {
      rot: [0, 0, Math.PI / 2],
      tint: pal.frame,
    });
    bBatch.add(mats.armor, new THREE.CylinderGeometry(barrelRadius, barrelRadius * 1.04, barrelLength, 14), {
      pos: [0, barrelLength * 0.5, 0],
      tint: accentTint ?? pal.accent,
    });
    // Reinforcing clamp bands along the barrel
    for (const frac of [0.22, 0.72, 0.96]) {
      bBatch.add(mats.metal, new THREE.CylinderGeometry(barrelRadius * 1.18, barrelRadius * 1.18, barrelLength * 0.08, 14), {
        pos: [0, barrelLength * frac, 0],
        tint: frac > 0.9 ? pal.steel : pal.frame,
      });
    }
    bBatch.build(this.barrelGroup);

    const rBatch = new PartBatch(1.5);
    // Bright machined chrome piston shaft running down from the tip (-Y) + terminal eye
    rBatch.add(mats.chrome, new THREE.CylinderGeometry(rodRadius, rodRadius, rodLength, 12), {
      pos: [0, -rodLength * 0.5, 0],
      smooth: true,
      tint: pal.chrome,
    });
    rBatch.add(mats.metal, new THREE.CylinderGeometry(rodRadius * 1.7, rodRadius * 1.7, rodRadius * 2.2, 12), {
      rot: [0, 0, Math.PI / 2],
      tint: pal.steel,
    });
    rBatch.build(this.rodGroup);

    parent.add(this.barrelGroup, this.rodGroup);
  }

  /** Aligns barrel from `anchorA` toward `anchorB` and rod from `anchorB` back into barrel. */
  solve(anchorA: THREE.Vector3, anchorB: THREE.Vector3): void {
    this.dir.copy(anchorB).sub(anchorA);
    const len = this.dir.length();
    if (len < 1e-5) return;
    this.dir.divideScalar(len);
    this.barrelGroup.position.copy(anchorA);
    this.barrelGroup.quaternion.setFromUnitVectors(UP, this.dir);
    this.rodGroup.position.copy(anchorB);
    this.rodGroup.quaternion.copy(this.barrelGroup.quaternion);
  }
}

/** Sets all vertex colors of a standalone BufferGeometry to white so vertexColors materials render cleanly. */
export function ensureWhiteVertexColors(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3).fill(1), 3));
  return g;
}
