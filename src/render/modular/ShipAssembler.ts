import * as THREE from 'three';
import { getFinishDef, sanitizeShipConfig, type ShipConfig } from '../../core/shipConfig.ts';
import { PartBatch, type HullMaterials } from '../shipParts.ts';
import { buildMechPalette, type MechPalette } from '../mechKit.ts';
import { buildAirbrakeCrocodile } from './parts/airbrakeCrocodile.ts';
import { buildBridgeBastion } from './parts/bridgeBastion.ts';
import { buildDriveFurnace } from './parts/driveFurnace.ts';
import { buildGearAtlas, type GearPoseInput } from './parts/gearAtlas.ts';
import { buildSpineTwinKeel } from './parts/spineTwinKeel.ts';
import { buildSubEngineCyclops, type SubEngineBuildHooks } from './parts/subEngineCyclops.ts';
import { buildWingsLockjaw } from './parts/wingsLockjaw.ts';

export interface AssembledShipRig {
  config: ShipConfig;
  palette: MechPalette;
  subEnginePivots: Array<{ pivot: THREE.Group; front: boolean; side: 1 | -1 }>;
  poseWings: (sweep: number) => void;
  poseAirbrakes: (deploy: number) => void;
  poseGear: (input: GearPoseInput) => void;
}

export interface AssembleHooks extends SubEngineBuildHooks {
  coilMat: THREE.MeshStandardMaterial;
  ringCoilMat: THREE.MeshStandardMaterial;
}

/**
 * Assembles all 7 modular mechanical slots + finish palette into the provided
 * Three.js hull, canopy, and jump-ring rotor groups.
 *
 * Adding future variants (choices B/C/D per slot) simply adds dispatch branches
 * here while preserving every locked socket and clearance contract.
 */
export function assembleModularShip(
  rawConfig: Partial<ShipConfig> | undefined,
  hull: THREE.Group,
  canopy: THREE.Group,
  ringRotor: THREE.Group,
  hullBatch: PartBatch,
  mats: HullMaterials,
  hooks: AssembleHooks
): AssembledShipRig {
  const config = sanitizeShipConfig(rawConfig);
  const finish = getFinishDef(config.finish);
  const palette = buildMechPalette(finish, config.wear);

  // Adjust material roughness/env contrast slightly with the weathering wear slider
  mats.armor.roughness = THREE.MathUtils.lerp(0.86, 1.0, config.wear);
  mats.armor.envMapIntensity = THREE.MathUtils.lerp(1.22, 0.78, config.wear);
  mats.mech.envMapIntensity = THREE.MathUtils.lerp(1.08, 0.72, config.wear);

  // 1. Core Spine & Chassis (owns female mating collars & actuation gearwheels)
  const gearWheels = buildSpineTwinKeel(hull, hullBatch, mats, palette);

  // 2. Bridge & Bow (exterior prow + separable canopy)
  buildBridgeBastion(hullBatch, canopy, mats, palette);

  // 3. Folding Wings [J] (completely decoupled from airbrakes)
  const poseWings = buildWingsLockjaw(hull, hullBatch, mats, palette);

  // 4. Dorsal Airbrakes [I] (independent spine mount)
  const poseAirbrakes = buildAirbrakeCrocodile(hull, hullBatch, mats, palette);

  // 5. 4× 360° Vectoring Sub-Engine Pods
  const subEnginePivots = buildSubEngineCyclops(hull, hullBatch, mats, palette, hooks);

  // 6. Main Fusion Drive, Canted Tail & Jump Ring Rotor
  buildDriveFurnace(hullBatch, ringRotor, mats, palette, hooks.coilMat, hooks.ringCoilMat);

  // 7. Undercarriage [G / U] with live touchdown oleo compression
  const poseGear = buildGearAtlas(hull, hullBatch, mats, palette, gearWheels);

  return {
    config,
    palette,
    subEnginePivots,
    poseWings,
    poseAirbrakes,
    poseGear,
  };
}
