import { PHYSICS_CONSTANTS, SHIP_CONSTANTS } from '../core/constants.ts';
import { samplePlanetTerrain } from '../core/terrainMath.ts';
import type { OrbitElements, OrbitPathSample, PlanetDef, Quat, Vec3 } from '../core/types.ts';

const TAU = 2 * Math.PI;
export const FORWARD = { x: 0, y: 0, z: -1 };
export const UP = { x: 0, y: 1, z: 0 };
const RIGHT = { x: 1, y: 0, z: 0 };

export const clamp = (x: number, min = 0, max = 1) => Math.max(min, Math.min(max, x));
export const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
export const length = (v: Vec3) => Math.sqrt(dot(v, v));
export const scale = (v: Vec3, s: number): Vec3 => ({ x: v.x * s, y: v.y * s, z: v.z * s });
export const add = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
export const cross = (a: Vec3, b: Vec3): Vec3 => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});
export const unit = (v: Vec3): Vec3 => scale(v, 1 / (length(v) || 1));

export function multiply(a: Quat, b: Quat): Quat {
  const v = add(cross(a, b), add(scale(a, b.w), scale(b, a.w)));
  const w = a.w * b.w - dot(a, b);
  const inv = 1 / Math.sqrt(dot(v, v) + w * w);
  return { ...scale(v, inv), w: w * inv };
}

export function rotate(q: Quat, v: Vec3): Vec3 {
  const t = scale(cross(q, v), 2);
  return add(v, add(scale(t, q.w), cross(q, t)));
}

/** Shortest rotation between unit vectors, including a deterministic half turn. */
export function align(from: Vec3, to: Vec3): Quat {
  const axis = cross(from, to);
  const cos = clamp(dot(from, to), -1, 1);
  if (cos < -1 + 1e-12) {
    return { ...unit(cross(from, Math.abs(from.y) < 0.9 ? UP : RIGHT)), w: 0 };
  }
  const w = Math.sqrt((1 + cos) / 2);
  return { ...scale(axis, 0.5 / w), w };
}

/** Map the local -Z nose to forward, then roll about it toward dorsal up. */
export function facing(forward: Vec3, up: Vec3): Quat {
  const nose = align(FORWARD, forward);
  const dorsal = rotate(nose, UP);
  const roll = Math.atan2(dot(forward, cross(dorsal, up)), dot(dorsal, up));
  return multiply({ ...scale(forward, Math.sin(roll / 2)), w: Math.cos(roll / 2) }, nose);
}

export function createCircularOrbitState(planet: PlanetDef, altitude?: number, inclinationRad = 0) {
  const r = planet.radius + (altitude ?? Math.max(
    planet.atmosphereHeight + 280, planet.radius * PHYSICS_CONSTANTS.CAPTURE_ORBIT_ALT_FACTOR,
  ));
  // Start on the ascending node. The equator is XZ and the north pole is +Y.
  const tangent = { x: 0, y: Math.sin(inclinationRad), z: -Math.cos(inclinationRad) };
  return {
    position: scale(RIGHT, r),
    velocity: scale(tangent, Math.sqrt(planet.mu / r)),
    orientation: facing(tangent, RIGHT),
  };
}

export function createLandedState(planet: PlanetDef) {
  const up = planet.launchpadDir;
  const east = cross(UP, up);
  const { collisionRadius } = samplePlanetTerrain(planet, up);
  return {
    position: scale(up, collisionRadius + SHIP_CONSTANTS.GEAR_HEIGHT),
    velocity: { x: 0, y: 0, z: 0 },
    orientation: facing(length(east) > 1e-10 ? unit(east) : FORWARD, up),
  };
}

export function computeOrbitElements(position: Vec3, velocity: Vec3, planet: PlanetDef): OrbitElements {
  const { mu } = planet;
  const r = length(position) || 1e-9;
  const radial = scale(position, 1 / r);
  const rv = dot(position, velocity);
  const eps = dot(velocity, velocity) / 2 - mu / r;
  const h = cross(position, velocity);
  const p = dot(h, h) / mu;
  const eVec = add(scale(cross(velocity, h), 1 / mu), scale(radial, -1));
  const e = length(eVec);
  const valid = p > r * 1e-16;
  const parabolic = Math.abs(eps) <= 8 * Number.EPSILON * mu / r;
  const isBound = !parabolic && eps < 0;
  const a = parabolic ? Infinity : -mu / (2 * eps);
  const periapsisRadius = p / (1 + e);
  // The equivalent sum of apsidal radii avoids cancellation for radial ellipses.
  const apoapsisRadius = !isBound ? Infinity : e > 0.999999 ? 2 * a - periapsisRadius : p / (1 - e);
  const periapsisAltitude = periapsisRadius - planet.radius;
  const normal = unit(h);
  const circular = e < 1e-10;
  const periDir = circular ? radial : unit(eVec);
  const trueAnomaly = Math.atan2(dot(cross(periDir, radial), normal), dot(periDir, radial));
  const period = isBound ? TAU * Math.sqrt(a ** 3 / mu) : Infinity;
  let timeToPeriapsis: number;
  let timeToApoapsis = NaN;
  if (isBound) {
    // Eccentric anomaly from the state also works for rectilinear free fall.
    const E = circular ? 0 : Math.atan2(rv / Math.sqrt(mu * a), 1 - r / a);
    const M = E - e * Math.sin(E);
    timeToPeriapsis = (M > 0 ? TAU - M : Math.abs(M)) * period / TAU;
    timeToApoapsis = ((Math.PI - M) % TAU) * period / TAU;
  } else if (parabolic) {
    // Barker's equation, expanded in r·v to include the p -> 0 limit.
    timeToPeriapsis = -rv * (p + rv * rv / (3 * mu)) / (2 * mu);
  } else {
    const H = Math.asinh(rv / (e * Math.sqrt(-mu * a)));
    timeToPeriapsis = (H - e * Math.sinh(H)) * Math.sqrt((-a) ** 3 / mu);
  }
  return {
    valid, specificEnergy: eps, angularMomentum: h, eccentricityVec: eVec,
    eccentricity: e, semiMajorAxis: a, semiLatusRectum: p,
    periapsisRadius, apoapsisRadius, periapsisAltitude,
    apoapsisAltitude: apoapsisRadius - planet.radius,
    inclination: valid ? Math.acos(clamp(normal.y, -1, 1)) : 0,
    trueAnomaly, period, timeToPeriapsis, timeToApoapsis,
    circularSpeed: Math.sqrt(mu / r), escapeSpeed: Math.sqrt(2 * mu / r),
    isBound,
    isStableOrbit: isBound && periapsisAltitude > (
      planet.hasAtmosphere ? planet.atmosphereHeight * 0.85 : planet.terrainAmplitude + 30
    ),
    periapsisPoint: valid && isBound ? scale(periDir, periapsisRadius) : null,
    apoapsisPoint: valid && isBound ? scale(periDir, -apoapsisRadius) : null,
  };
}

export function gravity(position: Vec3, mu: number): Vec3 {
  const r = length(position);
  return scale(position, -mu / (r ** 3 || 1));
}

/** Near vertical flight has no reliable orbital plane. Trace a short free-fall prediction. */
function ballisticArc(position: Vec3, velocity: Vec3, planet: PlanetDef, count: number): Vec3[] {
  const points = [{ ...position }];
  const dt = Math.min(0.5, 40 / count);
  let p = position;
  let v = velocity;
  for (let i = 0; i < count; i++) {
    const half = add(v, scale(gravity(p, planet.mu), dt / 2));
    p = add(p, scale(half, dt));
    if (length(p) > planet.radius * 8) break;
    points.push(p);
    if (length(p) <= planet.radius) break;
    v = add(half, scale(gravity(p, planet.mu), dt / 2));
  }
  return points;
}

export function sampleOrbitPath(
  position: Vec3, velocity: Vec3, planet: PlanetDef, segments = 160,
): OrbitPathSample {
  const orbit = computeOrbitElements(position, velocity, planet);
  const { eccentricity: e, semiLatusRectum: p, periapsisPoint, apoapsisPoint } = orbit;
  const result: OrbitPathSample = {
    points: [], isEscape: !orbit.isBound, periapsisPoint, apoapsisPoint,
    impactsSurface: orbit.periapsisRadius < planet.radius + planet.terrainAmplitude * 0.5,
  };
  const count = Number.isFinite(segments) ? Math.max(4, Math.floor(segments)) : 160;
  const closed = orbit.isBound && e < 0.995;
  if (!orbit.valid || (!closed && p < planet.radius * 0.01)) {
    result.points = ballisticArc(position, velocity, planet, count);
    return result;
  }
  const x = unit(periapsisPoint ?? orbit.eccentricityVec);
  const y = unit(cross(orbit.angularMomentum, x));
  const maxRadius = planet.radius * 8;
  if (!closed && orbit.periapsisRadius > maxRadius) return result;
  const limit = closed ? Math.PI : Math.acos(clamp((p / maxRadius - 1) / e, -1, 1));
  // Include the ship's anomaly exactly on the visible branch of an open conic.
  const center = closed ? 0 : clamp(orbit.trueAnomaly, -limit, limit);
  const split = Math.floor(count / 2);
  for (let i = 0; i <= count; i++) {
    const nu = closed ? -Math.PI + TAU * i / count
      : i <= split ? -limit + (center + limit) * i / split
        : center + (limit - center) * (i - split) / (count - split);
    const r = p / (1 + e * Math.cos(nu));
    result.points.push(add(scale(x, r * Math.cos(nu)), scale(y, r * Math.sin(nu))));
  }
  if (closed) result.points[count] = { ...result.points[0] };
  return result;
}
