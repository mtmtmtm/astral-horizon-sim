import { BLOCK_GRID, getBlockDef, type BlockShipBlueprint, type PlacedBlock } from '../core/blockShip.ts';
import type { Vec3 } from '../core/types.ts';
import { add, clamp, cross, length, scale } from './orbitalMath.ts';
import { ThrustLayout } from './thrust.ts';

/** Body axes in metres from the build grid origin. +X right, +Y up, +Z aft. */
export interface FlightBalance {
  cg: Vec3;
  cl: Vec3;
  arm: Vec3;
  massTons: number;
  /** Diagonal moments of inertia divided by mass, in m². */
  inertia: Vec3;
  span: number;
  loadingFactor: number;
}

function moments() {
  return { mass: 0, x: 0, y: 0, z: 0, xx: 0, yy: 0, zz: 0 };
}

function accumulate(sum: ReturnType<typeof moments>, point: Vec3, mass: number) {
  sum.mass += mass;
  sum.x += point.x * mass;
  sum.y += point.y * mass;
  sum.z += point.z * mass;
  sum.xx += point.x ** 2 * mass;
  sum.yy += point.y ** 2 * mass;
  sum.zz += point.z ** 2 * mass;
}

function center(sum: ReturnType<typeof moments>): Vec3 {
  return { x: sum.x / sum.mass, y: sum.y / sum.mass, z: sum.z / sum.mass };
}

function smooth(x: number) {
  return x * x * (3 - 2 * x);
}

// Approximate panel centroids and quarter-chord lift stations, in the
// rotating frames used by the four wing meshes. The hinge stays at the mount.
function panel(block: PlacedBlock, open: number) {
  const side = block.mirrorX ? -1 : 1;
  let x: number, y: number, z: number, chord: number, area: number;
  if (block.type === 'wing-shield') {
    const angle = (smooth(open) * Math.PI) / 2;
    const slide = 2.42 * Math.sin(angle) ** 2;
    x = 0.79 + slide * Math.sin(angle);
    y = -slide * Math.cos(angle);
    z = 0;
    chord = 2.3;
    area = Math.sin(angle) ** 2;
  } else if (block.type === 'wing-carrier') {
    const angle = ((1 - smooth(open)) * Math.PI) / 2;
    x = 1.12 + 2.28 * Math.cos(angle);
    y = 0.31 + 2.28 * Math.sin(angle);
    z = 0.88;
    chord = 1.96;
    area = Math.cos(angle) ** 2;
  } else {
    const delta = block.type === 'wing-delta';
    const sweep = (1 - open) * (delta ? 0.86 : (58 * Math.PI) / 180);
    const reach = delta ? 2.68 : 2.35;
    const aft = delta ? 1.66 : 0.95;
    x = (delta ? 0.3 : 0.54) + reach * Math.cos(sweep) - aft * Math.sin(sweep);
    z = reach * Math.sin(sweep) + aft * Math.cos(sweep);
    y = delta ? 0.31 + z * Math.sin((1 - open) * 0.26) : 0.22;
    z = delta ? z * Math.cos((1 - open) * 0.26) : z - 0.05;
    chord = delta ? 2.35 : 1.65;
    area = 0.15 + 0.85 * smooth(open);
  }
  const rot = (block.rotY * Math.PI) / 2;
  const c = Math.cos(rot),
    s = Math.sin(rot);
  const mass = {
    x: block.x * BLOCK_GRID + side * x * c + z * s,
    y: block.y * BLOCK_GRID + y,
    z: block.z * BLOCK_GRID + z * c - side * x * s,
  };
  const lift = add(mass, { x: (-s * chord) / 4, y: 0, z: (-c * chord) / 4 });
  return { mass, lift, area: area * (0.12 + 0.88 * c ** 2) };
}

/** Compile stationary mass and planform once. Only moving panels need
 * individual transforms during flight. Tanks drain at equal fill fractions. */
export class Airframe {
  readonly drives: ThrustLayout;
  get hasWings() { return this.wings.length > 0; }
  private readonly fixed = moments();
  private readonly fuel = moments();
  private readonly wings: { block: PlacedBlock; mass: number; lift: number }[] = [];
  private readonly body: Vec3;
  private readonly footprint: number;
  private last?: { fuel: number; open: number; efficiency: number; value: FlightBalance };

  constructor(blueprint: BlockShipBlueprint) {
    this.drives = new ThrustLayout(blueprint);
    const hull = moments();
    const planform = new Map<string, Vec3>();
    for (const block of blueprint.blocks) {
      const { massTons, perf } = getBlockDef(block.type);
      const at = { x: block.x * BLOCK_GRID, y: block.y * BLOCK_GRID, z: block.z * BLOCK_GRID };
      const moving = block.type.startsWith('wing-') ? 0.65 * massTons : 0;
      accumulate(this.fixed, at, massTons - moving);
      // One standard tank holds 2.5 tonnes of usable propellant in this model.
      accumulate(this.fuel, at, (perf.fuelCapacity ?? 0) * 2.5);
      if (moving) {
        this.wings.push({ block, mass: moving, lift: perf.glideLift ?? 0 });
      } else if (!block.type.startsWith('gear-')) {
        // Stacked modules share a projected footprint. Use the highest skin.
        const key = block.x + ',' + block.z;
        if ((planform.get(key)?.y ?? -Infinity) < at.y) planform.set(key, at);
      }
    }
    for (const at of planform.values()) accumulate(hull, at, 1);
    this.footprint = planform.size;
    this.body = center(hull);
  }

  sample(fuelFraction: number, wingProgress: number, speed = 0, wingDamage = 0): FlightBalance {
    const fuel = clamp(fuelFraction),
      open = clamp(wingProgress);
    const efficiency = (1 - smooth(clamp((speed - 350) / 1450))) * (1 - clamp(wingDamage));
    if (this.last && this.last.fuel === fuel && this.last.open === open && this.last.efficiency === efficiency) {
      return this.last.value;
    }
    const mass = { ...this.fixed };
    for (const key of Object.keys(mass) as (keyof typeof mass)[]) mass[key] += this.fuel[key] * fuel;
    const panels = moments();
    for (const wing of this.wings) {
      const pose = panel(wing.block, open);
      accumulate(mass, pose.mass, wing.mass);
      accumulate(panels, pose.lift, wing.lift * pose.area);
    }

    const cg = center(mass);
    // Parallel-axis theorem with the intrinsic inertia of a grid cell.
    const variance = (second: number, mean: number) => second / mass.mass - mean ** 2 + BLOCK_GRID ** 2 / 12;
    const xx = variance(mass.xx, cg.x),
      yy = variance(mass.yy, cg.y),
      zz = variance(mass.zz, cg.z);
    const inertia = { x: yy + zz, y: xx + zz, z: xx + yy };
    // Reference wing pair has 1.1 lift units. The same lift split drives
    // the force magnitude and its point of application.
    const span = clamp(panels.mass / 1.1) * efficiency;
    const wingShare = (0.85 * span) / (1 + 0.85 * span);
    const cl = wingShare ? add(scale(this.body, 1 - wingShare), scale(center(panels), wingShare)) : this.body;
    const arm = add(cl, scale(cg, -1));
    // Calibrated around four tonnes per projected hull cell. Temper the
    // area/mass scaling for very small or densely stacked custom designs.
    const loadingFactor = Math.sqrt((4 * this.footprint) / mass.mass);
    const value = { cg, cl, arm, inertia, massTons: mass.mass, span, loadingFactor };
    this.last = { fuel, open, efficiency, value };
    return value;
  }
}

/** r × F / I in body space. Lift is signed acceleration, so mass cancels.
 * Saturate pathological long-arm builds within the flight-control envelope. */
export function liftAngularAcceleration(balance: FlightBalance, lift: number, alpha: number): Vec3 {
  const moment = cross(balance.arm, { x: 0, y: lift * Math.cos(alpha), z: -lift * Math.sin(alpha) });
  return angularAcceleration(balance, moment);
}

export function angularAcceleration(balance: FlightBalance, moment: Vec3): Vec3 {
  const a = { x: moment.x / balance.inertia.x, y: moment.y / balance.inertia.y, z: moment.z / balance.inertia.z };
  return scale(a, 1 / Math.max(1, length(a) / 1.65));
}
