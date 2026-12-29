import * as THREE from 'three';
import { SHIP_CONSTANTS } from '../../../core/constants.ts';
import {
  PartBatch,
  slabGeometry,
  v3,
  type HullMaterials,
  type PartOptions,
} from '../../shipParts.ts';
import {
  chamferBox,
  ensureWhiteVertexColors,
  type MechPalette,
} from '../../mechKit.ts';
import { SHIP_SOCKETS } from '../sockets.ts';

const TAU = Math.PI * 2;
const UP = v3(0, 1, 0);

export interface GearPoseInput {
  progress: number;
  mode: 'PADS' | 'WHEELS';
  wheelAngle: number;
  /** 0..1 live touchdown suspension compression (oleo stroke + torque scissor flex) */
  compression: number;
}

interface AtlasLeg {
  hinge: THREE.Vector3;
  reach: THREE.Vector3;
  direction: THREE.Vector3;
  foldAngle: number;
  endSign: -1 | 1;
  leg: THREE.Group;
  piston: THREE.Mesh;
  torqueUpper: THREE.Group;
  torqueLower: THREE.Group;
  foot: THREE.Group;
  pad: THREE.Group;
  wheels: THREE.Group;
  brace: THREE.Mesh;
  braceAnchor: THREE.Vector3;
  doors: Array<{ pivot: THREE.Group; sign: number; recloses: boolean }>;
}

/**
 * LG-01 — Atlas Heavy Twin-Oleo Undercarriage
 * Analytically locked to GEAR_HEIGHT = 3.40 m, REAR_AXLE = 3.33 m, WHEEL_RADIUS = 0.42 m.
 * Features heavy cast upper oleos, articulated scissor torque links, diagonal drag braces,
 * sequenced bay doors, dual-tire runway bogies, hex VTOL pads, and live touchdown compression!
 */
export function buildGearAtlas(
  hull: THREE.Group,
  hullBatch: PartBatch,
  mats: HullMaterials,
  pal: MechPalette,
  gearWheels: THREE.Group[]
): (input: GearPoseInput) => void {
  const { armor, mech, thermal, metal, chrome, void: dark } = mats;
  const radius = SHIP_CONSTANTS.WHEEL_RADIUS;
  const ankleH = SHIP_SOCKETS.ANKLE_HEIGHT;
  const bellyY = SHIP_SOCKETS.BELLY_Y;

  // 1. Shared dual-wheel heavy aircraft bogie with brake calipers & spoke indexing
  const wheelProto = new THREE.Group();
  const wb = new PartBatch(1);
  const axleOpts: PartOptions = { rot: [0, 0, Math.PI / 2], mirror: true, smooth: true };
  // Heavy solid axle shaft
  wb.add(metal, new THREE.CylinderGeometry(0.118, 0.118, 0.9, 14), {
    rot: [0, 0, Math.PI / 2],
    tint: pal.steel,
  });
  // Twin fat treaded rubber tires
  wb.add(dark, new THREE.TorusGeometry(radius - 0.15, 0.15, 14, 32), {
    pos: [0.25, 0, 0],
    rot: [0, Math.PI / 2, 0],
    mirror: true,
    smooth: true,
  });
  // Heavy cast steel wheel rims + recessed hub + 6 radial lug spokes (accent index spoke!)
  wb.add(armor, new THREE.CylinderGeometry(0.24, 0.24, 0.27, 20), {
    ...axleOpts,
    pos: [0.25, 0, 0],
    tint: pal.steel,
  });
  wb.add(mech, new THREE.CylinderGeometry(0.17, 0.17, 0.05, 16), {
    ...axleOpts,
    pos: [0.39, 0, 0],
    tint: pal.frame,
  });
  for (let i = 0; i < 6; i++) {
    const a = (TAU * i) / 6;
    wb.box(armor, [0.045, 0.135, 0.052], {
      mirror: true,
      rot: [a, 0, 0],
      pos: [0.41, 0.15 * Math.cos(a), 0.15 * Math.sin(a)],
      tint: i === 0 ? pal.accent : pal.steel,
    });
  }
  wb.build(wheelProto);
  wheelProto.position.y = radius - ankleH;

  // 2. Build all 4 oleo legs (Front/Rear × Starboard/Port)
  const hingeY = SHIP_SOCKETS.GEAR_HINGE_Y;
  const reachY = -SHIP_CONSTANTS.GEAR_HEIGHT + ankleH - hingeY;
  const legs: AtlasLeg[] = [];

  for (const side of [1, -1] as const) {
    for (const end of [-1, 1] as const) {
      const hinge = v3(
        side * SHIP_SOCKETS.GEAR_HINGE_X,
        hingeY,
        end < 0 ? SHIP_SOCKETS.GEAR_FRONT_Z : SHIP_SOCKETS.GEAR_REAR_Z
      );
      const reach = v3(side * 0.38, reachY, end * 0.38);
      const foldAngle = end * (Math.PI / 2 + Math.atan2(0.38, -reachY) - 0.03);

      const leg = new THREE.Group();
      leg.name = `GearLeg${end < 0 ? 'Front' : 'Rear'}${side > 0 ? 'Starboard' : 'Port'}`;
      leg.position.copy(hinge);

      const upper = new PartBatch(2);
      // Heavy cast trunnion yoke barrel
      upper.add(mech, new THREE.CylinderGeometry(0.19, 0.19, 0.56, 12), {
        rot: [0, 0, Math.PI / 2],
        tint: pal.frame,
      });
      // Main armored oleo cylinder housing
      upper.add(armor, new THREE.CylinderGeometry(0.175, 0.15, 1.32, 10), {
        pos: [0, -0.72, 0],
        tint: pal.primary,
      });
      // Machined gland seal collar + high-visibility clamp collar
      upper.add(mech, new THREE.CylinderGeometry(0.2, 0.2, 0.14, 10), {
        pos: [0, -1.36, 0],
        tint: pal.frame,
      });
      chamferBox(upper, armor, [0.42, 0.24, 0.42], 0.035, {
        pos: [0, -0.94, 0],
        tint: pal.accent,
      });
      // Exposed twin bronze hydraulic brake lines + chrome guide rails
      for (const x of [-0.19, 0.19]) {
        upper.pipe(chrome, v3(x, -0.1, 0), v3(x, -1.32, 0), 0.034, { tint: pal.copper });
      }
      for (const z of [-0.18, 0.18]) {
        upper.pipe(chrome, v3(0, -0.24, z), v3(0, -1.16, z), 0.048, { tint: pal.chrome });
      }
      upper.build(leg);

      // Bright chrome lower shock piston
      const pistonGeo = ensureWhiteVertexColors(new THREE.CylinderGeometry(0.088, 0.088, 1.15, 14));
      const piston = new THREE.Mesh(pistonGeo, chrome);
      leg.add(piston);

      // Articulated scissor torque links (visibly bend as oleo compresses on touchdown!)
      const torqueUpper = new THREE.Group();
      const torqueLower = new THREE.Group();
      const linkBatchU = new PartBatch(1);
      chamferBox(linkBatchU, metal, [0.12, 0.36, 0.08], 0.018, { pos: [0, -0.16, 0], tint: pal.steel });
      linkBatchU.build(torqueUpper);
      const linkBatchL = new PartBatch(1);
      chamferBox(linkBatchL, metal, [0.11, 0.36, 0.075], 0.018, { pos: [0, 0.16, 0], tint: pal.steel });
      linkBatchL.build(torqueLower);
      leg.add(torqueUpper, torqueLower);

      hull.add(leg);

      // Foot assembly: heavy hex VTOL pad + swappable dual runway bogie
      const foot = new THREE.Group();
      const padBatch = new PartBatch(2);
      const sole = -ankleH;
      padBatch.add(metal, new THREE.CylinderGeometry(0.6, 0.56, 0.07, 6), {
        pos: [0, sole + 0.035, 0],
        tint: pal.frame,
      });
      padBatch.add(armor, new THREE.CylinderGeometry(0.38, 0.58, 0.12, 6), {
        pos: [0, sole + 0.125, 0],
        tint: pal.primary,
      });
      padBatch.add(armor, new THREE.CylinderGeometry(0.22, 0.3, 0.12, 8), {
        pos: [0, sole + 0.22, 0],
        tint: pal.accent,
      });
      padBatch.add(chrome, new THREE.SphereGeometry(0.13, 14, 10), { smooth: true, tint: pal.chrome });
      const pad = new THREE.Group();
      padBatch.build(pad);
      pad.rotation.y = Math.PI / 6;

      const wheels = wheelProto.clone();
      // Fixed brake caliper block perched over the dual wheels
      const caliperBatch = new PartBatch(1);
      chamferBox(caliperBatch, armor, [0.16, 0.24, 0.34], 0.02, {
        pos: [0, radius - ankleH + 0.12, 0],
        tint: pal.accent,
      });
      const wheelWrap = new THREE.Group();
      wheelWrap.add(wheels);
      caliperBatch.build(wheelWrap);

      foot.add(pad, wheelWrap);
      hull.add(foot);

      // Diagonal telescoping drag brace
      const braceAnchor = hinge.clone().add(v3(0, 0.02, -end * 1.08));
      const brace = new THREE.Mesh(
        ensureWhiteVertexColors(new THREE.CylinderGeometry(0.064, 0.064, 1, 10)),
        metal
      );
      hull.add(brace);

      // Recessed belly wheel-well & sequenced twin clamshell bay doors
      const bayZ = hinge.z - end * 1.0;
      const bayX = side * 3.22;
      hullBatch.box(dark, [1.4, 0.03, 2.54], { pos: [bayX, bellyY - 0.005, bayZ] });
      for (const dz of [-1.29, 1.29]) {
        hullBatch.box(mech, [1.5, 0.08, 0.08], {
          pos: [bayX, bellyY - 0.012, bayZ + dz],
          tint: pal.steel,
        });
      }
      const doors: AtlasLeg['doors'] = [];
      for (const [offset, length, recloses] of [
        [0.93 * end, 0.6, false],
        [-0.31 * end, 1.86, true],
      ] as const) {
        for (const edge of [-1, 1]) {
          const pivot = new THREE.Group();
          pivot.position.set(bayX + edge * 0.72, bellyY - 0.035, bayZ + offset);
          const db = new PartBatch();
          const h = length * 0.5;
          db.add(
            thermal,
            slabGeometry(
              [v3(0, 0, -h), v3(-edge * 0.72, 0, -h), v3(-edge * 0.72, 0, h), v3(0, 0, h)],
              v3(0, -1, 0),
              0.05,
              0.01,
              0.022
            ),
            { tint: pal.thermal }
          );
          db.box(dark, [0.66, 0.018, length - 0.08], { pos: [-edge * 0.36, 0.008, 0] });
          db.build(pivot);
          hull.add(pivot);
          doors.push({ pivot, sign: edge, recloses });
        }
      }

      legs.push({
        hinge,
        reach,
        direction: reach.clone().normalize(),
        foldAngle,
        endSign: end,
        leg,
        piston,
        torqueUpper,
        torqueLower,
        foot,
        pad,
        wheels: wheelWrap,
        brace,
        braceAnchor,
        doors,
      });
    }
  }

  const tmpAxis = v3(0, 0, 0);
  const tmpDir = v3(0, 0, 0);
  const tmpQ = new THREE.Quaternion();
  const { smoothstep, lerp, clamp } = THREE.MathUtils;

  const pose = ({ progress, mode, wheelAngle, compression }: GearPoseInput): void => {
    const p = clamp(progress, 0, 1);
    const door = smoothstep(p, 0, 0.32);
    const travel = smoothstep(p, 0.16, 1);
    const locked = smoothstep(p, 0.78, 1);
    const comp = clamp(compression, 0, 1) * locked;
    // Live oleo compression up to 0.24 m on heavy touchdown impact!
    const strokeComp = comp * 0.24;

    for (const wheel of gearWheels) wheel.rotation.x = travel * 2.45;

    for (const g of legs) {
      for (const d of g.doors) {
        d.pivot.rotation.z = d.sign * 1.72 * (d.recloses ? door * (1 - locked) : door);
      }
      const visible = p > 0.01;
      g.leg.visible = g.foot.visible = g.brace.visible = visible;
      if (!visible) continue;

      const angle = (1 - travel) * g.foldAngle;
      const fullLen = g.reach.length();
      const length = lerp(1.72, fullLen, travel) - strokeComp;
      tmpQ.setFromAxisAngle(tmpAxis.set(1, 0, 0), angle);
      tmpDir.copy(g.direction).applyQuaternion(tmpQ);

      g.leg.quaternion.setFromUnitVectors(tmpAxis.set(0, -1, 0), tmpDir);
      g.piston.position.y = -(length - 0.56);

      // Animate scissor torque links opening/closing cleanly with stroke compression
      const scissorAngle = 0.52 + comp * 0.42;
      g.torqueUpper.position.set(0, -1.36, g.endSign * 0.18);
      g.torqueUpper.rotation.x = g.endSign * scissorAngle;
      g.torqueLower.position.set(0, -(length - 0.12), g.endSign * 0.18);
      g.torqueLower.rotation.x = -g.endSign * scissorAngle;

      const isWheels = mode === 'WHEELS';
      g.wheels.visible = isWheels;
      g.pad.visible = !isWheels;
      // Rotate only the tire/rim child inside wheelWrap, keeping brake caliper fixed
      if (g.wheels.children[0]) g.wheels.children[0].rotation.x = wheelAngle;

      g.foot.position.copy(g.hinge).addScaledVector(tmpDir, length);

      const knee = tmpAxis.copy(g.hinge).addScaledVector(tmpDir, length * 0.46);
      const span = knee.sub(g.braceAnchor);
      const spanLen = span.length();
      g.brace.position.copy(g.braceAnchor).addScaledVector(span, 0.5);
      g.brace.scale.set(1, spanLen, 1);
      g.brace.quaternion.setFromUnitVectors(UP, span.divideScalar(spanLen || 1));
    }
  };
  pose({ progress: 1, mode: 'PADS', wheelAngle: 0, compression: 0 });
  return pose;
}
