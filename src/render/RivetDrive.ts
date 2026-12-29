import * as THREE from 'three';
import { PartBatch, latheZ, v3, type HullMaterials, type Triple } from './shipParts.ts';

const TAU = Math.PI * 2;
const CY = 0.15;
const Z_AXIS = v3(0, 0, 1);
const X_AXIS = v3(1, 0, 0);

const TINT = {
  gunmetal: 0x343a42,
  darkBell: 0x2a2e34,
  charcoal: 0x20242a,
  slate: 0x56606b,
  steel: 0x8d97a3,
  plate: 0x7b848e,
  ochre: 0xd89b2e,
  copper: 0xba6834,
  chrome: 0xe6ecf2,
} as const;

/**
 * Builds the cylindrical main drive for Rivetkeel.
 * Centered on x=0, y=0.15; attaches to r=1.2 fuselage at z=2.15, outer envelope <= 1.88,
 * flared dark ribbed turbine bell ending at z=7.25 (opening r=1.29), leaving an
 * unobstructed r=0.73 circular throat aperture at z=5.96.
 */
export function buildRivetDrive(batch: PartBatch, mats: HullMaterials, coil: THREE.MeshStandardMaterial): void {
  const { armor, mech, metal, chrome, void: dark } = mats;

  const pt = (r: number, a: number, z: number): THREE.Vector3 =>
    v3(Math.cos(a) * r, CY + Math.sin(a) * r, z);

  const orient = (a: number, pitch = 0): THREE.Quaternion =>
    new THREE.Quaternion()
      .setFromAxisAngle(Z_AXIS, a - Math.PI / 2)
      .multiply(new THREE.Quaternion().setFromAxisAngle(X_AXIS, -pitch));

  const panel = (
    mat: THREE.Material,
    a: number,
    r: number,
    z: number,
    size: Triple,
    tint: number,
    pitch = 0
  ): void => {
    const p = pt(r, a, z);
    batch.box(mat, size, { pos: [p.x, p.y, p.z], quat: orient(a, pitch), tint });
  };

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
    const profile: ReadonlyArray<readonly [number, number]> = [
      [rIn, z0],
      [rOut, z0 + bevel],
      [rOut, z1 - bevel],
      [rIn, z1],
    ];
    batch.add(mat, latheZ(profile, segs), { pos: [0, CY, 0], smooth: true, tint });
  };

  // 1. Stepped cylindrical drive core from fuselage attachment (z=2.15, r=1.2) to throat waist.
  const coreProfile: ReadonlyArray<readonly [number, number]> = [
    [1.16, 2.15], [1.28, 2.2], [1.38, 2.34], [1.5, 2.52],
    [1.56, 2.66], [1.56, 3.68], [1.46, 3.74], [1.46, 4.02],
    [1.58, 4.1], [1.58, 4.78], [1.34, 4.94], [1.18, 5.16], [1.06, 5.16],
  ];
  batch.add(mech, latheZ(coreProfile, 28), { pos: [0, CY, 0], smooth: true, tint: TINT.gunmetal });

  // 2. Weighty nested machined steel rings along the drive drum and throat transition.
  ring(metal, 2.2, 2.42, 1.24, 1.48, 0.04, TINT.steel);
  ring(metal, 2.72, 2.98, 1.54, 1.72, 0.045, TINT.steel);
  ring(armor, 3.54, 3.74, 1.5, 1.75, 0.04, TINT.slate);
  ring(metal, 4.12, 4.46, 1.56, 1.8, 0.055, TINT.steel);
  ring(metal, 4.86, 5.08, 1.24, 1.42, 0.04, TINT.slate);
  ring(metal, 5.34, 5.54, 1.12, 1.31, 0.035, TINT.steel);

  // 3. Six heavy plated armored collar bays (max corner r <= 1.87) with ochre accents.
  for (let k = 0; k < 6; k++) {
    const a = ((k + 0.5) * TAU) / 6;
    panel(armor, a, 1.69, 3.06, [0.92, 0.16, 1.04], TINT.slate);
    panel(armor, a, 1.79, 3.06, [0.58, 0.07, 0.78], TINT.plate);
    panel(armor, a, 1.74, 4.44, [0.84, 0.14, 0.66], TINT.gunmetal);
    panel(metal, a, 1.48, 2.44, [0.32, 0.14, 0.52], TINT.steel, 0.58);
    if (k < 3) {
      panel(armor, a, 1.832, 3.36, [0.52, 0.026, 0.16], TINT.ochre);
      panel(armor, a, 1.82, 4.66, [0.42, 0.026, 0.14], TINT.ochre);
    } else if (k !== 4) {
      panel(armor, a, 1.82, 4.66, [0.34, 0.024, 0.12], TINT.ochre);
    }
  }

  // 4. Burnished copper collector/injector rings and axial manifold piping in open channels.
  batch.add(chrome, new THREE.TorusGeometry(1.56, 0.05, 6, 24), { pos: [0, CY, 3.88], smooth: true, tint: TINT.copper });
  batch.add(chrome, new THREE.TorusGeometry(1.24, 0.044, 6, 24), { pos: [0, CY, 5.24], smooth: true, tint: TINT.copper });
  for (let k = 0; k < 6; k++) {
    const a = (k * TAU) / 6;
    const ap = a + (Math.cos(a) >= 0 ? 0.11 : -0.11);
    batch.pipe(chrome, pt(1.64, ap, 2.48), pt(1.64, ap, 3.88), 0.042, { tint: TINT.copper });
    batch.pipe(chrome, pt(1.6, ap, 3.88), pt(1.26, ap, 5.24), 0.036, { tint: TINT.copper });
    panel(metal, ap, 1.64, 3.18, [0.13, 0.12, 0.14], TINT.steel);
  }

  // 5. Large ribbed dark flared turbine bell (exit z=7.25 r=1.29; throat hole r=0.73 at z=5.96).
  const bellProfile: ReadonlyArray<readonly [number, number]> = [
    [1.06, 5.12], [1.12, 5.36], [1.17, 5.64], [1.26, 6.02],
    [1.34, 6.44], [1.4, 6.88], [1.4, 7.16], [1.355, 7.25],
    [1.29, 7.25], [1.25, 7.1], [1.17, 6.78], [1.04, 6.42],
    [0.89, 6.14], [0.76, 5.99], [0.73, 5.96], [0.72, 5.16],
  ];
  batch.add(metal, latheZ(bellProfile, 32), { pos: [0, CY, 0], smooth: true, tint: TINT.darkBell });
  batch.add(dark, new THREE.CircleGeometry(0.73, 24), { pos: [0, CY, 5.18] });
  ring(metal, 6.06, 6.22, 1.24, 1.37, 0.03, TINT.gunmetal, 32);
  ring(metal, 6.66, 6.82, 1.34, 1.45, 0.03, TINT.gunmetal, 32);

  // Exterior longitudinal turbine ribs (24) and recessed interior liner ribs (12).
  for (let i = 0; i < 24; i++) {
    const a = (i * TAU) / 24;
    panel(mech, a, 1.305, 6.32, [0.048, 0.095, 1.66], TINT.charcoal, 0.125);
  }
  for (let i = 0; i < 12; i++) {
    const a = ((i + 0.5) * TAU) / 12;
    panel(mech, a, 1.135, 6.73, [0.044, 0.095, 0.84], TINT.charcoal, 0.305);
  }

  // 6. Twelve segmental armored outer petals with root hinges and hydraulic actuators.
  for (let i = 0; i < 12; i++) {
    const a = (i * TAU) / 12;
    panel(armor, a, 1.4, 6.26, [0.54, 0.075, 1.34], i % 2 ? TINT.gunmetal : TINT.slate, 0.185);
    panel(metal, a, 1.425, 6.1, [0.15, 0.065, 1.04], TINT.steel, 0.185);
    panel(metal, a, 1.33, 5.58, [0.22, 0.14, 0.22], TINT.slate, 0.08);
    if (i === 2 || i === 4) {
      panel(armor, a, 1.536, 6.76, [0.38, 0.022, 0.16], TINT.ochre, 0.185);
    }
    const p0 = pt(1.65, a, 4.44);
    const p1 = pt(1.35, a, 5.6);
    const pMid = p0.clone().lerp(p1, 0.56);
    batch.pipe(metal, p0, pMid, 0.056, { tint: TINT.slate });
    batch.pipe(chrome, pMid, p1, 0.03, { tint: TINT.chrome });
  }

  // 7. Three thin illuminated concentric rings inside the hot nozzle cone (clear of r=0.73 throat).
  for (const [r, tube, z] of [[0.885, 0.02, 6.16], [1.062, 0.022, 6.52], [1.186, 0.02, 6.9]] as const) {
    batch.add(coil, new THREE.TorusGeometry(r, tube, 6, 28), { pos: [0, CY, z], smooth: true });
  }
}
