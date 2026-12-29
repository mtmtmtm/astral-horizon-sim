import * as THREE from 'three';
import {
  loft,
  PartBatch,
  v3,
  type HullMaterials,
  type Point2,
} from '../../shipParts.ts';
import {
  chamferBox,
  clevisYoke,
  gussetPlate,
  HydraulicRam,
  type MechPalette,
} from '../../mechKit.ts';
import { SHIP_SOCKETS } from '../sockets.ts';

const TAU = Math.PI * 2;
const FOLD_ANGLE = THREE.MathUtils.degToRad(55);

// Wing planform in local pivot space (+X outboard, +Z aft, wing open).
const PLAN: readonly Point2[] = [
  [0.12, -0.82],
  [2.65, 0.34],
  [7.6, 3.58],
  [7.6, 4.98],
  [3.25, 3.64],
  [1.12, 2.12],
  [0.0, 1.16],
];

function edgeZ(points: readonly Point2[], x: number): number {
  let i = 0;
  while (i < points.length - 2 && x > points[i + 1][0]) i++;
  const [a, b] = [points[i], points[i + 1]];
  return a[1] + ((x - a[0]) / (b[0] - a[0])) * (b[1] - a[1]);
}

const LEADING = [PLAN[0], PLAN[1], PLAN[2]];
const TRAILING = [PLAN[6], PLAN[5], PLAN[4], PLAN[3]];

function planPoint(x: number, f: number): Point2 {
  const lead = edgeZ(LEADING, x);
  return [x, lead + (edgeZ(TRAILING, x) - lead) * f];
}

function panelPoly(x0: number, x1: number, f0: number, f1: number): Point2[] {
  return [planPoint(x0, f0), planPoint(x1, f0), planPoint(x1, f1), planPoint(x0, f1)];
}

const thin = (x: number): number => 1 - 0.052 * Math.max(0, x);
function taper(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const pos = g.getAttribute('position');
  for (let i = 0; i < pos.count; i++) pos.setY(i, pos.getY(i) * thin(pos.getX(i)));
  return g;
}

/**
 * WG-01 — Lockjaw Mk-II Sweep Wings (Decoupled from Airbrakes!)
 * Heavy cast-steel slewing ring housing, 2-layer ribbed torsion box with floating
 * beveled armor plates, canted wingtip stabilizer plates, and twin oversized 22cm
 * live 2-point chrome hydraulic sweep rams per side.
 */
export function buildWingsLockjaw(
  hull: THREE.Group,
  hullBatch: PartBatch,
  mats: HullMaterials,
  pal: MechPalette
): (sweep: number) => void {
  const { armor, mech, metal, chrome, void: dark } = mats;
  const [px, py, pz] = SHIP_SOCKETS.WING_PIVOT;
  const twin = { mirror: true };

  // =========================================================================
  // 1. FIXED LOAD-BEARING SLEWING TURRET SHOULDER & CLEVIS ANCHORS
  // =========================================================================
  hullBatch.add(
    mech,
    loft(
      [
        [2.98, -2.28],
        [4.34, -2.18],
        [4.62, -1.62],
        [4.62, -0.58],
        [4.34, -0.04],
        [2.98, 0.06],
      ],
      [
        [0.64, 0.22],
        [0.88, 0],
        [1.22, 0],
        [1.3, 0.08],
      ]
    ),
    { ...twin, tint: pal.frame }
  );
  // Structural gussets tying shoulder turret down to boom deck
  gussetPlate(hullBatch, armor, v3(3.05, 1.06, -2.25), v3(3.85, 1.28, -2.15), v3(3.05, 1.06, -2.85), 0.14, {
    ...twin,
    tint: pal.secondary,
  });
  gussetPlate(hullBatch, armor, v3(3.05, 1.06, 0.05), v3(3.85, 1.28, -0.05), v3(3.05, 1.06, 0.65), 0.14, {
    ...twin,
    tint: pal.secondary,
  });

  // Lower bearing race + chunky machined clamping blocks
  hullBatch.add(mech, new THREE.CylinderGeometry(1.06, 1.12, 0.16, 28), {
    ...twin,
    pos: [px, py - 0.35, pz],
    tint: pal.frame,
  });
  hullBatch.add(metal, new THREE.CylinderGeometry(1.0, 1.0, 0.06, 28), {
    ...twin,
    pos: [px, py - 0.25, pz],
    tint: pal.steel,
  });
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * TAU;
    hullBatch.box(metal, [0.1, 0.11, 0.13], {
      ...twin,
      pos: [px + Math.cos(a) * 1.08, py - 0.35, pz + Math.sin(a) * 1.08],
      rot: [0, -a, 0],
      tint: i % 2 === 0 ? pal.steel : pal.copper,
    });
  }

  // Stationary upper hex axle head & locking caliper clamp
  hullBatch.add(metal, new THREE.CylinderGeometry(0.48, 0.56, 0.22, 16), {
    ...twin,
    pos: [px, py + 0.44, pz],
    tint: pal.steel,
  });
  hullBatch.add(armor, new THREE.CylinderGeometry(0.32, 0.36, 0.1, 8), {
    ...twin,
    pos: [px, py + 0.58, pz],
    tint: pal.accent,
  });
  hullBatch.add(chrome, new THREE.CylinderGeometry(0.14, 0.14, 0.08, 6), {
    ...twin,
    pos: [px, py + 0.65, pz],
    tint: pal.chrome,
  });

  // Heavy aft locking caliper jaw straddling the slewing ring
  chamferBox(hullBatch, armor, [0.68, 0.46, 0.72], 0.05, {
    ...twin,
    pos: [px - 0.72, py + 0.12, pz - 0.78],
    tint: pal.accent,
  });

  // Cast clevis yokes on hull spine for the twin oversized sweep rams
  const hullAnchorsLocal: readonly THREE.Vector3[] = [
    v3(2.96, py + 0.02, -3.55), // upper/fore pull ram anchor
    v3(2.82, py - 0.14, 1.32), // aft push ram anchor
  ];
  for (const a of hullAnchorsLocal) {
    clevisYoke(hullBatch, mats, pal, 0.42, 0.46, 0.095, {
      ...twin,
      pos: [a.x, a.y, a.z],
      rot: [0, Math.PI / 2, 0],
    });
  }

  // =========================================================================
  // 2. ARTICULATED SWEEP WING ASSEMBLY (Starboard + Port)
  // =========================================================================
  const wingAnchorsLocal: readonly THREE.Vector3[] = [
    v3(1.58, 0.02, -0.35), // fore clevis on leading root spar
    v3(1.52, -0.14, 1.56), // aft clevis on trailing root spar
  ];

  const wings: Array<{
    side: 1 | -1;
    group: THREE.Group;
    rams: Array<{ ram: HydraulicRam; hullAnchor: THREE.Vector3; wingAnchor: THREE.Vector3 }>;
  }> = [];

  for (const side of [1, -1] as const) {
    const group = new THREE.Group();
    group.name = side > 0 ? 'StarboardWing' : 'PortWing';
    group.position.set(px * side, py, pz);
    hull.add(group);

    const wb = new PartBatch();
    // Mirroring helper: flip X on port side
    const mx = (pts: readonly Point2[]): Point2[] =>
      side > 0 ? [...pts] : pts.map(([x, z]) => [-x, z] as const).reverse();
    const mp = (x: number, y: number, z: number): [number, number, number] => [x * side, y, z];

    // A. Giant toothed slewing-ring hub turning with the wing
    wb.add(metal, new THREE.CylinderGeometry(0.9, 0.94, 0.44, 24), {
      pos: [0, 0.02, 0],
      tint: pal.steel,
    });
    wb.add(armor, new THREE.CylinderGeometry(0.74, 0.82, 0.14, 20), {
      pos: [0, 0.28, 0],
      tint: pal.secondary,
    });
    for (let i = 0; i < 20; i++) {
      const a = (i / 20) * TAU;
      wb.box(metal, [0.1, 0.22, 0.15], {
        pos: [Math.cos(a) * 0.93, 0.02, Math.sin(a) * 0.93],
        rot: [0, -a, 0],
        tint: i % 5 === 0 ? pal.accent : pal.steel,
      });
    }

    // B. Recessed dark structural torsion box (endoskeleton core)
    wb.add(
      mech,
      taper(
        loft(mx(PLAN), [
          [-0.22, 0.1],
          [-0.14, 0.04],
          [0.14, 0.04],
          [0.2, 0.1],
        ])
      ),
      { tint: pal.frame }
    );

    // Exposed heavy spanwise main spar beams & transverse ribs visible in shadow bays
    wb.beam(metal, v3(0.45 * side, 0.0, -0.2), v3(7.4 * side, 0.0, 3.85), 0.22, 0.26, { tint: pal.steel });
    wb.beam(mech, v3(0.55 * side, 0.0, 1.05), v3(7.35 * side, 0.0, 4.65), 0.18, 0.2, { tint: pal.frame });
    for (const rx of [1.4, 2.55, 3.7, 4.85, 6.0, 7.05]) {
      const lead = planPoint(rx, 0.14);
      const trail = planPoint(rx, 0.88);
      wb.beam(mech, v3(lead[0] * side, 0.04, lead[1]), v3(trail[0] * side, 0.04, trail[1]), 0.12, 0.14, {
        tint: pal.frame,
      });
    }

    // C. Floating beveled armor cowling plates (with clear shadow gaps exposing the dark spar!)
    const upperPanels: ReadonlyArray<{ x0: number; x1: number; f0: number; f1: number; tint: number }> = [
      { x0: 0.72, x1: 2.52, f0: 0.06, f1: 0.44, tint: pal.primary },
      { x0: 0.82, x1: 2.52, f0: 0.5, f1: 0.92, tint: pal.secondary },
      { x0: 2.66, x1: 4.95, f0: 0.08, f1: 0.48, tint: pal.primary },
      { x0: 2.66, x1: 4.95, f0: 0.54, f1: 0.92, tint: pal.secondary },
      { x0: 5.08, x1: 7.35, f0: 0.08, f1: 0.5, tint: pal.accent },
      { x0: 5.08, x1: 7.35, f0: 0.56, f1: 0.92, tint: pal.primary },
    ];
    for (const p of upperPanels) {
      const poly = mx(panelPoly(p.x0, p.x1, p.f0, p.f1));
      wb.add(
        armor,
        taper(
          loft(poly, [
            [0.14, 0.04],
            [0.24, 0.02],
            [0.29, 0.07],
          ])
        ),
        { tint: p.tint }
      );
      // Ventral matching plate
      wb.add(
        armor,
        taper(
          loft(poly, [
            [-0.27, 0.07],
            [-0.22, 0.02],
            [-0.14, 0.04],
          ])
        ),
        { tint: pal.secondary }
      );
    }

    // Thick titanium leading-edge reinforcement cap (thermal wear edge)
    const leadCap: Point2[] = [
      planPoint(0.55, 0),
      planPoint(2.65, 0),
      planPoint(7.55, 0),
      planPoint(7.55, 0.14),
      planPoint(2.65, 0.16),
      planPoint(0.55, 0.16),
    ];
    wb.add(
      metal,
      taper(
        loft(mx(leadCap), [
          [-0.2, 0.04],
          [-0.11, 0],
          [0.12, 0],
          [0.21, 0.04],
        ])
      ),
      { tint: pal.steel }
    );

    // Trailing-edge heavy mechanical flap hinges (3 actuator pods tucked cleanly under trailing edge)
    for (const fx of [2.45, 4.35, 6.2]) {
      const pt = planPoint(fx, 0.82);
      chamferBox(wb, mech, [0.22, 0.22, 0.46], 0.03, {
        pos: mp(pt[0], -0.14, pt[1]),
        tint: pal.frame,
      });
      wb.add(chrome, new THREE.CylinderGeometry(0.035, 0.035, 0.36, 8), {
        pos: mp(pt[0], -0.21, pt[1] - 0.02),
        rot: [Math.PI / 2, 0, 0],
        tint: pal.chrome,
      });
    }

    // Armored canted wingtip endplate / stabilizer fence (gives badass heavy mecha silhouette!)
    chamferBox(wb, armor, [0.16, 0.72, 1.72], 0.035, {
      pos: mp(7.62, 0.2, 4.26),
      rot: [0, 0, -0.16 * side],
      tint: pal.primary,
    });
    chamferBox(wb, armor, [0.2, 0.18, 1.48], 0.025, {
      pos: mp(7.66, 0.46, 4.3),
      rot: [0, 0, -0.16 * side],
      tint: pal.accent,
    });
    wb.box(dark, [0.12, 0.12, 0.3], { pos: mp(7.64, 0.04, 3.45) });

    // Wing-root clevis yokes for the twin hydraulic sweep rams
    for (const wa of wingAnchorsLocal) {
      clevisYoke(wb, mats, pal, 0.38, 0.42, 0.09, {
        pos: mp(wa.x, wa.y, wa.z),
        rot: [0, (side > 0 ? -Math.PI : Math.PI) * 0.5, 0],
      });
    }

    wb.build(group);

    // Create 2 live oversized hydraulic rams per wing (barrel r=0.11m => 22cm outer diameter!)
    const rams = hullAnchorsLocal.map((ha, i) => {
      const hullAnchor = v3(ha.x * side, ha.y, ha.z);
      const wa = wingAnchorsLocal[i];
      const wingAnchor = v3(wa.x * side, wa.y, wa.z);
      const ram = new HydraulicRam(
        hull,
        mats,
        pal,
        2.35, // barrelLength
        0.11, // barrelRadius (22 cm diameter — super readable from Chase cam!)
        2.65, // rodLength
        0.064, // rodRadius (12.8 cm chrome shaft)
        i === 0 ? pal.accent : pal.secondary
      );
      return { ram, hullAnchor, wingAnchor };
    });

    wings.push({ side, group, rams });
  }

  const tmpWingWorld = new THREE.Vector3();
  const pose = (sweep: number): void => {
    const s = THREE.MathUtils.clamp(sweep, 0, 1);
    const angle = (1 - s) * FOLD_ANGLE;
    for (const w of wings) {
      // Sweep aft when folded (s = 0), open wide when deployed (s = 1).
      w.group.rotation.y = -w.side * angle;
      w.group.updateMatrix();
      for (const r of w.rams) {
        tmpWingWorld.copy(r.wingAnchor).applyMatrix4(w.group.matrix);
        r.ram.solve(r.hullAnchor, tmpWingWorld);
      }
    }
  };
  pose(0);
  return pose;
}
