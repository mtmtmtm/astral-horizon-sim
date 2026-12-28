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

/** Central differences of surface positions, with a six metre baseline on each tangent. */
export function sampleSurfaceNormal(planet: PlanetDef, pos: Vec3) {
  const radial = unit(pos);
  const { collisionRadius: groundRadius, isOcean } = samplePlanetTerrain(planet, radial);
  if (!planet.landable || isOcean) return { normal: radial, slopeDeg: 0, groundRadius };

  const east = unit(cross(Math.abs(radial.y) < 0.9 ? UP : RIGHT, radial));
  const north = cross(radial, east);
  function offsetPoint(tangent: Vec3, metres: number) {
    const dir = unit(add(radial, scale(tangent, metres / groundRadius)));
    return scale(dir, samplePlanetTerrain(planet, dir).collisionRadius);
  }
  const chord = (axis: Vec3) => add(offsetPoint(axis, 3), scale(offsetPoint(axis, -3), -1));
  const normal = unit(cross(chord(east), chord(north)));
  const slopeDeg = Math.acos(clamp(dot(normal, radial), -1, 1)) * 180 / Math.PI;
  return { normal, slopeDeg, groundRadius };
}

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

export function captureAltitude(planet: PlanetDef) {
  return Math.max(planet.atmosphereHeight + 35_000, planet.radius * PHYSICS_CONSTANTS.CAPTURE_ORBIT_ALT_FACTOR);
}

export function createCircularOrbitState(planet: PlanetDef, altitude = captureAltitude(planet), inclinationRad = 0) {
  const r = planet.radius + altitude;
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
      planet.hasAtmosphere ? planet.atmosphereHeight * 0.92 : planet.terrainAmplitude + 2_000
    ),
    periapsisPoint: valid && isBound ? scale(periDir, periapsisRadius) : null,
    apoapsisPoint: valid && isBound ? scale(periDir, -apoapsisRadius) : null,
  };
}

/** Project a picked direction onto the current conic and recover its RTN frame and flight time. */
export function orbitNodeState(position: Vec3, orbit: OrbitElements, worldPos: Vec3, planet: PlanetDef) {
  if (!orbit.valid) return null;
  const normal = unit(orbit.angularMomentum);
  const projected = add(worldPos, scale(normal, -dot(worldPos, normal)));
  if (!(length(projected) > 1e-9)) return null;
  const radial = unit(projected);
  const tangent = cross(normal, radial);
  const e = orbit.eccentricity;
  const denominator = 1 + dot(orbit.eccentricityVec, radial);
  if (!(denominator > 0)) return null;
  const point = scale(radial, orbit.semiLatusRectum / denominator);
  // Inverting e = (v x h)/mu - R retains the radial speed on eccentric orbits.
  const velocity = scale(cross(normal, add(orbit.eccentricityVec, radial)), planet.mu / length(orbit.angularMomentum));
  let timeToNode: number;
  if (e < 1e-10) {
    const start = unit(position);
    const angle = Math.atan2(dot(cross(start, radial), normal), dot(start, radial));
    timeToNode = angle * orbit.period / TAU;
  } else {
    // Signed periapsis epochs work on both branches of an open conic as well.
    const atNode = computeOrbitElements(point, velocity, planet);
    timeToNode = orbit.timeToPeriapsis - atNode.timeToPeriapsis;
  }
  if (length(add(unit(position), scale(radial, -1))) < 1e-12) timeToNode = 0;
  if (orbit.isBound) timeToNode = ((timeToNode % orbit.period) + orbit.period) % orbit.period;
  if (!Number.isFinite(timeToNode) || timeToNode < -1e-7) return null;
  return { position: point, velocity, radial, tangent, normal, timeToNode: Math.max(0, timeToNode) };
}

export function gravity(position: Vec3, mu: number): Vec3 {
  const r = length(position);
  return scale(position, -mu / (r ** 3 || 1));
}

/** Bisect in the trajectory parameter, then remove any residual radial error. */
function refineCrossing(
  outside: number, inside: number, pointAt: (t: number) => Vec3, boundary: (pt: Vec3) => number,
) {
  for (let i = 0; i < 28; i++) {
    const mid = (outside + inside) / 2;
    const pt = pointAt(mid);
    if (length(pt) <= boundary(pt)) inside = mid;
    else outside = mid;
  }
  const hit = pointAt(inside);
  return scale(unit(hit), boundary(hit));
}

/** For nearly vertical arcs, sample by radius instead of stepping over the entire
 * visible arc in one anomaly increment. The half-angle form also works at h = 0. */
function ballisticArc(
  position: Vec3, velocity: Vec3, planet: PlanetDef, orbit: OrbitElements, count: number,
  result: OrbitPathSample,
) {
  const { semiLatusRectum: p, eccentricity: e, apoapsisRadius } = orbit;
  const radial = unit(position);
  const tangent = cross(unit(orbit.angularMomentum), radial);
  const outward = dot(position, velocity) > 0;
  const start = length(position);
  const fallTime = Math.sqrt(2 * Math.max(100, start - planet.radius) / (planet.mu / start ** 2));
  const dt = clamp(fallTime / count * 1.6, 0.25, 8);
  const top = outward ? Math.min(apoapsisRadius, Math.max(start, planet.radius * 8)) : start;
  // Angular displacement either side of apoapsis, using 1-e = p / (a * (1+e)).
  const offset = (r: number) => 2 * Math.asin(Math.sqrt(clamp(
    p * (1 / r - 1 / (orbit.semiMajorAxis * (1 + e))) / (2 * e),
  )));
  const initial = (outward ? -1 : 1) * offset(start);
  function point(r: number, rising: boolean) {
    const angle = (rising ? -1 : 1) * offset(r) - initial;
    return add(scale(radial, r * Math.cos(angle)), scale(tangent, r * Math.sin(angle)));
  }
  const risingSteps = !outward ? 0 : orbit.isBound ? Math.floor(count / 2) : count;
  result.points.push({ ...position });
  for (let i = 1; i <= risingSteps; i++) {
    result.points.push(point(start + (top - start) * i / risingSteps, true));
  }
  if (outward && !orbit.isBound) return;
  const entry = planet.radius + planet.atmosphereHeight;
  if (planet.hasAtmosphere && top > entry) result.atmoEntryPoint = point(entry, false);

  // The descending branch is monotone in radius down to the terrain.
  const terrainTop = planet.radius + Math.max(2 * planet.terrainAmplitude, planet.seaLevel);
  const bottom = Math.min(start, planet.radius - 2 * planet.terrainAmplitude);
  const groundAt = (pt: Vec3) => samplePlanetTerrain(planet, pt).collisionRadius;
  let hi = top;
  for (let i = 1; i <= count - risingSteps; i++) {
    // Use local radial speed to space samples in time, keeping each on the
    // exact conic. Reserve enough range to reach terrain even with few segments.
    const speed = Math.sqrt(Math.max(0, planet.mu * (2 / hi - 1 / orbit.semiMajorAxis - p / hi ** 2)));
    const drop = speed * dt + 0.5 * planet.mu / hi ** 2 * dt ** 2;
    const lo = Math.max(bottom, hi - Math.max(drop, (hi - bottom) / (count - risingSteps - i + 1)));
    const pt = point(lo, false);
    if (lo <= terrainTop && lo <= groundAt(pt)) {
      result.impactPoint = refineCrossing(hi, lo, r => point(r, false), groundAt);
      result.impactsSurface = true;
      result.points.push(result.impactPoint);
      break;
    }
    result.points.push(pt);
    hi = lo;
  }
}

export function sampleOrbitPath(
  position: Vec3, velocity: Vec3, planet: PlanetDef, segments = 160, fromPosition = false,
): OrbitPathSample {
  const orbit = computeOrbitElements(position, velocity, planet);
  const { eccentricity: e, semiLatusRectum: p, periapsisPoint, apoapsisPoint } = orbit;
  const result: OrbitPathSample = {
    points: [], isEscape: !orbit.isBound, periapsisPoint, apoapsisPoint,
    impactsSurface: false,
    impactPoint: null, atmoEntryPoint: null,
  };
  const count = Number.isFinite(segments) ? Math.max(4, Math.floor(segments)) : 160;
  const closed = orbit.isBound && e < 0.995;
  if (!orbit.valid || p < planet.radius * 0.01) {
    ballisticArc(position, velocity, planet, orbit, count, result);
    return result;
  }
  const x = unit(periapsisPoint ?? orbit.eccentricityVec);
  const y = unit(cross(orbit.angularMomentum, x));
  const pointAt = (nu: number) => {
    const r = p / (1 + e * Math.cos(nu));
    return add(scale(x, r * Math.cos(nu)), scale(y, r * Math.sin(nu)));
  };
  const maxRadius = planet.radius * 8;
  if (!closed && orbit.periapsisRadius > maxRadius) return result;
  const limit = closed ? Math.PI : Math.acos(clamp((p / maxRadius - 1) / e, -1, 1));
  // Include the ship's anomaly exactly on the visible branch of an open conic.
  const center = closed ? 0 : clamp(orbit.trueAnomaly, -limit, limit);
  const split = Math.floor(count / 2);
  for (let i = 0; i <= count; i++) {
    const nu = fromPosition ? orbit.trueAnomaly + (closed ? TAU : limit - orbit.trueAnomaly) * i / count
      : closed ? -Math.PI + TAU * i / count
      : i <= split ? -limit + (center + limit) * i / split
        : center + (limit - center) * (i - split) / (count - split);
    result.points.push(pointAt(nu));
  }
  if (fromPosition) result.points[0] = { ...position };
  if (closed) result.points[count] = { ...result.points[0] };

  // Only search forward. An outbound escape may have a buried periapsis in its past.
  const start = orbit.trueAnomaly;
  const end = orbit.isBound ? start + TAU : limit;
  const air = planet.radius + planet.atmosphereHeight;
  const terrainTop = planet.radius + Math.max(2 * planet.terrainAmplitude, planet.seaLevel);
  const peri = start < 0 ? 0 : TAU;
  // Solve the inbound radius crossing directly. A coarse anomaly step can
  // otherwise skip a grazing pass or several kilometres of relief.
  const inbound = (radius: number) => peri - Math.acos(clamp((p / radius - 1) / e, -1, 1));
  if (planet.hasAtmosphere && orbit.periapsisRadius < air && orbit.apoapsisRadius > air) {
    const entry = inbound(air);
    if (entry > start && entry <= end) result.atmoEntryPoint = pointAt(entry);
  }
  if (orbit.periapsisRadius > terrainTop) return result;
  const groundAt = (pt: Vec3) => samplePlanetTerrain(planet, pt).collisionRadius;
  let nu = start;
  let r = length(position);
  let clearance = r <= terrainTop ? r - groundAt(position) : Infinity;
  while (nu < end) {
    if (r > terrainTop) {
      const entry = inbound(terrainTop);
      if (entry <= nu || entry > end) break;
      nu = entry;
      clearance = terrainTop - groundAt(pointAt(nu));
    }
    // Sample the narrow launchpad ramp separately from the broad terrain.
    const nearPad = dot(unit(pointAt(nu)), planet.launchpadDir) > Math.cos(1_500 / planet.radius);
    const step = (nearPad ? 12 : clamp(clearance, 30, 800)) / planet.radius;
    const next = Math.min(end, nu + step, nu < peri ? peri : Infinity);
    const pt = pointAt(next);
    r = length(pt);
    clearance = r <= terrainTop ? r - groundAt(pt) : Infinity;
    if (clearance <= 0) {
      result.impactPoint = refineCrossing(nu, next, pointAt, groundAt);
      result.impactsSurface = true;
      break;
    }
    nu = next;
  }
  return result;
}
