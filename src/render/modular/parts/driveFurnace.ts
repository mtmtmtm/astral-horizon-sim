import * as THREE from 'three';
import {
  latheZ,
  loft,
  PartBatch,
  v3,
  type HullMaterials,
  type Point2,
  type Triple,
} from '../../shipParts.ts';
import {
  boltedFlange,
  chamferBox,
  gussetPlate,
  iBeam,
  type MechPalette,
} from '../../mechKit.ts';
import { SHIP_SOCKETS } from '../sockets.ts';

const TAU = Math.PI * 2;
const Z_AXIS = v3(0, 0, 1);
const X_AXIS = v3(1, 0, 0);

/**
 * MD-01 — Furnace Monobell & Jump Drive Stator Ring
 * Monumental ribbed single fusion bell anchored to a bolted aft thrust frame with
 * 6 angled chrome thrust struts, twin canted dorsal tail fins, and a runway-cleared
 * concentric jump-drive ring (radius = 2.34 m <= 2.42 m at z = 7.36).
 */
export function buildDriveFurnace(
  hullBatch: PartBatch,
  ringRotor: THREE.Group,
  mats: HullMaterials,
  pal: MechPalette,
  coilMat: THREE.MeshStandardMaterial,
  ringCoilMat: THREE.MeshStandardMaterial
): void {
  const { armor, mech, metal, chrome, void: dark } = mats;
  const cy = SHIP_SOCKETS.AFT_Y;
  const ringR = SHIP_SOCKETS.JUMP_RING_RADIUS;
  const twin = { mirror: true };

  const pt = (r: number, a: number, z: number): THREE.Vector3 =>
    v3(Math.cos(a) * r, cy + Math.sin(a) * r, z);

  const radialQuat = (a: number, pitch = 0): THREE.Quaternion =>
    new THREE.Quaternion()
      .setFromAxisAngle(Z_AXIS, a - Math.PI / 2)
      .multiply(new THREE.Quaternion().setFromAxisAngle(X_AXIS, -pitch));

  const ring = (
    mat: THREE.Material,
    z0: number,
    z1: number,
    rIn: number,
    rOut: number,
    bevel: number,
    tint: number,
    segs = 28
  ): void => {
    hullBatch.add(
      mat,
      latheZ(
        [
          [rIn, z0],
          [rOut, z0 + bevel],
          [rOut, z1 - bevel],
          [rIn, z1],
        ],
        segs
      ),
      { pos: [0, cy, 0], smooth: true, tint }
    );
  };

  // 1. Standardized male bolted flange mating at AFT_FLANGE (z = 2.15)
  boltedFlange(hullBatch, mats, pal, 1.44, 0.24, 12, {
    pos: [0, cy, 2.26],
  });

  // 2. Stepped heavy fusion reactor core drum (z = 2.15 .. 5.16)
  hullBatch.add(
    mech,
    latheZ(
      [
        [1.18, 2.15],
        [1.34, 2.22],
        [1.46, 2.42],
        [1.56, 2.66],
        [1.56, 3.68],
        [1.44, 3.76],
        [1.44, 4.04],
        [1.58, 4.14],
        [1.58, 4.8],
        [1.34, 4.96],
        [1.18, 5.16],
        [1.06, 5.16],
      ],
      28
    ),
    { pos: [0, cy, 0], smooth: true, tint: pal.frame }
  );

  // Heavy machined containment hoops along reactor drum
  ring(metal, 2.7, 2.98, 1.54, 1.74, 0.045, pal.steel);
  ring(armor, 3.52, 3.74, 1.5, 1.76, 0.04, pal.secondary);
  ring(metal, 4.12, 4.46, 1.56, 1.82, 0.055, pal.steel);
  ring(metal, 4.86, 5.1, 1.24, 1.44, 0.04, pal.steel);

  // 3. Six heavy beveled radial armor collar bays + accent latches
  for (let k = 0; k < 6; k++) {
    const a = ((k + 0.5) * TAU) / 6;
    const p1 = pt(1.7, a, 3.06);
    chamferBox(hullBatch, armor, [0.92, 0.2, 1.06], 0.04, {
      pos: [p1.x, p1.y, p1.z],
      quat: radialQuat(a),
      tint: pal.primary,
    });
    const p2 = pt(1.74, a, 4.44);
    chamferBox(hullBatch, armor, [0.84, 0.18, 0.68], 0.035, {
      pos: [p2.x, p2.y, p2.z],
      quat: radialQuat(a),
      tint: pal.secondary,
    });
    if (k < 4) {
      const p3 = pt(1.82, a, 3.36);
      hullBatch.box(armor, [0.54, 0.04, 0.18], {
        pos: [p3.x, p3.y, p3.z],
        quat: radialQuat(a),
        tint: pal.accent,
      });
    }
  }

  // 4. Burnished copper coolant torus rings + 6 axial manifolds + 6 angled hydraulic gimbal struts!
  hullBatch.add(chrome, new THREE.TorusGeometry(1.58, 0.055, 8, 28), {
    pos: [0, cy, 3.9],
    smooth: true,
    tint: pal.copper,
  });
  hullBatch.add(chrome, new THREE.TorusGeometry(1.26, 0.048, 8, 28), {
    pos: [0, cy, 5.26],
    smooth: true,
    tint: pal.copper,
  });
  for (let k = 0; k < 6; k++) {
    const a = (k * TAU) / 6;
    const ap = a + 0.12;
    hullBatch.pipe(chrome, pt(1.66, ap, 2.48), pt(1.66, ap, 3.9), 0.046, { tint: pal.copper });
    hullBatch.pipe(chrome, pt(1.62, ap, 3.9), pt(1.28, ap, 5.26), 0.04, { tint: pal.copper });
    // Angled heavy thrust-vector hydraulic actuator bracing the outer bell lip
    const anchorA = pt(1.72, a, 4.46);
    const anchorB = pt(1.42, a, 6.42);
    const mid = anchorA.clone().lerp(anchorB, 0.56);
    hullBatch.pipe(armor, anchorA, mid, 0.09, { tint: pal.accent });
    hullBatch.pipe(chrome, mid, anchorB, 0.052, { tint: pal.chrome });
  }

  // 5. Monumental ribbed flared fusion bell (z = 5.12 .. 7.25, throat r = 0.73 at z = 5.96)
  hullBatch.add(
    metal,
    latheZ(
      [
        [1.06, 5.12],
        [1.14, 5.38],
        [1.2, 5.66],
        [1.28, 6.02],
        [1.36, 6.44],
        [1.42, 6.88],
        [1.42, 7.16],
        [1.37, 7.25],
        [1.29, 7.25],
        [1.25, 7.1],
        [1.17, 6.78],
        [1.04, 6.42],
        [0.89, 6.14],
        [0.76, 5.99],
        [0.73, 5.96],
        [0.72, 5.16],
      ],
      32
    ),
    { pos: [0, cy, 0], smooth: true, tint: 0x32373e }
  );
  hullBatch.add(dark, new THREE.CircleGeometry(0.73, 24), { pos: [0, cy, 5.18] });

  // External cooling ribs + glowing plasma containment coils inside the throat
  for (const [z, r] of [
    [5.64, 1.24],
    [6.06, 1.32],
    [6.5, 1.4],
    [6.94, 1.45],
  ] as const) {
    hullBatch.add(metal, new THREE.TorusGeometry(r, 0.036, 8, 28), {
      pos: [0, cy, z],
      smooth: true,
      tint: pal.steel,
    });
  }
  for (let k = 0; k < 12; k++) {
    const a = (k * TAU) / 12;
    const p = pt(1.36, a, 6.38);
    hullBatch.box(mech, [0.085, 0.14, 1.38], {
      pos: [p.x, p.y, p.z],
      quat: radialQuat(a, -0.14),
      tint: pal.frame,
    });
  }
  for (const [r, z] of [
    [0.84, 6.14],
    [1.0, 6.46],
    [1.14, 6.82],
  ] as const) {
    hullBatch.add(coilMat, new THREE.TorusGeometry(r, 0.022, 6, 28), {
      pos: [0, cy, z],
      smooth: true,
    });
  }
  // Radial injection vanes across illuminated main throat
  for (let k = 0; k < 16; k++) {
    const a = (TAU * k) / 16;
    hullBatch.box(metal, [0.53, 0.048, 0.12], {
      pos: [0.485 * Math.cos(a), cy + 0.485 * Math.sin(a), 6.02],
      rot: [0, 0, a + 0.19],
      tint: pal.steel,
    });
  }
  hullBatch.add(metal, new THREE.TorusGeometry(0.31, 0.085, 8, 28), {
    pos: [0, cy, 6.1],
    tint: pal.steel,
  });

  // 6. Twin heavy canted dorsal tail stabilizers on massive I-beam root cradles
  chamferBox(hullBatch, mech, [0.92, 0.5, 3.08], 0.05, {
    ...twin,
    pos: [2.14, 0.98, 3.65],
    tint: pal.frame,
  });
  iBeam(hullBatch, metal, v3(1.22, 0.82, 4.28), v3(2.54, 0.96, 4.28), 0.44, 0.62, {
    ...twin,
    tint: pal.steel,
  });
  gussetPlate(hullBatch, armor, v3(1.62, 1.15, 2.55), v3(2.05, 1.18, 2.55), v3(2.05, 1.18, 1.8), 0.14, {
    ...twin,
    tint: pal.secondary,
  });

  const fin = (shape: Point2[], halfW: number, tint: number): void => {
    hullBatch.add(
      armor,
      loft(shape, [
        [-halfW, 0.045],
        [-halfW * 0.65, 0],
        [halfW * 0.65, 0],
        [halfW, 0.045],
      ]),
      { ...twin, rot: [0, 0, 1.32], pos: [1.97, 1.13, 0], tint }
    );
  };
  fin([[0, 1.91], [2.78, 4.3], [2.78, 5.25], [0, 5.08]], 0.16, pal.primary);
  fin([[0.22, 2.38], [2.14, 4.03], [2.14, 5.06], [0.22, 4.94]], 0.175, pal.frame);
  fin([[2.18, 3.9], [2.72, 4.36], [2.72, 5.2], [2.18, 5.16]], 0.178, pal.accent);
  hullBatch.pipe(metal, v3(2.0, 1.22, 5.08), v3(2.63, 3.75, 5.25), 0.072, {
    ...twin,
    tint: pal.steel,
  });

  // 7. Heavy Jump-Drive Stator Ring Rotor (strictly r = 2.34 m <= 2.42 m!)
  const rotorBatch = new PartBatch();
  rotorBatch.add(mech, new THREE.TorusGeometry(ringR, 0.08, 8, 48), { tint: pal.frame });
  for (let i = 0; i < 18; i++) {
    const a = (i * TAU) / 18;
    const quat = new THREE.Quaternion().setFromAxisAngle(Z_AXIS, a);
    const pos: Triple = [Math.cos(a) * ringR, Math.sin(a) * ringR, 0];
    rotorBatch.box(i % 3 === 0 ? ringCoilMat : metal, [0.1, 0.18, 0.34], {
      quat,
      pos,
      tint: i % 3 === 0 ? 0xffffff : pal.steel,
    });
  }
  rotorBatch.build(ringRotor);
}
