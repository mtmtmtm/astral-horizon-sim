import type { PlanetDef, Vec3 } from './types.ts';

// Distances in metres from the aiming point, positive towards the far end.
export const RUNWAY = { start: -350, end: 2050, halfWidth: 35, intercept: -3300 } as const;
export const starportElevation = (planet: PlanetDef) => planet.hasOcean ? 0.14 : 0.05;

export interface RunwayFrame {
  radius: number;
  up: Vec3;
  forward: Vec3;
  right: Vec3;
}

const frames = new WeakMap<PlanetDef, RunwayFrame>();
const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
function rotateTowards(a: Vec3, b: Vec3, angle: number) {
  const c = Math.cos(angle), s = Math.sin(angle);
  return { x: c * a.x + s * b.x, y: c * a.y + s * b.y, z: c * a.z + s * b.z };
}

/** Eastbound strip alongside the spaceport, clear of the pad and its approach lights. */
export function runwayFrame(planet: PlanetDef): RunwayFrame {
  const cached = frames.get(planet);
  if (cached) return cached;
  const radius = planet.radius + starportElevation(planet) * planet.terrainAmplitude;
  const pad = planet.launchpadDir;
  const h = Math.hypot(pad.x, pad.z);
  const forward = h ? { x: pad.z / h, y: 0, z: -pad.x / h } : { x: 0, y: 0, z: -1 };
  const side = { x: -forward.z * pad.y, y: -h, z: forward.x * pad.y };
  const offset = 2000 / radius;
  const up = rotateTowards(pad, side, offset);
  const right = rotateTowards(side, pad, -offset);
  const frame = { radius, up, forward, right };
  frames.set(planet, frame);
  return frame;
}

export function runwayDirection(frame: RunwayFrame, along: number, lateral = 0): Vec3 {
  const center = rotateTowards(frame.up, frame.forward, along / frame.radius);
  return rotateTowards(center, frame.right, lateral / frame.radius);
}

export function runwayCoordinates(frame: RunwayFrame, radial: Vec3) {
  return {
    along: frame.radius * Math.atan2(dot(radial, frame.forward), dot(radial, frame.up)),
    lateral: frame.radius * Math.asin(Math.max(-1, Math.min(1, dot(radial, frame.right)))),
  };
}
