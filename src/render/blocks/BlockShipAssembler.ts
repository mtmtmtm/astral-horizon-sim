import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  BLOCK_GRID,
  getBlockDef,
  sanitizeBlueprint,
  type BlockShipBlueprint,
  type PlacedBlock,
} from '../../core/blockShip.ts';
import { SHIP_CONSTANTS } from '../../core/constants.ts';
import { getFinishDef } from '../../core/shipConfig.ts';
import { buildMechPalette, type MechPalette } from '../mechKit.ts';
import { v3, type HullMaterials, type Triple } from '../shipParts.ts';
import { buildBlockInstance, type BlockBuildContext } from './BlockGeometry.ts';

export interface AssembledBlockShip {
  blueprint: BlockShipBlueprint;
  palette: MechPalette;
  /** Vertical shift applied to the whole block assembly so feet touch -GEAR_HEIGHT exactly. */
  verticalOffset: number;
  /** Pilot's eye position in ship coordinates (follows the placed Command Bridge block!). */
  cockpitEye: THREE.Vector3;
  /** Main fusion engine plume anchor positions in ship coordinates. */
  mainNozzles: Array<{ pos: THREE.Vector3; dir: THREE.Vector3 }>;
  /** 360-degree vectoring sub-engine pivots attached inside hull space. */
  subEnginePivots: Array<{ pivot: THREE.Group; front: boolean }>;
  impellers: THREE.Group[];
  /** Placed jump-drive ring rotors + world centers in ship space. */
  jumpRings: Array<{ rotor: THREE.Group; center: THREE.Vector3 }>;
  /** Strobe & headlamp world positions in ship coordinates. */
  strobes: Triple[];
  headlamps: Triple[];
  /** Invisible per-block snap collider meshes (for 3D Hangar face-snapping raycasts). */
  colliders: THREE.Mesh[];
  poseWings: (sweep: number) => void;
  poseAirbrakes: (deploy: number) => void;
  poseGear: (progress: number, mode: 'PADS' | 'WHEELS', wheelAngle: number, compression: number) => void;
}

export interface BlockAssembleHooks {
  coilMat: THREE.MeshStandardMaterial;
  ringCoilMat: THREE.MeshStandardMaterial;
  gimbalMat: THREE.MeshStandardMaterial;
  subCoilMat: THREE.MeshStandardMaterial;
  subThroatMat: THREE.MeshBasicMaterial;
  throatMat: THREE.MeshBasicMaterial;
  coreMat: THREE.MeshBasicMaterial;
  spotLensMat: THREE.MeshBasicMaterial;
}

const sharedColliderGeo = new THREE.BoxGeometry(BLOCK_GRID, BLOCK_GRID, BLOCK_GRID);
const sharedColliderMat = new THREE.MeshBasicMaterial({ visible: false });

/**
 * Assembles any player-constructed BlockShipBlueprint into Three.js hull, canopy,
 * and raycast collider groups, automatically grounding the lowest landing gear pads
 * to exact -SHIP_CONSTANTS.GEAR_HEIGHT (-3.40 m).
 */
export function assembleBlockShip(
  rawBlueprint: Partial<BlockShipBlueprint> | undefined,
  hullRoot: THREE.Group,
  canopyRoot: THREE.Group,
  colliderRoot: THREE.Group,
  mats: HullMaterials,
  hooks: BlockAssembleHooks
): AssembledBlockShip {
  const blueprint = sanitizeBlueprint(rawBlueprint);
  const finish = getFinishDef(blueprint.finish);
  const palette = buildMechPalette(finish, blueprint.wear);

  mats.armor.roughness = THREE.MathUtils.lerp(.68, 1, blueprint.wear);
  mats.armor.envMapIntensity = THREE.MathUtils.lerp(1.26, .85, blueprint.wear);
  mats.mech.envMapIntensity = THREE.MathUtils.lerp(1.05, 0.72, blueprint.wear);

  const ctx: BlockBuildContext = { mats, pal: palette, ...hooks };

  // Pass 1: Build every block and discover lowest gear/hull bottom for exact vertical grounding
  let minGearBottom = Infinity;
  let minHullBottom = Infinity;
  const built: Array<{ block: PlacedBlock; res: ReturnType<typeof buildBlockInstance> }> = [];

  for (const block of blueprint.blocks) {
    const res = buildBlockInstance(block.type, ctx, Boolean(block.mirrorX));
    const cellY = block.y * BLOCK_GRID;
    if (res.gearFootBottomLocalY !== undefined) {
      minGearBottom = Math.min(minGearBottom, cellY + res.gearFootBottomLocalY);
    }
    minHullBottom = Math.min(minHullBottom, cellY - BLOCK_GRID * 0.5);
    built.push({ block, res });
  }

  // Ground lowest gear footpad to exactly -GEAR_HEIGHT (-3.40 m); fallback to -HULL_RADIUS if no gear
  const verticalOffset = Number.isFinite(minGearBottom)
    ? -SHIP_CONSTANTS.GEAR_HEIGHT - minGearBottom
    : -SHIP_CONSTANTS.HULL_RADIUS - minHullBottom;

  const wingPosers: Array<(s: number) => void> = [];
  const brakePosers: Array<(d: number) => void> = [];
  const gearPosers: Array<(p: number, m: 'PADS' | 'WHEELS', a: number, c: number) => void> = [];
  const mainNozzles: Array<{ pos: THREE.Vector3; dir: THREE.Vector3 }> = [];
  const subEnginePivots: Array<{ pivot: THREE.Group; front: boolean }> = [];
  const jumpRings: Array<{ rotor: THREE.Group; center: THREE.Vector3 }> = [];
  const strobes: Triple[] = [];
  const headlamps: Triple[] = [];
  const colliders: THREE.Mesh[] = [];
  let cockpitEye = v3(0, 1.38, -4.88);

  const qRot = new THREE.Quaternion();
  const yAxis = v3(0, 1, 0);

  for (const { block, res } of built) {
    const wx = block.x * BLOCK_GRID;
    const wy = block.y * BLOCK_GRID + verticalOffset;
    const wz = block.z * BLOCK_GRID;
    const rotRad = (block.rotY * Math.PI) / 2;
    qRot.setFromAxisAngle(yAxis, rotRad);

    res.group.position.set(wx, wy, wz);
    res.group.rotation.y = rotRad;
    hullRoot.add(res.group);

    // Move canopy subgroup into canopyRoot (matching transform) so COCKPIT camera hides it cleanly
    if (res.canopySubgroup) {
      res.group.remove(res.canopySubgroup);
      res.canopySubgroup.position.set(wx, wy, wz);
      res.canopySubgroup.rotation.y = rotRad;
      canopyRoot.add(res.canopySubgroup);
    }

    // Add invisible 1.6m snap collider box for pinpoint 3D Hangar face-raycasting
    const col = new THREE.Mesh(sharedColliderGeo, sharedColliderMat);
    col.position.set(wx, wy, wz);
    col.userData = {
      blockId: block.id,
      gx: block.x,
      gy: block.y,
      gz: block.z,
      type: block.type,
      isCommand: Boolean(getBlockDef(block.type).isCommand),
    };
    colliderRoot.add(col);
    colliders.push(col);

    if (res.poseWing) wingPosers.push(res.poseWing);
    if (res.poseAirbrake) brakePosers.push(res.poseAirbrake);
    if (res.poseGear) gearPosers.push(res.poseGear);

    if (res.cockpitEyeLocal) {
      cockpitEye = res.cockpitEyeLocal.clone().applyQuaternion(qRot).add(v3(wx, wy, wz));
    }
    if (res.mainEngineNozzleLocal) {
      const pos = res.mainEngineNozzleLocal.clone().applyQuaternion(qRot).add(v3(wx, wy, wz));
      const dir = v3(0, 0, 1).applyQuaternion(qRot).normalize();
      mainNozzles.push({ pos, dir });
    }
    if (res.subEnginePivot) {
      subEnginePivots.push({ pivot: res.subEnginePivot, front: block.z < 0 });
    }
    if (res.jumpRingRotor && res.jumpRingCenterLocal) {
      const center = res.jumpRingCenterLocal.clone().applyQuaternion(qRot).add(v3(wx, wy, wz));
      jumpRings.push({ rotor: res.jumpRingRotor, center });
    }
    if (res.strobeLocalPositions) {
      for (const lp of res.strobeLocalPositions) {
        const wp = v3(...lp).applyQuaternion(qRot).add(v3(wx, wy, wz));
        strobes.push([wp.x, wp.y, wp.z]);
      }
    }
    if (res.headlampLocalPositions) {
      for (const lp of res.headlampLocalPositions) {
        const wp = v3(...lp).applyQuaternion(qRot).add(v3(wx, wy, wz));
        headlamps.push([wp.x, wp.y, wp.z]);
      }
    }
  }

  // Block-level batches are stationary relative to the grid. Articulated
  // parts live in child groups, and snap boxes are in a separate raycast tree.
  const batches = new Map<THREE.Material, THREE.BufferGeometry[]>();
  for (const { res } of built) {
    res.group.updateMatrix();
    for (const mesh of [...res.group.children]) {
      if (!(mesh instanceof THREE.Mesh) || !mesh.userData.staticBatch) continue;
      const geometry = mesh.geometry as THREE.BufferGeometry;
      geometry.applyMatrix4(res.group.matrix);
      res.group.remove(mesh);
      const bucket = batches.get(mesh.material);
      if (bucket) bucket.push(geometry);
      else batches.set(mesh.material, [geometry]);
    }
    if (!res.group.children.length) hullRoot.remove(res.group);
  }
  for (const [material, pieces] of batches) {
    if (pieces.length === 1) hullRoot.add(new THREE.Mesh(pieces[0], material));
    else {
      const merged = mergeGeometries(pieces);
      if (!merged) throw new Error('Incompatible hull geometry');
      hullRoot.add(new THREE.Mesh(merged, material));
      for (const piece of pieces) piece.dispose();
    }
  }

  return {
    blueprint,
    palette,
    verticalOffset,
    cockpitEye,
    mainNozzles,
    subEnginePivots,
    impellers: built.flatMap(({ res }) => res.impeller ? [res.impeller] : []),
    jumpRings,
    strobes,
    headlamps,
    colliders,
    poseWings: (sweep: number) => {
      for (const fn of wingPosers) fn(sweep);
    },
    poseAirbrakes: (deploy: number) => {
      for (const fn of brakePosers) fn(deploy);
    },
    poseGear: (progress: number, mode: 'PADS' | 'WHEELS', wheelAngle: number, compression: number) => {
      for (const fn of gearPosers) fn(progress, mode, wheelAngle, compression);
    },
  };
}
