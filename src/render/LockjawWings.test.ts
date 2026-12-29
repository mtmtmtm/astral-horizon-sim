import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { buildLockjawWings } from './LockjawWings.ts';
import { PartBatch } from './shipParts.ts';

function rig() {
  const hull = new THREE.Group();
  const m = new THREE.MeshStandardMaterial();
  const pose = buildLockjawWings(hull, new PartBatch(), {
    armor: m, mech: m, thermal: m, metal: m, chrome: m, void: m, cyan: m, vent: m, warm: m,
  });
  return { hull, pose };
}

describe('Lockjaw wing rig', () => {
  it('keeps both wings and open brake jaws clear of the booms through the sweep', () => {
    const { hull, pose } = rig();
    const starboard = hull.getObjectByName('StarboardWing')!;
    const port = hull.getObjectByName('PortWing')!;
    for (const wing of [0, 0.25, 0.5, 0.75, 1]) {
      for (const brake of [0, 0.5, 1]) {
        pose(wing, brake);
        hull.updateMatrixWorld(true);
        const right = new THREE.Box3().setFromObject(starboard, true);
        const left = new THREE.Box3().setFromObject(port, true);
        expect(right.min.y).toBeGreaterThan(1.25);
        expect(right.min.x).toBeGreaterThan(3);
        expect(left.min.x).toBeCloseTo(-right.max.x);
        expect(left.max.x).toBeCloseTo(-right.min.x);
        if (wing === 0) expect(right.max.z).toBeLessThan(8.4);
        if (wing === 1) expect(right.max.x).toBeCloseTo(12.2, 1);
        const upper = starboard.getObjectByName('UpperAirbrake')!;
        const lower = starboard.getObjectByName('LowerAirbrake')!;
        expect(THREE.MathUtils.radToDeg(upper.rotation.x)).toBeCloseTo(-62 * brake);
        expect(THREE.MathUtils.radToDeg(lower.rotation.x)).toBeCloseTo(15 * brake);
      }
    }
  });

  it('keeps all eight telescoping rods engaged with their barrels', () => {
    const { hull, pose } = rig();
    const barrels = hull.getObjectByName('WingRamBarrels') as THREE.InstancedMesh;
    const rods = hull.getObjectByName('WingRamRods') as THREE.InstancedMesh;
    expect(barrels.count).toBe(8);
    for (let step = 0; step <= 10; step++) {
      pose(step / 10, 1 - step / 10);
      for (let i = 0; i < barrels.count; i++) {
        const base = new THREE.Matrix4();
        const end = new THREE.Matrix4();
        barrels.getMatrixAt(i, base);
        rods.getMatrixAt(i, end);
        // Express the rod tip in barrel space, cancelling the smaller brake ram scale.
        const tip = new THREE.Vector3().setFromMatrixPosition(base.invert().multiply(end));
        expect(tip.x).toBeCloseTo(0);
        expect(tip.z).toBeCloseTo(0);
        expect(tip.y).toBeGreaterThan(2.7);
        expect(tip.y).toBeLessThan(2.2 + 2.7);
      }
    }
  });
});
