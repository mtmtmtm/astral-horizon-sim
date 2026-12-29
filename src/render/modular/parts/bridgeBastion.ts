import * as THREE from 'three';
import {
  geometryFromTriangles,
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
  gussetPlate,
  louverBank,
  type MechPalette,
} from '../../mechKit.ts';
import { createCabinTexture } from '../../shipTextures.ts';
import { SHIP_SOCKETS } from '../sockets.ts';

/**
 * BR-01 — Bastion Armored Visor (Bridge & Bow Module)
 * Heavy cast-steel gunship prow with beveled cheek armor, bolted docking snout,
 * recessed multi-pane blast glass, heavy armored brow, and matching mating flange.
 */
export function buildBridgeBastion(
  hullBatch: PartBatch,
  canopyGroup: THREE.Group,
  mats: HullMaterials,
  pal: MechPalette
): void {
  const { armor, thermal, mech, metal, chrome, warm, void: dark } = mats;
  const twin: PartOptions = { mirror: true };

  // 1. Standardized male bolted mating flange at BOW_FLANGE (joins seamlessly to Spine).
  boltedFlange(hullBatch, mats, pal, 1.38, 0.24, 12, {
    pos: SHIP_SOCKETS.BOW_FLANGE,
  });

  // 2. Heavy armored nose pressure hull (endoskeleton core + thermal skid + floating bevel deck).
  const nosePlan: Point2[] = [
    [-0.78, -8.28],
    [0.78, -8.28],
    [1.34, -6.5],
    [1.46, -3.85],
    [1.38, -2.38],
    [-1.38, -2.38],
    [-1.46, -3.85],
    [-1.34, -6.5],
  ];
  hullBatch.add(
    thermal,
    loft(nosePlan, [
      [-1.45, 0.52],
      [-1.28, 0.24],
      [-0.72, 0.02],
      [-0.44, 0],
    ]),
    { tint: pal.thermal }
  );
  hullBatch.add(
    mech,
    loft(nosePlan, [
      [-0.5, 0.08],
      [-0.35, 0.01],
      [0.42, 0.01],
      [0.72, 0.18],
    ]),
    { tint: pal.frame }
  );

  // Floating beveled dorsal glacis armor plate with recessed sensor bay
  const glacisPlan: Point2[] = [
    [-0.72, -8.32],
    [0.72, -8.32],
    [1.38, -6.4],
    [1.46, -3.55],
    [-1.46, -3.55],
    [-1.38, -6.4],
  ];
  hullBatch.add(
    armor,
    loft(glacisPlan, [
      [0.08, 0.08],
      [0.2, 0.02],
      [0.5, 0.02],
      [0.76, 0.2],
    ]),
    { tint: pal.primary }
  );

  // Stepped armored nose hood & recessed cooling louver bank
  chamferBox(hullBatch, armor, [1.28, 0.22, 1.56], 0.055, {
    pos: [0, 0.78, -7.28],
    tint: pal.secondary,
  });
  louverBank(hullBatch, mats, pal, 0.86, 0.72, 5, null, {
    pos: [0, 0.89, -7.12],
  });

  // Forward armored bumper & sensor array grille
  chamferBox(hullBatch, mech, [1.36, 0.44, 0.36], 0.05, {
    pos: [0, -0.08, -8.28],
    tint: pal.frame,
  });
  chamferBox(hullBatch, armor, [1.5, 0.14, 0.28], 0.03, {
    pos: [0, 0.18, -8.28],
    tint: pal.accent,
  });
  for (let i = 0; i < 5; i++) {
    hullBatch.box(i === 2 ? warm : dark, [0.16, 0.1, 0.06], {
      pos: [(i - 2) * 0.22, -0.08, -8.45],
    });
  }
  // Twin vertical tow/docking bumper fangs flanking the snout
  chamferBox(hullBatch, metal, [0.18, 0.56, 0.42], 0.04, {
    ...twin,
    pos: [0.76, -0.1, -8.32],
    tint: pal.steel,
  });

  // Interlocking beveled side cheek armor plates with dark shadow trenches
  for (let i = 0; i < 3; i++) {
    const z = -6.0 + i * 1.12;
    hullBatch.add(
      armor,
      loft(
        [
          [1.08, z - 0.5],
          [1.42, z - 0.5],
          [1.52, z - 0.3],
          [1.52, z + 0.48],
          [1.08, z + 0.48],
        ],
        [
          [-0.56, 0.08],
          [-0.3, 0],
          [0.06, 0],
          [0.22, 0.06],
        ]
      ),
      { ...twin, tint: i === 0 ? pal.accent : pal.secondary }
    );
    // Dark recessed thruster/sensor slot + bolt bosses
    hullBatch.box(dark, [0.05, 0.12, 0.46], { ...twin, pos: [1.53, -0.16, z] });
    hullBatch.add(chrome, new THREE.CylinderGeometry(0.045, 0.045, 0.06, 6), {
      ...twin,
      pos: [1.52, 0.08, z - 0.32],
      rot: [0, 0, Math.PI / 2],
      tint: pal.chrome,
    });
  }

  // Forward copper sensor conduit running along the lower cheek
  hullBatch.pipe(chrome, v3(1.48, -0.44, -7.25), v3(1.48, -0.44, -2.5), 0.044, {
    ...twin,
    tint: pal.copper,
  });

  // 3. Exterior Canopy & Heavy Armored Gunship Brow (hidden in COCKPIT mode).
  const canopyBatch = new PartBatch();
  const PANES = 7;
  const belt: Point2[] = [
    [-1.34, -2.35],
    [-1.31, -4.8],
    [-1.06, -6.28],
    [-0.56, -6.84],
    [0.56, -6.84],
    [1.06, -6.28],
    [1.31, -4.8],
    [1.34, -2.35],
  ];
  const brow: Point2[] = [
    [-1.04, -2.48],
    [-1.02, -4.36],
    [-0.84, -5.22],
    [-0.52, -5.64],
    [0.52, -5.64],
    [0.84, -5.22],
    [1.02, -4.36],
    [1.04, -2.48],
  ];

  // Heavy lower windscreen sill casting
  canopyBatch.add(mech, loft(belt, [[0.46, 0], [0.84, 0.02]]), { tint: pal.frame });

  const low = (i: number) => v3(belt[i][0], 0.78, belt[i][1]);
  const high = (i: number) => v3(brow[i][0], 2.0, brow[i][1]);
  const axis = v3(0, 1.32, -4.25);

  const glassTris: THREE.Vector3[] = [];
  const cabinTris: THREE.Vector3[] = [];
  const cabinUv: number[] = [];

  for (let i = 0; i < PANES; i++) {
    const q: Quad = [low(i), low(i + 1), high(i + 1), high(i)];
    if (i === 0 || i === PANES - 1) {
      // Heavy armored side blinders with thick beveled slab
      canopyBatch.add(armor, slabGeometry(q, q[0].clone().sub(axis), 0.12, 0.015, 0.06), {
        tint: pal.secondary,
      });
    } else {
      glassTris.push(q[0], q[2], q[1], q[0], q[3], q[2]);
      const inner = q.map((p) => p.clone().lerp(axis, 0.15));
      cabinTris.push(inner[0], inner[2], inner[1], inner[0], inner[3], inner[2]);
      const u0 = (i - 1) / (PANES - 2);
      const u1 = i / (PANES - 2);
      cabinUv.push(u0, 0, u1, 1, u1, 0, u0, 0, u0, 1, u1, 1);
    }
    // Thick armored mullions & overhanging cast brow beams
    canopyBatch.beam(mech, low(i), low(i + 1), 0.16, 0.16, { tint: pal.frame });
    canopyBatch.beam(armor, high(i), high(i + 1), 0.17, 0.22, { tint: pal.secondary });
    canopyBatch.beam(metal, low(i), high(i), 0.105, 0.12, { tint: pal.steel });
  }
  canopyBatch.beam(metal, low(PANES), high(PANES), 0.105, 0.12, { tint: pal.steel });

  // External gusset buttresses bracing the front A-pillars
  for (const s of [-1, 1]) {
    gussetPlate(
      canopyBatch,
      armor,
      v3(s * 1.18, 0.78, -5.85),
      v3(s * 0.92, 1.98, -5.18),
      v3(s * 1.12, 0.78, -6.38),
      0.08,
      { tint: pal.accent }
    );
  }

  // Illuminated cockpit interior backdrop (visible through glass in Chase cam)
  const cabinGeo = geometryFromTriangles(cabinTris);
  cabinGeo.setAttribute('uv', new THREE.Float32BufferAttribute(cabinUv, 2));
  const cabinMap = typeof document !== 'undefined' ? createCabinTexture() : null;
  canopyGroup.add(
    new THREE.Mesh(
      cabinGeo,
      new THREE.MeshBasicMaterial({
        map: cabinMap,
        side: THREE.DoubleSide,
        color: new THREE.Color(1.4, 1.32, 1.25),
      })
    )
  );

  const glassGeo = geometryFromTriangles(glassTris);
  glassGeo.computeVertexNormals();
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0x10384e,
    metalness: 0.9,
    roughness: 0.08,
    transparent: true,
    opacity: 0.76,
    envMap: mats.armor.envMap,
    envMapIntensity: 1.45,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  canopyGroup.add(new THREE.Mesh(glassGeo, glassMat));

  // Heavy overhanging gunship roof cap + aft dorsal cowling + hatch + grab rails
  canopyBatch.add(
    armor,
    loft(brow, [
      [1.92, 0],
      [2.12, 0.04],
      [2.24, 0.22],
    ]),
    { tint: pal.primary }
  );
  canopyBatch.add(
    armor,
    loft(
      [
        [-1.3, -3.2],
        [1.3, -3.2],
        [1.04, -1.65],
        [-1.04, -1.65],
      ],
      [
        [0.72, 0],
        [1.64, 0.1],
        [2.12, 0.3],
      ]
    ),
    { tint: pal.secondary }
  );
  // Roof escape hatch + ochre frame + twin armored roll-bars
  chamferBox(canopyBatch, armor, [1.22, 0.12, 1.44], 0.035, {
    pos: [0, 2.24, -3.9],
    tint: pal.accent,
  });
  chamferBox(canopyBatch, mech, [0.92, 0.07, 1.12], 0.02, {
    pos: [0, 2.31, -3.9],
    tint: pal.frame,
  });
  for (const x of [-0.74, 0.74]) {
    canopyBatch.pipe(metal, v3(x, 2.22, -5.05), v3(x, 2.22, -2.95), 0.055, { tint: pal.steel });
    for (const z of [-4.9, -3.9, -3.05]) {
      canopyBatch.box(mech, [0.1, 0.12, 0.1], { pos: [x, 2.18, z], tint: pal.frame });
    }
  }
  // Starboard armored telemetry/lidar mast on rear roof corner
  canopyBatch.add(metal, new THREE.CylinderGeometry(0.06, 0.09, 0.55, 8), {
    pos: [0.68, 2.48, -2.85],
    tint: pal.steel,
  });
  chamferBox(canopyBatch, armor, [0.22, 0.16, 0.32], 0.03, {
    pos: [0.68, 2.74, -2.85],
    tint: pal.accent,
  });

  canopyBatch.build(canopyGroup);
}
