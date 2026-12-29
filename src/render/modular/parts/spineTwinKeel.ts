import * as THREE from 'three';
import {
  loft,
  PartBatch,
  slabGeometry,
  v3,
  type HullMaterials,
  type PartOptions,
  type Point2,
  type Quad,
} from '../../shipParts.ts';
import {
  boltedFlange,
  chamferBox,
  chamferRect,
  iBeam,
  louverBank,
  type MechPalette,
} from '../../mechKit.ts';
import { SHIP_SOCKETS } from '../sockets.ts';

const TAU = Math.PI * 2;
const M: PartOptions = { mirror: true };

const sideQuad = (x: number, y0: number, y1: number, z0: number, z1: number): Quad => [
  v3(x, y0, z0),
  v3(x, y1, z0),
  v3(x, y1, z1),
  v3(x, y0, z1),
];
const deckQuad = (y: number, x0: number, x1: number, z0: number, z1: number): Quad => [
  v3(x0, y, z0),
  v3(x1, y, z0),
  v3(x1, y, z1),
  v3(x0, y, z1),
];

function boomChamfer(x0: number, x1: number, z0: number, z1: number, c: number): Point2[] {
  return [
    [x0 + c, z0],
    [x1 - c, z0],
    [x1, z0 + c],
    [x1, z1 - c],
    [x1 - c, z1],
    [x0 + c, z1],
    [x0, z1 - c],
    [x0, z0 + c],
  ];
}

/**
 * SP-01 — Twin-Keel Gantry Spine (Core Chassis Module)
 * Two heavy armored outrigger booms bridged to a central pressure-hull spine via
 * flanged I-beam Warren trusses, leaving negative space where strapped cylindrical
 * propellant drums and heavy copper manifold pipes stay visible from Chase cam.
 * Owns all 6 standardized female mounting collars.
 */
export function buildSpineTwinKeel(
  hull: THREE.Group,
  batch: PartBatch,
  mats: HullMaterials,
  pal: MechPalette
): THREE.Group[] {
  const { armor, thermal, mech, metal, chrome, void: dark, vent } = mats;
  const axial: PartOptions = { ...M, rot: [0, 0, Math.PI / 2] };

  // =========================================================================
  // 1. CENTRAL BACKBONE SPINE (z = -2.5 .. +2.25)
  // =========================================================================
  const corePlan: Point2[] = [
    [-1.36, -2.5],
    [1.36, -2.5],
    [1.24, 1.55],
    [1.08, 2.35],
    [-1.08, 2.35],
    [-1.24, 1.55],
  ];
  // Thermal belly heatshield
  batch.add(
    thermal,
    loft(corePlan, [
      [-1.44, 0.48],
      [-1.28, 0.2],
      [-0.72, 0.02],
      [-0.46, 0],
    ]),
    { tint: pal.thermal }
  );
  // Dark recessed endoskeleton core box
  batch.add(
    mech,
    loft(corePlan, [
      [-0.5, 0.06],
      [-0.36, 0],
      [0.44, 0],
      [1.12, 0.08],
      [1.54, 0.36],
    ]),
    { tint: pal.frame }
  );
  // Heavy beveled spine ribs framing the dorsal airbrake rail
  for (let i = 0; i < 4; i++) {
    const z = -1.85 + i * 1.15;
    chamferBox(batch, armor, [1.82, 0.22, 0.62], 0.05, {
      pos: [0, 1.48, z],
      tint: i === 0 ? pal.accent : pal.secondary,
    });
    // Flanged spine tie bolts
    for (const sx of [-0.76, 0.76]) {
      batch.add(chrome, new THREE.CylinderGeometry(0.055, 0.055, 0.08, 6), {
        pos: [sx, 1.6, z],
        tint: pal.chrome,
      });
    }
  }
  // Female dorsal brake collar rail along z = -0.3 .. +2.1
  chamferBox(batch, mech, [1.34, 0.14, 2.55], 0.03, {
    pos: [0, 1.56, 0.85],
    tint: pal.frame,
  });

  // Female aft thrust bulkhead collar at AFT_FLANGE
  boltedFlange(batch, mats, pal, 1.42, 0.26, 12, {
    pos: SHIP_SOCKETS.AFT_FLANGE,
  });

  // =========================================================================
  // 2. OPEN WARREN I-BEAM TRUSSES + STRAPPED PROPELLANT DRUMS (x = ±1.1..2.45)
  // =========================================================================
  const stations = [-4.95, -2.9, -0.85, 1.2, 3.25];
  for (let idx = 0; idx < stations.length; idx++) {
    const z = stations[idx];
    // Lower massive flanged H-beam cross-girder
    iBeam(batch, mech, v3(1.08, -0.52, z), v3(2.44, -0.52, z), 0.36, 0.38, {
      ...M,
      tint: pal.frame,
    });
    // Upper armored compression beam
    iBeam(batch, armor, v3(1.04, 0.76, z), v3(2.5, 0.62, z), 0.24, 0.28, {
      ...M,
      tint: pal.secondary,
    });
    // Diagonal shear strut
    batch.beam(metal, v3(1.16, -0.48, z), v3(2.4, 0.6, z), 0.14, 0.16, {
      ...M,
      tint: pal.steel,
    });
    // Heavy cast bulkhead clamp boss with accent collar & chrome bolt
    chamferBox(batch, armor, [0.36, 0.52, 0.54], 0.045, {
      ...M,
      pos: [2.22, 0.62, z],
      tint: idx === 1 || idx === 3 ? pal.accent : pal.primary,
    });
    batch.add(chrome, new THREE.CylinderGeometry(0.095, 0.095, 0.07, 8), {
      ...M,
      pos: [2.22, 0.9, z],
      tint: pal.chrome,
    });
    if (idx < stations.length - 1) {
      const zNext = stations[idx + 1];
      batch.beam(metal, v3(1.14, 0.76, z), v3(2.34, 0.6, zNext), 0.13, 0.15, {
        ...M,
        tint: pal.steel,
      });
      batch.beam(mech, v3(2.36, 0.6, z), v3(1.14, 0.76, zNext), 0.11, 0.11, {
        ...M,
        tint: pal.frame,
      });
    }
  }

  // Strapped cylindrical high-pressure propellant drums visible inside open bays!
  for (const zCenter of [-3.92, -1.88, 0.18, 2.22]) {
    batch.add(armor, new THREE.CylinderGeometry(0.34, 0.34, 1.56, 14), {
      ...M,
      pos: [1.74, 0.06, zCenter],
      rot: [Math.PI / 2, 0, 0],
      tint: pal.primary,
    });
    // Retention steel straps around each tank
    for (const dz of [-0.46, 0.46]) {
      batch.add(mech, new THREE.TorusGeometry(0.355, 0.036, 6, 16), {
        ...M,
        pos: [1.74, 0.06, zCenter + dz],
        tint: pal.accent,
      });
    }
  }
  // Thick copper & steel coolant manifolds running the entire bay length
  batch.pipe(chrome, v3(1.56, 0.48, -5.0), v3(1.56, 0.48, 3.35), 0.072, {
    ...M,
    tint: pal.copper,
  });
  batch.pipe(metal, v3(1.94, 0.46, -5.0), v3(1.94, 0.46, 3.35), 0.058, {
    ...M,
    tint: pal.steel,
  });

  // =========================================================================
  // 3. TWIN HEAVY ARMORED OUTRIGGER BOOMS (2-layer endoskeleton + armor slabs)
  // =========================================================================
  // Recessed dark cast endoskeleton core
  batch.add(
    mech,
    loft(boomChamfer(2.34, 4.1, -8.14, 5.64, 0.2), [
      [-1.2, 0.12],
      [-1.08, 0],
      [0.98, 0],
      [1.06, 0.1],
    ]),
    { ...M, tint: pal.frame }
  );
  // Thermal belly skid plate under each boom
  batch.add(
    thermal,
    loft(boomChamfer(2.42, 4.02, -7.94, 5.44, 0.12), [
      [-1.25, 0.04],
      [-1.18, 0],
    ]),
    { ...M, tint: pal.thermal }
  );

  // Floating thick beveled outer & inner armor plates with deep shadow gaps
  // (Leaving clean clearances at engine collars z=-4.3/+3.45 and gear ring z=-1.1)
  const outerSections: ReadonlyArray<readonly [number, number]> = [
    [-7.55, -6.32],
    [-6.16, -5.02],
    [-3.68, -2.38],
    [-0.14, 1.14],
    [1.3, 2.7],
    [4.12, 5.38],
  ];
  for (const [z0, z1] of outerSections) {
    batch.add(
      armor,
      slabGeometry(sideQuad(4.1, -0.92, 0.9, z0, z1), v3(1, 0, 0), 0.085, 0.035, 0.035),
      { ...M, tint: pal.primary }
    );
    batch.add(
      armor,
      slabGeometry(sideQuad(2.34, -0.88, 0.84, z0, z1), v3(-1, 0, 0), 0.07, 0.035, 0.03),
      { ...M, tint: pal.secondary }
    );
  }

  // Heavy dorsal deck armor slabs & stepped maintenance hatches
  for (const [z0, z1, isAccent] of [
    [-7.45, -5.1, true],
    [-3.55, -2.18, false],
    [0.35, 1.48, false],
    [1.56, 2.94, true],
    [4.15, 5.35, false],
  ] as const) {
    batch.add(
      armor,
      slabGeometry(deckQuad(1.06, 2.48, 3.98, z0, z1), v3(0, 1, 0), 0.12, 0.04, 0.04),
      { ...M, tint: isAccent ? pal.accent : pal.primary }
    );
  }
  // Recessed glowing heat vents on upper boom deck
  louverBank(batch, mats, pal, 0.96, 1.0, 6, vent, {
    ...M,
    pos: [3.22, 1.1, -4.3],
  });
  louverBank(batch, mats, pal, 0.96, 0.86, 5, vent, {
    ...M,
    pos: [3.22, 1.1, 3.45],
  });

  // Heavy armored nose intake cheeks + vertical steel bash bars at boom tips
  batch.add(
    armor,
    loft(boomChamfer(2.24, 4.2, -8.28, -7.42, 0.24), [
      [-1.14, 0.08],
      [-0.98, 0],
      [0.92, 0],
      [1.08, 0.1],
    ]),
    { ...M, tint: pal.copper }
  );
  batch.box(dark, [1.52, 1.5, 0.1], { ...M, pos: [3.22, -0.04, -8.26] });
  for (let i = 0; i < 6; i++) {
    batch.box(metal, [0.09, 1.36, 0.12], {
      ...M,
      pos: [2.66 + i * 0.224, -0.04, -8.32],
      tint: pal.steel,
    });
  }
  chamferBox(batch, armor, [1.7, 0.14, 0.18], 0.03, { ...M, pos: [3.22, 0.8, -8.26], tint: pal.accent });
  chamferBox(batch, armor, [1.7, 0.14, 0.18], 0.03, { ...M, pos: [3.22, -0.88, -8.26], tint: pal.accent });

  // Female bolted collars at the 4 sub-engine pylon roots (z = -4.3, +3.45)
  for (const z of [-4.3, 3.45]) {
    boltedFlange(batch, mats, pal, 0.48, 0.12, 8, {
      ...M,
      pos: [4.16, -0.14, z],
      rot: [0, Math.PI / 2, 0],
    });
  }

  // Exposed mechanical drive gear ring & recessed bay on boom flank (z = -1.1)
  batch.add(dark, new THREE.CylinderGeometry(0.84, 0.84, 0.08, 18), {
    ...axial,
    pos: [4.14, 0, -1.1],
  });
  batch.add(metal, new THREE.TorusGeometry(0.86, 0.06, 8, 24), {
    ...M,
    rot: [0, Math.PI / 2, 0],
    pos: [4.2, 0, -1.1],
    tint: pal.steel,
  });
  for (let i = 0; i < 16; i++) {
    const a = ((i + 0.5) * TAU) / 16;
    batch.box(metal, [0.11, 0.19, 0.17], {
      ...M,
      pos: [4.23, Math.sin(a) * 0.86, -1.1 + Math.cos(a) * 0.86],
      rot: [-a, 0, 0],
      tint: i % 4 === 0 ? pal.accent : pal.steel,
    });
  }
  batch.add(chrome, new THREE.CylinderGeometry(0.24, 0.29, 0.12, 12), {
    ...axial,
    pos: [4.25, 0, -1.1],
    tint: pal.chrome,
  });

  // Animated exposed landing-gear actuation cogwheels inside the recessed bay
  const gearWheels: THREE.Group[] = [];
  for (const side of [1, -1]) {
    const wheel = new THREE.Group();
    wheel.position.set(side * 4.22, 0, -1.1);
    const wb = new PartBatch(1.5);
    wb.add(metal, new THREE.TorusGeometry(0.48, 0.052, 7, 18), {
      rot: [0, Math.PI / 2, 0],
      tint: pal.steel,
    });
    for (let i = 0; i < 6; i++) {
      const a = (i * TAU) / 6;
      wb.box(i === 0 ? armor : mech, [0.075, 0.44, 0.09], {
        pos: [0, Math.cos(a) * 0.25, Math.sin(a) * 0.25],
        rot: [a, 0, 0],
        tint: i === 0 ? pal.accent : pal.frame,
      });
    }
    wb.build(wheel);
    hull.add(wheel);
    gearWheels.push(wheel);
  }

  // Lower flank cooling vents + inboard copper piping
  for (const z of [-4.9, -2.18, 2.94, 5.45]) {
    batch.box(dark, [0.06, 0.38, 0.32], { ...M, pos: [4.13, -1.0, z] });
    for (let k = 0; k < 4; k++) {
      batch.box(metal, [0.07, 0.035, 0.26], {
        ...M,
        pos: [4.16, -1.13 + k * 0.085, z],
        tint: pal.steel,
      });
    }
  }
  batch.pipe(chrome, v3(2.26, 0.86, -7.3), v3(2.26, 0.86, 5.15), 0.038, {
    ...M,
    tint: pal.copper,
  });

  // Heavy aft boom endcaps with tie-down rings
  chamferBox(batch, mech, [1.74, 1.82, 0.26], 0.05, {
    ...M,
    pos: [3.22, -0.05, 5.66],
    tint: pal.frame,
  });
  batch.add(metal, new THREE.TorusGeometry(0.32, 0.055, 8, 16), {
    ...M,
    pos: [3.22, 0.1, 5.8],
    tint: pal.steel,
  });

  return gearWheels;
}
