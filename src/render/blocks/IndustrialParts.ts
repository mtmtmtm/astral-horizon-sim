import * as THREE from 'three';
import { boltedFlange, chamferBox, HydraulicRam } from '../mechKit.ts';
import { latheZ, loft, loftSectionsZ, PartBatch, v3, type Point2, type Triple } from '../shipParts.ts';
import type { BlockBuildContext, BuiltBlockResult } from './BlockGeometry.ts';
import type { BlockTypeId } from '../../core/blockShip.ts';

const PI = Math.PI;
const alongZ: Triple = [PI / 2, 0, 0];
const up: Triple = [-PI / 2, 0, 0];

// The armor floats over a continuous dark frame. Cast lips, polished edges,
// hose collars and bolt heads are modeled so they catch the moving key light.
function casing(...stations: [z: number, halfWidth: number, bottom: number, top: number][]) {
  return loftSectionsZ(
    stations.map(([z, w, yBot, yTop]) => ({
      z,
      xIn: -w,
      xOut: w,
      yBot,
      yTop,
      bevelX: w * 0.31,
      bevelY: (yTop - yBot) * 0.26,
    }))
  );
}

function stripes(b: PartBatch, ctx: BlockBuildContext, x: number, y: number, z: number, width: number) {
  b.box(ctx.mats.void, [width, 0.024, 0.225], { pos: [x, y, z] });
  const step = width / 6;
  for (let i = 0; i < 6; i++) {
    b.box(ctx.mats.armor, [step * 0.55, 0.017, 0.222], {
      pos: [x + (i - 2.5) * step, y + 0.02, z],
      rot: [0, -0.48, 0],
      tint: 0xffb625,
    });
  }
}

function bolts(b: PartBatch, ctx: BlockBuildContext, x: number, y: number, z: number) {
  for (const sign of [-1, 1]) {
    b.add(ctx.mats.chrome, new THREE.CylinderGeometry(0.042, 0.049, 0.036, 6), {
      pos: [x, y, z * sign],
      mirror: true,
      tint: ctx.pal.steel,
    });
  }
}

export function buildFoundryBridge(ctx: BlockBuildContext): BuiltBlockResult {
  const { mats: m, pal: p } = ctx;
  const group = new THREE.Group();
  const b = new PartBatch(2.45);
  b.add(m.armor, casing([0.8, 1.16, -1.08, 0.11], [-0.8, 1.14, -1.06, -0.08], [-2.23, 0.74, -0.95, -0.55]), {
    tint: p.secondary,
  });
  b.add(m.metal, casing([0.77, 1.11, -0.54, 0.46], [-0.8, 1.08, -0.6, 0.41], [-1.88, 0.7, -0.74, -0.12]), {
    tint: 0x183541,
  });
  const glass = new THREE.MeshStandardMaterial({
    color: 0x143847,
    emissive: 0x07536a,
    emissiveIntensity: 0.42,
    roughness: 0.15,
    metalness: 0.6,
    envMap: m.chrome.envMap,
    envMapIntensity: 1.27,
  });
  b.add(glass, casing([0.52, 1.14, -0.34, 0.485], [-0.86, 1.11, -0.41, 0.4], [-1.96, 0.72, -0.62, -0.14]));
  b.add(m.armor, casing([0.94, 1.29, 0.36, 0.78], [-0.54, 1.26, 0.34, 0.75], [-1.3, 1.04, 0.194, 0.36]), {
    tint: p.primary,
  });
  b.add(m.mech, casing([0.91, 0.57, 0.73, 0.86], [-0.68, 0.5, 0.68, 0.84]), { tint: p.steel });
  b.beam(m.metal, v3(0, 0.335, -1.19), v3(0, -0.56, -2.13), 0.101, 0.16, { tint: p.steel });
  for (const s of [-1, 1]) {
    b.beam(m.armor, v3(s * 0.92, 0.36, -1.17), v3(s * 0.69, -0.62, -2.04), 0.14, 0.18, { tint: p.primary });
    b.beam(m.armor, v3(s * 1.15, 0.46, -0.05), v3(s * 1.16, -0.64, -0.34), 0.14, 0.19, { tint: p.secondary });
    b.beam(m.armor, v3(s * 1.04, -0.31, 0.78), v3(s * 0.76, -0.66, -2.14), 0.34, 0.31, { tint: p.primary });
    b.pipe(m.chrome, v3(s * 0.78, -0.55, -1.85), v3(s * 0.78, -0.55, -2.2), 0.13, { tint: p.steel });
    b.add(ctx.spotLensMat, new THREE.CircleGeometry(0.098, 12), { pos: [s * 0.78, -0.55, -2.21], rot: [0, PI, 0] });
    chamferBox(b, m.armor, [0.29, 0.83, 0.63], 0.07, { pos: [s * 1.12, -0.01, 0.49], tint: p.accent });
    // The buttresses transfer loads from the raised cab to the side decks.
    b.add(
      m.armor,
      casing(
        [1.84, 0.26, -0.95, -0.52],
        [0.38, 0.47, -0.98, 0.13],
        [-0.63, 0.425, -0.99, -0.02],
        [-1.63, 0.235, -0.98, -0.64]
      ),
      { pos: [s * 1.272, 0, 0], tint: p.primary }
    );
    b.beam(m.chrome, v3(s * 1.57, -0.52, -1.03), v3(s * 1.56, -0.12, 0.35), 0.064, 0.073, { tint: p.steel });
    for (let i = 0; i < 4; i++) {
      b.box(m.void, [0.093, 0.31, 0.102], { pos: [s * 1.715, -0.435, i * 0.181 - 0.36], rot: [-0.29, 0, 0] });
    }
    b.pipe(m.metal, v3(s * 0.81, 0.55, 0.49), v3(s * 0.81, 1.24, 0.74), 0.034, { tint: p.steel });
    b.box(m.warm, [0.058, 0.084, 0.057], { pos: [s * 0.81, 1.24, 0.74] });
  }
  for (let i = 0; i < 5; i++) b.box(m.metal, [0.79, 0.045, 0.075], { pos: [0, 0.87, i * 0.21 - 0.22], tint: p.steel });
  b.build(group);
  return {
    group,
    cockpitEyeLocal: v3(0, 0.04, -1.19),
    headlampLocalPositions: [
      [-0.78, -0.55, -2.22],
      [0.78, -0.55, -2.22],
    ],
  };
}

export function buildIndustrialHull(type: BlockTypeId, ctx: BlockBuildContext): BuiltBlockResult {
  const group = new THREE.Group();
  let impeller: THREE.Group | undefined;
  const b = new PartBatch(2.25);
  const { mats: m, pal: p } = ctx;
  if (type === 'hull-breaker') {
    b.add(m.mech, casing([0.83, 0.92, -0.65, 0.6], [-0.88, 0.79, -0.54, 0.4], [-3.42, 0.35, -0.37, -0.1]), {
      tint: p.steel,
    });
    b.add(m.armor, casing([0.8, 0.82, 0.18, 0.73], [-0.92, 0.65, 0.1, 0.5], [-3.29, 0.29, -0.22, -0.04]), {
      tint: p.primary,
    });
    b.add(m.armor, casing([0.65, 0.72, -0.71, -0.48], [-2.73, 0.43, -0.49, -0.23], [-3.53, 0.33, -0.38, -0.14]), {
      tint: p.secondary,
    });
    b.beam(m.armor, v3(0.88, -0.13, 0.76), v3(0.39, -0.18, -3.1), 0.16, 0.18, { mirror: true, tint: p.accent });
    b.pipe(m.chrome, v3(0.33, -0.18, -2.92), v3(0.27, -0.19, -3.74), 0.055, { mirror: true, tint: p.steel });
    b.box(m.cyan, [0.37, 0.05, 0.04], { pos: [0, -0.235, -3.54] });
    b.beam(m.metal, v3(0.34, 0.67, 0.63), v3(0.14, 0.08, -2.84), 0.084, 0.08, { mirror: true, tint: p.steel });
  } else if (type === 'fuel-drum') {
    b.add(m.armor, new THREE.CylinderGeometry(0.706, 0.706, 1.6, 20), { rot: alongZ, tint: p.primary, smooth: true });
    for (const z of [-0.58, 0.58]) {
      b.add(m.mech, new THREE.CylinderGeometry(0.76, 0.76, 0.18, 16), { rot: alongZ, pos: [0, 0, z], tint: p.steel });
      b.add(m.chrome, new THREE.TorusGeometry(0.746, 0.03, 5, 20), { pos: [0, 0, z], tint: p.chrome });
    }
    b.add(m.armor, new THREE.CylinderGeometry(0.72, 0.72, 0.25, 20), { rot: alongZ, tint: p.accent });
    for (const y of [-0.53, 0.53])
      b.pipe(m.metal, v3(0.54, y, -0.8), v3(0.54, y, 0.8), 0.073, { mirror: true, tint: p.steel });
    for (const z of [-0.8, 0.8]) boltedFlange(b, m, p, 0.49, 0.09, 8, { pos: [0, 0, z] });
  } else {
    const mantle = type === 'hull-mantle';
    b.add(m.mech, casing([0.805, 0.795, -0.68, 0.39], [-0.805, 0.795, -0.68, 0.39]), { tint: p.steel });
    for (const s of [-1, 1]) {
      chamferBox(b, m.armor, [0.31, 0.37, 1.54], 0.072, {
        pos: [s * 0.62, 0.34, 0],
        rot: [0, 0, -s * 0.4],
        tint: mantle ? p.secondary : p.primary,
      });
      b.pipe(m.metal, v3(s * 0.72, -0.38, -0.8), v3(s * 0.72, -0.38, 0.8), 0.096, { tint: p.steel });
      b.pipe(m.chrome, v3(s * 0.791, -0.18, -0.73), v3(s * 0.791, -0.18, 0.73), 0.038, { tint: p.copper });
    }
    if (mantle) {
      b.add(
        m.armor,
        casing(
          [0.77, 0.8, -0.51, 0.48],
          [0.45, 0.84, -0.58, 0.69],
          [-0.48, 0.84, -0.58, 0.7],
          [-0.76, 0.79, -0.46, 0.55]
        ),
        { tint: p.primary }
      );
      chamferBox(b, m.armor, [0.97, 0.105, 1.22], 0.034, { pos: [0, 0.711, 0], tint: p.primary });
      bolts(b, ctx, 0.365, 0.77, 0.47);
      for (const z of [-0.25, 0, 0.25])
        b.box(m.void, [0.036, 0.129, 0.123], { pos: [0.843, 0.013, z], mirror: true, rot: [-0.28, 0, 0] });
    } else if (type === 'hull-exchanger') {
      b.box(m.void, [1.08, 0.1, 1.54], { pos: [0, 0.44, 0] });
      for (let i = 0; i < 8; i++) {
        b.box(m.metal, [0.9, 0.16, 0.065], { pos: [0, 0.566, i * 0.172 - 0.61], rot: [-0.43, 0, 0], tint: p.steel });
        b.box(m.armor, [0.87, 0.026, 0.042], {
          pos: [0, 0.642, i * 0.172 - 0.64],
          tint: i === 0 ? p.accent : p.primary,
        });
      }
      b.pipe(m.chrome, v3(0.51, 0.57, -0.75), v3(0.51, 0.57, 0.75), 0.058, { mirror: true, tint: p.copper });
    } else if (type === 'hull-conduit') {
      for (let i = -2; i <= 2; i++) {
        const x = i * 0.194;
        const path = new THREE.CatmullRomCurve3([
          v3(x, 0.41, -0.8),
          v3(x, 0.63, -0.49),
          v3(x, 0.63, 0.32),
          v3(x, 0.4, 0.8),
        ]);
        b.add(m.chrome, new THREE.TubeGeometry(path, 9, 0.078, 7, false), {
          smooth: true,
          tint: i % 2 ? p.steel : p.copper,
        });
      }
      for (const z of [-0.46, 0.39])
        chamferBox(b, m.armor, [1.13, 0.137, 0.139], 0.035, { pos: [0, 0.717, z], tint: p.secondary });
      bolts(b, ctx, 0.44, 0.794, 0.42);
    } else if (type === 'hull-jack') {
      for (const x of [-0.28, 0.28]) {
        b.pipe(m.chrome, v3(x, 0.55, -0.78), v3(x, 0.55, 0.77), 0.111, { tint: p.chrome });
        b.pipe(m.armor, v3(x, 0.55, -0.04), v3(x, 0.55, 0.64), 0.168, { tint: p.accent });
        for (const z of [-0.64, -0.05, 0.59])
          b.pipe(m.metal, v3(x, 0.55, z - 0.078), v3(x, 0.55, z + 0.078), 0.198, { tint: p.steel });
      }
      stripes(b, ctx, 0, 0.746, 0.59, 0.92);
    } else if (type === 'hull-turbine') {
      b.add(m.void, new THREE.CylinderGeometry(0.654, 0.62, 0.19, 24), { pos: [0, 0.53, 0] });
      boltedFlange(b, m, p, 0.73, 0.17, 10, { pos: [0, 0.63, 0], rot: up });
      const blades = new PartBatch(2.25);
      for (let i = 0; i < 16; i++) {
        const a = (2 * PI * i) / 16;
        blades.box(m.chrome, [0.08, 0.08, 0.33], {
          pos: [0.355 * Math.sin(a), 0.641, 0.355 * Math.cos(a)],
          rot: [0, a + 0.34, 0.54],
          tint: p.steel,
        });
      }
      blades.add(m.armor, new THREE.CylinderGeometry(0.124, 0.22, 0.16, 12), { pos: [0, 0.699, 0], tint: p.accent });
      impeller = new THREE.Group();
      blades.build(impeller);
      group.add(impeller);
      for (const x of [-0.26, 0.26]) b.pipe(m.metal, v3(x, 0.749, -0.57), v3(x, 0.749, 0.57), 0.032, { tint: p.steel });
    }
  }
  b.build(group);
  return { group, impeller };
}

// Overlapping nozzle petals sit around the recessed combustion liner.
// These are shared by the cruiser bells and the rotating lift engines.
export function petalBell(b: PartBatch, ctx: BlockBuildContext, r: number, z: number, count: number) {
  const { mats: m, pal: p } = ctx;
  for (let i = 0; i < count; i++) {
    const angle = (i * PI * 2) / count;
    const x = Math.sin(angle),
      y = Math.cos(angle);
    const q = new THREE.Quaternion()
      .setFromAxisAngle(v3(0, 0, 1), -angle)
      .multiply(new THREE.Quaternion().setFromAxisAngle(v3(1, 0, 0), -0.205));
    b.box(m.metal, [(5.47 * r) / count, 0.098 * r, 0.74 * r], {
      pos: [x * r, y * r, z],
      quat: q,
      tint: i % 2 ? p.steel : p.primary,
    });
    b.box(m.chrome, [(2.82 * r) / count, 0.038 * r, 0.21 * r], {
      pos: [x * r * 1.104, y * r * 1.104, z + 0.22 * r],
      quat: q,
      tint: i % 4 ? p.chrome : p.copper,
    });
  }
}

export function buildKiln(ctx: BlockBuildContext): BuiltBlockResult {
  const { mats: m, pal: p } = ctx;
  const group = new THREE.Group();
  const b = new PartBatch(2.9);
  b.add(
    m.mech,
    latheZ(
      [
        [0, -0.85],
        [0.82, -0.85],
        [1.01, -0.42],
        [1.01, 0.24],
        [0.81, 0.66],
        [0.75, 1.09],
        [0, 1.09],
      ],
      24
    ),
    { tint: p.steel }
  );
  for (const z of [-0.55, 0.25]) boltedFlange(b, m, p, 1.1, 0.16, 12, { pos: [0, 0, z] });
  for (let i = 0; i < 12; i++) {
    const a = (i * PI) / 6;
    const dx = Math.sin(a),
      dy = Math.cos(a);
    b.box(m.armor, [0.45, 0.17, 0.65], {
      pos: [dx * 1.02, dy * 1.02, -0.15],
      rot: [0, 0, -a],
      tint: i % 3 ? p.secondary : p.accent,
    });
    b.pipe(m.chrome, v3(dx * 1.035, dy * 1.035, 0.31), v3(dx * 0.81, dy * 0.81, 1.13), 0.059, {
      tint: i % 2 ? p.copper : p.chrome,
    });
  }
  b.add(
    m.metal,
    latheZ(
      [
        [0.82, 0.75],
        [0.87, 1.1],
        [1.02, 1.92],
        [0.99, 2.04],
        [0.85, 2.04],
        [0.59, 1.05],
      ],
      32
    ),
    { tint: p.secondary }
  );
  b.add(ctx.coilMat, new THREE.TorusGeometry(0.856, 0.047, 6, 32), { pos: [0, 0, 1.03] });
  b.add(ctx.coilMat, new THREE.TorusGeometry(0.75, 0.036, 6, 32), { pos: [0, 0, 1.68] });
  b.add(ctx.throatMat, new THREE.CircleGeometry(0.68, 24), { pos: [0, 0, 1.31] });
  b.add(ctx.coreMat, new THREE.SphereGeometry(0.22, 16, 10), { pos: [0, 0, 1.39] });
  petalBell(b, ctx, 0.969, 1.69, 18);
  b.build(group);
  return { group, mainEngineNozzleLocal: v3(0, 0, 2.04) };
}

export function buildTrunnion(ctx: BlockBuildContext, mirrored: boolean): BuiltBlockResult {
  const { mats: m, pal: p } = ctx;
  const side = mirrored ? -1 : 1;
  const group = new THREE.Group();
  const b = new PartBatch(2.1);
  b.add(
    m.armor,
    casing([0.8, 0.42, -0.39, 0.38], [0.46, 0.61, -0.56, 0.54], [-0.53, 0.57, -0.57, 0.56], [-1.26, 0.31, -0.44, 0.15]),
    { pos: [-0.24 * side, 0, 0], tint: p.secondary }
  );
  b.pipe(m.metal, v3(0, 0, 0), v3(side * 0.91, 0, 0), 0.39, { tint: p.steel });
  b.add(ctx.gimbalMat, new THREE.TorusGeometry(0.39, 0.042, 6, 18), { pos: [side * 0.413, 0, 0], rot: [0, PI / 2, 0] });
  stripes(b, ctx, -0.24 * side, 0.558, -0.35, 0.69);
  b.build(group);
  const pivot = new THREE.Group();
  pivot.name = 'Trunnion lift bearing';
  pivot.position.x = 1.06 * side;
  group.add(pivot);
  const barrel = new PartBatch(2.1);
  barrel.add(m.armor, casing([0.51, 0.536, -0.52, 0.52], [-0.47, 0.56, -0.55, 0.55], [-0.93, 0.415, -0.39, 0.36]), {
    tint: p.primary,
  });
  barrel.add(m.void, new THREE.CircleGeometry(0.35, 16), { pos: [0, 0, -0.944], rot: [0, PI, 0] });
  for (let i = -2; i <= 2; i++)
    barrel.box(m.metal, [0.47, 0.036, 0.085], { pos: [0, i * 0.113, -0.954], rot: [0.5, 0, 0], tint: p.steel });
  boltedFlange(barrel, m, p, 0.487, 0.158, 10, { pos: [side * 0.57, 0, 0], rot: [0, (side * PI) / 2, 0] });
  barrel.pipe(m.mech, v3(side * 0.53, 0, 0), v3(side * 0.66, 0, 0), 0.326, { tint: p.steel });
  barrel.pipe(m.armor, v3(side * 0.66, 0, 0), v3(side * 0.696, 0, 0), 0.209, { tint: p.accent });
  barrel.box(m.metal, [0.273, 0.082, 0.05], { pos: [side * 0.7, 0, 0], rot: [0, PI / 2, 0], tint: p.frame });
  barrel.add(
    m.metal,
    latheZ(
      [
        [0.46, 0.45],
        [0.39, 0.62],
        [0.506, 1.12],
        [0.409, 1.12],
        [0.275, 0.52],
      ],
      20
    ),
    { tint: p.frame }
  );
  barrel.add(ctx.subCoilMat, new THREE.TorusGeometry(0.39, 0.03, 6, 20), { pos: [0, 0, 0.595] });
  barrel.add(ctx.subThroatMat, new THREE.CircleGeometry(0.36, 16), { pos: [0, 0, 0.735] });
  petalBell(barrel, ctx, 0.473, 0.953, 12);
  barrel.build(pivot);
  return { group, subEnginePivot: pivot };
}

export function buildDelta(ctx: BlockBuildContext, mirrored: boolean): BuiltBlockResult {
  const { mats: m, pal: p } = ctx;
  const side = mirrored ? -1 : 1;
  const group = new THREE.Group();
  const base = new PartBatch(2.5);
  base.add(
    m.armor,
    casing([1.04, 0.67, -0.37, 0.45], [0.35, 0.89, -0.61, 0.62], [-0.7, 0.72, -0.53, 0.5], [-1.53, 0.34, -0.31, 0.12]),
    { tint: p.secondary }
  );
  base.pipe(m.mech, v3(0.3 * side, 0.15, 0), v3(0.3 * side, 0.795, 0), 0.53, { tint: p.steel });
  boltedFlange(base, m, p, 0.551, 0.132, 10, { pos: [0.3 * side, 0.799, 0], rot: up });
  base.add(m.armor, new THREE.CylinderGeometry(0.29, 0.32, 0.14, 10), { pos: [side * 0.3, 0.802, 0], tint: p.accent });
  base.build(group);
  const pivot = new THREE.Group();
  pivot.position.set(0.3 * side, 0.31, 0);
  group.add(pivot);
  const blade = new PartBatch(3.8);
  const plate = (outline: Point2[], y: number, h: number, material: THREE.Material, tint: number) => {
    const bevel = Math.min(h * 0.27, 0.064);
    blade.add(
      material,
      loft(outline, [
        [y, bevel],
        [y + bevel, 0],
        [y + h - bevel, 0],
        [y + h, bevel],
      ]),
      { tint, scale: [side, 1, 1] }
    );
  };
  plate(
    [
      [0, -0.93],
      [1.33, -0.57],
      [6.16, 2.64],
      [6.16, 3.63],
      [2.04, 2.72],
      [0, 1.54],
    ],
    -0.21,
    0.39,
    m.mech,
    p.steel
  );
  plate(
    [
      [0.21, -0.76],
      [1.29, -0.49],
      [5.91, 2.61],
      [4.82, 2.32],
      [0.37, 0.26],
    ],
    0.135,
    0.13,
    m.armor,
    p.primary
  );
  plate(
    [
      [0.48, 0.38],
      [2.04, 1.03],
      [2.41, 2.58],
      [0.54, 1.63],
    ],
    0.145,
    0.16,
    m.armor,
    p.primary
  );
  plate(
    [
      [2.14, 1.08],
      [4.38, 2.21],
      [4.68, 3.13],
      [2.54, 2.63],
    ],
    0.14,
    0.102,
    m.armor,
    p.secondary
  );
  plate(
    [
      [4.52, 2.24],
      [6.11, 2.83],
      [6.11, 3.56],
      [4.82, 3.23],
    ],
    0.14,
    0.13,
    m.armor,
    p.accent
  );
  // Contrast stencil on the access cover, in the wing's rotating frame.
  for (const [x, z, w, d] of [
    [3.07, 2.02, 0.28, 0.053],
    [3.07, 2.48, 0.28, 0.053],
    [2.937, 2.25, 0.05, 0.44],
    [3.2, 2.25, 0.05, 0.44],
    [3.48, 2.02, 0.31, 0.053],
    [3.61, 2.25, 0.06, 0.44],
  ])
    blade.box(m.armor, [w, 0.012, d], { pos: [x * side, 0.248, z], tint: p.bone });
  plate(
    [
      [0.86, 1.95],
      [2.15, 2.69],
      [4.62, 3.18],
      [4.33, 3.51],
      [2.06, 3.07],
    ],
    -0.105,
    0.245,
    m.metal,
    p.steel
  );
  for (let i = 0; i < 4; i++)
    blade.box(m.metal, [0.56, 0.13, 0.085], {
      pos: [1.54 * side, 0.323, 1.26 + i * 0.19],
      rot: [0, -side * 0.45, 0],
      tint: p.frame,
    });
  blade.beam(m.chrome, v3(side * 0.48, 0.275, -0.42), v3(side * 5.78, 0.245, 2.6), 0.073, 0.068, { tint: p.steel });
  blade.box(m.warm, [0.085, 0.095, 0.43], { pos: [6.16 * side, 0.119, 3.16] });
  blade.build(pivot);
  const ram = new HydraulicRam(group, m, p, 0.95, 0.103, 1.33, 0.063, p.steel);
  const anchor = v3(-side * 0.22, 0.641, -0.63);
  const tip = v3(0, 0, 0);
  const poseWing = (open: number) => {
    const fold = 1 - THREE.MathUtils.clamp(open, 0, 1);
    pivot.rotation.y = -side * fold * 0.86;
    // Pitch up the trailing edge to clear the aft gimbal as the wing sweeps.
    pivot.rotation.x = -fold * 0.26;
    pivot.updateMatrix();
    ram.solve(anchor, tip.set(1.21 * side, 0.21, 0.263).applyMatrix4(pivot.matrix));
  };
  poseWing(1);
  return { group, poseWing };
}
