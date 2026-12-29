import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { SHIP_CONSTANTS } from '../../core/constants.ts';
import {
  BOUNDED_STAT_LIMITS,
  computeShipSpec,
  decodeShipCode,
  DEFAULT_SHIP_CONFIG,
  encodeShipCode,
  FINISH_CATALOG,
} from '../../core/shipConfig.ts';
import { getPlanetById } from '../../data/galaxy.ts';
import { FlightController } from '../../physics/flightController.ts';
import { PartBatch, type HullMaterials } from '../shipParts.ts';
import { assembleModularShip } from './ShipAssembler.ts';
import { CLEARANCE_ENVELOPES, SHIP_SOCKETS } from './sockets.ts';

function createDummyMaterials(): HullMaterials {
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

function assembleTestRig() {
  const hull = new THREE.Group();
  const canopy = new THREE.Group();
  const ringRotor = new THREE.Group();
  const batch = new PartBatch();
  const mats = createDummyMaterials();
  const rig = assembleModularShip(DEFAULT_SHIP_CONFIG, hull, canopy, ringRotor, batch, mats, {
    coilMat: mats.cyan,
    ringCoilMat: mats.cyan,
    gimbalMat: mats.cyan,
    subCoilMat: mats.cyan,
    subThroatMat: new THREE.MeshBasicMaterial(),
  });
  batch.build(hull);
  return { hull, canopy, ringRotor, rig };
}

describe('Modular Heavy-Mecha Ship Assembly & Envelopes', () => {
  it('keeps Lockjaw Mk-II wings strictly inside their reserved sweep corridor', () => {
    const { hull, rig } = assembleTestRig();
    const starboard = hull.getObjectByName('StarboardWing')!;
    const port = hull.getObjectByName('PortWing')!;
    expect(starboard).toBeTruthy();
    expect(port).toBeTruthy();

    for (const sweep of [0, 0.25, 0.5, 0.75, 1]) {
      rig.poseWings(sweep);
      hull.updateMatrixWorld(true);
      const rightBox = new THREE.Box3().setFromObject(starboard, true);
      const leftBox = new THREE.Box3().setFromObject(port, true);
      expect(rightBox.min.y).toBeGreaterThan(CLEARANCE_ENVELOPES.WING_MIN_Y);
      expect(rightBox.min.x).toBeGreaterThan(CLEARANCE_ENVELOPES.WING_MIN_X_STARBOARD);
      expect(leftBox.min.x).toBeCloseTo(-rightBox.max.x, 2);
      expect(leftBox.max.x).toBeCloseTo(-rightBox.min.x, 2);
      if (sweep === 0) expect(rightBox.max.z).toBeLessThan(CLEARANCE_ENVELOPES.WING_FOLDED_MAX_Z);
    }
  });

  it('keeps decoupled Crocodile dorsal airbrakes strictly clear of wings across full deployment', () => {
    const { hull, rig } = assembleTestRig();
    const brakeRoot = hull.getObjectByName('DorsalAirbrakeAssembly')!;
    const starboardWing = hull.getObjectByName('StarboardWing')!;
    expect(brakeRoot).toBeTruthy();

    for (const deploy of [0, 0.5, 1]) {
      for (const sweep of [0, 1]) {
        rig.poseAirbrakes(deploy);
        rig.poseWings(sweep);
        hull.updateMatrixWorld(true);
        const brakeBox = new THREE.Box3().setFromObject(brakeRoot, true);
        const wingBox = new THREE.Box3().setFromObject(starboardWing, true);
        expect(Math.max(Math.abs(brakeBox.min.x), Math.abs(brakeBox.max.x))).toBeLessThan(
          CLEARANCE_ENVELOPES.AIRBRAKE_MAX_ABS_X
        );
        expect(brakeBox.min.y).toBeGreaterThan(CLEARANCE_ENVELOPES.AIRBRAKE_MIN_Y);
        // Zero X-overlap between dorsal airbrakes and starboard/port wings
        expect(brakeBox.max.x).toBeLessThan(wingBox.min.x);
      }
    }
  });

  it('keeps jump-drive stator ring within runway takeoff pitch clearance radius', () => {
    const { ringRotor } = assembleTestRig();
    ringRotor.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(ringRotor, true);
    const maxRadius = Math.max(Math.abs(box.min.x), Math.abs(box.max.x), Math.abs(box.min.y), Math.abs(box.max.y));
    expect(maxRadius).toBeLessThanOrEqual(CLEARANCE_ENVELOPES.DRIVE_MAX_AFT_RADIUS + 0.15);
    expect(SHIP_SOCKETS.JUMP_RING_RADIUS).toBeLessThan(CLEARANCE_ENVELOPES.DRIVE_MAX_AFT_RADIUS);
  });

  it('keeps all 4 Cyclops sub-engine nacelles within 360-degree reach envelope', () => {
    const { rig } = assembleTestRig();
    expect(rig.subEnginePivots.length).toBe(4);
    for (const { pivot } of rig.subEnginePivots) {
      pivot.scale.setScalar(1);
      pivot.position.set(0, 0, 0);
      pivot.rotation.set(0, 0, 0);
      pivot.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(pivot, true);
      expect(Math.abs(box.min.z)).toBeLessThanOrEqual(CLEARANCE_ENVELOPES.SUB_ENGINE_MAX_LOCAL_RADIUS);
      expect(Math.abs(box.max.z)).toBeLessThanOrEqual(CLEARANCE_ENVELOPES.SUB_ENGINE_MAX_LOCAL_RADIUS);
    }
  });

  it('locks Atlas landing gear contact plane to -GEAR_HEIGHT and responds to touchdown compression', () => {
    const { hull, rig } = assembleTestRig();
    rig.poseGear({ progress: 1, mode: 'PADS', wheelAngle: 0, compression: 0 });
    hull.updateMatrixWorld(true);
    const fullBox = new THREE.Box3().setFromObject(hull, true);
    expect(fullBox.min.y).toBeCloseTo(-SHIP_CONSTANTS.GEAR_HEIGHT, 1);

    rig.poseGear({ progress: 1, mode: 'PADS', wheelAngle: 0, compression: 1 });
    hull.updateMatrixWorld(true);
    const compressedBox = new THREE.Box3().setFromObject(hull, true);
    expect(compressedBox.min.y).toBeGreaterThan(fullBox.min.y + 0.15);
  });
});

describe('Bounded Ship Stats & Share Codes', () => {
  it('enforces autopilot-safe clamps and updates FlightController telemetry live', () => {
    const spec = computeShipSpec(DEFAULT_SHIP_CONFIG);
    const c = spec.constants;
    expect(spec.certified).toBe(true);
    expect(c.MAIN_ENGINE_ACCEL).toBeGreaterThanOrEqual(BOUNDED_STAT_LIMITS.MAIN_ENGINE_ACCEL[0]);
    expect(c.MAIN_ENGINE_ACCEL).toBeLessThanOrEqual(BOUNDED_STAT_LIMITS.MAIN_ENGINE_ACCEL[1]);
    expect(c.VTOL_ACCEL).toBeGreaterThanOrEqual(BOUNDED_STAT_LIMITS.VTOL_ACCEL[0]);
    expect(c.VTOL_ACCEL).toBeLessThanOrEqual(BOUNDED_STAT_LIMITS.VTOL_ACCEL[1]);
    expect(c.GLIDE_LIFT_MUL).toBeGreaterThanOrEqual(BOUNDED_STAT_LIMITS.GLIDE_LIFT_MUL[0]);
    expect(c.AIRBRAKE_DRAG_MUL).toBeGreaterThanOrEqual(BOUNDED_STAT_LIMITS.AIRBRAKE_DRAG_MUL[0]);

    const aurelia = getPlanetById('aurelia-prime');
    const fc = new FlightController(aurelia, DEFAULT_SHIP_CONFIG);
    const s = fc.getShipState();
    expect(s.twr).toBeCloseTo(c.MAIN_ENGINE_ACCEL / aurelia.surfaceGravity, 1);
    expect(s.orbitalDeltaV).toBeCloseTo((1 / c.FUEL_BURN_RATE) * c.MAIN_ENGINE_ACCEL, 0);
  });

  it('round-trips compact AH1 share codes across all 4 industrial finishes and wear values', () => {
    for (const fin of FINISH_CATALOG) {
      const cfg = { ...DEFAULT_SHIP_CONFIG, finish: fin.id, wear: 0.6 };
      const code = encodeShipCode(cfg);
      expect(code).toMatch(/^AH1-[0-9A-F]{4}-[0-9A-F]$/);
      const decoded = decodeShipCode(code);
      expect(decoded).not.toBeNull();
      expect(decoded!.finish).toBe(fin.id);
      expect(decoded!.wear).toBeCloseTo(0.6, 1);
    }
  });
});
