import { GALAXY_CONSTANTS } from './constants.ts';
import { RUNWAY, runwayCoordinates, runwayFrame, starportElevation } from './runway.ts';
import type { PlanetDef, TerrainSample, Vec3 } from './types.ts';

/**
 * Deterministic 3D hash -> [0, 1]
 */
function hash3(ix: number, iy: number, iz: number, seed: number): number {
  let n =
    Math.imul(ix, 374761393) +
    Math.imul(iy, 668265263) +
    Math.imul(iz, 2147483647) +
    Math.imul(seed, 1597334677);
  n = (n ^ (n >>> 13)) | 0;
  n = Math.imul(n, 1274126177);
  n = (n ^ (n >>> 16)) >>> 0;
  return n / 4294967295;
}

function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Smooth 3D value noise in [-1, 1]
 */
export function valueNoise3D(x: number, y: number, z: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);

  const fx = fade(x - ix);
  const fy = fade(y - iy);
  const fz = fade(z - iz);

  const c000 = hash3(ix, iy, iz, seed);
  const c100 = hash3(ix + 1, iy, iz, seed);
  const c010 = hash3(ix, iy + 1, iz, seed);
  const c110 = hash3(ix + 1, iy + 1, iz, seed);
  const c001 = hash3(ix, iy, iz + 1, seed);
  const c101 = hash3(ix + 1, iy, iz + 1, seed);
  const c011 = hash3(ix, iy + 1, iz + 1, seed);
  const c111 = hash3(ix + 1, iy + 1, iz + 1, seed);

  const x00 = lerp(c000, c100, fx);
  const x10 = lerp(c010, c110, fx);
  const x01 = lerp(c001, c101, fx);
  const x11 = lerp(c011, c111, fx);

  const y0 = lerp(x00, x10, fy);
  const y1 = lerp(x01, x11, fy);

  return lerp(y0, y1, fz) * 2 - 1;
}

export function fbm3D(
  x: number,
  y: number,
  z: number,
  seed: number,
  octaves = 5,
  lacunarity = 2.05,
  gain = 0.5
): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1.0;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * valueNoise3D(x * freq, y * freq, z * freq, seed + i * 1013);
    norm += amp;
    freq *= lacunarity;
    amp *= gain;
  }
  return sum / norm;
}

export function ridged3D(
  x: number,
  y: number,
  z: number,
  seed: number,
  octaves = 4
): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1.0;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    const n = 1.0 - Math.abs(valueNoise3D(x * freq, y * freq, z * freq, seed + i * 2027));
    sum += amp * n * n;
    norm += amp;
    freq *= 2.1;
    amp *= 0.5;
  }
  return (sum / norm) * 2 - 1;
}

function mixColor(
  a: [number, number, number],
  b: [number, number, number],
  t: number
): [number, number, number] {
  const c = Math.max(0, Math.min(1, t));
  return [
    a[0] + (b[0] - a[0]) * c,
    a[1] + (b[1] - a[1]) * c,
    a[2] + (b[2] - a[2]) * c,
  ];
}

/**
 * Shared deterministic terrain height & biome color sampler.
 * Used by BOTH the physics collision engine AND the 3D planet LOD renderer
 * so ship landing feet match the rendered ground to the millimeter.
 */
export function samplePlanetTerrain(planet: PlanetDef, dir: Vec3): TerrainSample {
  // Normalize direction
  const len = Math.hypot(dir.x, dir.y, dir.z) || 1;
  const nx = dir.x / len;
  const ny = dir.y / len;
  const nz = dir.z / len;

  if (!planet.landable || planet.biome === 'gas_giant') {
    // Banded gas giant cloud deck
    const lat = ny * 7.5;
    const swirl = fbm3D(nx * 3.0, ny * 6.0, nz * 3.0, planet.seed, 4) * 0.45;
    const band = Math.sin(lat + swirl * 3.5) * 0.5 + 0.5;
    const c1 = mixColor(planet.palette.low, planet.palette.mid, band);
    const c2 = mixColor(c1, planet.palette.high, Math.max(0, swirl + 0.3));
    return {
      surfaceRadius: planet.radius,
      collisionRadius: planet.radius,
      elevation: 0,
      color: c2,
      isOcean: false,
      isLaunchpad: false,
    };
  }

  const s = planet.seed;
  // Base continental, mountain range, and local hill frequencies
  const cont = fbm3D(nx * 2.1, ny * 2.1, nz * 2.1, s, 5);
  const detail = fbm3D(nx * 10.5, ny * 10.5, nz * 10.5, s + 77, 4) * 0.2;
  const localHills = fbm3D(nx * 64.0, ny * 64.0, nz * 64.0, s + 521, 3) * 0.035;
  const ridges = ridged3D(nx * 4.6, ny * 4.6, nz * 4.6, s + 313, 4);

  let elevation: number;
  switch (planet.biome) {
    case 'volcanic': {
      elevation = cont * 0.55 + ridges * 0.42 + detail + localHills;
      break;
    }
    case 'barren':
    case 'crystal': {
      // Cratered / faceted highlands
      const craterField = Math.abs(valueNoise3D(nx * 5.2, ny * 5.2, nz * 5.2, s + 999));
      const craterBowl = craterField < 0.22 ? -Math.pow(1 - craterField / 0.22, 2) * 0.45 : 0;
      elevation = cont * 0.5 + ridges * 0.3 + detail + localHills + craterBowl;
      break;
    }
    case 'desert': {
      const dunes = Math.sin((nx * 18 + nz * 14) + detail * 6) * 0.05;
      elevation = cont * 0.6 + Math.max(0, ridges) * 0.35 + detail + localHills + dunes;
      break;
    }
    case 'oceanic': {
      elevation = cont * 0.85 + ridges * 0.22 + detail + localHills - 0.16;
      break;
    }
    case 'ice': {
      elevation = cont * 0.55 + Math.abs(ridges) * 0.35 + detail * 0.8 + localHills;
      break;
    }
    default: {
      // temperate, jungle, toxic
      const mountainMask = Math.max(0, cont + 0.12);
      elevation = cont * 0.68 + mountainMask * ridges * 0.48 + detail + localHills;
      break;
    }
  }

  // Launchpad flattening pad around planet.launchpadDir (physical ~85 m flat deck, ~450 m smooth ramp)
  const lp = planet.launchpadDir;
  const dotLP = nx * lp.x + ny * lp.y + nz * lp.z;
  const angleFromLP = Math.acos(Math.max(-1, Math.min(1, dotLP)));
  const flatCore = Math.max(85 / Math.max(1000, planet.radius), 0.00014);
  const flatBlend = Math.max(480 / Math.max(1000, planet.radius), flatCore * 4.5);
  let isLaunchpad = false;

  // Alpha sits in a sheltered coastal valley. Define the contours in metres
  // in the runway frame so scenery, flight contacts and the ocean agree.
  const padDistance = angleFromLP * planet.radius;
  let valley = 0;
  if (planet.id === GALAXY_CONSTANTS.HOMEWORLD_ID && padDistance < 32000) {
    valley = 1 - fade(Math.min(1, Math.max(0, (padDistance - 15500) / 16500)));
    const { along: x, lateral: y } = runwayCoordinates(runwayFrame(planet), { x: nx, y: ny, z: nz });
    const range = (v: number) => fade(Math.min(1, Math.max(0, v)));
    const fjord = y + 4090 + 680 * Math.sin(x * .00062) + 275 * Math.sin(x * .00125);
    const estuary = x - 5730 - 710 * Math.sin(y * .00084);
    const carving = Math.min(Math.abs(fjord) - 620, Math.abs(estuary) - 420);
    const shore = fbm3D(x / 690, y / 690, 0, 737, 3);
    const water = 1 - range((carving + 200 * shore + 270) / 1080);
    // Keep low terrain along both final approach paths, and a clear eastbound pass.
    const edge = Math.max(y - 2530, -y - 5080);
    const foothills = range((edge + shore * 520) / 2850);
    const fold = ridged3D(x / 3450, y / 2650, .5, 351, 4);
    const crags = Math.pow(Math.max(0, .64 + fold * .52 + shore * .14), 1.42);
    const rock = foothills * (680 + crags * 1320);
    const basin = elevation * planet.terrainAmplitude + shore * 90 * range((padDistance - 520) / 1200);
    // A broad shoulder links the launchpad to the airfield above the fjord.
    const shoulder = 1 - range((padDistance - 280) / 1340);
    const plateau = starportElevation(planet) * planet.terrainAmplitude;
    const floor = lerp(lerp(basin + rock, plateau, shoulder), -135 + 46 * shore, water);
    elevation = lerp(elevation, floor / planet.terrainAmplitude, valley);
  }

  // Target elevation for the launchpad is safely above sea level
  const padTargetElev = starportElevation(planet);
  if (angleFromLP < flatBlend) {
    const t =
      angleFromLP <= flatCore
        ? 0
        : fade((angleFromLP - flatCore) / (flatBlend - flatCore));
    elevation = lerp(padTargetElev, elevation, t);
    if (angleFromLP <= flatCore * 0.85) {
      isLaunchpad = true;
    }
  }

  // Grade the strip and clear a wider turning area at the approach end.
  if (angleFromLP * planet.radius < 8500) {
    const { along, lateral } = runwayCoordinates(runwayFrame(planet), { x: nx, y: ny, z: nz });
    const width = 240 + 1060 * fade(Math.min(1, Math.max(0, (-along - 1000) / 2000)));
    const edge = Math.max(0, Math.abs(lateral) - width, RUNWAY.intercept - 1800 - along, along - RUNWAY.end - 250);
    if (edge < 1400) elevation = lerp(padTargetElev, elevation, fade(edge / 1400));
  }

  const heightOffset = elevation * planet.terrainAmplitude;
  const surfaceRadius = planet.radius + heightOffset;
  const oceanRadius = planet.radius + planet.seaLevel;
  const isOcean = planet.hasOcean && surfaceRadius < oceanRadius && !isLaunchpad;
  const collisionRadius = isOcean ? oceanRadius : surfaceRadius;

  // Surface coloring based on elevation, latitude, and biome
  const absLat = Math.abs(ny);
  const p = planet.palette;
  let color: [number, number, number];

  if (isLaunchpad) {
    color = [0.26, 0.3, 0.36];
  } else if (isOcean) {
    const depth = Math.min(1, (oceanRadius - surfaceRadius) / (planet.terrainAmplitude * 0.5 + 1));
    color = mixColor(p.ocean, p.deep, depth * 0.75);
  } else {
    const hNorm = Math.max(0, Math.min(1, (elevation + 0.25) / 1.15));
    if (hNorm < 0.32) {
      color = mixColor(p.low, p.mid, hNorm / 0.32);
    } else if (hNorm < 0.72) {
      color = mixColor(p.mid, p.high, (hNorm - 0.32) / 0.4);
    } else {
      color = mixColor(p.high, p.peak, (hNorm - 0.72) / 0.28);
    }

    // Polar snow caps on temperate / oceanic / jungle worlds
    if (
      (planet.biome === 'temperate' || planet.biome === 'oceanic' || planet.biome === 'jungle') &&
      absLat > 0.78
    ) {
      const polarT = Math.min(1, (absLat - 0.78) / 0.14);
      color = mixColor(color, p.peak, polarT * 0.85);
    }

    if (valley > 0) {
      const grove = fbm3D(nx * 1070, ny * 1070, nz * 1070, 83, 3);
      const meadow = mixColor([.053, .159, .072], [.43, .54, .126], .44 + grove * .68);
      const grass = mixColor([.7, .56, .31], meadow, heightOffset / 48);
      const granite = mixColor(grass, [.22, .245, .268], (heightOffset - 730 + 305 * grove) / 670);
      const alpine = mixColor(granite, [.88, .93, 1], (heightOffset - 1550 + 430 * grove) / 340);
      color = mixColor(color, alpine, valley);
    }

    // Glowing magma fissures in low canyons on volcanic worlds
    if (planet.biome === 'volcanic' && elevation < -0.08) {
      const lavaT = Math.min(1, (-0.08 - elevation) / 0.25);
      color = mixColor(color, [1.0, 0.34, 0.06], lavaT);
    }
  }

  return {
    surfaceRadius,
    collisionRadius,
    elevation,
    color,
    isOcean,
    isLaunchpad,
  };
}

/**
 * Convenience helper: returns local surface collision radius at any world position.
 */
export function sampleCollisionRadiusAt(planet: PlanetDef, pos: Vec3): number {
  return samplePlanetTerrain(planet, pos).collisionRadius;
}
