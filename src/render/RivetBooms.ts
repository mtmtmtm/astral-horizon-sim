import * as THREE from 'three';
import { loft, PartBatch, slabGeometry, v3, type HullMaterials, type Point2, type Quad } from './shipParts.ts';

const M = { mirror: true } as const;
const TAU = Math.PI * 2;
const T = {
  ochre: 0xffb629,
  copper: 0xb56a3a,
  steel: 0x9aa6b2,
  slate: 0x66727e,
  dark: 0x2c333a,
  gun: 0x3d454e,
  bronze: 0xa07848,
  bone: 0xd4cfc3,
} as const;

function chamfer(x0: number, x1: number, z0: number, z1: number, c: number): Point2[] {
  return [
    [x0 + c, z0], [x1 - c, z0], [x1, z0 + c], [x1, z1 - c],
    [x1 - c, z1], [x0 + c, z1], [x0, z1 - c], [x0, z0 + c],
  ];
}

const side = (x: number, y0: number, y1: number, z0: number, z1: number): Quad =>
  [v3(x, y0, z0), v3(x, y1, z0), v3(x, y1, z1), v3(x, y0, z1)];
const deck = (y: number, x0: number, x1: number, z0: number, z1: number): Quad =>
  [v3(x0, y, z0), v3(x1, y, z0), v3(x1, y, z1), v3(x0, y, z1)];

/** Twin Rivetkeel industrial booms. Forward is −Z; starboard is authored, then mirrored. */
export function buildRivetBooms(batch: PartBatch, mats: HullMaterials): void {
  const { armor, mech, metal, chrome, void: dark, warm } = mats;
  const axial = { ...M, rot: [0, 0, Math.PI / 2] as const };

  // Stepped load-bearing shell above a separate thermal skid.
  batch.add(armor, loft(chamfer(2.28, 4.16, -8.18, 5.68, 0.20),
    [[-1.22, 0.12], [-1.10, 0], [1.00, 0], [1.08, 0.10]]), { ...M, tint: T.gun });
  batch.add(mats.thermal, loft(chamfer(2.40, 4.04, -7.95, 5.45, 0.12),
    [[-1.25, 0.04], [-1.18, 0]]), { ...M, tint: T.slate });

  // Segmented steel plates. Outer face stays clear at the engine stations z=−4.3 / +3.45
  // and around the exposed ring at z=−1.1.
  const outerZ: ReadonlyArray<readonly [number, number]> = [
    [-7.55, -6.35], [-6.22, -5.05], [-3.72, -2.42], [-0.18, 1.12], [1.28, 2.72], [4.12, 5.38],
  ];
  for (const [z0, z1] of outerZ) {
    batch.add(armor, slabGeometry(side(4.16, -0.92, 0.88, z0, z1), v3(1, 0, 0), 0.04, 0.03, 0.025),
      { ...M, tint: T.steel });
    batch.add(armor, slabGeometry(side(2.28, -0.88, 0.82, z0, z1), v3(-1, 0, 0), 0.04, 0.03, 0.025),
      { ...M, tint: T.slate });
  }
  for (const [z0, z1] of [[-7.41, -7.24], [-3.5, -2.2], [0.4, 1.45], [4.2, 5.3]] as const) {
    const thick = z0 >= -2 ? 0.12 : 0.07;
    batch.add(armor, slabGeometry(deck(1.08, 2.48, 3.96, z0, z1), v3(0, 1, 0), thick, 0.04, 0.03),
      { ...M, tint: T.bone });
  }

  // Stepped brow along the outboard edge.
  for (const [z, h] of [[-6.9, 0.06], [-5.7, 0.07], [-2.7, 0.07], [0.7, 0.13], [2.1, 0.13], [4.7, 0.12]] as const) {
    batch.box(armor, [0.38, h, 0.92], { ...M, pos: [3.94, 1.08 + h * 0.5, z], tint: T.slate });
  }

  // Ochre saddles with latches.
  batch.add(armor, loft(chamfer(2.50, 4.02, -7.22, -5.08, 0.10),
    [[1.075, 0], [1.16, 0.04]]), { ...M, tint: T.ochre });
  batch.add(armor, loft(chamfer(2.52, 4.00, 1.48, 2.92, 0.10),
    [[1.08, 0], [1.22, 0.05]]), { ...M, tint: T.ochre });
  for (const [z, y, cap] of [[-6.85, 1.18, 1.21], [-5.35, 1.18, 1.21], [1.78, 1.223, 1.235], [2.62, 1.223, 1.235]] as const) {
    batch.box(metal, [0.22, 0.05, 0.16], { ...M, pos: [3.22, y, z], tint: T.bronze });
    batch.box(chrome, [0.08, 0.03, 0.08], { ...M, pos: [3.22, cap, z] });
  }

  // Burnt-copper blunt cheeks and a dark grille at the nose.
  batch.add(armor, loft(chamfer(2.26, 4.18, -8.25, -7.42, 0.24),
    [[-1.14, 0.08], [-0.98, 0], [0.90, 0], [1.06, 0.10]]), { ...M, tint: T.copper });
  batch.box(dark, [1.52, 1.48, 0.08], { ...M, pos: [3.22, -0.04, -8.23] });
  for (let i = 0; i < 7; i++) {
    batch.box(metal, [0.07, 1.32, 0.09], { ...M, pos: [2.64 + i * 0.19, -0.04, -8.29], tint: T.steel });
  }
  batch.box(armor, [1.62, 0.10, 0.12], { ...M, pos: [3.22, 0.78, -8.24], tint: T.copper });
  batch.box(armor, [1.62, 0.10, 0.12], { ...M, pos: [3.22, -0.86, -8.24], tint: T.copper });

  // Flush engine pads on the outer face; keep the surrounding plate field empty.
  for (const z of [-4.3, 3.45]) {
    batch.add(metal, new THREE.CylinderGeometry(0.30, 0.30, 0.035, 12),
      { ...axial, pos: [4.185, 0.04, z], tint: T.slate });
    batch.add(mech, new THREE.CylinderGeometry(0.16, 0.16, 0.04, 10),
      { ...axial, pos: [4.20, 0.04, z], tint: T.dark });
  }

  // Exposed toothed ring and hub on the outer vertical face.
  batch.add(dark, new THREE.CylinderGeometry(0.78, 0.78, 0.05, 16), { ...axial, pos: [4.175, 0, -1.1] });
  batch.add(metal, new THREE.TorusGeometry(0.83, 0.048, 7, 22),
    { ...M, rot: [0, Math.PI / 2, 0], pos: [4.21, 0, -1.1], tint: T.steel });
  batch.add(mech, new THREE.TorusGeometry(0.50, 0.036, 6, 16),
    { ...M, rot: [0, Math.PI / 2, 0], pos: [4.22, 0, -1.1], tint: T.dark });
  for (let i = 0; i < 16; i++) {
    const a = ((i + 0.5) * TAU) / 16;
    batch.box(metal, [0.09, 0.18, 0.17], {
      ...M, pos: [4.235, Math.sin(a) * 0.83, -1.1 + Math.cos(a) * 0.83], rot: [-a, 0, 0], tint: T.steel,
    });
  }
  batch.add(chrome, new THREE.CylinderGeometry(0.22, 0.27, 0.10, 12), { ...axial, pos: [4.24, 0, -1.1] });
  batch.add(metal, new THREE.CylinderGeometry(0.10, 0.10, 0.14, 10),
    { ...axial, pos: [4.28, 0, -1.1], tint: T.bronze });

  // Core vents, bolted seams, inset cables and flanking hardware.
  for (const z of [-4.92, -2.18, 2.94, 5.50]) {
    batch.box(dark, [0.04, 0.36, 0.28], { ...M, pos: [4.17, -1.02, z] });
    for (let k = 0; k < 4; k++) {
      batch.box(mech, [0.05, 0.03, 0.24], { ...M, pos: [4.19, -1.14 + k * 0.08, z], tint: T.slate });
    }
  }
  for (const z of [-7.7, -6.3, -5.1, -3.7, -2.4, -0.2, 1.2, 2.8, 4.1, 5.4]) {
    for (const y of [-0.95, 0.92]) {
      batch.box(metal, [0.05, 0.05, 0.05], { ...M, pos: [4.20, y, z], tint: T.steel });
      batch.box(metal, [0.05, 0.05, 0.05], { ...M, pos: [2.24, y, z], tint: T.steel });
    }
  }
  batch.pipe(metal, v3(2.22, 0.86, -7.3), v3(2.22, 0.86, 5.15), 0.032, { ...M, tint: T.bronze });
  batch.pipe(chrome, v3(2.22, 0.72, -7.1), v3(2.22, 0.72, 4.95), 0.020, { ...M });
  batch.pipe(metal, v3(2.22, -0.78, -7.2), v3(2.22, -0.78, 5.05), 0.028, { ...M, tint: T.slate });
  for (const z of [-6.4, -2.6, 0.9, 4.4]) {
    batch.box(mech, [0.16, 0.22, 0.28], { ...M, pos: [2.36, 0.55, z], tint: T.dark });
    batch.box(metal, [0.10, 0.10, 0.10], { ...M, pos: [2.30, 0.55, z], tint: T.bronze });
  }

  // Aft face: designed exhaust vents and an amber lamp, no thrusters.
  batch.box(dark, [1.48, 1.52, 0.10], { ...M, pos: [3.22, -0.06, 5.70] });
  for (const x of [2.49, 3.95]) {
    batch.box(armor, [0.14, 1.74, 0.21], { ...M, pos: [x, -0.06, 5.71], tint: T.copper });
    batch.box(armor, [0.16, 0.32, 0.25], { ...M, pos: [x, -0.78, 5.71], tint: T.steel });
  }
  for (let i = 0; i < 6; i++) {
    batch.box(metal, [1.32, 0.068, 0.18], {
      ...M, pos: [3.22, -0.68 + i * 0.24, 5.80], rot: [0.5, 0, 0], tint: T.steel,
    });
  }
  batch.box(armor, [1.58, 0.12, 0.10], { ...M, pos: [3.22, 0.82, 5.70], tint: T.steel });
  batch.box(warm, [0.86, 0.055, 0.08], { ...M, pos: [3.22, 0.82, 5.745] });
  batch.box(metal, [0.18, 0.18, 0.08], { ...M, pos: [2.52, 0.82, 5.71], tint: T.bronze });
  batch.box(metal, [0.18, 0.18, 0.08], { ...M, pos: [3.92, 0.82, 5.71], tint: T.bronze });
}

/** Two exposed reduction wheels drive the folding undercarriage. */
export function buildGearWheels(hull: THREE.Group, mats: HullMaterials) {
  const wheels: THREE.Group[] = [];
  for (const side of [-1,1]) {
    const wheel = new THREE.Group();
    wheel.name = 'Gearbox';
    wheel.position.set(side * 4.272, 0, -1.1);
    const parts = new PartBatch();
    for (let i = 0; i < 6; i++) {
      const a = i * TAU / 6;
      parts.box(mats.armor, [0.085,0.12,0.49], {
        pos:[0,0.43*Math.sin(a),0.43*Math.cos(a)], rot:[-a,0,0], tint:T.slate,
      });
      parts.add(mats.metal, new THREE.CylinderGeometry(0.047,0.047,0.09,6), {
        pos:[side*0.04,0.54*Math.sin(a),0.54*Math.cos(a)], rot:[0,0,Math.PI/2],
      });
    }
    parts.add(mats.armor,new THREE.TorusGeometry(0.655,0.056,6,24),
      {rot:[0,Math.PI/2,0],tint:T.ochre});
    parts.build(wheel);
    hull.add(wheel);
    wheels.push(wheel);
  }
  return wheels;
}
