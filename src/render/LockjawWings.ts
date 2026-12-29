import * as THREE from 'three';
import { loft, PartBatch, v3, type HullMaterials, type Point2, type Triple } from './shipParts.ts';

/** Starboard slewing-bearing centre in hull space. Port is mirrored. */
const PIVOT: Triple = [4.2, 1.68, -1.1];
const FOLD_ANGLE = THREE.MathUtils.degToRad(55);
const UPPER_BRAKE_ANGLE = THREE.MathUtils.degToRad(62);
/** Small on purpose: the lower jaw must stay above the booms (y 1.25) when folded. */
const LOWER_BRAKE_ANGLE = THREE.MathUtils.degToRad(15);

/** Ram dimensions at full size. The airbrake rams are uniformly scaled copies. */
const BARREL_LENGTH = 2.2;
const ROD_LENGTH = 2.7;
const BRAKE_RAM_SCALE = 0.2;

const TINT = {
  titanium: 0xa7abab,
  titaniumDim: 0x8c9294,
  steel: 0x9aa6b2,
  charcoal: 0x343a40,
  slate: 0x596169,
  ochre: 0xe0a11f,
  burnt: 0xc9541c,
  bronze: 0xb08a5c,
} as const;

// Planform in wing space: origin on the pivot, +x outboard, +z aft, wing open.
const PLAN: readonly Point2[] = [
  [0.1, -0.85], [2.6, 0.35], [7.5, 3.6], [7.5, 5], [3.2, 3.6], [1.1, 2.1], [0, 1.15],
];

function edgeZ(points: readonly Point2[], x: number): number {
  let i = 0;
  while (i < points.length - 2 && x > points[i + 1][0]) i++;
  const [a, b] = [points[i], points[i + 1]];
  return a[1] + ((x - a[0]) / (b[0] - a[0])) * (b[1] - a[1]);
}

const LEADING = [PLAN[0], PLAN[1], PLAN[2]];
const TRAILING = [PLAN[6], PLAN[5], PLAN[4], PLAN[3]];

/** Point on the planform at span `x` and chord fraction `f` (0 leading, 1 trailing). */
function planPoint(x: number, f: number): Point2 {
  const lead = edgeZ(LEADING, x);
  return [x, lead + (edgeZ(TRAILING, x) - lead) * f];
}

/** Thickness ratio, thinning towards the tip. */
const thin = (x: number): number => 1 - 0.055 * Math.max(0, x);

function taper(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const pos = g.getAttribute('position');
  for (let i = 0; i < pos.count; i++) pos.setY(i, pos.getY(i) * thin(pos.getX(i)));
  return g;
}

/** Hinged frame: local x runs along the hinge line, local z points aft of it. */
interface HingeFrame {
  x: number;
  y: number;
  z: number;
  cos: number;
  sin: number;
  outline: Point2[];
}

function hingeFrame(x0: number, x1: number, f0: number, f1: number, y: number): HingeFrame {
  const a = planPoint(x0, f0);
  const b = planPoint(x1, f0);
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const cos = (b[0] - a[0]) / length;
  const sin = (b[1] - a[1]) / length;
  const local = (p: Point2): Point2 => {
    const [dx, dz] = [p[0] - a[0], p[1] - a[1]];
    return [dx * cos + dz * sin, dz * cos - dx * sin];
  };
  return {
    x: a[0], y, z: a[1], cos, sin,
    outline: [[0, 0], [length, 0], local(planPoint(x1, f1)), local(planPoint(x0, f1))],
  };
}

const UPPER = hingeFrame(3.24, 5.46, 0.56, 0.96, 0.128);
const LOWER = hingeFrame(3.35, 5.35, 0.62, 0.91, -0.165);

/** Spanwise slice of a hinged leaf, `t` measured along it, `d0..d1` along its chord. */
function leafSlice(frame: HingeFrame, t0: number, t1: number, d0: number, d1: number): Point2[] {
  const [a, b, c, d] = frame.outline;
  const at = (t: number, k: number): Point2 => {
    const fore = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    const aft = [d[0] + (c[0] - d[0]) * t, d[1] + (c[1] - d[1]) * t];
    return [fore[0] + (aft[0] - fore[0]) * k, fore[1] + (aft[1] - fore[1]) * k];
  };
  return [at(t0, d0), at(t1, d0), at(t1, d1), at(t0, d1)];
}

/** Fixed bearing race, axle, locking caliper and ram anchors, all merged into the hull. */
function buildMounts(batch: PartBatch, mats: HullMaterials): void {
  const { armor, mech, metal, chrome } = mats;
  const [px, py, pz] = PIVOT;
  const twin = { mirror: true };

  // Load-bearing shoulder, kept tight to the boom to clear the engines below.
  batch.add(armor, loft([[3.05, -2.2], [4.3, -2.1], [4.55, -1.6], [4.55, -0.6], [4.3, -0.1], [3.05, 0]],
    [[0.62, 0.22], [0.86, 0], [1.2, 0], [1.27, 0.08]]), { ...twin, tint: TINT.charcoal });

  batch.add(mech, new THREE.CylinderGeometry(1.03, 1.08, 0.13, 28), { ...twin, pos: [px, py - 0.355, pz], tint: TINT.slate });
  batch.add(metal, new THREE.CylinderGeometry(0.98, 0.98, 0.05, 28), { ...twin, pos: [px, py - 0.27, pz], tint: TINT.steel });
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    batch.box(metal, [0.09, 0.09, 0.12], {
      ...twin, pos: [px + Math.cos(a) * 1.055, py - 0.35, pz + Math.sin(a) * 1.055], rot: [0, -a, 0], tint: TINT.bronze,
    });
  }

  // Stationary axle head; the ring gear visibly turns around it.
  batch.add(metal, new THREE.CylinderGeometry(0.45, 0.52, 0.18, 20), { ...twin, pos: [px, py + 0.43, pz], tint: TINT.steel });
  batch.add(armor, new THREE.CylinderGeometry(0.29, 0.33, 0.08, 8), { ...twin, pos: [px, py + 0.555, pz], tint: TINT.burnt });
  batch.add(chrome, new THREE.CylinderGeometry(0.13, 0.13, 0.06, 6), { ...twin, pos: [px, py + 0.62, pz] });
  for (let i = 0; i < 8; i++) {
    const a = ((i + 0.5) / 8) * Math.PI * 2;
    batch.add(chrome, new THREE.CylinderGeometry(0.036, 0.036, 0.05, 6),
      { ...twin, pos: [px + Math.cos(a) * 0.39, py + 0.54, pz + Math.sin(a) * 0.39] });
  }

  // Locking caliper biting the inboard side of the ring.
  batch.box(armor, [0.17, 0.98, 0.52], { ...twin, pos: [px - 1.09, py + 0.05, pz], tint: TINT.slate });
  batch.box(armor, [0.42, 0.12, 0.46], { ...twin, pos: [px - 0.965, py + 0.485, pz], tint: TINT.ochre });
  for (const z of [-0.14, 0.14]) {
    batch.add(chrome, new THREE.CylinderGeometry(0.045, 0.045, 0.05, 6), { ...twin, pos: [px - 1.05, py + 0.565, pz + z] });
  }

  // Shared bed plate and trunnions for the pair of sweep rams.
  batch.add(armor, loft([[3.42, -5.12], [4.38, -5.12], [4.44, -4.95], [4.44, -4.42], [4.3, -4.25], [3.5, -4.25]],
    [[1.04, 0], [1.29, 0], [1.34, 0.05]]), { ...twin, tint: TINT.charcoal });
  for (const { anchor } of SWEEP_RAMS) {
    const [x, y, z] = [px + anchor.x, py + anchor.y, pz + anchor.z];
    for (const s of [-1, 1]) {
      batch.box(metal, [0.05, y + 0.12 - 1.3, 0.28], { ...twin, pos: [x + s * 0.165, (y + 0.12 + 1.3) / 2, z], tint: TINT.slate });
    }
    batch.pipe(chrome, v3(x - 0.215, y, z), v3(x + 0.215, y, z), 0.06, twin);
  }
}

/** Ram ends in pivot space; `lug` turns with the wing, `anchor` stays on the boom. */
const SWEEP_RAMS = [
  { anchor: v3(-0.42, -0.1, -3.6), lug: v3(1.25, 0.02, -1) },
  { anchor: v3(-0.02, 0.2, -3.6), lug: v3(1.6, 0.32, -1) },
] as const;

/** Brake ram ends in the upper hinge frame: `base` in the bay, `lug` under the leaf. */
const BRAKE_RAMS = [0.85, 1.8].map((x) => ({ base: v3(x, -0.035, 0.08), lug: v3(x, -0.035, 0.73) }));

function buildFoil(mats: HullMaterials, nav: THREE.Material): PartBatch {
  const { armor, mech, metal, chrome, warm, void: dark } = mats;
  const foil = new PartBatch();

  // Charcoal structural core shows as the border around every armor plate.
  foil.add(mech, taper(loft(PLAN, [[-0.22, 0.28], [-0.07, 0], [0.05, 0], [0.1, 0.06]])), { tint: TINT.charcoal });

  const plate = (
    from: readonly [x: number, skew: number], to: readonly [x: number, skew: number],
    f0: number, f1: number, tint: number, lift = 0
  ): void => {
    const x = (s: readonly [number, number], f: number): number => s[0] + s[1] * (f - 0.5);
    const outline = [planPoint(x(from, f0), f0), planPoint(x(to, f0), f0), planPoint(x(to, f1), f1), planPoint(x(from, f1), f1)];
    foil.add(armor, taper(loft(outline, [[0.07, 0.022], [0.135 + lift, 0.022], [0.16 + lift, 0.055]])), { tint });
  };
  const S = [[1.12, 0], [2.6, 0], [3.2, 0], [4.35, 0], [5.5, 0], [6.2, 0.8], [6.8, 0.8], [7.44, 0]] as const;
  const { titanium, titaniumDim, slate, charcoal, ochre, burnt } = TINT;
  const rows: ReadonlyArray<readonly [f0: number, f1: number, tints: readonly number[]]> = [
    [0.05, 0.3, [titaniumDim, slate, titanium, titaniumDim, titanium, ochre, charcoal]],
    [0.3, 0.55, [titanium, slate, titaniumDim, titanium, titaniumDim, ochre, charcoal]],
    // Zero marks the open airbrake bay.
    [0.55, 0.96, [titaniumDim, slate, 0, 0, titanium, ochre, charcoal]],
  ];
  for (const [f0, f1, tints] of rows) {
    tints.forEach((tint, i) => {
      if (tint) plate(S[i], S[i + 1], f0, f1, tint, tint === ochre ? 0.012 : 0);
    });
  }
  // Slim burnt-orange pinstripe echoing the ochre band.
  plate([5.86, 0.8], [6, 0.8], 0.06, 0.95, burnt, 0.014);

  // Belly plates stop ahead of the lower airbrake jaw.
  for (const [x0, x1, tint] of [[1.3, 2.6, titaniumDim], [2.6, 4.35, titanium], [4.35, 5.8, titaniumDim], [5.8, 6.6, ochre]] as const) {
    const outline = [planPoint(x0, 0.2), planPoint(x1, 0.2), planPoint(x1, 0.58), planPoint(x0, 0.58)];
    foil.add(armor, taper(loft(outline, [[-0.255, 0.06], [-0.19, 0.025]])), { tint });
  }

  // Leading-edge guard rail in two cranked runs.
  const edge = (x: number): THREE.Vector3 => v3(x, 0, planPoint(x, 0.012)[1]);
  foil.beam(metal, edge(1.1), edge(2.6), 0.13, 0.1, { tint: slate });
  foil.beam(metal, edge(2.6), edge(7.4), 0.1, 0.08, { tint: slate });
  foil.box(armor, [0.34, 0.2, 0.24], { pos: [2.62, 0.02, 0.43], rot: [0, -0.52, 0], tint: burnt });

  // Exposed airbrake bay: dark well, structural ribs and a warm service strip.
  const bay = [planPoint(3.24, 0.57), planPoint(5.46, 0.57), planPoint(5.46, 0.93), planPoint(3.24, 0.93)];
  foil.add(dark, taper(loft(bay, [[0.08, 0], [0.106, 0]])));
  for (const x of [3.7, 4.35, 5]) {
    const [a, b] = [planPoint(x, 0.62), planPoint(x, 0.9)];
    foil.beam(metal, v3(a[0], 0.083, a[1]), v3(b[0], 0.083, b[1]), 0.05, 0.03, { tint: slate });
  }
  const [glowA, glowB] = [planPoint(3.4, 0.6), planPoint(5.3, 0.6)];
  foil.beam(warm, v3(glowA[0], 0.085, glowA[1]), v3(glowB[0], 0.085, glowB[1]), 0.03, 0.03);

  // Rotating drum and big toothed slewing ring.
  foil.add(mech, new THREE.CylinderGeometry(0.93, 0.93, 0.48, 28), { pos: [0, -0.005, 0], tint: slate });
  foil.add(metal, new THREE.CylinderGeometry(0.87, 0.9, 0.13, 32), { pos: [0, 0.295, 0], tint: TINT.steel });
  foil.add(dark, new THREE.CylinderGeometry(0.68, 0.68, 0.02, 24), { pos: [0, 0.362, 0] });
  for (let i = 0; i < 30; i++) {
    const a = (i / 30) * Math.PI * 2;
    foil.box(armor, [0.14, 0.13, 0.105], { pos: [Math.cos(a) * 0.905, 0.295, Math.sin(a) * 0.905], rot: [0, -a, 0], tint: ochre });
  }
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    foil.add(chrome, new THREE.CylinderGeometry(0.035, 0.035, 0.045, 6), { pos: [Math.cos(a) * 0.775, 0.375, Math.sin(a) * 0.775] });
  }

  // Heavy shoulder clamp carrying loads from the ring into the spars.
  const clamp: Point2[] = [[1.08, -0.3], [1.62, -0.06], [2.2, 0.45], [2.2, 1.85], [1.3, 1.8], [1.02, 1.05]];
  foil.add(armor, loft(clamp, [[0.08, 0], [0.25, 0], [0.33, 0.1]]), { tint: charcoal });
  foil.add(armor, loft([[1.28, 0.2], [1.95, 0.55], [1.95, 1], [1.24, 0.72]], [[0.3, 0], [0.365, 0.03]]), { tint: ochre });
  for (const z of [1.12, 1.28, 1.44]) foil.box(dark, [0.62, 0.03, 0.07], { pos: [1.66, 0.33, z] });
  for (const f of [0.22, 0.52]) {
    const [a, b] = [planPoint(2.05, f), planPoint(3.35, f)];
    foil.beam(metal, v3(a[0], 0.17, a[1]), v3(b[0], 0.13, b[1]), 0.12, 0.1, { tint: TINT.steel });
  }

  // Bell-crank yoke in front of the leading edge, with a pin for each ram.
  foil.add(armor, loft([[1.04, -1.17], [1.8, -1.17], [1.92, -0.95], [2, 0.2], [0.85, -0.2]],
    [[-0.2, 0.05], [-0.16, 0], [-0.1, 0]]), { tint: slate });
  for (const { lug } of SWEEP_RAMS) {
    foil.add(chrome, new THREE.CylinderGeometry(0.06, 0.06, lug.y + 0.3, 10), { pos: [lug.x, (lug.y - 0.06) / 2 + 0.01, lug.z], smooth: true });
    foil.add(metal, new THREE.CylinderGeometry(0.13, 0.15, 0.05, 10), { pos: [lug.x, -0.08, lug.z], tint: TINT.bronze });
  }
  // Riser braces the taller outboard pin back to the clamp.
  foil.beam(metal, v3(1.6, 0.12, -0.93), v3(1.6, 0.16, 0.05), 0.13, 0.09, { tint: TINT.steel });

  // Canted winglet: authored flat with x as height, then stood upright.
  const cant = THREE.MathUtils.degToRad(72);
  const up = { pos: [7.43, 0.02, 0] as Triple, rot: [0, 0, cant] as Triple };
  foil.add(mech, loft([[-0.1, 3.52], [0.3, 3.72], [1.5, 4.42], [1.5, 4.95], [-0.1, 4.95]],
    [[-0.055, 0.045], [-0.02, 0], [0.02, 0], [0.055, 0.045]]), { ...up, tint: charcoal });
  const finPanel = (h0: number, h1: number, tint: number): void => {
    const lead = (h: number): number => 3.72 + (h - 0.3) * 0.5833;
    foil.add(armor, loft([[h0, lead(h0) + 0.11], [h1, lead(h1) + 0.11], [h1, 4.86], [h0, 4.86]],
      [[-0.07, 0.025], [-0.05, 0], [0.05, 0], [0.07, 0.025]]), { ...up, tint });
  };
  finPanel(0.2, 0.55, titanium);
  finPanel(0.58, 1.12, ochre);
  finPanel(1.15, 1.42, burnt);

  // Position lights: winglet crown and leading tip, each in a metal shoe.
  foil.add(metal, loft([[1.42, 4.4], [1.53, 4.46], [1.53, 4.96], [1.42, 4.96]], [[-0.06, 0], [0.06, 0]]), { ...up, tint: charcoal });
  foil.add(nav, loft([[1.5, 4.5], [1.58, 4.53], [1.58, 4.9], [1.5, 4.9]], [[-0.045, 0], [0.045, 0]]), up);
  foil.box(metal, [0.2, 0.17, 0.42], { pos: [7.44, 0, 3.72], tint: charcoal });
  foil.box(nav, [0.17, 0.11, 0.3], { pos: [7.49, 0.01, 3.6] });
  return foil;
}

function buildBrakes(mats: HullMaterials, wing: THREE.Object3D): void {
  const { armor, mech, metal } = mats;
  const addLeaf = (name: string, frame: HingeFrame, parts: PartBatch): void => {
    const hinge = new THREE.Group();
    hinge.position.set(frame.x, frame.y, frame.z);
    hinge.rotation.y = -Math.atan2(frame.sin, frame.cos);
    const leaf = new THREE.Group();
    leaf.name = name;
    parts.build(leaf);
    hinge.add(leaf);
    wing.add(hinge);
  };
  const span = (frame: HingeFrame): number => frame.outline[1][0];

  const upper = new PartBatch();
  upper.add(mech, loft(UPPER.outline, [[-0.018, 0.02], [0.02, 0]]), { tint: TINT.charcoal });
  for (let i = 0; i < 3; i++) {
    const [t0, t1] = [i / 3, (i + 1) / 3];
    upper.add(armor, loft(leafSlice(UPPER, t0, t1, 0.06, 0.74), [[0.015, 0.025], [0.045, 0.025], [0.062, 0.05]]),
      { tint: i === 1 ? TINT.titanium : TINT.titaniumDim });
    upper.add(armor, loft(leafSlice(UPPER, t0, t1, 0.76, 1), [[0.015, 0.025], [0.052, 0.025]]), { tint: TINT.ochre });
    // Burnt-orange inner faces only show while the jaw is open.
    upper.add(armor, loft(leafSlice(UPPER, t0, t1, 0.1, 0.94), [[-0.032, 0.06], [-0.015, 0.05]]), { tint: TINT.burnt });
  }
  for (const { lug } of BRAKE_RAMS) {
    upper.box(metal, [0.16, 0.035, 0.12], { pos: [lug.x, lug.y, lug.z], tint: TINT.steel });
  }
  for (const t of [0.12, 0.5, 0.88]) {
    const x = span(UPPER) * t;
    upper.pipe(metal, v3(x - 0.13, 0.01, 0), v3(x + 0.13, 0.01, 0), 0.055, { tint: TINT.steel });
  }
  addLeaf('UpperAirbrake', UPPER, upper);

  const lower = new PartBatch();
  lower.add(mech, loft(LOWER.outline, [[-0.015, 0], [0.02, 0.02]]), { tint: TINT.burnt });
  for (let i = 0; i < 2; i++) {
    lower.add(armor, loft(leafSlice(LOWER, i / 2, (i + 1) / 2, 0.04, 0.98), [[-0.04, 0.045], [-0.012, 0.02]]), { tint: TINT.slate });
  }
  for (const t of [0.15, 0.85]) {
    const x = span(LOWER) * t;
    lower.pipe(metal, v3(x - 0.12, 0, 0), v3(x + 0.12, 0, 0), 0.045, { tint: TINT.steel });
  }
  addLeaf('LowerAirbrake', LOWER, lower);
}

/** Merges a single-material batch into one bare geometry for instancing. */
function bake(parts: PartBatch): THREE.BufferGeometry {
  const holder = new THREE.Group();
  parts.build(holder);
  return (holder.children[0] as THREE.Mesh<THREE.BufferGeometry>).geometry;
}

/** Barrel runs +y from its trunnion. */
function barrelGeometry(mat: THREE.Material): THREE.BufferGeometry {
  const parts = new PartBatch();
  const ring = (r: number, y: number, h: number, tint: number, smooth = true): void =>
    parts.add(mat, new THREE.CylinderGeometry(r, r, h, 14), { pos: [0, y, 0], tint, smooth });
  ring(0.115, BARREL_LENGTH / 2, BARREL_LENGTH, TINT.steel);
  ring(0.14, 0.02, 0.24, TINT.charcoal);
  ring(0.137, 0.5, 0.08, TINT.slate);
  ring(0.122, 1.35, 0.2, TINT.burnt);
  ring(0.137, 1.7, 0.08, TINT.slate);
  ring(0.145, BARREL_LENGTH - 0.09, 0.18, TINT.charcoal, false);
  // Hydraulic feed line along the barrel.
  parts.pipe(mat, v3(0, 0.3, 0.135), v3(0, 1.95, 0.135), 0.022, { tint: TINT.bronze });
  return bake(parts);
}

/** Polished rod runs -y from its eye, back into the barrel. */
function rodGeometry(mat: THREE.Material): THREE.BufferGeometry {
  const parts = new PartBatch();
  parts.add(mat, new THREE.CylinderGeometry(0.068, 0.068, ROD_LENGTH, 14), { pos: [0, -ROD_LENGTH / 2, 0], smooth: true });
  parts.add(mat, new THREE.SphereGeometry(0.115, 12, 8), { smooth: true });
  parts.add(mat, new THREE.CylinderGeometry(0.09, 0.09, 0.14, 8), { pos: [0, -0.16, 0] });
  return bake(parts);
}

/**
 * Lockjaw variable-sweep wings. The returned function poses them from linear
 * 0..1 progress values (easing is applied here): wings 0 folded aft, 1 open;
 * airbrakes 0 shut, 1 open.
 */
export function buildLockjawWings(
  hull: THREE.Group,
  batch: PartBatch,
  mats: HullMaterials
): (wingProgress: number, airbrakeProgress: number) => void {
  buildMounts(batch, mats);

  const lamp = (name: string, color: number): THREE.MeshStandardMaterial => {
    const m = mats.cyan.clone();
    m.name = name;
    m.emissive.setHex(color);
    m.emissiveIntensity = 2.2;
    return m;
  };
  const green = lamp('StarboardNavLight', 0x24ff72);
  const red = lamp('PortNavLight', 0xff2418);

  const starboard = new THREE.Group();
  buildFoil(mats, green).build(starboard);
  buildBrakes(mats, starboard);
  const port = starboard.clone();
  port.traverse((o) => {
    if (o instanceof THREE.Mesh && o.material === green) o.material = red;
  });
  starboard.name = 'StarboardWing';
  port.name = 'PortWing';

  const wings = [starboard, port].map((pivot, i) => {
    const side = i === 0 ? 1 : -1;
    const mount = new THREE.Group();
    mount.position.set(PIVOT[0] * side, PIVOT[1], PIVOT[2]);
    mount.scale.x = side;
    mount.add(pivot);
    hull.add(mount);
    return {
      side,
      pivot,
      upper: pivot.getObjectByName('UpperAirbrake') as THREE.Object3D,
      lower: pivot.getObjectByName('LowerAirbrake') as THREE.Object3D,
    };
  });

  // Every ram on the ship shares two instanced draw calls, posed in hull space.
  const ramCount = wings.length * (SWEEP_RAMS.length + BRAKE_RAMS.length);
  const barrels = new THREE.InstancedMesh(barrelGeometry(mats.metal), mats.metal, ramCount);
  const rods = new THREE.InstancedMesh(rodGeometry(mats.chrome), mats.chrome, ramCount);
  barrels.name = 'WingRamBarrels';
  rods.name = 'WingRamRods';
  for (const mesh of [barrels, rods]) {
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    // Instance bounds would go stale as the rams move.
    mesh.frustumCulled = false;
    hull.add(mesh);
  }

  const yAxis = v3(0, 1, 0);
  const from = v3(0, 0, 0);
  const to = v3(0, 0, 0);
  const direction = v3(0, 0, 0);
  const scale = v3(1, 1, 1);
  const turn = new THREE.Quaternion();
  const matrix = new THREE.Matrix4();
  let foldCos = 1;
  let foldSin = 0;

  /** Wing space to pivot space, in place. */
  const sweep = (p: THREE.Vector3): void => {
    p.set(p.x * foldCos - p.z * foldSin, p.y, p.x * foldSin + p.z * foldCos);
  };
  /** Upper hinge frame to wing space, in place. */
  const unhinge = (p: THREE.Vector3): void => {
    p.set(UPPER.x + p.x * UPPER.cos - p.z * UPPER.sin, UPPER.y + p.y, UPPER.z + p.x * UPPER.sin + p.z * UPPER.cos);
  };
  /** Stretches ram `index` between `from` and `to`, given in starboard pivot space. */
  const placeRam = (index: number, side: number, size: number): void => {
    from.set((PIVOT[0] + from.x) * side, PIVOT[1] + from.y, PIVOT[2] + from.z);
    to.set((PIVOT[0] + to.x) * side, PIVOT[1] + to.y, PIVOT[2] + to.z);
    turn.setFromUnitVectors(yAxis, direction.subVectors(to, from).normalize());
    scale.setScalar(size);
    barrels.setMatrixAt(index, matrix.compose(from, turn, scale));
    rods.setMatrixAt(index, matrix.compose(to, turn, scale));
  };

  let lastWing = Number.NaN;
  let lastBrake = Number.NaN;
  const update = (wingProgress: number, airbrakeProgress: number): void => {
    if (wingProgress === lastWing && airbrakeProgress === lastBrake) return;
    lastWing = wingProgress;
    lastBrake = airbrakeProgress;

    const fold = FOLD_ANGLE * (1 - THREE.MathUtils.smoothstep(wingProgress, 0, 1));
    const brake = THREE.MathUtils.smoothstep(airbrakeProgress, 0, 1);
    const lift = UPPER_BRAKE_ANGLE * brake;
    foldCos = Math.cos(fold);
    foldSin = Math.sin(fold);
    const liftCos = Math.cos(lift);
    const liftSin = Math.sin(lift);

    let index = 0;
    for (let w = 0; w < wings.length; w++) {
      const { side, pivot, upper, lower } = wings[w];
      pivot.rotation.y = -fold;
      upper.rotation.x = -lift;
      lower.rotation.x = LOWER_BRAKE_ANGLE * brake;

      for (let i = 0; i < SWEEP_RAMS.length; i++) {
        from.copy(SWEEP_RAMS[i].anchor);
        sweep(to.copy(SWEEP_RAMS[i].lug));
        placeRam(index++, side, 1);
      }
      for (let i = 0; i < BRAKE_RAMS.length; i++) {
        const { base, lug } = BRAKE_RAMS[i];
        unhinge(from.copy(base));
        sweep(from);
        to.set(lug.x, lug.y * liftCos + lug.z * liftSin, lug.z * liftCos - lug.y * liftSin);
        unhinge(to);
        sweep(to);
        placeRam(index++, side, BRAKE_RAM_SCALE);
      }
    }
    barrels.instanceMatrix.needsUpdate = true;
    rods.instanceMatrix.needsUpdate = true;
  };
  update(0, 0);
  return update;
}
