import { BLOCK_GRID, getBlockDef, type BlockShipBlueprint } from '../core/blockShip.ts';
import type { Vec3 } from '../core/types.ts';
import { add, cross, dot, length, scale } from './orbitalMath.ts';

const zero = (): Vec3 => ({ x: 0, y: 0, z: 0 });
const subtract = (a: Vec3, b: Vec3) => add(a, scale(b, -1));
interface Mount {
  point: Vec3;
  forward: Vec3;
  share: number;
}

/** Body-space force and moment per unit mass. Keep the moment even when
 * opposing engines form a pure couple with no resultant thrust line. */
export interface ThrustSolution {
  force: Vec3;
  moment: Vec3;
  center: Vec3 | null;
  offset: number | null;
}

export class ThrustLayout {
  private readonly mains: Mount[] = [];
  private readonly pods: Mount[] = [];

  constructor(blueprint: BlockShipBlueprint) {
    for (const b of blueprint.blocks) {
      if (!b.type.startsWith('engine-')) continue;
      const { mainThrust, vtolThrust } = getBlockDef(b.type).perf;
      const yaw = b.rotY * Math.PI / 2;
      const sin = Math.sin(yaw), cos = Math.cos(yaw);
      // Nacelles rotate about their outboard bearings, not the grid cell.
      const heavy = b.type === 'engine-trunnion';
      const x = vtolThrust ? (heavy ? 1.06 : 0.72) * (b.mirrorX ? -1 : 1) : 0;
      const z = vtolThrust && !heavy ? 0.05 : 0;
      const point = {
        x: b.x * BLOCK_GRID + cos * x + sin * z,
        y: b.y * BLOCK_GRID + (vtolThrust && !heavy ? 0.04 : 0),
        z: b.z * BLOCK_GRID + cos * z - sin * x,
      };
      const bank = vtolThrust ? this.pods : this.mains;
      bank.push({ point, forward: { x: -sin, y: 0, z: -cos }, share: (mainThrust ?? vtolThrust)! });
    }
    for (const bank of [this.mains, this.pods]) {
      const total = bank.reduce((sum, mount) => sum + mount.share, 0);
      for (const mount of bank) mount.share /= total;
    }
  }

  get hasPods() { return this.pods.length > 0; }
  get hasMains() { return this.mains.length > 0; }

  solve(cg: Vec3, main: number, pods: number, angle: number, assist = false): ThrustSolution {
    let force = zero(), moment = zero(), station = zero();
    const total = main + pods;
    const bank = (mounts: Mount[], power: number, pitch: number) => {
      if (!power) return;
      const cos = Math.cos(pitch), sin = Math.sin(pitch);
      if (!mounts.length) {
        // The game's minimum propulsion allowance acts through the CG.
        force = add(force, { x: 0, y: power * sin, z: -power * cos });
        station = add(station, scale(cg, power));
        return;
      }
      const jets = mounts.map(({ point, forward, share }) => {
        const axis = { x: forward.x * cos, y: sin, z: forward.z * cos };
        return { point, axis, share, arm: cross(subtract(point, cg), axis), trim: 0 };
      });
      if (assist && jets.length > 1) {
        // Project the moment onto differential throttle commands. Subtracting
        // the mean preserves total power. Limit trim to ±25% per mount.
        const mean = jets.reduce((m, j) => add(m, scale(j.arm, j.share)), zero());
        let max = 0;
        let variance = 0;
        for (const jet of jets) {
          const deviation = subtract(jet.arm, mean);
          jet.trim = -dot(deviation, mean);
          variance += jet.share * dot(deviation, deviation);
          max = Math.max(max, Math.abs(jet.trim));
        }
        const divisor = Math.max(variance, 4 * max, 1e-9);
        for (const jet of jets) jet.trim /= divisor;
      }
      for (const jet of jets) {
        const magnitude = power * jet.share * (1 + jet.trim);
        force = add(force, scale(jet.axis, magnitude));
        moment = add(moment, scale(jet.arm, magnitude));
        station = add(station, scale(jet.point, magnitude));
      }
    };
    bank(this.mains, main, 0);
    bank(this.pods, pods, angle);
    if (length(force) < 1e-8) return { force, moment, center: null, offset: null };
    // The closest point on the central axis is F × M / |F|² from CG.
    // Place the marker at the weighted engine station along that axis.
    const inverse = 1 / dot(force, force);
    const arm = scale(cross(force, moment), inverse);
    const along = dot(subtract(scale(station, 1 / total), cg), force) * inverse;
    return { force, moment, center: add(add(cg, arm), scale(force, along)), offset: length(arm) };
  }
}
