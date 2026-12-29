import * as THREE from 'three';
import {
  latheZ,
  PartBatch,
  v3,
  type HullMaterials,
  type PartOptions,
  type Triple,
} from '../../shipParts.ts';
import {
  boltedFlange,
  chamferBox,
  iBeam,
  type MechPalette,
} from '../../mechKit.ts';
import { SHIP_SOCKETS } from '../sockets.ts';

const TAU = Math.PI * 2;

export interface SubEngineBuildHooks {
  gimbalMat: THREE.MeshStandardMaterial;
  subCoilMat: THREE.MeshStandardMaterial;
  subThroatMat: THREE.MeshBasicMaterial;
}

/**
 * VT-01 — Cyclops Trunnion Pods (4× 360° Vectoring Sub-Engines)
 * Fixed heavy flanged I-beam outriggers + toothed rotary gimbal collars,
 * carrying octagonal cast-steel thruster drums strictly inside r <= 1.14 m.
 */
export function buildSubEngineCyclops(
  hull: THREE.Group,
  hullBatch: PartBatch,
  mats: HullMaterials,
  pal: MechPalette,
  hooks: SubEngineBuildHooks
): Array<{ pivot: THREE.Group; front: boolean; side: 1 | -1 }> {
  const { armor, mech, metal, chrome, vent, cyan } = mats;
  const reach = SHIP_SOCKETS.SUB_ENGINE_REACH;
  const halfW = SHIP_SOCKETS.SUB_ENGINE_HALF_WIDTH;
  const scale = SHIP_SOCKETS.SUB_ENGINE_SCALE;

  // 1. Fixed heavy outrigger pylons & rotary gimbal collars (mirrored)
  const m: PartOptions = { mirror: true };
  for (const mount of SHIP_SOCKETS.SUB_ENGINE_MOUNTS) {
    const pivot = v3(...mount.pos);
    const root = v3(...mount.root);
    const inboard = pivot.x - halfW;
    const collar = v3(inboard - 0.18, pivot.y, pivot.z);
    const at = (f: number, dy: number, dz: number): THREE.Vector3 =>
      root.clone().lerp(collar, f).add(v3(0, dy, dz));

    // Heavy flanged I-beam main outrigger spar + lower diagonal lift brace
    iBeam(hullBatch, mech, root, collar, 0.34, 0.48, { ...m, tint: pal.frame });
    hullBatch.beam(armor, at(0.35, 0.03, 0), at(0.84, 0.03, 0), 0.38, 0.58, {
      ...m,
      tint: pal.primary,
    });
    hullBatch.beam(armor, at(0.55, 0.04, 0), at(0.7, 0.04, 0), 0.4, 0.6, {
      ...m,
      tint: pal.accent,
    });
    hullBatch.beam(metal, at(0.08, -0.48, 0), at(0.92, -0.18, 0), 0.16, 0.28, {
      ...m,
      tint: pal.steel,
    });

    // Twin hydraulic pitch lines + copper feed conduit
    for (const dz of [-0.34, 0.34]) {
      hullBatch.pipe(metal, at(0.18, 0.04, dz), at(0.66, 0.02, dz), 0.06, {
        ...m,
        tint: pal.steel,
      });
      hullBatch.pipe(chrome, at(0.58, 0.02, dz), at(0.98, 0, dz * 0.72), 0.034, {
        ...m,
        tint: pal.chrome,
      });
    }
    hullBatch.pipe(chrome, at(0.1, 0.2, 0.14), at(0.96, 0.22, 0.14), 0.036, {
      ...m,
      tint: pal.copper,
    });

    // Bolted rotary trunnion collar around gimbal X axis
    boltedFlange(hullBatch, mats, pal, 0.38, 0.18, 8, {
      ...m,
      pos: [inboard - 0.24, pivot.y, pivot.z],
      rot: [0, Math.PI / 2, 0],
    });
    hullBatch.add(mech, new THREE.CylinderGeometry(0.27, 0.27, 0.18, 16), {
      ...m,
      rot: [0, 0, -Math.PI / 2],
      pos: [inboard - 0.08, pivot.y, pivot.z],
      tint: pal.frame,
    });
    hullBatch.add(hooks.gimbalMat, new THREE.TorusGeometry(0.28, 0.026, 8, 28), {
      ...m,
      rot: [0, Math.PI / 2, 0],
      smooth: true,
      pos: [inboard - 0.105, pivot.y, pivot.z],
    });
  }

  // 2. Shared rotating nacelle geometry (local +Z = exhaust nozzle, strictly within r <= 1.14)
  const nacelleProto = new THREE.Group();
  const parts = new PartBatch(2);
  const octShell = (profile: ReadonlyArray<readonly [number, number]>): THREE.BufferGeometry => {
    const g = latheZ(profile, 8);
    g.rotateZ(Math.PI / 8);
    return g;
  };

  // Recessed dark cast-iron drum core showing through armor seams
  parts.add(
    mech,
    octShell([
      [0.24, -0.74],
      [0.35, -0.6],
      [0.36, 0.42],
      [0.27, 0.56],
      [0.2, 0.56],
    ]),
    { tint: pal.frame }
  );
  // Three heavy beveled outer armor rings separated by deep shadow trenches
  parts.add(
    armor,
    octShell([
      [0.21, -0.84],
      [0.28, -0.84],
      [0.385, -0.6],
      [0.41, -0.28],
      [0.34, -0.27],
    ]),
    { tint: pal.copper }
  );
  parts.add(
    armor,
    octShell([
      [0.34, -0.21],
      [0.42, -0.19],
      [0.42, 0.21],
      [0.34, 0.23],
    ]),
    { tint: pal.primary }
  );
  parts.add(
    armor,
    octShell([
      [0.34, 0.28],
      [0.41, 0.3],
      [0.38, 0.48],
      [0.29, 0.56],
      [0.25, 0.56],
    ]),
    { tint: pal.secondary }
  );

  // Forward circular intake cowl + compressor stator fan + inner cyan ring
  parts.add(metal, new THREE.TorusGeometry(0.24, 0.036, 8, 24), {
    pos: [0, 0, -0.84],
    smooth: true,
    tint: pal.steel,
  });
  parts.add(mech, new THREE.CylinderGeometry(0.22, 0.22, 0.05, 16), {
    rot: [Math.PI / 2, 0, 0],
    pos: [0, 0, -0.78],
    tint: pal.dark,
  });
  parts.add(cyan, new THREE.TorusGeometry(0.14, 0.014, 6, 24), { pos: [0, 0, -0.81] });
  for (let k = 0; k < 8; k++) {
    const a = (k * TAU) / 8;
    parts.box(metal, [0.21, 0.025, 0.05], {
      pos: [Math.cos(a) * 0.11, Math.sin(a) * 0.11, -0.82],
      rot: [0, 0, a],
      tint: pal.steel,
    });
  }

  // Dorsal & ventral glowing radiator louver trenches + ochre accent cowls
  for (const s of [1, -1]) {
    parts.box(mech, [0.29, 0.075, 0.42], { pos: [0, s * 0.385, 0], tint: pal.dark });
    parts.box(vent, [0.21, 0.022, 0.34], { pos: [0, s * 0.415, 0] });
    for (let k = 0; k < 5; k++) {
      parts.box(metal, [0.24, 0.048, 0.028], {
        pos: [0, s * 0.428, -0.13 + k * 0.065],
        rot: [s * 0.58, 0, 0],
        tint: pal.frame,
      });
    }
    chamferBox(parts, armor, [0.2, 0.06, 0.28], 0.015, {
      pos: [0, s * 0.38, -0.46],
      rot: [s * -0.07, 0, 0],
      tint: pal.accent,
    });
  }

  // Giant bolted toothed trunnion index wheels on both axle ends (visible in profile!)
  for (const s of [-1, 1]) {
    const pos: Triple = [s * 0.415, 0, 0];
    parts.add(metal, new THREE.CylinderGeometry(0.21, 0.23, 0.04, 16), {
      rot: [0, 0, s * -Math.PI / 2],
      pos: [s * 0.39, 0, 0],
      tint: pal.steel,
    });
    parts.add(armor, new THREE.TorusGeometry(0.2, 0.036, 6, 18), {
      pos,
      rot: [0, Math.PI / 2, 0],
      tint: pal.accent,
    });
    for (let i = 0; i < 8; i++) {
      const a = (TAU * i) / 8;
      parts.box(i === 0 ? armor : metal, [0.05, 0.05, 0.058], {
        pos: [s * 0.445, 0.2 * Math.cos(a), 0.2 * Math.sin(a)],
        rot: [a, 0, 0],
        tint: i === 0 ? pal.bone : pal.steel,
      });
    }
  }

  // Heavy ribbed vectoring titanium bell ending cleanly at z = SUB_ENGINE_REACH (1.14)
  parts.add(
    metal,
    latheZ(
      [
        [0.2, 0.52],
        [0.245, 0.58],
        [0.235, 0.66],
        [0.285, 0.84],
        [0.33, 1.02],
        [0.34, reach - 0.01],
        [0.305, reach],
        [0.288, 1.0],
        [0.228, 0.8],
        [0.168, 0.64],
        [0.145, 0.6],
      ],
      28
    ),
    { smooth: true, tint: 0x867d76 }
  );
  for (const [r, z] of [
    [0.275, 0.74],
    [0.32, 0.94],
  ] as const) {
    parts.add(mech, new THREE.TorusGeometry(r, 0.028, 6, 20), { pos: [0, 0, z], tint: pal.frame });
  }
  for (let k = 0; k < 4; k++) {
    const a = (k * TAU) / 4 + Math.PI / 4;
    const quat = new THREE.Quaternion().setFromAxisAngle(v3(0, 0, 1), a - Math.PI / 2);
    chamferBox(parts, armor, [0.22, 0.055, 0.44], 0.015, {
      quat,
      pos: [Math.cos(a) * 0.345, Math.sin(a) * 0.345, 0.72],
      tint: k % 2 === 0 ? pal.primary : pal.secondary,
    });
  }
  for (const [r, z] of [
    [0.188, 0.69],
    [0.242, 0.86],
    [0.284, 1.02],
  ] as const) {
    parts.add(hooks.subCoilMat, new THREE.TorusGeometry(r, 0.012, 6, 24), {
      pos: [0, 0, z],
      smooth: true,
    });
  }
  parts.build(nacelleProto);

  const throatGeo = new THREE.CircleGeometry(0.175, 20);
  const pivots: Array<{ pivot: THREE.Group; front: boolean; side: 1 | -1 }> = [];
  for (const mount of SHIP_SOCKETS.SUB_ENGINE_MOUNTS) {
    for (const side of [1, -1] as const) {
      const pivot = new THREE.Group();
      pivot.name = `SubEngine${mount.front ? 'Front' : 'Rear'}${side > 0 ? 'Starboard' : 'Port'}`;
      pivot.position.set(mount.pos[0] * side, mount.pos[1], mount.pos[2]);
      pivot.scale.setScalar(scale);
      for (const child of nacelleProto.children) pivot.add(child.clone());
      const throat = new THREE.Mesh(throatGeo, hooks.subThroatMat);
      throat.position.z = 0.62;
      pivot.add(throat);
      hull.add(pivot);
      pivots.push({ pivot, front: mount.front, side });
    }
  }
  return pivots;
}
