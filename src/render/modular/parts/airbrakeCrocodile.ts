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
  HydraulicRam,
  louverBank,
  type MechPalette,
} from '../../mechKit.ts';
import { SHIP_SOCKETS } from '../sockets.ts';

const MAX_OPEN_ANGLE = THREE.MathUtils.degToRad(64);

/**
 * AB-01 — Crocodile Dorsal Blast Jaws (Airbrake Module)
 * Decoupled from wings and bolted cleanly onto the standardized dorsal spine rail
 * (|x| <= 2.4 m, y >= 1.25 m). Twin heavy toothed/beveled hydraulic blast jaws flare
 * open symmetrically driven by 4 live 2-point chrome scissor hydraulic rams, exposing
 * glowing internal heat-dissipation baffles.
 */
export function buildAirbrakeCrocodile(
  hull: THREE.Group,
  hullBatch: PartBatch,
  mats: HullMaterials,
  pal: MechPalette
): (deploy: number) => void {
  const { armor, mech, metal, void: dark, warm } = mats;
  const [mx, my, mz] = SHIP_SOCKETS.DORSAL_BRAKE_MOUNT;

  const root = new THREE.Group();
  root.name = 'DorsalAirbrakeAssembly';
  root.position.set(mx, my, mz);
  hull.add(root);

  // 1. Standardized bolted dorsal mounting saddle + glowing internal radiator core
  chamferBox(hullBatch, mech, [1.56, 0.2, 2.74], 0.04, {
    pos: [mx, my + 0.06, mz],
    tint: pal.frame,
  });
  // Exposed glowing heat-sink trench revealed when the jaws crack open
  louverBank(hullBatch, mats, pal, 0.94, 2.1, 9, warm, {
    pos: [mx, my + 0.16, mz],
  });

  // Heavy spine hinge brackets (fore & aft clevis bosses on both port and starboard)
  for (const side of [1, -1] as const) {
    for (const dz of [-0.95, 0.95]) {
      clevisYoke(hullBatch, mats, pal, 0.3, 0.32, 0.075, {
        pos: [mx + side * 0.68, my + 0.18, mz + dz],
        rot: [0, Math.PI / 2, 0],
      });
    }
    // Lower inboard clevis anchors on spine for the 2 live scissor rams per side
    for (const dz of [-0.56, 0.56]) {
      clevisYoke(hullBatch, mats, pal, 0.24, 0.28, 0.06, {
        pos: [mx + side * 0.22, my + 0.15, mz + dz],
        rot: [0, 0, Math.PI / 2],
      });
    }
  }

  // 2. Opposing Heavy Armored Blast Jaws (Starboard + Port leaves hinging outward & up)
  const jawOutline = (side: 1 | -1): Point2[] => {
    const pts: Point2[] = [
      [0.0, -1.24],
      [-0.74, -1.12],
      [-0.86, -0.45],
      [-0.86, 0.65],
      [-0.68, 1.24],
      [0.0, 1.24],
    ];
    return side > 0 ? pts : pts.map(([x, z]) => [-x, z] as const).reverse();
  };

  const jaws: Array<{
    side: 1 | -1;
    pivot: THREE.Group;
    rams: Array<{ ram: HydraulicRam; baseAnchor: THREE.Vector3; jawAnchor: THREE.Vector3 }>;
  }> = [];

  for (const side of [1, -1] as const) {
    const pivot = new THREE.Group();
    pivot.name = side > 0 ? 'AirbrakeJawStarboard' : 'AirbrakeJawPort';
    // Hinge runs along the outboard spine edge so opening lifts the inner teeth UP & OUT into airflow!
    pivot.position.set(side * 0.72, 0.2, 0);
    root.add(pivot);

    const jb = new PartBatch(1.5);
    // Thick recessed structural backing frame
    jb.add(
      mech,
      loft(jawOutline(side), [
        [0, 0.03],
        [0.09, 0.01],
        [0.14, 0.05],
      ]),
      { tint: pal.frame }
    );
    // Outer beveled heavy blast armor plate with shadow gaps
    jb.add(
      armor,
      loft(jawOutline(side), [
        [0.12, 0.05],
        [0.2, 0.03],
        [0.24, 0.08],
      ]),
      { tint: pal.primary }
    );
    // High-visibility hazard accent strip along the leading crest
    chamferBox(jb, armor, [0.24, 0.08, 2.08], 0.02, {
      pos: [-side * 0.62, 0.23, 0.04],
      tint: pal.accent,
    });
    // Perforated crocodile blast teeth along the inner biting edge (interlock cleanly at deploy=0)
    for (let i = 0; i < 5; i++) {
      const z = -0.88 + i * 0.44 + (side > 0 ? 0 : 0.14);
      chamferBox(jb, metal, [0.24, 0.085, 0.18], 0.018, {
        pos: [-side * 0.84, 0.14, z],
        tint: pal.steel,
      });
    }
    // Internal stiffening ribs & perforated drag slots on underside (visible when jaws open!)
    for (const dz of [-0.72, -0.24, 0.24, 0.72]) {
      jb.box(dark, [0.46, 0.06, 0.14], { pos: [-side * 0.4, 0.06, dz] });
      jb.box(metal, [0.64, 0.09, 0.065], { pos: [-side * 0.36, 0.02, dz + 0.18], tint: pal.steel });
    }
    // Hinge barrel tubes along local X=0
    jb.add(metal, new THREE.CylinderGeometry(0.085, 0.085, 2.36, 12), {
      rot: [Math.PI / 2, 0, 0],
      pos: [0, 0.06, 0],
      tint: pal.steel,
    });
    jb.build(pivot);

    // 2 live telescoping chrome scissor rams per jaw (4 total!)
    const rams = [-0.56, 0.56].map((dz) => {
      const baseAnchor = v3(side * 0.22, 0.14, dz);
      const jawAnchor = v3(-side * 0.56, 0.04, dz);
      const ram = new HydraulicRam(
        root,
        mats,
        pal,
        0.52, // barrelLength
        0.048, // barrelRadius
        0.56, // rodLength
        0.028, // rodRadius
        pal.accent
      );
      return { ram, baseAnchor, jawAnchor };
    });

    jaws.push({ side, pivot, rams });
  }

  const tmpJawWorld = new THREE.Vector3();
  const pose = (deploy: number): void => {
    const d = THREE.MathUtils.clamp(deploy, 0, 1);
    // Smooth mechanical ease with firm hydraulic lock
    const open = d * d * (3 - 2 * d);
    for (const j of jaws) {
      // Hinge at x = +0.72 (starboard): negative Z rotation lifts inner edge (-x) UPWARD into airflow!
      j.pivot.rotation.z = -j.side * open * MAX_OPEN_ANGLE;
      j.pivot.updateMatrix();
      for (const r of j.rams) {
        tmpJawWorld.copy(r.jawAnchor).applyMatrix4(j.pivot.matrix);
        r.ram.solve(r.baseAnchor, tmpJawWorld);
      }
    }
  };
  pose(0);
  return pose;
}
