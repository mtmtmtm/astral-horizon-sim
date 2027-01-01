import * as THREE from 'three';
import { BLOCK_GRID, type PlacedBlock } from '../../core/blockShip.ts';
import { SHIP_CONSTANTS } from '../../core/constants.ts';
import {
  boltedFlange,
  chamferBox,
  clevisYoke,
  ensureWhiteVertexColors,
  HydraulicRam,
  iBeam,
  louverBank,
  type MechPalette,
} from '../mechKit.ts';
import {
  geometryFromTriangles,
  latheZ,
  loftSectionsZ,
  loft,
  PartBatch,
  v3,
  type HullMaterials,
  type Point2,
  type Triple,
} from '../shipParts.ts';
import {
  buildFoundryBridge, buildIndustrialHull, buildKiln, buildTrunnion, buildDelta,
  buildCarrierWing, buildShieldWing, buildBulwarkBridge, buildCollector, petalBell,
} from './IndustrialParts.ts';
import { createCabinTexture } from '../shipTextures.ts';

const TAU = Math.PI * 2;
const G = BLOCK_GRID; // 1.6 m
const HALF = G * 0.5; // 0.8 m
const UP = v3(0, 1, 0);
const Z_AXIS = v3(0, 0, 1);
const UV_SCALE = 2.65;

export interface BlockBuildContext {
  mats: HullMaterials;
  pal: MechPalette;
  coilMat: THREE.MeshStandardMaterial;
  ringCoilMat: THREE.MeshStandardMaterial;
  gimbalMat: THREE.MeshStandardMaterial;
  subCoilMat: THREE.MeshStandardMaterial;
  subThroatMat: THREE.MeshBasicMaterial;
  throatMat: THREE.MeshBasicMaterial;
  coreMat: THREE.MeshBasicMaterial;
  spotLensMat: THREE.MeshBasicMaterial;
}

export interface BuiltBlockResult {
  /** Group placed at the block's grid cell center (with rotY applied). */
  group: THREE.Group;
  /** Optional canopy subgroup hidden in COCKPIT mode. */
  canopySubgroup?: THREE.Group;
  /** Optional dynamic animation hooks */
  poseWing?: (sweep: number) => void;
  poseAirbrake?: (deploy: number) => void;
  poseGear?: (progress: number, mode: 'PADS' | 'WHEELS', wheelAngle: number, compression: number) => void;
  /** Optional emitters in block-local space */
  mainEngineNozzleLocal?: THREE.Vector3;
  subEnginePivot?: THREE.Group;
  impeller?: THREE.Group;
  jumpRingRotor?: THREE.Group;
  jumpRingCenterLocal?: THREE.Vector3;
  cockpitEyeLocal?: THREE.Vector3;
  /** Lowest deployed foot Y in block-local space (for automatic gear-height grounding). */
  gearFootBottomLocalY?: number;
  /** Strobe light positions in block-local space. */
  strobeLocalPositions?: Triple[];
  /** Headlamp positions in block-local space. */
  headlampLocalPositions?: Triple[];
}

/** Builds a single sculpted aerospace mecha modular block centered at local (0,0,0). */
export function buildBlockInstance(block: PlacedBlock, ctx: BlockBuildContext): BuiltBlockResult {
  const { type, mirrorX = false } = block;
  switch (type) {
    case 'cockpit-bastion':
      return buildCockpitBastionBlock(ctx);
    case 'cockpit-birdcage':
      return buildCockpitBirdcageBlock(ctx);
    case 'hull-cube':
      return buildHullCubeBlock(ctx);
    case 'hull-wedge':
      return buildHullWedgeBlock(ctx);
    case 'hull-lance':
      return buildHullLanceBlock(ctx, mirrorX);
    case 'hull-collar':
      return buildHullCollarBlock(ctx, mirrorX);
    case 'hull-truss':
      return buildHullTrussBlock(ctx);
    case 'fuel-tank':
      return buildFuelTankBlock(ctx);
    case 'reactor-core':
      return buildReactorCoreBlock(ctx);
    case 'engine-main':
      return buildEngineMainBlock(ctx);
    case 'engine-vtol':
      return buildEngineVtolBlock(ctx, mirrorX);
    case 'jump-ring':
      return buildJumpRingBlock(ctx);
    case 'wing-sweep':
      return buildWingSweepBlock(ctx, mirrorX);
    case 'tail-fin':
      return buildTailFinBlock(ctx, mirrorX);
    case 'airbrake-jaw':
      return buildAirbrakeJawBlock(ctx);
    case 'cockpit-foundry':
      return buildFoundryBridge(ctx);
    case 'cockpit-bulwark':
      return buildBulwarkBridge(ctx);
    case 'hull-breaker':
    case 'hull-beacon':
    case 'hull-mantle':
    case 'hull-conduit':
    case 'hull-jack':
    case 'hull-exchanger':
    case 'hull-turbine':
    case 'fuel-drum':
      return buildIndustrialHull(type, ctx);
    case 'engine-kiln':
      return buildKiln(ctx);
    case 'engine-trunnion':
      return buildTrunnion(ctx, mirrorX);
    case 'wing-delta':
      return buildDelta(ctx, mirrorX);
    case 'wing-carrier':
      return buildCarrierWing(ctx, mirrorX);
    case 'wing-shield':
      return buildShieldWing(ctx, mirrorX);
    case 'hull-cluster':
      return buildCollector(ctx, mirrorX);
    case 'gear-bogie':
    case 'gear-oleo':
      return buildGearOleoBlock(ctx, block);
  }
}

/** Extrudes a 2D YZ side profile into a solid prism along X. */
function prismAlongX(profileYZ: ReadonlyArray<readonly [number, number]>, halfWidth: number): THREE.BufferGeometry {
  const L = profileYZ.map(([y, z]) => v3(-halfWidth, y, z));
  const R = profileYZ.map(([y, z]) => v3(halfWidth, y, z));
  const tris: THREE.Vector3[] = [];
  for (let i = 1; i < L.length - 1; i++) {
    tris.push(L[0], L[i + 1], L[i]);
    tris.push(R[0], R[i], R[i + 1]);
  }
  for (let i = 0; i < L.length; i++) {
    const j = (i + 1) % L.length;
    tris.push(L[i], L[j], R[j], L[i], R[j], R[i]);
  }
  return geometryFromTriangles(tris);
}

/** Lofts a smooth rounded-oval / sculpted aerodynamic pod along Z using 16-segment rings. */
function loftOvalZ(
  sections: ReadonlyArray<{ z: number; rx: number; ry: number; cy?: number; cx?: number }>,
  segs = 16
): THREE.BufferGeometry {
  const rings: THREE.Vector3[][] = sections.map((s) => {
    const pts: THREE.Vector3[] = [];
    const cx = s.cx ?? 0;
    const cy = s.cy ?? 0;
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * TAU;
      pts.push(v3(cx + Math.cos(a) * s.rx, cy + Math.sin(a) * s.ry, s.z));
    }
    return pts;
  });
  const tris: THREE.Vector3[] = [];
  for (let r = 0; r < rings.length - 1; r++) {
    const a = rings[r];
    const b = rings[r + 1];
    for (let i = 0; i < segs; i++) {
      const j = (i + 1) % segs;
      tris.push(a[i], b[i], b[j], a[i], b[j], a[j]);
    }
  }
  const first = rings[0];
  const last = rings[rings.length - 1];
  const cFirst = v3(sections[0].cx ?? 0, sections[0].cy ?? 0, sections[0].z);
  const cLast = v3(sections[sections.length - 1].cx ?? 0, sections[sections.length - 1].cy ?? 0, sections[sections.length - 1].z);
  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % segs;
    tris.push(cFirst, first[i], first[j]);
    tris.push(cLast, last[j], last[i]);
  }
  return geometryFromTriangles(tris);
}

// ---------------------------------------------------------------------------
// 1. STRUCTURAL HULL & CORE BLOCKS (CHISELED OCTAGONAL / CURVED AEROSPACE)
// ---------------------------------------------------------------------------

function buildHullCubeBlock({ mats, pal }: BlockBuildContext): BuiltBlockResult {
  const group = new THREE.Group();
  const batch = new PartBatch(UV_SCALE);
  const { armor, mech, void: dark } = mats;

  // Sleek, low-profile chined aerospace fuselage section (slimmer height, deep 40-deg shoulders!)
  batch.add(
    armor,
    loftSectionsZ([
      { z: HALF + 0.05, xIn: -HALF - 0.04, xOut: HALF + 0.04, yBot: -0.68, yTop: 0.64, bevelX: 0.34, bevelY: 0.32 },
      { z: -HALF - 0.05, xIn: -HALF - 0.04, xOut: HALF + 0.04, yBot: -0.68, yTop: 0.64, bevelX: 0.34, bevelY: 0.32 },
    ]),
    { tint: pal.primary }
  );

  // Service rails and clamped tie-downs along the armor shoulders.
  for (const side of [-1, 1]) {
    batch.pipe(mats.metal, v3(side*.619,.545,-.8), v3(side*.619,.545,.8), .046, {tint:pal.steel});
    for (const z of [-.56,.56]) batch.box(mech,[.15,.084,.14],{
      pos:[side*.619,.572,z], rot:[0,0,-side*.68], tint:pal.steel,
    });
  }
  batch.add(
    armor,
    loftSectionsZ([
      { z: HALF - 0.02, xIn: -0.5, xOut: 0.5, yBot: 0.56, yTop: 0.69, bevelX: 0.12, bevelY: 0.04 },
      { z: -HALF + 0.02, xIn: -0.5, xOut: 0.5, yBot: 0.56, yTop: 0.69, bevelX: 0.12, bevelY: 0.04 },
    ]),
    { tint: pal.secondary }
  );
  batch.add(
    armor,
    loftSectionsZ([
      { z: HALF - 0.02, xIn: -0.54, xOut: 0.54, yBot: -0.73, yTop: -0.6, bevelX: 0.14, bevelY: 0.04 },
      { z: -HALF + 0.02, xIn: -0.54, xOut: 0.54, yBot: -0.73, yTop: -0.6, bevelX: 0.14, bevelY: 0.04 },
    ]),
    { tint: pal.thermal }
  );

  for (const sx of [-1, 1]) {
    batch.box(dark, [0.04, 0.1, 0.44], { pos: [sx * (HALF + 0.03), -0.02, 0] });
    batch.box(mech, [0.05, 0.22, G - 0.22], { pos: [sx * (HALF - 0.02), -0.32, 0], rot: [0, 0, sx * 0.72], tint: pal.frame });
  }

  batch.build(group);
  return { group };
}

function buildHullWedgeBlock({ mats, pal }: BlockBuildContext): BuiltBlockResult {
  const group = new THREE.Group();
  const batch = new PartBatch(UV_SCALE);
  const { armor, void: dark } = mats;

  // Long, razor-streamlined supersonic nose/shoulder fairing sloping smoothly forward (-2.95 m!)
  batch.add(
    armor,
    loftSectionsZ([
      { z: HALF + 0.06, xIn: -HALF - 0.04, xOut: HALF + 0.04, yBot: -0.68, yTop: 0.64, bevelX: 0.34, bevelY: 0.32 },
      { z: -0.55, xIn: -0.72, xOut: 0.72, yBot: -0.58, yTop: 0.32, bevelX: 0.3, bevelY: 0.24 },
      { z: -1.85, xIn: -0.46, xOut: 0.46, yBot: -0.38, yTop: -0.02, bevelX: 0.18, bevelY: 0.12 },
      { z: -2.95, xIn: -0.16, xOut: 0.16, yBot: -0.22, yTop: -0.1, bevelX: 0.06, bevelY: 0.04 },
    ]),
    { tint: pal.primary }
  );

  // Flush sloped naval-slate upper spine strip following exact nose taper
  batch.add(
    armor,
    loftSectionsZ([
      { z: HALF, xIn: -0.46, xOut: 0.46, yBot: 0.56, yTop: 0.68, bevelX: 0.1, bevelY: 0.04 },
      { z: -0.55, xIn: -0.4, xOut: 0.4, yBot: 0.26, yTop: 0.36, bevelX: 0.08, bevelY: 0.03 },
      { z: -1.8, xIn: -0.22, xOut: 0.22, yBot: -0.04, yTop: 0.03, bevelX: 0.05, bevelY: 0.02 },
    ]),
    { tint: pal.secondary }
  );
  batch.box(dark, [0.26, 0.08, 0.12], { pos: [0, -0.16, -2.94] });

  batch.build(group);
  return { group };
}

function buildHullLanceBlock({ mats, pal }: BlockBuildContext, mirrorX: boolean): BuiltBlockResult {
  const group = new THREE.Group();
  const batch = new PartBatch(UV_SCALE);
  const { armor, mech, metal, void: dark } = mats;
  const side = mirrorX ? -1 : 1;

  // Extra-long razor-streamlined Argama catapult bow lance (sweeps cleanly from z=+2.1 to z=-7.4 m!)
  batch.add(
    armor,
    loftSectionsZ([
      { z: HALF + 1.35, xIn: -HALF - 0.02, xOut: HALF + 0.02, yBot: -0.58, yTop: 0.4, bevelX: 0.3, bevelY: 0.26 },
      { z: 0.1, xIn: -0.76, xOut: 0.76, yBot: -0.52, yTop: 0.38, bevelX: 0.28, bevelY: 0.24 },
      { z: -2.8, xIn: -0.6, xOut: 0.6, yBot: -0.3, yTop: 0.3, bevelX: 0.22, bevelY: 0.16 },
      { z: -5.4, xIn: -0.34, xOut: 0.34, yBot: -0.08, yTop: 0.2, bevelX: 0.12, bevelY: 0.08 },
      { z: -7.45, xIn: -0.1, xOut: 0.1, yBot: 0.05, yTop: 0.13, bevelX: 0.035, bevelY: 0.025 },
    ]),
    { tint: pal.primary }
  );

  // Sleek dark naval-slate dorsal catapult runway blade sweeping all the way to the needle tip
  batch.add(
    armor,
    loftSectionsZ([
      { z: HALF + 1.15, xIn: -0.48, xOut: 0.48, yBot: 0.34, yTop: 0.45, bevelX: 0.08, bevelY: 0.025 },
      { z: -2.8, xIn: -0.4, xOut: 0.4, yBot: 0.26, yTop: 0.35, bevelX: 0.06, bevelY: 0.02 },
      { z: -5.4, xIn: -0.22, xOut: 0.22, yBot: 0.16, yTop: 0.24, bevelX: 0.04, bevelY: 0.018 },
      { z: -7.25, xIn: -0.06, xOut: 0.06, yBot: 0.1, yTop: 0.155, bevelX: 0.018, bevelY: 0.012 },
    ]),
    { tint: pal.secondary }
  );

  batch.beam(dark, v3(0, 0.455, HALF + 0.9), v3(0, 0.16, -7.05), 0.095, 0.028);
  for (let i = 0; i < 7; i++) {
    const t = i / 6;
    const z = 1.25 - t * 7.6;
    const y = 0.44 - t * 0.27;
    batch.box(metal, [0.22 * (1 - t * 0.55), 0.02, 0.06], { pos: [0, y, z], tint: pal.steel });
  }

  for (let i = 0; i < 5; i++) {
    const t = i / 4;
    const z = 0.5 - t * 4.8;
    const xOut = side * (0.72 - t * 0.3);
    const yMid = 0.02 + t * 0.06;
    batch.box(dark, [0.04, 0.075, 0.24], { pos: [xOut, yMid, z] });
  }

  // Sleek long tapered ventral chin keel & forward sensor needle
  batch.add(
    armor,
    loftSectionsZ([
      { z: 0.85, xIn: -0.34, xOut: 0.34, yBot: -0.78, yTop: -0.3, bevelX: 0.14, bevelY: 0.1 },
      { z: -2.2, xIn: -0.26, xOut: 0.26, yBot: -0.6, yTop: -0.22, bevelX: 0.1, bevelY: 0.08 },
      { z: -4.4, xIn: -0.09, xOut: 0.09, yBot: -0.32, yTop: -0.14, bevelX: 0.035, bevelY: 0.035 },
    ]),
    { pos: [-side * 0.14, 0, 0], tint: pal.primary }
  );
  batch.pipe(mech, v3(-side * 0.16, -0.48, -1.8), v3(-side * 0.16, -0.28, -5.65), 0.038, { tint: pal.frame });

  batch.build(group);
  return { group };
}

function buildHullCollarBlock({ mats, pal }: BlockBuildContext, mirrorX: boolean): BuiltBlockResult {
  const group = new THREE.Group();
  const batch = new PartBatch(UV_SCALE);
  const { armor, void: dark } = mats;
  const side = mirrorX ? -1 : 1;

  // Longer, lower-rake crimson-red swept armor yoke wrapping sleekly forward (-2.25 m!)
  batch.add(
    armor,
    loftSectionsZ([
      { z: HALF + 0.55, xIn: -0.6, xOut: 0.6, yBot: -HALF + 0.04, yTop: HALF - 0.04, bevelX: 0.22, bevelY: 0.18 },
      { z: 0.0, xIn: -0.64, xOut: 0.64, yBot: -HALF + 0.04, yTop: HALF - 0.04, bevelX: 0.24, bevelY: 0.18 },
      { z: -1.1, xIn: -0.58, xOut: 0.58, yBot: -HALF + 0.04, yTop: 0.18, bevelX: 0.2, bevelY: 0.14 },
      { z: -2.25, xIn: -0.46, xOut: 0.46, yBot: -HALF + 0.04, yTop: -0.42, bevelX: 0.16, bevelY: 0.09 },
    ]),
    { tint: pal.accent }
  );

  batch.add(
    armor,
    loftSectionsZ([
      { z: HALF + 0.6, xIn: -0.64, xOut: 0.64, yBot: HALF - 0.2, yTop: HALF + 0.06, bevelX: 0.2, bevelY: 0.08 },
      { z: -0.18, xIn: -0.62, xOut: 0.62, yBot: HALF - 0.2, yTop: HALF + 0.06, bevelX: 0.2, bevelY: 0.08 },
    ]),
    { tint: pal.primary }
  );

  for (let i = 0; i < 3; i++) {
    const t = i / 2;
    const vy = -0.24 + t * 0.48;
    const vz = -1.25 + t * 0.78;
    batch.box(dark, [0.04, 0.085, 0.24], {
      pos: [side * 0.59, vy, vz],
      rot: [0.5, 0, 0],
    });
  }

  batch.build(group);
  return { group };
}

function buildHullTrussBlock({ mats, pal }: BlockBuildContext): BuiltBlockResult {
  const group = new THREE.Group();
  const batch = new PartBatch(UV_SCALE);
  const { armor, mech, metal } = mats;
  const e = HALF - 0.12;

  for (const sy of [-1, 1]) {
    for (const sz of [-1, 1]) {
      iBeam(batch, mech, v3(-e, sy * e, sz * e), v3(e, sy * e, sz * e), 0.13, 0.15, { tint: pal.frame });
    }
    for (const sx of [-1, 1]) {
      iBeam(batch, mech, v3(sx * e, sy * e, -e), v3(sx * e, sy * e, e), 0.13, 0.15, { tint: pal.frame });
    }
  }
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      iBeam(batch, metal, v3(sx * e, -e, sz * e), v3(sx * e, e, sz * e), 0.13, 0.15, { tint: pal.steel });
    }
    batch.beam(armor, v3(sx * e, -e, -e), v3(sx * e, e, e), 0.07, 0.085, { tint: pal.primary });
    batch.beam(armor, v3(sx * e, e, -e), v3(sx * e, -e, e), 0.07, 0.085, { tint: pal.secondary });
  }
  batch.build(group);
  return { group };
}

function buildFuelTankBlock({ mats, pal }: BlockBuildContext): BuiltBlockResult {
  const group = new THREE.Group();
  const batch = new PartBatch(UV_SCALE);
  const { armor, metal, chrome } = mats;

  // Sculpted aerodynamic twin-lobe rounded aerospace fuselage tank (ZERO flat cube sides!)
  batch.add(
    armor,
    loftSectionsZ([
      { z: HALF + 0.04, xIn: -HALF - 0.02, xOut: HALF + 0.02, yBot: -HALF + 0.08, yTop: HALF - 0.08, bevelX: 0.36, bevelY: 0.36 },
      { z: -HALF - 0.04, xIn: -HALF - 0.02, xOut: HALF + 0.02, yBot: -HALF + 0.08, yTop: HALF - 0.08, bevelX: 0.36, bevelY: 0.36 },
    ]),
    { tint: pal.primary }
  );
  // Sculpted naval-slate upper dorsal spine ridge
  batch.add(
    armor,
    loftSectionsZ([
      { z: HALF, xIn: -0.44, xOut: 0.44, yBot: HALF - 0.14, yTop: HALF + 0.04, bevelX: 0.12, bevelY: 0.06 },
      { z: -HALF, xIn: -0.44, xOut: 0.44, yBot: HALF - 0.14, yTop: HALF + 0.04, bevelX: 0.12, bevelY: 0.06 },
    ]),
    { tint: pal.secondary }
  );
  for (const sx of [-0.48, 0.48]) {
    batch.add(armor, new THREE.CylinderGeometry(0.36, 0.36, G - 0.1, 18), {
      pos: [sx, -0.02, 0],
      rot: [Math.PI / 2, 0, 0],
      smooth: true,
      tint: pal.primary,
    });
    for (const dz of [-0.44, 0.44]) {
      batch.add(metal, new THREE.TorusGeometry(0.38, 0.03, 6, 18), {
        pos: [sx, -0.02, dz],
        tint: pal.steel,
      });
    }
  }
  batch.pipe(chrome, v3(0, 0.24, -HALF), v3(0, 0.24, HALF), 0.042, { tint: pal.chrome });

  batch.build(group);
  return { group };
}

function buildReactorCoreBlock({ mats, pal }: BlockBuildContext): BuiltBlockResult {
  const group = new THREE.Group();
  const batch = new PartBatch(UV_SCALE);
  const { armor, mech, metal, warm } = mats;

  // Sculpted curved pearl-white chin fairing cradle (zero square blocks!)
  batch.add(
    armor,
    loftOvalZ([
      { z: 1.35, rx: 0.52, ry: 0.32, cy: 0.42 },
      { z: 0.4, rx: 0.96, ry: 0.46, cy: 0.38 },
      { z: -0.4, rx: 0.96, ry: 0.46, cy: 0.38 },
      { z: -1.45, rx: 0.44, ry: 0.26, cy: 0.44 },
    ]),
    { smooth: true, tint: pal.primary }
  );

  // Signature Argama curved ventral ribbed amber-gold radiator/reactor pod!
  const drumProfile: Array<readonly [number, number]> = [
    [0.2, -1.36],
    [0.62, -0.98],
    [0.86, -0.44],
    [0.9, 0.0],
    [0.86, 0.48],
    [0.62, 0.98],
    [0.22, 1.36],
  ];
  batch.add(armor, latheZ(drumProfile, 26), {
    pos: [0, -0.02, 0],
    smooth: true,
    tint: pal.copper,
  });

  // Crisp dark gunmetal curved radiator ribs wrapping the golden core
  for (let i = -4; i <= 4; i++) {
    const z = i * 0.24;
    const r = 0.91 * Math.sqrt(Math.max(0.18, 1 - (z / 1.42) ** 2));
    batch.add(mech, new THREE.TorusGeometry(r, 0.026, 6, 26), {
      pos: [0, -0.02, z],
      tint: pal.frame,
    });
  }
  batch.box(warm, [0.22, 0.05, 1.5], { pos: [0, -0.91, 0] });
  batch.add(metal, new THREE.TorusGeometry(0.44, 0.04, 8, 18), {
    pos: [0, -0.02, -1.14],
    tint: pal.steel,
  });

  batch.build(group);
  return { group };
}

// ---------------------------------------------------------------------------
// 2. COMMAND BRIDGE BLOCKS (ARGAMA DEPLOYABLE BRIDGE & VALKYRIE CANOPY)
// ---------------------------------------------------------------------------

function buildCockpitBastionBlock({ mats, pal, spotLensMat }: BlockBuildContext): BuiltBlockResult {
  const group = new THREE.Group();
  const canopy = new THREE.Group();
  group.add(canopy);

  const hullBatch = new PartBatch(UV_SCALE);
  const { armor, mech, metal, chrome, void: dark } = mats;

  // Swept faceted pearl-white armored bridge glacis & forward prow turret mount
  hullBatch.add(
    armor,
    loftSectionsZ([
      { z: HALF + 0.16, xIn: -0.92, xOut: 0.92, yBot: -HALF, yTop: -0.02, bevelX: 0.28, bevelY: 0.22 },
      { z: -0.45, xIn: -0.82, xOut: 0.82, yBot: -HALF, yTop: -0.1, bevelX: 0.26, bevelY: 0.2 },
      { z: -1.55, xIn: -0.48, xOut: 0.48, yBot: -HALF + 0.06, yTop: -0.28, bevelX: 0.16, bevelY: 0.12 },
    ]),
    { tint: pal.primary }
  );
  // Single iconic forward dark twin-barrel cannon turret nestled cleanly ahead of the bridge!
  hullBatch.add(
    mech,
    loftOvalZ([
      { z: -0.75, rx: 0.32, ry: 0.18, cy: -0.08 },
      { z: -1.25, rx: 0.26, ry: 0.16, cy: -0.14 },
      { z: -1.55, rx: 0.14, ry: 0.1, cy: -0.18 },
    ]),
    { smooth: true, tint: pal.frame }
  );
  for (const sx of [-0.1, 0.1]) {
    hullBatch.pipe(mech, v3(sx, -0.14, -1.25), v3(sx, -0.16, -2.55), 0.036, { tint: pal.frame });
  }

  // Sleek flush twin LED chin light strips
  const headlamps: Triple[] = [
    [0.34, -0.58, -1.48],
    [-0.34, -0.58, -1.48],
  ];
  for (const hp of headlamps) {
    hullBatch.box(dark, [0.22, 0.08, 0.08], { pos: hp });
    const lens = new THREE.Mesh(new THREE.PlaneGeometry(0.16, 0.05), spotLensMat);
    lens.position.set(hp[0], hp[1], hp[2] - 0.045);
    lens.rotation.y = Math.PI;
    group.add(lens);
  }
  hullBatch.build(group);

  // Deployable Argama Command Bridge Tower (elevates & spreads cheek wings on deploy!)
  const bridgeHead = new THREE.Group();
  bridgeHead.position.set(0, 0.34, 0.05);
  canopy.add(bridgeHead);

  const canBatch = new PartBatch(UV_SCALE);
  // Sleek tapered dark neck pedestal
  canBatch.add(
    mech,
    loftSectionsZ([
      { z: 0.65, xIn: -0.46, xOut: 0.46, yBot: -0.48, yTop: 0.06, bevelX: 0.14, bevelY: 0.08 },
      { z: -0.48, xIn: -0.38, xOut: 0.38, yBot: -0.48, yTop: 0.06, bevelX: 0.12, bevelY: 0.08 },
    ]),
    { tint: pal.frame }
  );

  // Razor-sharp raked Gundam-style faceted pearl-white armored bridge helmet
  const headPlan: Point2[] = [
    [-0.74, 0.78],
    [-0.86, -0.18],
    [-0.46, -0.96],
    [0.46, -0.96],
    [0.86, -0.18],
    [0.74, 0.78],
  ];
  canBatch.add(
    armor,
    loft(headPlan, [
      [-0.1, 0.14],
      [0.06, 0.0],
    ]),
    { tint: pal.primary }
  );
  canBatch.add(
    armor,
    loft(headPlan, [
      [0.32, 0.02],
      [0.44, 0.06],
      [0.62, 0.24],
    ]),
    { tint: pal.primary }
  );
  // Swept slate dorsal sensor crown & crimson crest stripe
  canBatch.add(
    armor,
    loftSectionsZ([
      { z: 0.72, xIn: -0.34, xOut: 0.34, yBot: 0.56, yTop: 0.74, bevelX: 0.1, bevelY: 0.05 },
      { z: -0.42, xIn: -0.22, xOut: 0.22, yBot: 0.56, yTop: 0.66, bevelX: 0.06, bevelY: 0.03 },
    ]),
    { tint: pal.secondary }
  );
  canBatch.add(
    armor,
    loftSectionsZ([
      { z: 0.52, xIn: -0.11, xOut: 0.11, yBot: 0.72, yTop: 0.8, bevelX: 0.03, bevelY: 0.02 },
      { z: -0.3, xIn: -0.07, xOut: 0.07, yBot: 0.66, yTop: 0.73, bevelX: 0.02, bevelY: 0.02 },
    ]),
    { tint: pal.accent }
  );

  // Twin swept pearl-white bridge cheek-wings & angled dorsal comms antennae
  const deployFins: Array<{ pivot: THREE.Group; side: 1 | -1 }> = [];
  for (const side of [1, -1] as const) {
    const finPivot = new THREE.Group();
    finPivot.position.set(side * 0.74, 0.42, 0.22);
    bridgeHead.add(finPivot);

    const fb = new PartBatch(UV_SCALE);
    const finPoly: Point2[] =
      side > 0
        ? [[0, -0.48], [1.05, -0.04], [1.34, 0.64], [0, 0.64]]
        : [[0, 0.64], [-1.34, 0.64], [-1.05, -0.04], [0, -0.48]];
    fb.add(armor, loft(finPoly, [[-0.05, 0.02], [0.05, 0.02]]), { tint: pal.primary });
    fb.build(finPivot);
    deployFins.push({ pivot: finPivot, side });

    canBatch.pipe(chrome, v3(side * 0.3, 0.68, 0.36), v3(side * 0.56, 1.46, 0.88), 0.022, { tint: pal.steel });
  }

  // Razor-sharp recessed panoramic command visor slit
  const belt: Point2[] = [
    [-0.72, 0.44],
    [-0.76, -0.18],
    [-0.44, -0.84],
    [0.44, -0.84],
    [0.76, -0.18],
    [0.72, 0.44],
  ];
  const brow: Point2[] = [
    [-0.66, 0.4],
    [-0.7, -0.14],
    [-0.4, -0.74],
    [0.4, -0.74],
    [0.7, -0.14],
    [0.66, 0.4],
  ];
  const glassTris: THREE.Vector3[] = [];
  const cabinTris: THREE.Vector3[] = [];
  const cabinUv: number[] = [];
  const axis = v3(0, 0.2, 0.0);
  for (let i = 0; i < belt.length - 1; i++) {
    const a = v3(belt[i][0], 0.05, belt[i][1]);
    const b = v3(belt[i + 1][0], 0.05, belt[i + 1][1]);
    const c = v3(brow[i + 1][0], 0.33, brow[i + 1][1]);
    const d = v3(brow[i][0], 0.33, brow[i][1]);
    glassTris.push(a, c, b, a, d, c);
    const ia = a.clone().lerp(axis, 0.14);
    const ib = b.clone().lerp(axis, 0.14);
    const ic = c.clone().lerp(axis, 0.14);
    const id = d.clone().lerp(axis, 0.14);
    cabinTris.push(ia, ic, ib, ia, id, ic);
    const u0 = i / (belt.length - 1);
    const u1 = (i + 1) / (belt.length - 1);
    cabinUv.push(u0, 0, u1, 1, u1, 0, u0, 0, u0, 1, u1, 1);
    canBatch.beam(metal, a, d, 0.04, 0.05, { tint: pal.frame });
  }
  const cabinGeo = geometryFromTriangles(cabinTris);
  cabinGeo.setAttribute('uv', new THREE.Float32BufferAttribute(cabinUv, 2));
  const cabinMap = typeof document !== 'undefined' ? createCabinTexture() : null;
  bridgeHead.add(
    new THREE.Mesh(
      cabinGeo,
      new THREE.MeshBasicMaterial({ map: cabinMap, side: THREE.DoubleSide, color: new THREE.Color(1.0, 1.15, 1.25) })
    )
  );
  const glassGeo = geometryFromTriangles(glassTris);
  glassGeo.computeVertexNormals();
  bridgeHead.add(
    new THREE.Mesh(
      glassGeo,
      new THREE.MeshStandardMaterial({
        color: 0x0b2c44,
        metalness: 0.92,
        roughness: 0.06,
        transparent: true,
        opacity: 0.82,
        envMap: mats.armor.envMap,
        envMapIntensity: 1.5,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    )
  );
  canBatch.build(bridgeHead);

  const poseWing = (sweep: number): void => {
    const s = THREE.MathUtils.clamp(sweep, 0, 1);
    const ease = s * s * (3 - 2 * s);
    bridgeHead.position.y = 0.24 + ease * 0.42;
    for (const f of deployFins) {
      f.pivot.rotation.z = f.side * (-0.3 + ease * 0.46);
    }
  };
  poseWing(1);

  return {
    group,
    canopySubgroup: canopy,
    poseWing,
    cockpitEyeLocal: v3(0, 0.46, -0.22),
    headlampLocalPositions: headlamps,
  };
}

function buildCockpitBirdcageBlock({ mats, pal, spotLensMat }: BlockBuildContext): BuiltBlockResult {
  const group = new THREE.Group();
  const canopy = new THREE.Group();
  group.add(canopy);

  const hullBatch = new PartBatch(UV_SCALE);
  const canBatch = new PartBatch(UV_SCALE);
  const { armor, mech, metal, void: dark } = mats;

  hullBatch.add(
    armor,
    loftSectionsZ([
      { z: HALF + 0.1, xIn: -0.78, xOut: 0.78, yBot: -HALF, yTop: -0.28, bevelX: 0.22, bevelY: 0.16 },
      { z: -1.35, xIn: -0.5, xOut: 0.5, yBot: -HALF + 0.08, yTop: -0.34, bevelX: 0.16, bevelY: 0.1 },
    ]),
    { tint: pal.primary }
  );

  const headlamps: Triple[] = [
    [0.38, -0.58, -1.24],
    [-0.38, -0.58, -1.24],
  ];
  for (const hp of headlamps) {
    hullBatch.box(dark, [0.2, 0.08, 0.08], { pos: hp });
    const lens = new THREE.Mesh(new THREE.PlaneGeometry(0.15, 0.05), spotLensMat);
    lens.position.set(hp[0], hp[1], hp[2] - 0.045);
    lens.rotation.y = Math.PI;
    group.add(lens);
  }

  const frontPts = [
    v3(-0.6, -0.32, -0.96),
    v3(0.6, -0.32, -0.96),
    v3(0.42, 0.34, -0.38),
    v3(-0.42, 0.34, -0.38),
  ];
  const rearPts = [
    v3(-0.68, -0.32, 0.74),
    v3(0.68, -0.32, 0.74),
    v3(0.52, 0.48, 0.74),
    v3(-0.52, 0.48, 0.74),
  ];
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    canBatch.beam(armor, frontPts[i], frontPts[j], 0.065, 0.075, { tint: pal.primary });
    canBatch.beam(metal, frontPts[i], rearPts[i], 0.065, 0.075, { tint: pal.steel });
    canBatch.beam(mech, rearPts[i], rearPts[j], 0.075, 0.085, { tint: pal.frame });
  }
  canBatch.add(
    armor,
    loftSectionsZ([
      { z: HALF + 0.12, xIn: -0.66, xOut: 0.66, yBot: -0.34, yTop: 0.52, bevelX: 0.22, bevelY: 0.18 },
      { z: 0.42, xIn: -0.66, xOut: 0.66, yBot: -0.34, yTop: 0.52, bevelX: 0.22, bevelY: 0.18 },
    ]),
    { tint: pal.primary }
  );

  const glass = new THREE.Mesh(
    new THREE.BoxGeometry(1.12, 0.68, 1.44),
    new THREE.MeshStandardMaterial({
      color: 0x0e3d5a,
      metalness: 0.9,
      roughness: 0.06,
      transparent: true,
      opacity: 0.72,
      envMap: mats.armor.envMap,
      envMapIntensity: 1.5,
      side: THREE.DoubleSide,
      depthWrite: false,
    })
  );
  glass.position.set(0, 0.04, -0.06);
  canopy.add(glass);

  hullBatch.build(group);
  canBatch.build(canopy);
  return {
    group,
    canopySubgroup: canopy,
    cockpitEyeLocal: v3(0, 0.18, -0.22),
    headlampLocalPositions: headlamps,
  };
}

// ---------------------------------------------------------------------------
// 3. PROPULSION BLOCKS (SCULPTED ROUNDED NACELLES & SHOULDER THRUSTER PODS)
// ---------------------------------------------------------------------------

function buildEngineMainBlock(ctx: BlockBuildContext): BuiltBlockResult {
  const { mats, pal, coilMat, throatMat, coreMat } = ctx;
  const group = new THREE.Group();
  const batch = new PartBatch(UV_SCALE);
  const { armor, mech, metal, void: dark } = mats;

  // Sculpted rounded-oval aerodynamic cruiser engine nacelle (ZERO square boxes!)
  batch.add(
    armor,
    loftOvalZ([
      { z: 1.05, rx: 0.78, ry: 0.68 },
      { z: 0.55, rx: 0.98, ry: 0.84 },
      { z: -0.2, rx: 0.98, ry: 0.84 },
      { z: -HALF - 0.1, rx: 0.84, ry: 0.74 },
    ]),
    { smooth: true, tint: pal.primary }
  );
  // Crisp dorsal naval-slate cooling spine + crimson accent fin
  batch.add(
    armor,
    loftSectionsZ([
      { z: 0.82, xIn: -0.36, xOut: 0.36, yBot: 0.66, yTop: 0.9, bevelX: 0.12, bevelY: 0.08 },
      { z: -0.65, xIn: -0.44, xOut: 0.44, yBot: 0.66, yTop: 0.9, bevelX: 0.14, bevelY: 0.08 },
    ]),
    { tint: pal.secondary }
  );
  batch.add(
    armor,
    loftSectionsZ([
      { z: 0.76, xIn: -0.14, xOut: 0.14, yBot: 0.86, yTop: 0.98, bevelX: 0.04, bevelY: 0.03 },
      { z: 0.18, xIn: -0.14, xOut: 0.14, yBot: 0.86, yTop: 0.98, bevelX: 0.04, bevelY: 0.03 },
    ]),
    { tint: pal.accent }
  );

  // Deep gunmetal thrust ring + sleek vectoring fusion nozzle bell
  batch.add(mech, new THREE.CylinderGeometry(0.66, 0.74, 0.56, 22), {
    rot: [Math.PI / 2, 0, 0],
    pos: [0, 0, 0.82],
    smooth: true,
    tint: pal.frame,
  });
  batch.add(
    metal,
    latheZ(
      [
        [0.52, 0.82],
        [0.64, 1.08],
        [0.74, 1.38],
        [0.68, 1.44],
        [0.62, 1.44],
        [0.52, 1.1],
        [0.42, 0.84],
      ],
      28
    ),
    { smooth: true, tint: 0x3b4452 }
  );
  petalBell(batch, ctx, .714, 1.22, 14);
  boltedFlange(batch, mats, pal, .846, .15, 10, {pos:[0,0,.844]});
  batch.add(coilMat, new THREE.TorusGeometry(0.56, 0.022, 6, 24), { pos: [0, 0, 1.2], smooth: true });
  batch.add(dark, new THREE.CircleGeometry(0.46, 20), { pos: [0, 0, 0.84] });
  batch.build(group);

  const throat = new THREE.Mesh(new THREE.CircleGeometry(0.46, 24), throatMat);
  throat.position.set(0, 0, 0.96);
  const core = new THREE.Mesh(new THREE.SphereGeometry(0.15, 14, 10), coreMat);
  core.position.set(0, 0, 1.02);
  group.add(throat, core);

  return {
    group,
    mainEngineNozzleLocal: v3(0, 0, 1.4),
  };
}

function buildEngineVtolBlock({ mats, pal, gimbalMat, subCoilMat, subThroatMat }: BlockBuildContext, mirrorX: boolean): BuiltBlockResult {
  const group = new THREE.Group();
  const baseBatch = new PartBatch(UV_SCALE);
  const { armor, mech, metal, void: dark } = mats;
  const side = mirrorX ? -1 : 1;

  // Longer, lower-profile streamlined Argama shoulder pod with tapered aerodynamic tailcone!
  baseBatch.add(
    armor,
    loftSectionsZ([
      { z: 1.75, xIn: -0.44, xOut: 0.44, yBot: -0.44, yTop: 0.42, bevelX: 0.18, bevelY: 0.16 },
      { z: 0.55, xIn: -0.66, xOut: 0.66, yBot: -0.56, yTop: 0.62, bevelX: 0.28, bevelY: 0.24 },
      { z: -0.85, xIn: -0.64, xOut: 0.64, yBot: -0.54, yTop: 0.6, bevelX: 0.28, bevelY: 0.24 },
      { z: -1.02, xIn: -0.52, xOut: 0.52, yBot: -0.42, yTop: 0.48, bevelX: 0.2, bevelY: 0.18 },
    ]),
    { pos: [-side * 0.16, -0.02, 0], tint: pal.primary }
  );

  // Recessed dark forward thruster cavity + twin iconic anodized-gold maneuvering nozzles
  baseBatch.box(dark, [0.84, 0.42, 0.08], { pos: [-side * 0.16, 0.02, -1.01] });
  for (const dx of [-0.22, 0.22]) {
    baseBatch.add(armor, new THREE.TorusGeometry(0.175, 0.044, 8, 20), {
      pos: [-side * 0.16 + dx, 0.02, -1.04],
      smooth: true,
      tint: pal.copper,
    });
    baseBatch.add(dark, new THREE.CircleGeometry(0.135, 16), {
      pos: [-side * 0.16 + dx, 0.02, -1.03],
      rot: [0, Math.PI, 0],
    });
  }
  baseBatch.add(gimbalMat, new THREE.TorusGeometry(0.28, 0.026, 8, 22), {
    pos: [side * 0.5, 0.04, 0.05],
    rot: [0, Math.PI / 2, 0],
    smooth: true,
  });
  baseBatch.build(group);

  // Rotating 360-degree sleek teardrop aerospace vectoring nacelle (NO blocky cube!)
  const pivot = new THREE.Group();
  pivot.name = 'BlockSubEnginePivot';
  pivot.position.set(side * 0.72, 0.04, 0.05);
  group.add(pivot);

  const nb = new PartBatch(UV_SCALE);
  nb.add(
    armor,
    loftOvalZ([
      { z: 0.54, rx: 0.34, ry: 0.34 },
      { z: 0.0, rx: 0.42, ry: 0.42 },
      { z: -0.52, rx: 0.38, ry: 0.38 },
      { z: -0.78, rx: 0.24, ry: 0.24 },
    ]),
    { smooth: true, tint: pal.primary }
  );
  nb.add(mech, new THREE.TorusGeometry(0.25, 0.04, 8, 20), { pos: [0, 0, -0.76], smooth: true, tint: pal.frame });
  nb.add(armor, new THREE.TorusGeometry(0.18, 0.026, 6, 20), { pos: [0, 0, -0.78], smooth: true, tint: pal.copper });

  nb.add(
    metal,
    latheZ(
      [
        [0.24, 0.5],
        [0.32, 0.8],
        [0.36, 1.08],
        [0.32, 1.1],
        [0.24, 0.8],
        [0.18, 0.56],
      ],
      20
    ),
    { smooth: true, tint: 0x454f5e }
  );
  nb.add(subCoilMat, new THREE.TorusGeometry(0.27, 0.015, 6, 20), { pos: [0, 0, 0.86], smooth: true });
  nb.build(pivot);

  const throat = new THREE.Mesh(new THREE.CircleGeometry(0.2, 18), subThroatMat);
  throat.position.z = 0.58;
  pivot.add(throat);

  return {
    group,
    subEnginePivot: pivot,
  };
}

function buildJumpRingBlock({ mats, pal, ringCoilMat }: BlockBuildContext): BuiltBlockResult {
  const group = new THREE.Group();
  const batch = new PartBatch(UV_SCALE);
  const { armor, mech, metal } = mats;
  const ringR = 1.56;

  boltedFlange(batch, mats, pal, 0.68, 0.16, 8, { pos: [0, 0, -HALF + 0.08] });
  batch.add(
    armor,
    loftOvalZ([
      { z: 0.05, rx: 0.52, ry: 0.46 },
      { z: -0.68, rx: 0.68, ry: 0.6 },
    ]),
    { smooth: true, tint: pal.primary }
  );
  for (let i = 0; i < 4; i++) {
    const a = (i * TAU) / 4 + Math.PI / 4;
    batch.beam(
      armor,
      v3(Math.cos(a) * 0.42, Math.sin(a) * 0.42, -0.26),
      v3(Math.cos(a) * ringR, Math.sin(a) * ringR, 0.24),
      0.15,
      0.22,
      { tint: pal.primary }
    );
  }
  batch.build(group);

  const rotor = new THREE.Group();
  rotor.position.set(0, 0, 0.28);
  const rb = new PartBatch(UV_SCALE);
  rb.add(mech, new THREE.TorusGeometry(ringR, 0.095, 8, 24), { smooth: true, tint: pal.frame });
  for (let i = 0; i < 12; i++) {
    const a = (i * TAU) / 12;
    const quat = new THREE.Quaternion().setFromAxisAngle(Z_AXIS, a);
    const isEmitter = i % 3 === 0;
    rb.box(isEmitter ? ringCoilMat : armor, [0.16, 0.24, 0.42], {
      quat,
      pos: [Math.cos(a) * ringR, Math.sin(a) * ringR, 0],
      tint: isEmitter ? 0xffffff : i % 2 === 0 ? pal.primary : pal.secondary,
    });
    if (!isEmitter) {
      rb.box(metal, [0.06, 0.28, 0.14], {
        quat,
        pos: [Math.cos(a) * (ringR + 0.08), Math.sin(a) * (ringR + 0.08), 0],
        tint: pal.steel,
      });
    }
  }
  for (let i=0; i<12; i++) {
    const a = (i+.5)*TAU/12;
    const quat = new THREE.Quaternion().setFromAxisAngle(Z_AXIS,a);
    const pos: Triple = [Math.cos(a)*ringR,Math.sin(a)*ringR,0];
    rb.box(metal,[.24,.49,.265],{pos,quat,tint:pal.steel});
    rb.box(armor,[.162,.32,.301],{pos,quat,tint:i%3 ? pal.secondary : pal.accent});
  }
  rb.build(rotor);
  group.add(rotor);

  return {
    group,
    jumpRingRotor: rotor,
    jumpRingCenterLocal: v3(0, 0, 0.28),
  };
}

// ---------------------------------------------------------------------------
// 4. VARIABLE-GEOMETRY CURVED PODS, WINGS & STABILIZER BLADES
// ---------------------------------------------------------------------------

function buildWingSweepBlock({ mats, pal }: BlockBuildContext, mirrorX: boolean): BuiltBlockResult {
  const group = new THREE.Group();
  const side = mirrorX ? -1 : 1;
  const foldAngle = THREE.MathUtils.degToRad(58);
  const { armor, mech, metal, void: dark } = mats;

  // Elongated organic curved teardrop outboard nacelle pod (sleek & aerodynamic!)
  const baseBatch = new PartBatch(UV_SCALE);
  baseBatch.add(
    armor,
    loftOvalZ([
      { z: 2.55, rx: 0.48, ry: 0.38, cx: -side * 0.08, cy: -0.06 },
      { z: 1.15, rx: 1.04, ry: 0.7, cx: side * 0.05, cy: -0.04 },
      { z: -0.4, rx: 1.12, ry: 0.74, cx: side * 0.06, cy: -0.04 },
      { z: -1.95, rx: 0.68, ry: 0.48, cx: -side * 0.08, cy: -0.08 },
      { z: -2.95, rx: 0.22, ry: 0.18, cx: -side * 0.2, cy: -0.1 },
    ]),
    { smooth: true, tint: pal.primary }
  );

  // Signature curved crescent white outer skirt wrapping the pod with crisp black intake vents!
  const skirtPlan: Point2[] =
    side > 0
      ? [
          [0.32, -1.45],
          [1.45, -0.88],
          [1.82, 0.18],
          [1.56, 1.38],
          [0.42, 1.82],
          [0.2, 0.2],
        ]
      : [
          [-0.2, 0.2],
          [-0.42, 1.82],
          [-1.56, 1.38],
          [-1.82, 0.18],
          [-1.45, -0.88],
          [-0.32, -1.45],
        ];
  baseBatch.add(
    armor,
    loft(skirtPlan, [
      [-0.42, 0.16],
      [-0.16, 0.0],
      [0.18, 0.04],
      [0.38, 0.24],
    ]),
    { tint: pal.primary }
  );
  for (let i = 0; i < 3; i++) {
    const vz = -0.74 + i * 0.72;
    const vx = side * (1.52 + (i === 1 ? 0.22 : 0));
    baseBatch.box(dark, [0.12, 0.22, 0.44], { pos: [vx, -0.04, vz], rot: [0, side * (0.3 - i * 0.3), 0] });
  }

  const hullAnchor = v3(-side * 0.22, 0.18, -0.72);
  clevisYoke(baseBatch, mats, pal, 0.24, 0.28, 0.06, {
    pos: [hullAnchor.x, hullAnchor.y, hullAnchor.z],
    rot: [0, Math.PI / 2, 0],
  });
  baseBatch.build(group);

  // Articulated Variable-Geometry Swept Aerospace Wing Blade
  const wingPivot = new THREE.Group();
  wingPivot.position.set(side * 0.54, 0.22, -0.05);
  group.add(wingPivot);

  const wb = new PartBatch(UV_SCALE);
  const plan: Point2[] = [
    [0.0, -0.86],
    [1.8, -0.18],
    [5.45, 1.6],
    [5.45, 2.48],
    [2.1, 1.94],
    [0.0, 0.98],
  ];
  const mx = (pts: readonly Point2[]): Point2[] =>
    side > 0 ? [...pts] : pts.map(([x, z]) => [-x, z] as const).reverse();

  wb.add(
    armor,
    loft(mx(plan), [
      [-0.14, 0.08],
      [-0.05, 0.01],
      [0.07, 0.01],
      [0.14, 0.09],
    ]),
    { tint: pal.primary }
  );
  const slatePanel = mx([
    [0.75, -0.22],
    [4.5, 1.4],
    [4.5, 2.16],
    [0.75, 0.92],
  ]);
  wb.add(armor, loft(slatePanel, [[0.1, 0.02], [0.16, 0.03]]), { tint: pal.secondary });
  const tipPanel = mx([
    [4.6, 1.38],
    [5.4, 1.66],
    [5.4, 2.42],
    [4.6, 2.2],
  ]);
  wb.add(armor, loft(tipPanel, [[0.1, 0.02], [0.17, 0.02]]), { tint: pal.accent });
  // Angled swept wingtip bladelet
  chamferBox(wb, armor, [0.11, 0.54, 1.16], 0.025, {
    pos: [side * 5.48, 0.16, 2.04],
    rot: [0, 0, -0.26 * side],
    tint: pal.primary,
  });
  chamferBox(wb, armor, [0.13, 0.14, 1.02], 0.02, {
    pos: [side * 5.52, 0.36, 2.06],
    rot: [0, 0, -0.26 * side],
    tint: pal.accent,
  });
  wb.add(metal, new THREE.CylinderGeometry(0.44, 0.5, 0.24, 16), { tint: pal.steel });
  wb.add(mech, new THREE.CylinderGeometry(0.26, 0.28, 0.3, 12), { tint: pal.frame });

  const wingAnchorLocal = v3(side * 1.12, -0.02, -0.24);
  clevisYoke(wb, mats, pal, 0.22, 0.26, 0.055, {
    pos: [wingAnchorLocal.x, wingAnchorLocal.y, wingAnchorLocal.z],
    rot: [0, side * Math.PI * 0.5, 0],
  });
  wb.build(wingPivot);

  const ram = new HydraulicRam(group, mats, pal, 1.25, 0.072, 1.45, 0.042, pal.steel);
  const tmpW = new THREE.Vector3();

  const poseWing = (sweep: number): void => {
    const s = THREE.MathUtils.clamp(sweep, 0, 1);
    wingPivot.rotation.y = -side * (1 - s) * foldAngle;
    wingPivot.updateMatrix();
    tmpW.copy(wingAnchorLocal).applyMatrix4(wingPivot.matrix);
    ram.solve(hullAnchor, tmpW);
  };
  poseWing(1);

  return { group, poseWing };
}

function buildTailFinBlock({ mats, pal }: BlockBuildContext, mirrorX: boolean): BuiltBlockResult {
  const group = new THREE.Group();
  const batch = new PartBatch(UV_SCALE);
  const { armor, mech, metal } = mats;
  const side = mirrorX ? -1 : 1;

  // Tapered teardrop aerodynamic fin root fairing (zero square base block!)
  batch.add(
    armor,
    loftOvalZ([
      { z: 1.05, rx: 0.32, ry: 0.22, cy: -HALF + 0.16 },
      { z: 0.0, rx: 0.52, ry: 0.3, cy: -HALF + 0.2 },
      { z: -1.05, rx: 0.22, ry: 0.16, cy: -HALF + 0.14 },
    ]),
    { smooth: true, tint: pal.primary }
  );

  // Canted stabilizer and exposed hinge barrel.
  const finSub = new THREE.Group();
  finSub.position.set(0, -0.44, 0.12);
  finSub.rotation.z = -side * 0.62;
  batch.add(armor, loftSectionsZ([
    {z:1.92,xIn:-.66,xOut:.66,yBot:-.94,yTop:-.52},
    {z:.24,xIn:-.78,xOut:.78,yBot:-1.03,yTop:-.18},
    {z:-1.21,xIn:-.62,xOut:.62,yBot:-.98,yTop:-.48},
    {z:-1.9,xIn:-.43,xOut:.43,yBot:-1.06,yTop:-.79},
  ]),{tint:pal.secondary});
  for(const sx of [-1,1]) {
    batch.pipe(metal,v3(.67*sx,-.54,-.72),v3(.67*sx,-.54,1.05),.071,{tint:pal.copper});
    for(let i=0;i<5;i++) batch.box(armor,[.29,.09,.076],{
      pos:[sx*.51,-.19-i*.018,i*.21+.18], rot:[.4,0,0],tint:i===0?pal.accent:pal.steel,
    });
  }
  batch.pipe(metal,v3(0,-.48,-.95),v3(0,-.48,.93),.17,{tint:pal.steel});
  for(const z of [-.52,.53]) {
    batch.pipe(armor,v3(0,-.48,z-.1),v3(0,-.48,z+.1),.211,{tint:pal.accent});
  }
  const fb = new PartBatch(UV_SCALE);

  const blade = (ptsYZ: ReadonlyArray<readonly [number, number]>, halfW: number, tint: number): void => {
    fb.add(armor, prismAlongX(ptsYZ, halfW), { tint });
  };
  blade(
    [
      [0, -1.25],
      [2.55, 2.35],
      [2.55, 3.25],
      [0, 1.05],
    ],
    0.09,
    pal.primary
  );
  blade(
    [
      [0.2, -0.68],
      [1.55, 1.38],
      [1.55, 2.02],
      [0.2, 0.76],
    ],
    0.1,
    pal.secondary
  );
  blade(
    [
      [1.92, 1.68],
      [2.56, 2.36],
      [2.56, 3.24],
      [1.92, 2.66],
    ],
    0.105,
    pal.accent
  );
  fb.pipe(metal, v3(0, 0.1, 1.0), v3(0, 2.52, 3.2), 0.038, { tint: pal.steel });
  fb.build(finSub);
  group.add(finSub);

  // Sleek aft gunmetal lance barrel along inboard fairing
  batch.pipe(mech, v3(-side * 0.34, -0.36, -0.85), v3(-side * 0.34, -0.36, 2.75), 0.062, { tint: pal.frame });
  batch.build(group);

  const tipWorld = v3(0, 2.58, 3.22).applyAxisAngle(Z_AXIS, finSub.rotation.z).add(v3(0, -0.44, 0.12));
  return {
    group,
    strobeLocalPositions: [[tipWorld.x, tipWorld.y, tipWorld.z]],
  };
}

function buildAirbrakeJawBlock({ mats, pal }: BlockBuildContext): BuiltBlockResult {
  const group = new THREE.Group();
  const baseBatch = new PartBatch(UV_SCALE);
  const { armor, mech, metal, warm } = mats;
  const maxAngle = THREE.MathUtils.degToRad(58);

  // Low-profile sloped trapezoidal dorsal aero spine bay (blends smoothly into hull, zero boxy toaster!)
  baseBatch.add(
    armor,
    loftSectionsZ([
      { z: HALF + 0.06, xIn: -0.78, xOut: 0.78, yBot: -HALF, yTop: -HALF + 0.24, bevelX: 0.24, bevelY: 0.08 },
      { z: -HALF - 0.06, xIn: -0.78, xOut: 0.78, yBot: -HALF, yTop: -HALF + 0.24, bevelX: 0.24, bevelY: 0.08 },
    ]),
    { tint: pal.frame }
  );
  louverBank(baseBatch, mats, pal, 0.86, 1.14, 6, warm, { pos: [0, -HALF + 0.24, 0] });
  baseBatch.build(group);

  const jaws: Array<{
    side: 1 | -1;
    pivot: THREE.Group;
    ram: HydraulicRam;
    baseAnchor: THREE.Vector3;
    jawAnchor: THREE.Vector3;
  }> = [];

  for (const side of [1, -1] as const) {
    const pivot = new THREE.Group();
    pivot.position.set(side * 0.64, -HALF + 0.24, 0);
    group.add(pivot);

    const jb = new PartBatch(UV_SCALE);
    const pts: Point2[] = [
      [0, -0.74],
      [-0.66, -0.62],
      [-0.68, 0.62],
      [0, 0.74],
    ];
    const poly = side > 0 ? pts : pts.map(([x, z]) => [-x, z] as const).reverse();
    jb.add(mech, loft(poly, [[0, 0.02], [0.06, 0.01], [0.09, 0.03]]), { tint: pal.frame });
    jb.add(armor, loft(poly, [[0.08, 0.04], [0.16, 0.04], [0.22, 0.14]]), { tint: pal.primary });
    chamferBox(jb, armor, [0.14, 0.05, 1.08], 0.015, { pos: [-side * 0.48, 0.2, 0], tint: pal.accent });
    jb.add(metal, new THREE.CylinderGeometry(0.055, 0.055, 1.32, 10), {
      rot: [Math.PI / 2, 0, 0],
      pos: [0, 0.04, 0],
      tint: pal.steel,
    });
    jb.build(pivot);

    const baseAnchor = v3(side * 0.18, -HALF + 0.22, 0);
    const jawAnchor = v3(-side * 0.5, 0.04, 0);
    const ram = new HydraulicRam(group, mats, pal, 0.46, 0.04, 0.5, 0.022, pal.steel);
    jaws.push({ side, pivot, ram, baseAnchor, jawAnchor });
  }

  const tmp = new THREE.Vector3();
  const poseAirbrake = (deploy: number): void => {
    const d = THREE.MathUtils.clamp(deploy, 0, 1);
    const open = d * d * (3 - 2 * d);
    for (const j of jaws) {
      j.pivot.rotation.z = -j.side * open * maxAngle;
      j.pivot.updateMatrix();
      tmp.copy(j.jawAnchor).applyMatrix4(j.pivot.matrix);
      j.ram.solve(j.baseAnchor, tmp);
    }
  };
  poseAirbrake(0);

  return { group, poseAirbrake };
}

// ---------------------------------------------------------------------------
// 5. RETRACTABLE UNDERCARRIAGE POD BLOCK (TAPERED TEARDROP FAIRING)
// ---------------------------------------------------------------------------

function buildGearOleoBlock({ mats, pal }: BlockBuildContext, block: PlacedBlock): BuiltBlockResult {
  const tandem = block.type === 'gear-bogie';
  const group = new THREE.Group();
  const { armor, mech, metal, chrome, void: dark } = mats;
  const radius = SHIP_CONSTANTS.WHEEL_RADIUS;
  const ankleH = 0.3;
  // Keep the vertical reach used by surface contact. The legs fan out
  // from the keel and rake toward the nearest end of the ship.
  const drop = 2.05;
  const yaw = block.rotY * Math.PI / 2;
  const spread = tandem ? 0.84 : 0.73;
  const rake = block.x === 0 ? 1.04 : tandem ? 0.83 : 0.67;
  const offset = v3(Math.sign(block.x) * spread, 0, block.z < 0 ? -rake : rake).applyAxisAngle(UP, -yaw);
  const down = v3(0, -1, 0);
  const axis = new THREE.Vector3();

  // Sleek tapered aerodynamic teardrop ventral fairing (no square hanging box!)
  const baseBatch = new PartBatch(UV_SCALE);
  baseBatch.add(
    armor,
    loftOvalZ([
      { z: 1.02, rx: 0.38, ry: 0.18, cy: HALF - 0.18 },
      { z: 0.35, rx: 0.72, ry: 0.32, cy: HALF - 0.24 },
      { z: -0.35, rx: 0.72, ry: 0.32, cy: HALF - 0.24 },
      { z: -1.06, rx: 0.34, ry: 0.16, cy: HALF - 0.18 },
    ]),
    { smooth: true, tint: pal.primary }
  );
  baseBatch.box(dark, [0.84, 0.05, 0.92], { pos: [0, HALF - 0.54, 0] });
  baseBatch.build(group);

  const hingeY = HALF - 0.45;
  const leg = new THREE.Group();
  leg.name = 'Gear strut';
  leg.position.set(0, hingeY, 0);
  const ub = new PartBatch(UV_SCALE);
  ub.add(mech, new THREE.CylinderGeometry(0.16, 0.16, 0.48, 12), { rot: [0, 0, Math.PI / 2], tint: pal.frame });
  ub.add(armor, new THREE.CylinderGeometry(0.15, 0.13, 1.08, 12), { pos: [0, -0.6, 0], tint: pal.primary });
  chamferBox(ub, armor, [0.32, 0.18, 0.32], 0.04, { pos: [0, -0.82, 0], tint: pal.secondary });
  for (const sx of [-0.16, 0.16]) {
    ub.pipe(chrome, v3(sx, -0.1, 0), v3(sx, -1.08, 0), 0.025, { tint: pal.steel });
  }
  if (tandem) {
    // Twin forged cheek plates flank the shock and carry a through-pin.
    for (const x of [-0.246, 0.246]) {
      ub.add(armor, prismAlongX([[0.08,-0.4],[0.08,0.36],[-0.25,0.44],[-1.1,0.13],[-1.1,-0.16],[-0.63,-0.35]],0.069),
        { pos: [x,0,0], tint: pal.secondary });
      boltedFlange(ub, mats, pal, 0.244, 0.089, 6, { pos: [x * 1.28,-0.21,0],rot: [0,Math.PI / 2,0] });
    }
    ub.pipe(metal, v3(-0.35,-0.21,0), v3(0.35,-0.21,0),0.18,{tint:pal.steel});
    for (const z of [-.14,.14]) {
      ub.pipe(metal, v3(0,-.08,z), v3(0,-1.08,z), .094, { tint:pal.steel });
    }
    for (let i=0; i<4; i++) {
      ub.add(armor, new THREE.CylinderGeometry(.225,.225,.07,10), {pos:[0,-.28-i*.135,0], tint:pal.accent});
    }
  }
  ub.build(leg);

  const piston = new THREE.Mesh(
    ensureWhiteVertexColors(new THREE.CylinderGeometry(tandem ? 0.14 : 0.08, tandem ? 0.14 : 0.08, 1, 12)),
    chrome
  );
  leg.add(piston);
  const sleeve = new THREE.Group();
  const lower = new PartBatch(1.5);
  const width = tandem ? 0.19 : 0.125;
  lower.add(armor, new THREE.CylinderGeometry(width, width * 1.17, 0.54, 10), {
    pos: [0, 0.43, 0], tint: pal.secondary,
  });
  for (const y of [0.21, 0.64]) {
    lower.add(metal, new THREE.CylinderGeometry(width * 1.21, width * 1.21, 0.073, 10), {
      pos: [0, y, 0], tint: pal.steel,
    });
  }
  if (tandem) {
    chamferBox(lower, armor, [0.39, 0.58, 0.29], 0.065, { pos: [0, 0.45, -0.132], tint: pal.secondary });
    lower.box(armor, [0.29, 0.061, 0.024], { pos: [0, 0.56, -0.273], tint: pal.accent });
  }
  lower.build(sleeve);
  leg.add(sleeve);
  group.add(leg);

  const foot = new THREE.Group();
  foot.name = 'Gear ankle';
  // Leave the contact patch level and the axle transverse, even on rotated pods.
  foot.rotation.y = -yaw;
  const padGroup = new THREE.Group();
  const pb = new PartBatch(UV_SCALE);
  const sole = -ankleH;
  pb.add(metal, new THREE.CylinderGeometry(0.58, 0.54, 0.07, 6), { pos: [0, sole + 0.035, 0], tint: pal.frame });
  pb.add(armor, new THREE.CylinderGeometry(0.36, 0.56, 0.12, 6), { pos: [0, sole + 0.12, 0], tint: pal.primary });
  pb.add(armor, new THREE.CylinderGeometry(0.22, 0.3, 0.12, 8), { pos: [0, sole + 0.21, 0], tint: pal.accent });
  pb.add(chrome, new THREE.SphereGeometry(0.12, 12, 8), { smooth: true, tint: pal.chrome });
  pb.build(padGroup);

  const wheelWrap = new THREE.Group();
  const wheels = new THREE.Group();
  const wb = new PartBatch(1);
  wb.add(metal, new THREE.CylinderGeometry(0.11, 0.11, 0.86, 12), { rot: [0, 0, Math.PI / 2], tint: pal.steel });
  wb.add(dark, new THREE.TorusGeometry(radius - 0.145, 0.145, 12, 32), {
    pos: [0.24, 0, 0],
    rot: [0, Math.PI / 2, 0],
    mirror: true,
    smooth: true,
  });
  wb.add(armor, new THREE.CylinderGeometry(0.23, 0.23, 0.25, 16), {
    pos: [0.24, 0, 0],
    rot: [0, 0, Math.PI / 2],
    mirror: true,
    tint: pal.primary,
  });
  for (let i = 0; i < 6; i++) {
    const a = (TAU * i) / 6;
    wb.box(armor, [0.04, 0.13, 0.048], {
      mirror: true,
      rot: [a, 0, 0],
      pos: [0.39, 0.145 * Math.cos(a), 0.145 * Math.sin(a)],
      tint: i === 0 ? pal.accent : pal.steel,
    });
  }
  wb.build(wheels);
  wheels.position.y = radius - ankleH;
  wheelWrap.add(wheels);
  const trailer = tandem ? wheels.clone() : null;
  if (trailer) {
    const boot = new PartBatch(1.5);
    chamferBox(boot, armor, [0.4,0.29,0.46],0.07,{pos:[0,0.1,0],tint:pal.secondary});
    boot.pipe(metal, v3(-0.235,0.076,0), v3(0.235,0.076,0),0.155,{tint:pal.steel});
    boot.build(foot);
    wheels.position.z = -.49;
    trailer.position.z = .49;
    wheelWrap.add(trailer);
    const linkage = new PartBatch(1.5);
    chamferBox(linkage, metal, [.28,.264,1.28], .056, {pos:[0,radius-ankleH,0],tint:pal.steel});
    linkage.pipe(chrome,v3(0,.29,0),v3(0,radius-ankleH,-.48),.055);
    linkage.pipe(chrome,v3(0,.29,0),v3(0,radius-ankleH,.48),.055);
    linkage.build(wheelWrap);
    padGroup.scale.set(1.23,1,1.52);
  }
  foot.add(padGroup, wheelWrap);
  group.add(foot);

  const braceRadius = tandem ? 0.083 : 0.055;
  const brace = new THREE.Mesh(ensureWhiteVertexColors(new THREE.CylinderGeometry(braceRadius, braceRadius, 1, 8)), metal);
  group.add(brace);
  const braceAnchor = v3(0, hingeY, offset.z > 0 ? -0.66 : 0.66);
  const tmpSpan = new THREE.Vector3();

  const { smoothstep, lerp, clamp } = THREE.MathUtils;
  const poseGear = (progress: number, mode: 'PADS' | 'WHEELS', wheelAngle: number, compression: number): void => {
    const p = clamp(progress, 0, 1);
    const travel = smoothstep(p, 0.12, 1);
    const locked = smoothstep(p, 0.78, 1);
    const strokeComp = clamp(compression, 0, 1) * locked * 0.24;
    const vis = p > 0.02;
    leg.visible = foot.visible = brace.visible = vis;
    if (!vis) return;

    // Solve the strut from the ankle. Compression changes only height,
    // keeping the tires and pads from sliding sideways under load.
    axis.set(offset.x * travel, -lerp(0.08, drop, travel) + strokeComp, lerp(0.55, offset.z, travel));
    const len = axis.length();
    foot.position.copy(leg.position).add(axis);
    leg.quaternion.setFromUnitVectors(down, axis.divideScalar(len));
    const shaft = Math.max(0.01, len - 0.9);
    piston.scale.y = shaft;
    piston.position.y = -len + shaft / 2;
    sleeve.position.y = -len;
    sleeve.scale.y = Math.min(1, len / 1.63);
    padGroup.visible = mode !== 'WHEELS';
    wheelWrap.visible = mode === 'WHEELS';
    wheels.rotation.x = wheelAngle;
    if (trailer) trailer.rotation.x = wheelAngle;

    tmpSpan.copy(leg.position).addScaledVector(axis, Math.min(1.04, len * 0.62)).sub(braceAnchor);
    const spanLen = tmpSpan.length();
    brace.position.copy(braceAnchor).addScaledVector(tmpSpan, 0.5);
    brace.scale.set(1, spanLen, 1);
    brace.quaternion.setFromUnitVectors(UP, tmpSpan.divideScalar(spanLen || 1));
  };
  poseGear(1, 'PADS', 0, 0);

  return {
    group,
    poseGear,
    gearFootBottomLocalY: hingeY - drop - ankleH,
  };
}
