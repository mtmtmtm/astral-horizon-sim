import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  BLOCK_CATALOG,
  BLOCK_SHIP_PRESETS,
  computeBlockShipSpec,
  createDefaultBlueprint,
  decodeBlueprintCode,
  encodeBlueprintCode,
  placeBlockOnBlueprint,
  removeBlockFromBlueprint,
} from '../../core/blockShip.ts';
import { SHIP_CONSTANTS } from '../../core/constants.ts';
import { BOUNDED_STAT_LIMITS } from '../../core/shipConfig.ts';
import { getPlanetById } from '../../data/galaxy.ts';
import { FlightController } from '../../physics/flightController.ts';
import { type HullMaterials } from '../shipParts.ts';
import { assembleBlockShip } from './BlockShipAssembler.ts';

function dummyMaterials(): HullMaterials {
  const m = new THREE.MeshStandardMaterial();
  return {
    armor: m,
    mech: m,
    thermal: m,
    metal: m,
    chrome: m,
    void: m,
    cyan: m,
    vent: m,
    warm: m,
  };
}

function assembleForTest(bp = createDefaultBlueprint()) {
  const hull = new THREE.Group();
  const canopy = new THREE.Group();
  const colliders = new THREE.Group();
  const mats = dummyMaterials();
  const rig = assembleBlockShip(bp, hull, canopy, colliders, mats, {
    coilMat: mats.cyan,
    ringCoilMat: mats.cyan,
    gimbalMat: mats.cyan,
    subCoilMat: mats.cyan,
    subThroatMat: new THREE.MeshBasicMaterial(),
    throatMat: new THREE.MeshBasicMaterial(),
    coreMat: new THREE.MeshBasicMaterial(),
    spotLensMat: new THREE.MeshBasicMaterial(),
  });
  return { hull, canopy, colliders, rig };
}

describe('Freeform Block-Grid Spaceship Constructor', () => {
  it('assembles all starter presets and grounds every gear-equipped preset to -GEAR_HEIGHT', () => {
    for (const preset of BLOCK_SHIP_PRESETS) {
      const bp = preset.create();
      const { hull, rig } = assembleForTest(bp);
      expect(rig.colliders.length).toBe(bp.blocks.length);

      rig.poseGear(1, 'PADS', 0, 0);
      rig.poseWings(1);
      rig.poseAirbrakes(0);
      hull.updateMatrixWorld(true);

      const box = new THREE.Box3().setFromObject(hull, true);
      expect(box.min.y).toBeCloseTo(-SHIP_CONSTANTS.GEAR_HEIGHT, 1);

      const spec = computeBlockShipSpec(bp);
      expect(spec.certified).toBe(true);
      expect(spec.counts.command).toBe(1);
      expect(rig.mainNozzles).toHaveLength(spec.counts.mainEngines);
      expect(rig.subEnginePivots).toHaveLength(spec.counts.vtolPods);
      expect(rig.impellers).toHaveLength(bp.blocks.filter((b) => b.type === 'hull-turbine').length);
      expect(spec.constants.MAIN_ENGINE_ACCEL).toBeGreaterThanOrEqual(BOUNDED_STAT_LIMITS.MAIN_ENGINE_ACCEL[0]);
      expect(spec.constants.VTOL_ACCEL).toBeGreaterThanOrEqual(BOUNDED_STAT_LIMITS.VTOL_ACCEL[0]);
    }
  });

  it.each([
    ['mastiff', 4],
    ['longhaul', 2],
    ['prospector', 2],
  ] as const)('folds both sides of %s vertically without striking the ground', (id, count) => {
    const bp = BLOCK_SHIP_PRESETS.find((p) => p.id === id)!.create();
    expect(computeBlockShipSpec(bp).counts.wings).toBe(count);
    const { hull, rig } = assembleForTest(bp);
    rig.poseGear(1, 'PADS', 0, 1);
    const bounds = (progress: number) => {
      rig.poseWings(progress);
      hull.updateMatrixWorld(true);
      return new THREE.Box3().setFromObject(hull, true);
    };
    const flat = bounds(1);
    const vertical = bounds(0);
    expect(vertical.max.y).toBeGreaterThan(flat.max.y + 1);
    expect(vertical.max.x).toBeLessThan(flat.max.x - 3);
    expect(vertical.min.x).toBeGreaterThan(flat.min.x + 3);
    for (let i = 0; i <= 20; i++) {
      const box = bounds(i / 20);
      expect(box.min.y).toBeCloseTo(flat.min.y, 4);
      expect(box.max.x).toBeCloseTo(-box.min.x, 4);
    }
    expect(bounds(0)).toEqual(vertical);
  });

  it.each(['mastiff', 'black-kite'])('splays %s gear while keeping the contact points level under load', (id) => {
    const bp = BLOCK_SHIP_PRESETS.find((p) => p.id === id)!.create();
    // Include rotated custom gear mounts.
    bp.blocks.filter((b) => b.type.startsWith('gear-')).forEach((b, i) => {
      b.rotY = (i % 4) as 0 | 1 | 2 | 3;
    });
    const { hull, rig } = assembleForTest(bp);
    const ankles = hull.getObjectsByProperty('name', 'Gear ankle');
    expect(ankles).toHaveLength(computeBlockShipSpec(bp).counts.gearPods);
    for (const mode of ['PADS', 'WHEELS'] as const) {
      rig.poseGear(1, mode, 0, 0);
      hull.updateMatrixWorld(true);
      const resting = ankles.map((ankle) => ankle.getWorldPosition(new THREE.Vector3()));
      for (const [i, ankle] of ankles.entries()) {
        const strut = ankle.parent!.getObjectByName('Gear strut')!;
        const pivot = strut.getWorldPosition(new THREE.Vector3());
        const delta = resting[i].clone().sub(pivot);
        expect(delta.x * Math.sign(pivot.x)).toBeGreaterThanOrEqual(0);
        expect(delta.z * Math.sign(pivot.z)).toBeGreaterThan(0.6);
        expect(delta.normalize().dot(new THREE.Vector3(0, -1, 0).transformDirection(strut.matrixWorld))).toBeCloseTo(1);
        expect(ankle.getWorldQuaternion(new THREE.Quaternion()).angleTo(new THREE.Quaternion())).toBeCloseTo(0);
      }
      rig.poseGear(1, mode, 2, 1);
      for (const [i, ankle] of ankles.entries()) {
        const shift = ankle.getWorldPosition(new THREE.Vector3()).sub(resting[i]);
        expect(shift.x).toBeCloseTo(0);
        expect(shift.z).toBeCloseTo(0);
        expect(shift.y).toBeCloseTo(0.24);
      }
      rig.poseGear(0, mode, 0, 0);
      expect(ankles.every((a) => !a.visible)).toBe(true);
    }
  });

  it('builds every single block type in BLOCK_CATALOG cleanly with outward-facing winding', () => {
    const bp = {
      version: 2 as const,
      name: 'Catalog Showcase',
      finish: 'argama-pearl' as const,
      wear: 0.1,
      blocks: BLOCK_CATALOG.map((def, i) => ({
        id: `t-${i}`,
        type: def.id,
        x: (i % 5) - 2,
        y: Math.floor(i / 5) - 2,
        z: 0,
        rotY: (i % 4) as 0 | 1 | 2 | 3,
      })),
    };
    const { hull, rig } = assembleForTest(bp);
    expect(rig.colliders.length).toBe(BLOCK_CATALOG.length);

    // Verify closed solid hull meshes have strictly positive signed volume (outward normals, no backface holes)
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    const ab = new THREE.Vector3();
    const ac = new THREE.Vector3();
    let totalSignedVol = 0;
    hull.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const geo = obj.geometry;
      const pos = geo.getAttribute('position');
      if (!pos) return;
      const idx = geo.getIndex();
      const triCount = idx ? idx.count / 3 : pos.count / 3;
      for (let t = 0; t < triCount; t++) {
        const i0 = idx ? idx.getX(t * 3) : t * 3;
        const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
        const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
        a.fromBufferAttribute(pos, i0);
        b.fromBufferAttribute(pos, i1);
        c.fromBufferAttribute(pos, i2);
        ab.crossVectors(b, c);
        totalSignedVol += a.dot(ab) / 6;
      }
      ac.set(0, 0, 0);
    });
    expect(totalSignedVol).toBeGreaterThan(20);
  });

  it('snaps blocks onto open cells with X-mirror symmetry and updates bounded stats live', () => {
    const core = BLOCK_SHIP_PRESETS.find((p) => p.id === 'starter-core')!.create();
    const baseSpec = computeBlockShipSpec(core);

    // Snap a mirrored pair of Furnace Main Drives at (±1, 0, 2)
    const withDrives = placeBlockOnBlueprint(core, 'engine-main', 1, 0, 2, 0, true);
    expect(withDrives).not.toBeNull();
    expect(withDrives!.blocks.length).toBe(core.blocks.length + 2);
    expect(withDrives!.blocks.some((b) => b.x === 1 && b.y === 0 && b.z === 2 && b.type === 'engine-main')).toBe(true);
    expect(withDrives!.blocks.some((b) => b.x === -1 && b.y === 0 && b.z === 2 && b.type === 'engine-main')).toBe(true);

    // Cannot place onto an already occupied cell
    expect(placeBlockOnBlueprint(withDrives!, 'hull-cube', 1, 0, 2, 0, false)).toBeNull();

    // Snap mirrored Folding Wings + Airbrake
    const withWings = placeBlockOnBlueprint(withDrives!, 'wing-sweep', 2, 0, 0, 0, true)!;
    const withBrake = placeBlockOnBlueprint(withWings, 'airbrake-jaw', 0, 1, 0, 0, true)!;
    const upgradedSpec = computeBlockShipSpec(withBrake);

    expect(upgradedSpec.constants.MAIN_ENGINE_ACCEL).toBeGreaterThan(baseSpec.constants.MAIN_ENGINE_ACCEL);
    expect(upgradedSpec.constants.GLIDE_LIFT_MUL).toBeGreaterThan(baseSpec.constants.GLIDE_LIFT_MUL);
    expect(upgradedSpec.constants.AIRBRAKE_DRAG_MUL).toBeGreaterThan(baseSpec.constants.AIRBRAKE_DRAG_MUL);

    // Verify FlightController consumes the live bounded constants
    const fc = new FlightController(getPlanetById('aurelia-prime'));
    fc.setBlockBlueprint(withBrake);
    expect(fc.getShipState().twr).toBeCloseTo(
      upgradedSpec.constants.MAIN_ENGINE_ACCEL / getPlanetById('aurelia-prime').surfaceGravity,
      1
    );
  });

  it('removes blocks with mirror symmetry while protecting the sole Command Bridge', () => {
    const core = BLOCK_SHIP_PRESETS.find((p) => p.id === 'starter-core')!.create();
    // Refuses to delete sole cockpit at (0, 1, -1)
    expect(removeBlockFromBlueprint(core, 0, 1, -1, true)).toBeNull();

    // Deletes mirrored vector pods at (±1, 0, 0) in one action
    const afterRemove = removeBlockFromBlueprint(core, 1, 0, 0, true);
    expect(afterRemove).not.toBeNull();
    expect(afterRemove!.blocks.length).toBe(core.blocks.length - 2);
  });

  it('retains the original AH2 part indices for older builds', () => {
    const decoded = decodeBlueprintCode('AH2-01-0.ggg0,9.ggh0,f.gfh0');
    expect(decoded?.blocks.map((b) => b.type)).toEqual(['cockpit-bastion', 'engine-main', 'gear-oleo']);
  });

  it.each(BLOCK_SHIP_PRESETS)('round-trips the $id blueprint through AH2', ({ create }) => {
    const bp = create();
    const code = encodeBlueprintCode(bp);
    expect(code.startsWith('AH2-')).toBe(true);
    const decoded = decodeBlueprintCode(code);
    expect(decoded).not.toBeNull();
    expect(decoded!.finish).toBe(bp.finish);
    // Block IDs are assigned afresh when importing a code.
    expect(decoded!.blocks.map(({ id, ...b }) => b)).toEqual(bp.blocks.map(({ id, ...b }) => b));
  });
});
