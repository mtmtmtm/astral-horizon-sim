import * as THREE from 'three';
import { BLOCK_GRID, type BlockTypeId } from '../../core/blockShip.ts';
import { SHIP_CONSTANTS } from '../../core/constants.ts';
import {
  boltedFlange,
  chamferBox,
  clevisYoke,
  ensureWhiteVertexColors,
  gussetPlate,
  HydraulicRam,
  iBeam,
  louverBank,
  type MechPalette,
} from '../mechKit.ts';
import {
  geometryFromTriangles,
  latheZ,
  loft,
  PartBatch,
  v3,
  type HullMaterials,
  type Point2,
  type Triple,
} from '../shipParts.ts';
import { createCabinTexture } from '../shipTextures.ts';

const TAU = Math.PI * 2;
const G = BLOCK_GRID; // 1.6 m
const HALF = G * 0.5; // 0.8 m
const UP = v3(0, 1, 0);
const Z_AXIS = v3(0, 0, 1);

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

/** Builds a single heavy-mecha modular block centered at local (0,0,0). */
export function buildBlockInstance(
  type: BlockTypeId,
  ctx: BlockBuildContext,
  mirrorX = false
): BuiltBlockResult {
  switch (type) {
    case 'cockpit-bastion':
      return buildCockpitBastionBlock(ctx);
    case 'cockpit-birdcage':
      return buildCockpitBirdcageBlock(ctx);
    case 'hull-cube':
      return buildHullCubeBlock(ctx);
    case 'hull-wedge':
      return buildHullWedgeBlock(ctx);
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
    case 'gear-oleo':
      return buildGearOleoBlock(ctx);
  }
}

// ---------------------------------------------------------------------------
// 1. STRUCTURAL HULL & CORE BLOCKS
// ---------------------------------------------------------------------------

function buildHullCubeBlock({ mats, pal }: BlockBuildContext): BuiltBlockResult {
  const group = new THREE.Group();
  const batch = new PartBatch(2);
  const { armor, mech, metal, chrome } = mats;

  // Recessed dark cast-steel endoskeleton core (creates shadow gaps around outer plates)
  chamferBox(batch, mech, [G - 0.1, G - 0.1, G - 0.1], 0.08, { tint: pal.frame });

  // Heavy beveled floating armor slabs on all 6 faces
  const facePlate = G - 0.24;
  const thick = 0.11;
  const offset = HALF - thick * 0.48;
  chamferBox(batch, armor, [facePlate, thick, facePlate], 0.035, { pos: [0, offset, 0], tint: pal.primary });
  chamferBox(batch, armor, [facePlate, thick, facePlate], 0.035, { pos: [0, -offset, 0], tint: pal.thermal });
  chamferBox(batch, armor, [thick, facePlate, facePlate], 0.035, { pos: [offset, 0, 0], tint: pal.primary });
  chamferBox(batch, armor, [thick, facePlate, facePlate], 0.035, { pos: [-offset, 0, 0], tint: pal.primary });
  chamferBox(batch, armor, [facePlate, facePlate, thick], 0.035, { pos: [0, 0, offset], tint: pal.secondary });
  chamferBox(batch, armor, [facePlate, facePlate, thick], 0.035, { pos: [0, 0, -offset], tint: pal.secondary });

  // Corner steel bumper ribs & bolt bosses
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      batch.box(metal, [0.14, G - 0.04, 0.14], { pos: [sx * (HALF - 0.07), 0, sz * (HALF - 0.07)], tint: pal.steel });
      batch.add(chrome, new THREE.CylinderGeometry(0.045, 0.045, 0.06, 6), {
        pos: [sx * (HALF - 0.24), HALF + 0.015, sz * (HALF - 0.24)],
        tint: pal.chrome,
      });
    }
  }
  // High-visibility accent maintenance band along upper edge
  batch.box(armor, [facePlate * 0.65, 0.045, 0.14], { pos: [0, HALF + 0.01, -0.35], tint: pal.accent });

  batch.build(group);
  return { group };
}

function buildHullWedgeBlock({ mats, pal }: BlockBuildContext): BuiltBlockResult {
  const group = new THREE.Group();
  const batch = new PartBatch(2);
  const { armor, mech, metal, void: dark } = mats;

  // Heavy 45-degree prow wedge: full height at +Z, sloped cleanly down toward -Z nose
  const sideProfile = (x: number): THREE.Vector3[] => [
    v3(x, -HALF + 0.04, HALF),
    v3(x, HALF - 0.04, HALF),
    v3(x, HALF - 0.04, 0.28),
    v3(x, -0.18, -HALF + 0.04),
    v3(x, -HALF + 0.04, -HALF + 0.04),
  ];

  // Build thick solid prism from left/right polygons
  const L = sideProfile(-HALF + 0.05);
  const R = sideProfile(HALF - 0.05);
  const tris: THREE.Vector3[] = [];
  // Left & right caps (fan from index 0)
  for (let i = 1; i < L.length - 1; i++) {
    tris.push(L[0], L[i + 1], L[i]);
    tris.push(R[0], R[i], R[i + 1]);
  }
  // Perimeter quads
  for (let i = 0; i < L.length; i++) {
    const j = (i + 1) % L.length;
    tris.push(L[i], L[j], R[j], L[i], R[j], R[i]);
  }
  batch.add(armor, geometryFromTriangles(tris), { tint: pal.primary });

  // Heavy bolted aft backing flange & recessed dark intake grille on nose tip
  chamferBox(batch, mech, [G - 0.06, G - 0.06, 0.22], 0.04, { pos: [0, 0, HALF - 0.11], tint: pal.frame });
  chamferBox(batch, armor, [G - 0.04, 0.68, 0.26], 0.04, { pos: [0, -0.46, -HALF + 0.13], tint: pal.copper });
  batch.box(dark, [G - 0.36, 0.44, 0.06], { pos: [0, -0.46, -HALF + 0.01] });
  for (let i = 0; i < 5; i++) {
    batch.box(metal, [0.065, 0.38, 0.08], { pos: [-0.46 + i * 0.23, -0.46, -HALF - 0.01], tint: pal.steel });
  }
  // Accent wear strips running down the sloped glacis
  for (const sx of [-0.52, 0.52]) {
    batch.beam(armor, v3(sx, HALF - 0.04, 0.32), v3(sx, -0.14, -HALF + 0.12), 0.12, 0.14, { tint: pal.accent });
  }

  batch.build(group);
  return { group };
}

function buildHullTrussBlock({ mats, pal }: BlockBuildContext): BuiltBlockResult {
  const group = new THREE.Group();
  const batch = new PartBatch(2);
  const { armor, mech, metal, chrome } = mats;
  const e = HALF - 0.1;

  // 12 outer structural flanged edge beams forming an open industrial box-truss
  for (const sy of [-1, 1]) {
    for (const sz of [-1, 1]) {
      iBeam(batch, mech, v3(-e, sy * e, sz * e), v3(e, sy * e, sz * e), 0.18, 0.2, { tint: pal.frame });
    }
    for (const sx of [-1, 1]) {
      iBeam(batch, mech, v3(sx * e, sy * e, -e), v3(sx * e, sy * e, e), 0.18, 0.2, { tint: pal.frame });
    }
  }
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      batch.beam(metal, v3(sx * e, -e, sz * e), v3(sx * e, e, sz * e), 0.16, 0.16, { tint: pal.steel });
      // Corner gusset clamp blocks
      for (const sy of [-1, 1]) {
        chamferBox(batch, armor, [0.24, 0.24, 0.24], 0.03, { pos: [sx * e, sy * e, sz * e], tint: pal.secondary });
      }
    }
  }
  // Internal Warren X cross-braces & heavy copper coolant pipe running fore-aft
  batch.beam(metal, v3(-e, -e, 0), v3(e, e, 0), 0.1, 0.12, { tint: pal.steel });
  batch.beam(metal, v3(-e, e, 0), v3(e, -e, 0), 0.1, 0.12, { tint: pal.steel });
  batch.pipe(chrome, v3(-0.24, 0.18, -HALF), v3(-0.24, 0.18, HALF), 0.075, { tint: pal.copper });
  batch.pipe(metal, v3(0.24, -0.18, -HALF), v3(0.24, -0.18, HALF), 0.06, { tint: pal.steel });
  // Center accent tie-clamp
  chamferBox(batch, armor, [0.76, 0.22, 0.22], 0.03, { pos: [0, 0, 0], tint: pal.accent });

  batch.build(group);
  return { group };
}

function buildFuelTankBlock({ mats, pal }: BlockBuildContext): BuiltBlockResult {
  const group = new THREE.Group();
  const batch = new PartBatch(2);
  const { armor, mech, metal, chrome } = mats;

  // Open steel cradle rails top & bottom so tanks connect cleanly on all 6 faces
  for (const sy of [-1, 1]) {
    chamferBox(batch, mech, [G - 0.12, 0.16, G - 0.12], 0.03, { pos: [0, sy * (HALF - 0.08), 0], tint: pal.frame });
  }
  for (const sx of [-0.66, 0.66]) {
    for (const sz of [-0.66, 0.66]) {
      batch.box(metal, [0.14, G - 0.1, 0.14], { pos: [sx, 0, sz], tint: pal.steel });
    }
  }
  // Massive horizontal cylindrical propellant drum with domed endcaps
  batch.add(armor, new THREE.CylinderGeometry(0.56, 0.56, G - 0.28, 18), {
    rot: [Math.PI / 2, 0, 0],
    smooth: true,
    tint: pal.primary,
  });
  for (const sz of [-1, 1]) {
    batch.add(metal, new THREE.SphereGeometry(0.56, 16, 10), {
      pos: [0, 0, sz * (HALF - 0.18)],
      scale: [1, 1, 0.3],
      smooth: true,
      tint: pal.steel,
    });
    // Heavy ochre retention rings clamping the drum
    batch.add(armor, new THREE.TorusGeometry(0.585, 0.055, 8, 22), {
      pos: [0, 0, sz * 0.38],
      tint: pal.accent,
    });
  }
  // External copper propellant manifold pipes along port & starboard flanks
  for (const sx of [-0.64, 0.64]) {
    batch.pipe(chrome, v3(sx, 0.26, -HALF), v3(sx, 0.26, HALF), 0.055, { tint: pal.copper });
    batch.pipe(chrome, v3(sx, -0.26, -HALF), v3(sx, -0.26, HALF), 0.045, { tint: pal.copper });
  }

  batch.build(group);
  return { group };
}

function buildReactorCoreBlock({ mats, pal, coilMat }: BlockBuildContext): BuiltBlockResult {
  const group = new THREE.Group();
  const batch = new PartBatch(2);
  const { armor, mech, metal, chrome, vent } = mats;

  // Heavy ribbed octagonal steel cage around glowing fusion containment core
  for (const sz of [-1, 1]) {
    boltedFlange(batch, mats, pal, 0.76, 0.18, 8, { pos: [0, 0, sz * (HALF - 0.09)] });
  }
  for (let k = 0; k < 4; k++) {
    const a = (k * TAU) / 4 + Math.PI / 4;
    batch.beam(
      armor,
      v3(Math.cos(a) * 0.72, Math.sin(a) * 0.72, -HALF + 0.1),
      v3(Math.cos(a) * 0.72, Math.sin(a) * 0.72, HALF - 0.1),
      0.22,
      0.22,
      { tint: k % 2 === 0 ? pal.secondary : pal.accent }
    );
  }
  // Glowing cyan containment core cylinder + machined copper coils
  batch.add(vent, new THREE.CylinderGeometry(0.46, 0.46, G - 0.3, 18), {
    rot: [Math.PI / 2, 0, 0],
    smooth: true,
  });
  for (const dz of [-0.42, 0, 0.42]) {
    batch.add(mech, new THREE.TorusGeometry(0.56, 0.065, 8, 22), { pos: [0, 0, dz], tint: pal.frame });
    batch.add(coilMat, new THREE.TorusGeometry(0.5, 0.025, 6, 22), { pos: [0, 0, dz + 0.18] });
  }
  batch.add(chrome, new THREE.TorusGeometry(0.62, 0.04, 6, 20), { pos: [0, 0, 0], tint: pal.copper });
  // Dorsal heat louver cap
  louverBank(batch, mats, pal, 0.92, 1.0, 5, vent, { pos: [0, HALF - 0.04, 0] });

  batch.build(group);
  return { group };
}

// ---------------------------------------------------------------------------
// 2. COMMAND BRIDGES
// ---------------------------------------------------------------------------

function buildCockpitBastionBlock({ mats, pal, spotLensMat }: BlockBuildContext): BuiltBlockResult {
  const group = new THREE.Group();
  const canopy = new THREE.Group();
  group.add(canopy);

  const hullBatch = new PartBatch(2);
  const canBatch = new PartBatch(2);
  const { armor, mech, metal, chrome, warm, void: dark } = mats;

  // Heavy lower mounting plinth + forward armored chin bumper (extends forward for sleek prow)
  chamferBox(hullBatch, mech, [G - 0.06, 0.56, G + 0.55], 0.05, { pos: [0, -0.52, -0.22], tint: pal.frame });
  chamferBox(hullBatch, armor, [G - 0.16, 0.24, 0.95], 0.04, { pos: [0, -0.24, -0.95], tint: pal.primary });
  // Recessed forward sensor bar
  hullBatch.box(dark, [0.95, 0.16, 0.08], { pos: [0, -0.52, -1.28] });
  hullBatch.box(warm, [0.22, 0.1, 0.09], { pos: [0, -0.52, -1.3] });

  // Twin caged chin headlamps
  const headlamps: Triple[] = [
    [0.54, -0.52, -1.26],
    [-0.54, -0.52, -1.26],
  ];
  for (const hp of headlamps) {
    hullBatch.add(metal, new THREE.CylinderGeometry(0.14, 0.11, 0.24, 12), {
      pos: hp,
      rot: [Math.PI / 2, 0, 0],
      tint: pal.steel,
    });
    const lens = new THREE.Mesh(new THREE.CircleGeometry(0.1, 14), spotLensMat);
    lens.position.set(hp[0], hp[1], hp[2] - 0.125);
    lens.rotation.y = Math.PI;
    group.add(lens);
  }

  // Faceted armored canopy mullions + overhanging gunship brow (hidden in COCKPIT mode)
  const belt: Point2[] = [
    [-0.78, 0.78],
    [-0.78, -0.35],
    [-0.52, -1.02],
    [0.52, -1.02],
    [0.78, -0.35],
    [0.78, 0.78],
  ];
  const brow: Point2[] = [
    [-0.62, 0.72],
    [-0.6, -0.18],
    [-0.4, -0.68],
    [0.4, -0.68],
    [0.6, -0.18],
    [0.62, 0.72],
  ];
  const low = (i: number) => v3(belt[i][0], -0.22, belt[i][1]);
  const high = (i: number) => v3(brow[i][0], 0.68, brow[i][1]);
  const axis = v3(0, 0.2, 0.05);
  const glassTris: THREE.Vector3[] = [];
  const cabinTris: THREE.Vector3[] = [];
  const cabinUv: number[] = [];

  for (let i = 0; i < belt.length - 1; i++) {
    const a = low(i);
    const b = low(i + 1);
    const c = high(i + 1);
    const d = high(i);
    glassTris.push(a, c, b, a, d, c);
    const ia = a.clone().lerp(axis, 0.16);
    const ib = b.clone().lerp(axis, 0.16);
    const ic = c.clone().lerp(axis, 0.16);
    const id = d.clone().lerp(axis, 0.16);
    cabinTris.push(ia, ic, ib, ia, id, ic);
    const u0 = i / (belt.length - 1);
    const u1 = (i + 1) / (belt.length - 1);
    cabinUv.push(u0, 0, u1, 1, u1, 0, u0, 0, u0, 1, u1, 1);

    canBatch.beam(mech, a, b, 0.11, 0.12, { tint: pal.frame });
    canBatch.beam(armor, d, c, 0.13, 0.16, { tint: pal.secondary });
    canBatch.beam(metal, a, d, 0.085, 0.1, { tint: pal.steel });
  }
  canBatch.beam(metal, low(belt.length - 1), high(belt.length - 1), 0.085, 0.1, { tint: pal.steel });

  // Heavy overhanging roof armor cap + accent hatch + twin roll-cage rails + lidar mast
  canBatch.add(
    armor,
    loft(brow, [
      [0.64, 0],
      [0.78, 0.04],
      [0.86, 0.14],
    ]),
    { tint: pal.primary }
  );
  chamferBox(canBatch, armor, [0.76, 0.1, 0.88], 0.025, { pos: [0, 0.86, 0.08], tint: pal.accent });
  for (const sx of [-0.48, 0.48]) {
    canBatch.pipe(chrome, v3(sx, 0.84, -0.58), v3(sx, 0.84, 0.64), 0.042, { tint: pal.steel });
  }
  // Aft armored bulkhead sealing cleanly to rear block
  chamferBox(canBatch, armor, [G - 0.12, 1.05, 0.24], 0.04, { pos: [0, 0.22, HALF - 0.12], tint: pal.secondary });

  const cabinGeo = geometryFromTriangles(cabinTris);
  cabinGeo.setAttribute('uv', new THREE.Float32BufferAttribute(cabinUv, 2));
  const cabinMap = typeof document !== 'undefined' ? createCabinTexture() : null;
  canopy.add(
    new THREE.Mesh(
      cabinGeo,
      new THREE.MeshBasicMaterial({ map: cabinMap, side: THREE.DoubleSide, color: new THREE.Color(1.4, 1.3, 1.2) })
    )
  );
  const glassGeo = geometryFromTriangles(glassTris);
  glassGeo.computeVertexNormals();
  canopy.add(
    new THREE.Mesh(
      glassGeo,
      new THREE.MeshStandardMaterial({
        color: 0x10384e,
        metalness: 0.9,
        roughness: 0.08,
        transparent: true,
        opacity: 0.74,
        envMap: mats.armor.envMap,
        envMapIntensity: 1.4,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    )
  );

  hullBatch.build(group);
  canBatch.build(canopy);
  return {
    group,
    canopySubgroup: canopy,
    cockpitEyeLocal: v3(0, 0.22, -0.25),
    headlampLocalPositions: headlamps,
  };
}

function buildCockpitBirdcageBlock({ mats, pal, spotLensMat }: BlockBuildContext): BuiltBlockResult {
  const group = new THREE.Group();
  const canopy = new THREE.Group();
  group.add(canopy);

  const hullBatch = new PartBatch(2);
  const canBatch = new PartBatch(2);
  const { armor, mech, metal, chrome } = mats;

  // Heavy lower bolted turret collar & forward roll-bar bumper
  chamferBox(hullBatch, mech, [G - 0.1, 0.36, G - 0.08], 0.04, { pos: [0, -HALF + 0.18, 0], tint: pal.frame });
  chamferBox(hullBatch, armor, [1.46, 0.2, 0.28], 0.03, { pos: [0, -0.58, -1.04], tint: pal.accent });

  const headlamps: Triple[] = [
    [0.52, -0.58, -1.16],
    [-0.52, -0.58, -1.16],
  ];
  for (const hp of headlamps) {
    hullBatch.add(metal, new THREE.CylinderGeometry(0.13, 0.1, 0.22, 12), {
      pos: hp,
      rot: [Math.PI / 2, 0, 0],
      tint: pal.steel,
    });
    const lens = new THREE.Mesh(new THREE.CircleGeometry(0.095, 14), spotLensMat);
    lens.position.set(hp[0], hp[1], hp[2] - 0.115);
    lens.rotation.y = Math.PI;
    group.add(lens);
  }

  // Panoramic crane-deck glasshouse + heavy external riveted roll-cage girders
  const cagePts = [
    v3(-0.74, -0.42, -1.02),
    v3(0.74, -0.42, -1.02),
    v3(0.74, 0.54, -0.82),
    v3(-0.74, 0.54, -0.82),
  ];
  const rearPts = [
    v3(-0.76, -0.42, 0.72),
    v3(0.76, -0.42, 0.72),
    v3(0.72, 0.68, 0.72),
    v3(-0.72, 0.68, 0.72),
  ];
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    canBatch.beam(armor, cagePts[i], cagePts[j], 0.095, 0.1, { tint: pal.accent });
    canBatch.beam(metal, cagePts[i], rearPts[i], 0.09, 0.1, { tint: pal.steel });
    canBatch.beam(mech, rearPts[i], rearPts[j], 0.11, 0.12, { tint: pal.frame });
  }
  // Overhead protective steel cross-ribs
  for (const dz of [-0.45, 0.1]) {
    canBatch.beam(metal, v3(-0.74, 0.6, dz), v3(0.74, 0.6, dz), 0.07, 0.08, { tint: pal.steel });
  }
  chamferBox(canBatch, armor, [1.5, 0.96, 0.24], 0.04, { pos: [0, 0.14, HALF - 0.12], tint: pal.primary });
  // External side grab-handles & roof radar dome
  canBatch.pipe(chrome, v3(0.84, 0.22, -0.65), v3(0.84, 0.22, 0.55), 0.036, { mirror: true, tint: pal.chrome });
  canBatch.add(metal, new THREE.CylinderGeometry(0.18, 0.24, 0.22, 12), { pos: [0, 0.78, 0.35], tint: pal.steel });

  // Wrap-around faceted glasshouse box
  const glass = new THREE.Mesh(
    new THREE.BoxGeometry(1.42, 0.96, 1.56),
    new THREE.MeshStandardMaterial({
      color: 0x164c64,
      metalness: 0.88,
      roughness: 0.07,
      transparent: true,
      opacity: 0.66,
      envMap: mats.armor.envMap,
      envMapIntensity: 1.5,
      side: THREE.DoubleSide,
      depthWrite: false,
    })
  );
  glass.position.set(0, 0.08, -0.14);
  canopy.add(glass);

  hullBatch.build(group);
  canBatch.build(canopy);
  return {
    group,
    canopySubgroup: canopy,
    cockpitEyeLocal: v3(0, 0.18, -0.25),
    headlampLocalPositions: headlamps,
  };
}

// ---------------------------------------------------------------------------
// 3. PROPULSION BLOCKS
// ---------------------------------------------------------------------------

function buildEngineMainBlock({ mats, pal, coilMat, throatMat, coreMat }: BlockBuildContext): BuiltBlockResult {
  const group = new THREE.Group();
  const batch = new PartBatch(2);
  const { armor, mech, metal, chrome, void: dark } = mats;

  // Standardized front bolted thrust flange at -Z face
  boltedFlange(batch, mats, pal, 0.76, 0.2, 10, { pos: [0, 0, -HALF + 0.1] });

  // Heavy cylindrical fusion drum + 4 armored thrust collar bays
  batch.add(mech, new THREE.CylinderGeometry(0.68, 0.74, 0.9, 20), {
    rot: [Math.PI / 2, 0, 0],
    pos: [0, 0, -0.25],
    smooth: true,
    tint: pal.frame,
  });
  for (let k = 0; k < 4; k++) {
    const a = (k * TAU) / 4 + Math.PI / 4;
    chamferBox(batch, armor, [0.52, 0.18, 0.74], 0.03, {
      pos: [Math.cos(a) * 0.68, Math.sin(a) * 0.68, -0.24],
      rot: [0, 0, a - Math.PI / 2],
      tint: k % 2 === 0 ? pal.primary : pal.accent,
    });
    // Angled chrome hydraulic gimbal actuators bracing the bell
    const pA = v3(Math.cos(a) * 0.76, Math.sin(a) * 0.76, -0.1);
    const pB = v3(Math.cos(a) * 0.78, Math.sin(a) * 0.78, 0.96);
    const mid = pA.clone().lerp(pB, 0.55);
    batch.pipe(armor, pA, mid, 0.065, { tint: pal.accent });
    batch.pipe(chrome, mid, pB, 0.038, { tint: pal.chrome });
  }
  // Copper collector torus
  batch.add(chrome, new THREE.TorusGeometry(0.74, 0.045, 8, 24), {
    pos: [0, 0, 0.18],
    smooth: true,
    tint: pal.copper,
  });

  // Monumental ribbed flared fusion bell extending from z=0.18 to z=1.42
  batch.add(
    metal,
    latheZ(
      [
        [0.54, 0.18],
        [0.64, 0.48],
        [0.78, 0.96],
        [0.86, 1.36],
        [0.8, 1.42],
        [0.74, 1.42],
        [0.64, 1.0],
        [0.48, 0.62],
        [0.42, 0.42],
      ],
      28
    ),
    { smooth: true, tint: 0x343a42 }
  );
  for (const [z, r] of [
    [0.58, 0.68],
    [0.95, 0.8],
    [1.26, 0.87],
  ] as const) {
    batch.add(metal, new THREE.TorusGeometry(r, 0.03, 6, 24), { pos: [0, 0, z], smooth: true, tint: pal.steel });
  }
  for (const [z, r] of [
    [0.68, 0.52],
    [1.06, 0.66],
  ] as const) {
    batch.add(coilMat, new THREE.TorusGeometry(r, 0.02, 6, 24), { pos: [0, 0, z], smooth: true });
  }
  batch.add(dark, new THREE.CircleGeometry(0.45, 20), { pos: [0, 0, 0.36] });
  batch.build(group);

  const throat = new THREE.Mesh(new THREE.CircleGeometry(0.46, 24), throatMat);
  throat.position.set(0, 0, 0.56);
  const core = new THREE.Mesh(new THREE.SphereGeometry(0.16, 14, 10), coreMat);
  core.position.set(0, 0, 0.62);
  group.add(throat, core);

  return {
    group,
    mainEngineNozzleLocal: v3(0, 0, 1.36),
  };
}

function buildEngineVtolBlock({ mats, pal, gimbalMat, subCoilMat, subThroatMat }: BlockBuildContext, mirrorX: boolean): BuiltBlockResult {
  const group = new THREE.Group();
  const baseBatch = new PartBatch(2);
  const { armor, mech, metal, chrome, vent, cyan } = mats;
  const side = mirrorX ? -1 : 1;

  // Heavy inboard mounting stub & flanged I-beam pylon arm connecting from -side*HALF to pivot at (0,0,0)
  boltedFlange(baseBatch, mats, pal, 0.48, 0.14, 8, {
    pos: [-side * (HALF - 0.07), 0, 0],
    rot: [0, Math.PI / 2, 0],
  });
  iBeam(baseBatch, mech, v3(-side * (HALF - 0.08), 0, 0), v3(-side * 0.42, 0, 0), 0.32, 0.42, { tint: pal.frame });
  baseBatch.add(gimbalMat, new THREE.TorusGeometry(0.32, 0.028, 8, 24), {
    pos: [-side * 0.46, 0, 0],
    rot: [0, Math.PI / 2, 0],
    smooth: true,
  });
  baseBatch.build(group);

  // Rotating 360-degree nacelle pivot (rotates around local X!)
  const pivot = new THREE.Group();
  pivot.name = 'BlockSubEnginePivot';
  group.add(pivot);

  const nb = new PartBatch(2);
  const octShell = (profile: ReadonlyArray<readonly [number, number]>): THREE.BufferGeometry => {
    const g = latheZ(profile, 8);
    g.rotateZ(Math.PI / 8);
    return g;
  };
  nb.add(mech, octShell([[0.28, -0.78], [0.42, -0.62], [0.43, 0.42], [0.3, 0.58]]), { tint: pal.frame });
  nb.add(armor, octShell([[0.24, -0.88], [0.33, -0.88], [0.45, -0.62], [0.48, -0.28], [0.4, -0.26]]), { tint: pal.copper });
  nb.add(armor, octShell([[0.4, -0.22], [0.49, -0.2], [0.49, 0.22], [0.4, 0.24]]), { tint: pal.primary });
  nb.add(armor, octShell([[0.4, 0.28], [0.48, 0.3], [0.43, 0.5], [0.34, 0.6]]), { tint: pal.secondary });

  // Forward circular intake + stator blades
  nb.add(metal, new THREE.TorusGeometry(0.28, 0.04, 8, 20), { pos: [0, 0, -0.88], smooth: true, tint: pal.steel });
  nb.add(cyan, new THREE.TorusGeometry(0.16, 0.016, 6, 20), { pos: [0, 0, -0.85] });

  // Dorsal & ventral glowing heat louvers + bolted axle index wheels
  for (const s of [1, -1]) {
    nb.box(vent, [0.24, 0.03, 0.36], { pos: [0, s * 0.47, 0] });
    nb.add(armor, new THREE.TorusGeometry(0.24, 0.04, 6, 16), {
      pos: [s * 0.48, 0, 0],
      rot: [0, Math.PI / 2, 0],
      tint: pal.accent,
    });
    nb.add(chrome, new THREE.CylinderGeometry(0.12, 0.12, 0.08, 8), {
      pos: [s * 0.5, 0, 0],
      rot: [0, 0, Math.PI / 2],
      tint: pal.chrome,
    });
  }

  // Cooled vectoring bell (reaches z = 1.18)
  nb.add(
    metal,
    latheZ(
      [
        [0.24, 0.56],
        [0.34, 0.88],
        [0.4, 1.16],
        [0.36, 1.18],
        [0.26, 0.86],
        [0.18, 0.62],
      ],
      22
    ),
    { smooth: true, tint: 0x867d76 }
  );
  nb.add(subCoilMat, new THREE.TorusGeometry(0.29, 0.015, 6, 22), { pos: [0, 0, 0.92], smooth: true });
  nb.build(pivot);

  const throat = new THREE.Mesh(new THREE.CircleGeometry(0.21, 18), subThroatMat);
  throat.position.z = 0.64;
  pivot.add(throat);

  return {
    group,
    subEnginePivot: pivot,
  };
}

function buildJumpRingBlock({ mats, pal, ringCoilMat }: BlockBuildContext): BuiltBlockResult {
  const group = new THREE.Group();
  const batch = new PartBatch(2);
  const { armor, mech, metal } = mats;
  const ringR = 2.25;

  // Heavy spine mounting collar + 4 radial structural struts holding the stator ring
  boltedFlange(batch, mats, pal, 0.72, 0.18, 8, { pos: [0, 0, -HALF + 0.09] });
  chamferBox(batch, mech, [0.88, 0.88, 0.65], 0.04, { pos: [0, 0, -0.35], tint: pal.frame });
  for (let i = 0; i < 4; i++) {
    const a = (i * TAU) / 4 + Math.PI / 4;
    batch.beam(
      armor,
      v3(Math.cos(a) * 0.4, Math.sin(a) * 0.4, -0.3),
      v3(Math.cos(a) * ringR, Math.sin(a) * ringR, 0.35),
      0.16,
      0.22,
      { tint: pal.secondary }
    );
  }
  batch.build(group);

  // Rotating electromagnetic clamp ring rotor
  const rotor = new THREE.Group();
  rotor.position.set(0, 0, 0.42);
  const rb = new PartBatch(2);
  rb.add(mech, new THREE.TorusGeometry(ringR, 0.085, 8, 48), { tint: pal.frame });
  for (let i = 0; i < 18; i++) {
    const a = (i * TAU) / 18;
    const quat = new THREE.Quaternion().setFromAxisAngle(Z_AXIS, a);
    rb.box(i % 3 === 0 ? ringCoilMat : metal, [0.1, 0.18, 0.34], {
      quat,
      pos: [Math.cos(a) * ringR, Math.sin(a) * ringR, 0],
      tint: i % 3 === 0 ? 0xffffff : pal.steel,
    });
  }
  rb.build(rotor);
  group.add(rotor);

  return {
    group,
    jumpRingRotor: rotor,
    jumpRingCenterLocal: v3(0, 0, 0.42),
  };
}

// ---------------------------------------------------------------------------
// 4. AERODYNAMICS & FLIGHT SURFACES
// ---------------------------------------------------------------------------

function buildWingSweepBlock({ mats, pal }: BlockBuildContext, mirrorX: boolean): BuiltBlockResult {
  const group = new THREE.Group();
  const side = mirrorX ? -1 : 1;
  const foldAngle = THREE.MathUtils.degToRad(55);
  const { armor, mech, metal, chrome } = mats;

  // Fixed slewing-bearing turret bolted onto the 1.6m grid cell
  const baseBatch = new PartBatch(2);
  chamferBox(baseBatch, mech, [G - 0.1, 0.62, G - 0.1], 0.05, { pos: [0, -0.45, 0], tint: pal.frame });
  baseBatch.add(metal, new THREE.CylinderGeometry(0.76, 0.82, 0.22, 22), { pos: [0, -0.04, 0], tint: pal.steel });
  baseBatch.add(armor, new THREE.CylinderGeometry(0.36, 0.42, 0.16, 8), { pos: [0, 0.46, 0], tint: pal.accent });
  baseBatch.add(chrome, new THREE.CylinderGeometry(0.14, 0.14, 0.12, 6), { pos: [0, 0.56, 0], tint: pal.chrome });
  // Fixed clevis anchor for the hydraulic sweep ram
  const hullAnchor = v3(-side * 0.55, 0.08, -0.68);
  clevisYoke(baseBatch, mats, pal, 0.34, 0.38, 0.08, {
    pos: [hullAnchor.x, hullAnchor.y, hullAnchor.z],
    rot: [0, Math.PI / 2, 0],
  });
  baseBatch.build(group);

  // Articulated heavy folding wing blade extending 5.6 m outboard along +side*X
  const wingPivot = new THREE.Group();
  wingPivot.position.set(0, 0.16, 0);
  group.add(wingPivot);

  const wb = new PartBatch(2);
  // Giant toothed ring hub
  wb.add(metal, new THREE.CylinderGeometry(0.72, 0.76, 0.34, 20), { tint: pal.steel });
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * TAU;
    wb.box(metal, [0.09, 0.18, 0.14], {
      pos: [Math.cos(a) * 0.76, 0, Math.sin(a) * 0.76],
      rot: [0, -a, 0],
      tint: i % 4 === 0 ? pal.accent : pal.steel,
    });
  }

  const plan: Point2[] = [
    [0.2, -0.62],
    [2.2, 0.18],
    [5.6, 2.35],
    [5.6, 3.42],
    [2.4, 2.45],
    [0.2, 0.88],
  ];
  const mx = (pts: readonly Point2[]): Point2[] =>
    side > 0 ? [...pts] : pts.map(([x, z]) => [-x, z] as const).reverse();

  // Dark structural torsion box
  wb.add(mech, loft(mx(plan), [[-0.18, 0.06], [-0.1, 0.02], [0.1, 0.02], [0.16, 0.06]]), { tint: pal.frame });
  // Floating beveled armor panels
  const panel1 = mx([[0.55, -0.35], [2.4, 0.42], [2.4, 2.18], [0.55, 0.8]]);
  const panel2 = mx([[2.55, 0.52], [5.4, 2.4], [5.4, 3.3], [2.55, 2.35]]);
  wb.add(armor, loft(panel1, [[0.11, 0.03], [0.22, 0.02], [0.26, 0.06]]), { tint: pal.primary });
  wb.add(armor, loft(panel2, [[0.11, 0.03], [0.2, 0.02], [0.24, 0.06]]), { tint: pal.secondary });
  // Heavy canted wingtip stabilizer fence with ochre stripe
  chamferBox(wb, armor, [0.15, 0.68, 1.38], 0.03, {
    pos: [side * 5.65, 0.16, 2.88],
    rot: [0, 0, -0.15 * side],
    tint: pal.primary,
  });
  chamferBox(wb, armor, [0.18, 0.16, 1.2], 0.02, {
    pos: [side * 5.68, 0.42, 2.9],
    rot: [0, 0, -0.15 * side],
    tint: pal.accent,
  });

  const wingAnchorLocal = v3(side * 1.48, -0.06, -0.18);
  clevisYoke(wb, mats, pal, 0.3, 0.34, 0.07, {
    pos: [wingAnchorLocal.x, wingAnchorLocal.y, wingAnchorLocal.z],
    rot: [0, side * Math.PI * 0.5, 0],
  });
  wb.build(wingPivot);

  // Live 2-point chrome hydraulic sweep ram
  const ram = new HydraulicRam(group, mats, pal, 1.45, 0.095, 1.65, 0.055, pal.accent);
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
  const batch = new PartBatch(2);
  const { armor, mech, metal } = mats;
  const side = mirrorX ? -1 : 1;

  // Heavy root mounting cradle
  chamferBox(batch, mech, [0.95, 0.44, G - 0.08], 0.04, { pos: [0, -HALF + 0.22, 0], tint: pal.frame });
  gussetPlate(batch, armor, v3(0, -0.38, -0.68), v3(0, -0.38, 0.68), v3(side * 0.45, 0.55, 0.68), 0.14, {
    tint: pal.secondary,
  });

  // Tall canted vertical stabilizer fin
  const finShape = (pts: Point2[], halfW: number, tint: number): void => {
    batch.add(
      armor,
      loft(pts, [
        [-halfW, 0.04],
        [-halfW * 0.65, 0],
        [halfW * 0.65, 0],
        [halfW, 0.04],
      ]),
      { rot: [0, 0, side * 1.34], pos: [0, -0.35, 0], tint }
    );
  };
  finShape([[0, -0.74], [2.7, 0.45], [2.7, 1.3], [0, 0.78]], 0.14, pal.primary);
  finShape([[0.25, -0.4], [2.05, 0.45], [2.05, 1.16], [0.25, 0.68]], 0.155, pal.frame);
  finShape([[2.1, 0.28], [2.64, 0.52], [2.64, 1.24], [2.1, 1.18]], 0.16, pal.accent);
  batch.pipe(metal, v3(0, -0.2, 0.76), v3(side * 0.62, 2.28, 1.26), 0.065, { tint: pal.steel });

  batch.build(group);
  return {
    group,
    strobeLocalPositions: [[side * 0.64, 2.34, 1.26]],
  };
}

function buildAirbrakeJawBlock({ mats, pal }: BlockBuildContext): BuiltBlockResult {
  const group = new THREE.Group();
  const baseBatch = new PartBatch(2);
  const { armor, mech, metal, warm } = mats;
  const maxAngle = THREE.MathUtils.degToRad(64);

  // Heavy dorsal mounting base + glowing internal heat sink revealed when jaws open
  chamferBox(baseBatch, mech, [G - 0.1, 0.34, G - 0.08], 0.04, { pos: [0, -HALF + 0.17, 0], tint: pal.frame });
  louverBank(baseBatch, mats, pal, 0.92, 1.18, 6, warm, { pos: [0, -HALF + 0.34, 0] });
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
    pivot.position.set(side * 0.68, -HALF + 0.36, 0);
    group.add(pivot);

    const jb = new PartBatch(1.5);
    const pts: Point2[] = [
      [0, -0.72],
      [-0.72, -0.64],
      [-0.78, 0.64],
      [0, 0.72],
    ];
    const poly = side > 0 ? pts : pts.map(([x, z]) => [-x, z] as const).reverse();
    jb.add(mech, loft(poly, [[0, 0.02], [0.1, 0.01], [0.14, 0.04]]), { tint: pal.frame });
    jb.add(armor, loft(poly, [[0.12, 0.04], [0.22, 0.02], [0.25, 0.06]]), { tint: pal.primary });
    chamferBox(jb, armor, [0.2, 0.08, 1.18], 0.02, { pos: [-side * 0.56, 0.24, 0], tint: pal.accent });
    for (let i = 0; i < 3; i++) {
      chamferBox(jb, metal, [0.2, 0.08, 0.18], 0.015, {
        pos: [-side * 0.76, 0.14, -0.44 + i * 0.44 + (side > 0 ? 0 : 0.1)],
        tint: pal.steel,
      });
    }
    jb.add(metal, new THREE.CylinderGeometry(0.075, 0.075, 1.4, 10), {
      rot: [Math.PI / 2, 0, 0],
      pos: [0, 0.06, 0],
      tint: pal.steel,
    });
    jb.build(pivot);

    const baseAnchor = v3(side * 0.2, -HALF + 0.34, 0);
    const jawAnchor = v3(-side * 0.54, 0.04, 0);
    const ram = new HydraulicRam(group, mats, pal, 0.48, 0.045, 0.52, 0.026, pal.accent);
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
// 5. UNDERCARRIAGE POD BLOCK
// ---------------------------------------------------------------------------

function buildGearOleoBlock({ mats, pal }: BlockBuildContext): BuiltBlockResult {
  const group = new THREE.Group();
  const { armor, mech, metal, chrome, void: dark } = mats;
  const radius = SHIP_CONSTANTS.WHEEL_RADIUS;
  const ankleH = 0.3;
  const fullLength = 2.05; // extends cleanly ~1.85m below block bottom!

  // Heavy recessed gear housing box at top of cell
  const baseBatch = new PartBatch(2);
  chamferBox(baseBatch, mech, [G - 0.14, 0.58, G - 0.14], 0.04, { pos: [0, HALF - 0.29, 0], tint: pal.frame });
  chamferBox(baseBatch, armor, [G - 0.36, 0.22, G - 0.36], 0.03, { pos: [0, HALF - 0.08, 0], tint: pal.secondary });
  baseBatch.box(dark, [1.1, 0.05, 1.1], { pos: [0, HALF - 0.58, 0] });
  baseBatch.build(group);

  // Articulated upper oleo leg pivoting from (0, HALF - 0.45, 0)
  const hingeY = HALF - 0.45;
  const leg = new THREE.Group();
  leg.position.set(0, hingeY, 0);
  const ub = new PartBatch(2);
  ub.add(mech, new THREE.CylinderGeometry(0.18, 0.18, 0.52, 12), { rot: [0, 0, Math.PI / 2], tint: pal.frame });
  ub.add(armor, new THREE.CylinderGeometry(0.165, 0.145, 1.08, 10), { pos: [0, -0.6, 0], tint: pal.primary });
  chamferBox(ub, armor, [0.38, 0.22, 0.38], 0.03, { pos: [0, -0.82, 0], tint: pal.accent });
  for (const sx of [-0.18, 0.18]) {
    ub.pipe(chrome, v3(sx, -0.1, 0), v3(sx, -1.08, 0), 0.03, { tint: pal.copper });
  }
  ub.build(leg);

  const piston = new THREE.Mesh(
    ensureWhiteVertexColors(new THREE.CylinderGeometry(0.082, 0.082, 0.96, 12)),
    chrome
  );
  leg.add(piston);
  group.add(leg);

  // Foot: swappable hex VTOL pad & dual-tire runway bogie
  const foot = new THREE.Group();
  const padGroup = new THREE.Group();
  const pb = new PartBatch(2);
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
  wb.add(dark, new THREE.TorusGeometry(radius - 0.145, 0.145, 12, 26), {
    pos: [0.24, 0, 0],
    rot: [0, Math.PI / 2, 0],
    mirror: true,
    smooth: true,
  });
  wb.add(armor, new THREE.CylinderGeometry(0.23, 0.23, 0.25, 16), {
    pos: [0.24, 0, 0],
    rot: [0, 0, Math.PI / 2],
    mirror: true,
    tint: pal.steel,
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
  foot.add(padGroup, wheelWrap);
  group.add(foot);

  // Diagonal drag brace
  const brace = new THREE.Mesh(ensureWhiteVertexColors(new THREE.CylinderGeometry(0.055, 0.055, 1, 8)), metal);
  group.add(brace);
  const braceAnchor = v3(0, hingeY, -0.56);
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

    const len = lerp(0.55, fullLength, travel) - strokeComp;
    const fold = (1 - travel) * 1.42;
    leg.rotation.x = fold;
    piston.position.y = -(len - 0.48);

    const footY = hingeY - Math.cos(fold) * len;
    const footZ = Math.sin(fold) * len;
    foot.position.set(0, footY, footZ);
    padGroup.visible = mode !== 'WHEELS';
    wheelWrap.visible = mode === 'WHEELS';
    wheels.rotation.x = wheelAngle;

    const kneeY = hingeY - Math.cos(fold) * len * 0.5;
    const kneeZ = Math.sin(fold) * len * 0.5;
    tmpSpan.set(0, kneeY - braceAnchor.y, kneeZ - braceAnchor.z);
    const spanLen = tmpSpan.length();
    brace.position.set(0, braceAnchor.y + tmpSpan.y * 0.5, braceAnchor.z + tmpSpan.z * 0.5);
    brace.scale.set(1, spanLen, 1);
    brace.quaternion.setFromUnitVectors(UP, tmpSpan.divideScalar(spanLen || 1));
  };
  poseGear(1, 'PADS', 0, 0);

  return {
    group,
    poseGear,
    gearFootBottomLocalY: hingeY - fullLength - ankleH,
  };
}
