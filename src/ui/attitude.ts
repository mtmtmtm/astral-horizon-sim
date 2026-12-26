import type { PlanetDef, Quat, ShipState, Vec3 } from '../core/types.ts';

function dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function cross(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

export function normalize(v: Vec3): Vec3 | null {
  const len = Math.hypot(v.x, v.y, v.z);
  return len > 1e-6 ? { x: v.x / len, y: v.y / len, z: v.z / len } : null;
}

/** Component of `v` perpendicular to unit vector `n`, normalized. */
function rejectFrom(v: Vec3, n: Vec3): Vec3 | null {
  const d = dot(v, n);
  return normalize({ x: v.x - n.x * d, y: v.y - n.y * d, z: v.z - n.z * d });
}

/**
 * World vector -> ship view frame: x = starboard, y = dorsal, z = FORWARD
 * (i.e. the ship-local axes with z negated, so z > 0 is in front of the nose).
 */
export function toViewFrame(v: Vec3, q: Quat): Vec3 {
  // Rotate by the conjugate quaternion: v + 2w(u x v) + 2u x (u x v), u = -q.xyz
  const u = { x: -q.x, y: -q.y, z: -q.z };
  const t = cross(u, v);
  const t2 = cross(u, t);
  return {
    x: v.x + 2 * (q.w * t.x + t2.x),
    y: v.y + 2 * (q.w * t.y + t2.y),
    z: -(v.z + 2 * (q.w * t.z + t2.z)),
  };
}

export interface Attitude {
  /** Local surface frame, expressed in the ship view frame */
  up: Vec3;
  north: Vec3;
  east: Vec3;
  /** Nose elevation above the horizon (rad) */
  pitch: number;
  /** Right-wing-down bank angle (rad) */
  bank: number;
  /** Compass heading in [0, 2pi) */
  heading: number;
}

const WORLD_UP: Vec3 = { x: 0, y: 1, z: 0 };

/**
 * Navigation "north pole". Launchpads sit on (or beside) the +Y rotation pole,
 * where a compass based on the rotation axis is singular, so the navigation
 * grid is rotated to put its pole 90 degrees from the pad. With the usual +Y pad,
 * a ship facing -Z then reads heading 090 and an eastward launch holds 090
 * all the way around the orbit.
 */
function navigationPole(pad: Vec3): Vec3 {
  return rejectFrom({ x: -1, y: 0, z: 0 }, pad) ?? { x: 0, y: 0, z: 1 };
}

export function computeAttitude(ship: ShipState, planet: PlanetDef): Attitude {
  const upW = normalize(ship.position) ?? WORLD_UP;
  const northW =
    rejectFrom(navigationPole(planet.launchpadDir), upW) ??
    rejectFrom(planet.launchpadDir, upW) ??
    WORLD_UP;
  const eastW = cross(northW, upW);

  const up = toViewFrame(upW, ship.orientation);
  const north = toViewFrame(northW, ship.orientation);
  const east = toViewFrame(eastW, ship.orientation);

  // Horizontal part of the nose vector; when pointing straight up or down it
  // vanishes, so use the dorsal axis, which then lies in the horizontal plane.
  let e = east.z;
  let n = north.z;
  if (Math.hypot(e, n) < 0.02) {
    const sign = up.z > 0 ? -1 : 1;
    e = east.y * sign;
    n = north.y * sign;
  }
  const heading = (Math.atan2(e, n) + Math.PI * 2) % (Math.PI * 2);

  return {
    up,
    north,
    east,
    pitch: Math.asin(Math.max(-1, Math.min(1, up.z))),
    bank: Math.atan2(-up.x, up.y),
    heading,
  };
}
