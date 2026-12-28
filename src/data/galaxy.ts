import { GALAXY_CONSTANTS } from '../core/constants.ts';
import type {
  BiomeType,
  GalaxySector,
  PlanetDef,
  StarSystemDef,
  Vec3,
} from '../core/types.ts';

function normalizeVec3(v: Vec3): Vec3 {
  const len = Math.hypot(v.x, v.y, v.z) || 1;
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

/** Mulberry32 deterministic PRNG */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface BiomePreset {
  hasOcean: boolean;
  hasAtmosphere: boolean;
  landable: boolean;
  atmosphereColor: [number, number, number];
  sunsetColor: [number, number, number];
  palette: PlanetDef['palette'];
  cloudCoverage: number;
}

const BIOME_PRESETS: Record<BiomeType, BiomePreset> = {
  temperate: {
    hasOcean: true,
    hasAtmosphere: true,
    landable: true,
    atmosphereColor: [0.32, 0.64, 1.0],
    sunsetColor: [1.0, 0.45, 0.2],
    palette: {
      deep: [0.03, 0.11, 0.28],
      low: [0.22, 0.48, 0.24],
      mid: [0.34, 0.56, 0.28],
      high: [0.48, 0.45, 0.39],
      peak: [0.92, 0.95, 0.98],
      ocean: [0.06, 0.28, 0.58],
      clouds: [0.96, 0.98, 1.0],
      star: [1.0, 0.96, 0.88],
    },
    cloudCoverage: 0.42,
  },
  desert: {
    hasOcean: false,
    hasAtmosphere: true,
    landable: true,
    atmosphereColor: [0.88, 0.62, 0.38],
    sunsetColor: [1.0, 0.38, 0.16],
    palette: {
      deep: [0.42, 0.24, 0.12],
      low: [0.76, 0.55, 0.31],
      mid: [0.84, 0.64, 0.38],
      high: [0.64, 0.39, 0.23],
      peak: [0.88, 0.78, 0.62],
      ocean: [0.7, 0.5, 0.3],
      clouds: [0.95, 0.86, 0.74],
      star: [1.0, 0.91, 0.74],
    },
    cloudCoverage: 0.14,
  },
  ice: {
    hasOcean: false,
    hasAtmosphere: true,
    landable: true,
    atmosphereColor: [0.55, 0.82, 1.0],
    sunsetColor: [0.78, 0.68, 1.0],
    palette: {
      deep: [0.26, 0.42, 0.58],
      low: [0.62, 0.78, 0.9],
      mid: [0.78, 0.88, 0.96],
      high: [0.88, 0.94, 0.99],
      peak: [0.98, 0.99, 1.0],
      ocean: [0.18, 0.36, 0.56],
      clouds: [0.9, 0.95, 1.0],
      star: [0.86, 0.94, 1.0],
    },
    cloudCoverage: 0.35,
  },
  volcanic: {
    hasOcean: false,
    hasAtmosphere: true,
    landable: true,
    atmosphereColor: [0.92, 0.34, 0.14],
    sunsetColor: [1.0, 0.22, 0.06],
    palette: {
      deep: [0.95, 0.28, 0.04],
      low: [0.16, 0.12, 0.11],
      mid: [0.24, 0.18, 0.16],
      high: [0.35, 0.26, 0.22],
      peak: [0.55, 0.38, 0.28],
      ocean: [1.0, 0.32, 0.05],
      clouds: [0.48, 0.28, 0.22],
      star: [1.0, 0.72, 0.52],
    },
    cloudCoverage: 0.3,
  },
  oceanic: {
    hasOcean: true,
    hasAtmosphere: true,
    landable: true,
    atmosphereColor: [0.24, 0.72, 0.96],
    sunsetColor: [1.0, 0.58, 0.32],
    palette: {
      deep: [0.02, 0.12, 0.32],
      low: [0.74, 0.68, 0.48],
      mid: [0.2, 0.56, 0.42],
      high: [0.38, 0.52, 0.46],
      peak: [0.88, 0.94, 0.96],
      ocean: [0.04, 0.34, 0.64],
      clouds: [0.94, 0.98, 1.0],
      star: [0.96, 0.98, 1.0],
    },
    cloudCoverage: 0.58,
  },
  barren: {
    hasOcean: false,
    hasAtmosphere: false,
    landable: true,
    atmosphereColor: [0.4, 0.45, 0.55],
    sunsetColor: [0.6, 0.6, 0.7],
    palette: {
      deep: [0.22, 0.22, 0.24],
      low: [0.36, 0.35, 0.34],
      mid: [0.48, 0.47, 0.45],
      high: [0.62, 0.6, 0.57],
      peak: [0.76, 0.74, 0.7],
      ocean: [0.3, 0.3, 0.3],
      clouds: [0.8, 0.8, 0.8],
      star: [1.0, 0.98, 0.94],
    },
    cloudCoverage: 0,
  },
  jungle: {
    hasOcean: true,
    hasAtmosphere: true,
    landable: true,
    atmosphereColor: [0.28, 0.78, 0.62],
    sunsetColor: [0.95, 0.62, 0.22],
    palette: {
      deep: [0.04, 0.18, 0.24],
      low: [0.1, 0.38, 0.2],
      mid: [0.16, 0.52, 0.24],
      high: [0.32, 0.48, 0.26],
      peak: [0.76, 0.84, 0.78],
      ocean: [0.05, 0.36, 0.44],
      clouds: [0.9, 0.97, 0.94],
      star: [1.0, 0.97, 0.86],
    },
    cloudCoverage: 0.52,
  },
  toxic: {
    hasOcean: true,
    hasAtmosphere: true,
    landable: true,
    atmosphereColor: [0.62, 0.82, 0.24],
    sunsetColor: [0.92, 0.72, 0.14],
    palette: {
      deep: [0.18, 0.28, 0.08],
      low: [0.36, 0.46, 0.18],
      mid: [0.48, 0.54, 0.22],
      high: [0.52, 0.46, 0.28],
      peak: [0.74, 0.72, 0.48],
      ocean: [0.32, 0.48, 0.12],
      clouds: [0.78, 0.86, 0.44],
      star: [0.98, 0.96, 0.72],
    },
    cloudCoverage: 0.64,
  },
  crystal: {
    hasOcean: false,
    hasAtmosphere: true,
    landable: true,
    atmosphereColor: [0.64, 0.42, 1.0],
    sunsetColor: [1.0, 0.44, 0.84],
    palette: {
      deep: [0.18, 0.12, 0.34],
      low: [0.34, 0.24, 0.58],
      mid: [0.48, 0.36, 0.76],
      high: [0.68, 0.56, 0.92],
      peak: [0.9, 0.86, 1.0],
      ocean: [0.32, 0.22, 0.52],
      clouds: [0.86, 0.78, 1.0],
      star: [0.88, 0.86, 1.0],
    },
    cloudCoverage: 0.2,
  },
  gas_giant: {
    hasOcean: false,
    hasAtmosphere: true,
    landable: false,
    atmosphereColor: [0.84, 0.68, 0.46],
    sunsetColor: [1.0, 0.54, 0.28],
    palette: {
      deep: [0.45, 0.28, 0.18],
      low: [0.72, 0.54, 0.36],
      mid: [0.86, 0.74, 0.56],
      high: [0.62, 0.44, 0.32],
      peak: [0.94, 0.88, 0.76],
      ocean: [0.7, 0.5, 0.3],
      clouds: [0.92, 0.86, 0.76],
      star: [1.0, 0.95, 0.86],
    },
    cloudCoverage: 0.75,
  },
};

function makePlanet(
  partial: Omit<
    PlanetDef,
    | 'mu'
    | 'seaLevel'
    | 'hasOcean'
    | 'hasAtmosphere'
    | 'landable'
    | 'atmosphereColor'
    | 'sunsetColor'
    | 'palette'
    | 'cloudCoverage'
    | 'sunDir'
    | 'launchpadDir'
    | 'systemId'
    | 'systemName'
    | 'starName'
    | 'starColor'
    | 'isMoon'
    | 'parentBodyId'
    | 'orbitDistance'
    | 'orbitAngle'
    | 'orbitSpeed'
  > & {
    sunDir?: Vec3;
    launchpadDir?: Vec3;
    atmosphereColor?: [number, number, number];
    paletteOverrides?: Partial<PlanetDef['palette']>;
    systemId?: string;
    systemName?: string;
    starName?: string;
    starColor?: [number, number, number];
    isMoon?: boolean;
    parentBodyId?: string | null;
    orbitDistance?: number;
    orbitAngle?: number;
    orbitSpeed?: number;
  }
): PlanetDef {
  const preset = BIOME_PRESETS[partial.biome];
  const mu = partial.surfaceGravity * partial.radius * partial.radius;
  const starColor = partial.starColor ?? preset.palette.star;
  return {
    ...partial,
    mu,
    seaLevel: 0,
    hasOcean: preset.hasOcean,
    hasAtmosphere: preset.hasAtmosphere,
    landable: preset.landable,
    atmosphereColor: partial.atmosphereColor ?? preset.atmosphereColor,
    sunsetColor: preset.sunsetColor,
    palette: { ...preset.palette, star: starColor, ...(partial.paletteOverrides ?? {}) },
    cloudCoverage: preset.cloudCoverage,
    sunDir: normalizeVec3(partial.sunDir ?? { x: 0.76, y: 0.35, z: 0.54 }),
    launchpadDir: normalizeVec3(partial.launchpadDir ?? { x: 0, y: 1, z: 0 }),
    systemId: partial.systemId ?? 'sys-aurelia',
    systemName: partial.systemName ?? 'Aurelia System',
    starName: partial.starName ?? 'Aurelia Sol',
    starColor,
    isMoon: partial.isMoon ?? false,
    parentBodyId: partial.parentBodyId ?? null,
    orbitDistance: partial.orbitDistance ?? 1.0,
    orbitAngle: partial.orbitAngle ?? 0,
    orbitSpeed: partial.orbitSpeed ?? 0.02,
  };
}

const AURELIA_SYS = {
  systemId: 'sys-aurelia',
  systemName: 'Aurelia System',
  starName: 'Aurelia Sol',
  starColor: [1.0, 0.95, 0.84] as [number, number, number],
};

/**
 * KSP-scale planetary catalog anchored around the 5-planet, 9-moon Aurelia Solar System
 * (Aurelia Prime = 600 km radius, 70 km atmosphere, ~150 km low orbit at ~2.17 km/s),
 * plus secondary featured frontier systems.
 */
const FEATURED_WORLDS: PlanetDef[] = [
  makePlanet({
    ...AURELIA_SYS,
    id: GALAXY_CONSTANTS.HOMEWORLD_ID,
    index: 0,
    name: 'Aurelia Prime',
    designation: 'AH-001',
    sector: 'Core Nexus',
    biome: 'temperate',
    seed: 104729,
    featured: true,
    isMoon: false,
    parentBodyId: null,
    orbitDistance: 1.0,
    orbitAngle: 0.45,
    orbitSpeed: 0.018,
    description:
      'Temperate 600 km cradle world of the Aurelia Solar System. Deep oceans, 3.8 km alpine ranges, a 70 km atmosphere, two moons, and Launchpad Alpha.',
    galaxyPos: { x: 0.08, y: 0.04, z: 0.0 },
    radius: 600_000,
    terrainAmplitude: 3_800,
    surfaceGravity: 9.81,
    rotationPeriod: 21_600,
    atmosphereHeight: 70_000,
    atmosphereScaleHeight: 11_000,
    atmosphereDensity: 1.225,
    hasRings: false,
    ringInnerRatio: 1.4,
    ringOuterRatio: 2.1,
    ringColor: [0.8, 0.76, 0.7],
    sunDir: { x: 0.78, y: 0.42, z: 0.46 },
    launchpadDir: { x: 0.12, y: 0.985, z: 0.12 },
  }),
  makePlanet({
    ...AURELIA_SYS,
    id: 'selene-iv',
    index: 1,
    name: 'Selene IV',
    designation: 'AH-001a',
    sector: 'Core Nexus',
    biome: 'barren',
    seed: 204811,
    featured: true,
    isMoon: true,
    parentBodyId: GALAXY_CONSTANTS.HOMEWORLD_ID,
    orbitDistance: 18_000,
    orbitAngle: 1.15,
    orbitSpeed: 0.095,
    description:
      'Inner airless 220 km silver-grey moon of Aurelia Prime scarred by ancient impact basins. Low gravity yields ~0.65 km/s orbits and crisp lunar landings.',
    galaxyPos: { x: 0.084, y: 0.043, z: 0.004 },
    radius: 220_000,
    terrainAmplitude: 2_600,
    surfaceGravity: 2.4,
    rotationPeriod: 48_000,
    atmosphereHeight: 0,
    atmosphereScaleHeight: 1,
    atmosphereDensity: 0,
    hasRings: false,
    ringInnerRatio: 1.5,
    ringOuterRatio: 2.0,
    ringColor: [0.7, 0.7, 0.7],
    sunDir: { x: 0.85, y: 0.25, z: 0.46 },
    launchpadDir: { x: 0, y: 1, z: 0 },
  }),
  makePlanet({
    ...AURELIA_SYS,
    id: 'pyros-forge',
    index: 2,
    name: 'Pyros Forge',
    designation: 'AH-000',
    sector: 'Core Nexus',
    biome: 'volcanic',
    seed: 339917,
    featured: true,
    isMoon: false,
    parentBodyId: null,
    orbitDistance: 0.48,
    orbitAngle: 2.35,
    orbitSpeed: 0.036,
    description:
      'Innermost volcanic planet of the Aurelia System. Tidally stressed 660 km basalt world split by glowing magma trenches under an 82 km ember haze.',
    galaxyPos: { x: 0.072, y: 0.036, z: -0.003 },
    radius: 660_000,
    terrainAmplitude: 5_200,
    surfaceGravity: 12.2,
    rotationPeriod: 18_400,
    atmosphereHeight: 82_000,
    atmosphereScaleHeight: 13_000,
    atmosphereDensity: 1.5,
    hasRings: false,
    ringInnerRatio: 1.4,
    ringOuterRatio: 2.1,
    ringColor: [0.9, 0.4, 0.2],
    sunDir: { x: -0.7, y: 0.45, z: 0.55 },
  }),
  makePlanet({
    ...AURELIA_SYS,
    id: 'glaciem-reach',
    index: 3,
    name: 'Glaciem Reach',
    designation: 'AH-005a',
    sector: 'Core Nexus',
    biome: 'ice',
    seed: 441209,
    featured: true,
    isMoon: true,
    parentBodyId: 'kronos-major',
    orbitDistance: 24_000,
    orbitAngle: 0.62,
    orbitSpeed: 0.072,
    description:
      'Crystalline 520 km ringed ice moon orbiting Kronos Major. Thin, frigid 58 km nitrogen skies yield breathtaking views of the ringed giant overhead.',
    galaxyPos: { x: 0.095, y: 0.052, z: 0.006 },
    radius: 520_000,
    terrainAmplitude: 4_100,
    surfaceGravity: 7.4,
    rotationPeriod: 28_000,
    atmosphereHeight: 58_000,
    atmosphereScaleHeight: 9_800,
    atmosphereDensity: 0.85,
    hasRings: true,
    ringInnerRatio: 1.45,
    ringOuterRatio: 2.25,
    ringColor: [0.74, 0.88, 1.0],
    sunDir: { x: 0.62, y: 0.28, z: -0.73 },
  }),
  makePlanet({
    ...AURELIA_SYS,
    id: 'kharis-dune',
    index: 4,
    name: 'Kharis Dune',
    designation: 'AH-002',
    sector: 'Core Nexus',
    biome: 'desert',
    seed: 558813,
    featured: true,
    isMoon: false,
    parentBodyId: null,
    orbitDistance: 1.62,
    orbitAngle: 4.15,
    orbitSpeed: 0.013,
    description:
      'Sun-scorched 560 km ochre third planet of the Aurelia System, carved with sandstone mesas and amber dust skies. Ideal for canyon glides.',
    galaxyPos: { x: 0.088, y: 0.032, z: -0.002 },
    radius: 560_000,
    terrainAmplitude: 4_400,
    surfaceGravity: 8.6,
    rotationPeriod: 24_200,
    atmosphereHeight: 62_000,
    atmosphereScaleHeight: 10_200,
    atmosphereDensity: 1.0,
    hasRings: false,
    ringInnerRatio: 1.4,
    ringOuterRatio: 2.0,
    ringColor: [0.85, 0.72, 0.55],
    sunDir: { x: 0.9, y: 0.32, z: 0.28 },
  }),
  makePlanet({
    ...AURELIA_SYS,
    id: 'thalassa-deep',
    index: 5,
    name: 'Thalassa Deep',
    designation: 'AH-003',
    sector: 'Core Nexus',
    biome: 'oceanic',
    seed: 662107,
    featured: true,
    isMoon: false,
    parentBodyId: null,
    orbitDistance: 2.35,
    orbitAngle: 1.92,
    orbitSpeed: 0.0095,
    description:
      'Archipelago 640 km ocean world in the outer Aurelia habitable belt, with turquoise shallows, storm clouds, and two icy companion moons.',
    galaxyPos: { x: 0.074, y: 0.054, z: 0.003 },
    radius: 640_000,
    terrainAmplitude: 3_600,
    surfaceGravity: 10.1,
    rotationPeriod: 20_500,
    atmosphereHeight: 74_000,
    atmosphereScaleHeight: 11_800,
    atmosphereDensity: 1.35,
    hasRings: false,
    ringInnerRatio: 1.4,
    ringOuterRatio: 2.0,
    ringColor: [0.5, 0.8, 0.95],
    sunDir: { x: 0.55, y: 0.55, z: 0.62 },
  }),
  makePlanet({
    ...AURELIA_SYS,
    id: 'veridia-canopy',
    index: 6,
    name: 'Veridia Canopy',
    designation: 'AH-005b',
    sector: 'Core Nexus',
    biome: 'jungle',
    seed: 774319,
    featured: true,
    isMoon: true,
    parentBodyId: 'kronos-major',
    orbitDistance: 36_000,
    orbitAngle: 2.75,
    orbitSpeed: 0.052,
    description:
      'Lush 610 km tidally warmed emerald biosphere moon orbiting Kronos Major, wrapped in thick humid air and teal seas.',
    galaxyPos: { x: 0.097, y: 0.055, z: 0.001 },
    radius: 610_000,
    terrainAmplitude: 3_900,
    surfaceGravity: 9.4,
    rotationPeriod: 22_000,
    atmosphereHeight: 78_000,
    atmosphereScaleHeight: 12_600,
    atmosphereDensity: 1.45,
    hasRings: false,
    ringInnerRatio: 1.4,
    ringOuterRatio: 2.0,
    ringColor: [0.5, 0.8, 0.6],
    sunDir: { x: 0.74, y: 0.48, z: -0.46 },
  }),
  makePlanet({
    ...AURELIA_SYS,
    id: 'aetheris-spire',
    index: 7,
    name: 'Aetheris Spire',
    designation: 'AH-005c',
    sector: 'Core Nexus',
    biome: 'crystal',
    seed: 881923,
    featured: true,
    isMoon: true,
    parentBodyId: 'kronos-major',
    orbitDistance: 52_000,
    orbitAngle: 4.88,
    orbitSpeed: 0.038,
    description:
      'Luminous 460 km violet crystal outer moon of Kronos Major, framed by twin amethyst rings and geomagnetic auroras.',
    galaxyPos: { x: 0.099, y: 0.049, z: 0.008 },
    radius: 460_000,
    terrainAmplitude: 4_500,
    surfaceGravity: 6.2,
    rotationPeriod: 32_000,
    atmosphereHeight: 54_000,
    atmosphereScaleHeight: 9_200,
    atmosphereDensity: 0.72,
    hasRings: true,
    ringInnerRatio: 1.38,
    ringOuterRatio: 2.35,
    ringColor: [0.76, 0.58, 1.0],
    sunDir: { x: -0.68, y: 0.36, z: -0.64 },
  }),
  makePlanet({
    ...AURELIA_SYS,
    id: 'kronos-major',
    index: 8,
    name: 'Kronos Major',
    designation: 'AH-005',
    sector: 'Core Nexus',
    biome: 'gas_giant',
    seed: 993101,
    featured: true,
    isMoon: false,
    parentBodyId: null,
    orbitDistance: 3.45,
    orbitAngle: 5.2,
    orbitSpeed: 0.0055,
    description:
      'Colossal 1,800 km golden-ochre outer gas giant of the Aurelia System with sweeping rings and three major visitable moons (Glaciem, Veridia, Aetheris).',
    galaxyPos: { x: 0.094, y: 0.05, z: -0.004 },
    radius: 1_800_000,
    terrainAmplitude: 0,
    surfaceGravity: 14.5,
    rotationPeriod: 12_800,
    atmosphereHeight: 180_000,
    atmosphereScaleHeight: 28_000,
    atmosphereDensity: 2.2,
    hasRings: true,
    ringInnerRatio: 1.35,
    ringOuterRatio: 2.45,
    ringColor: [0.9, 0.78, 0.58],
    sunDir: { x: 0.8, y: 0.3, z: 0.52 },
  }),
  // Additional moons of the Aurelia Solar System so every planet has distinct moons!
  makePlanet({
    ...AURELIA_SYS,
    id: 'vespera-minor',
    index: 9,
    name: 'Vespera Minor',
    designation: 'AH-001b',
    sector: 'Core Nexus',
    biome: 'ice',
    seed: 218831,
    featured: true,
    isMoon: true,
    parentBodyId: GALAXY_CONSTANTS.HOMEWORLD_ID,
    orbitDistance: 32_000,
    orbitAngle: 4.05,
    orbitSpeed: 0.062,
    description:
      'Outer frost-sheathed 175 km moon of Aurelia Prime. Gleams like a sapphire beacon in Aurelia’s night sky with gentle 1.9 m/s² gravity.',
    galaxyPos: { x: 0.086, y: 0.045, z: -0.003 },
    radius: 175_000,
    terrainAmplitude: 2_100,
    surfaceGravity: 1.9,
    rotationPeriod: 42_000,
    atmosphereHeight: 24_000,
    atmosphereScaleHeight: 4_800,
    atmosphereDensity: 0.28,
    hasRings: false,
    ringInnerRatio: 1.4,
    ringOuterRatio: 1.9,
    ringColor: [0.75, 0.9, 1.0],
    sunDir: { x: 0.72, y: 0.38, z: 0.58 },
  }),
  makePlanet({
    ...AURELIA_SYS,
    id: 'cinder-i',
    index: 10,
    name: 'Cinder-I',
    designation: 'AH-000a',
    sector: 'Core Nexus',
    biome: 'barren',
    seed: 349123,
    featured: true,
    isMoon: true,
    parentBodyId: 'pyros-forge',
    orbitDistance: 14_500,
    orbitAngle: 0.9,
    orbitSpeed: 0.11,
    description:
      'Charred 165 km obsidian moon locked close to Pyros Forge. Zero atmosphere and low gravity make it a thrilling volcanic-sky outpost.',
    galaxyPos: { x: 0.07, y: 0.038, z: -0.002 },
    radius: 165_000,
    terrainAmplitude: 2_400,
    surfaceGravity: 1.85,
    rotationPeriod: 36_000,
    atmosphereHeight: 0,
    atmosphereScaleHeight: 1,
    atmosphereDensity: 0,
    hasRings: false,
    ringInnerRatio: 1.4,
    ringOuterRatio: 1.9,
    ringColor: [0.6, 0.45, 0.4],
    paletteOverrides: {
      low: [0.22, 0.16, 0.15],
      mid: [0.34, 0.25, 0.22],
      high: [0.48, 0.36, 0.31],
    },
    sunDir: { x: -0.68, y: 0.42, z: 0.6 },
  }),
  makePlanet({
    ...AURELIA_SYS,
    id: 'phobos-k',
    index: 11,
    name: 'Phobos-K',
    designation: 'AH-002a',
    sector: 'Core Nexus',
    biome: 'barren',
    seed: 562217,
    featured: true,
    isMoon: true,
    parentBodyId: 'kharis-dune',
    orbitDistance: 16_000,
    orbitAngle: 2.2,
    orbitSpeed: 0.105,
    description:
      'Rust-dusted 150 km cratered moon orbiting Kharis Dune. Ultra-light gravity lets spacecraft hop effortlessly across ancient ridges.',
    galaxyPos: { x: 0.09, y: 0.03, z: -0.004 },
    radius: 150_000,
    terrainAmplitude: 2_300,
    surfaceGravity: 1.6,
    rotationPeriod: 39_000,
    atmosphereHeight: 0,
    atmosphereScaleHeight: 1,
    atmosphereDensity: 0,
    hasRings: false,
    ringInnerRatio: 1.4,
    ringOuterRatio: 1.9,
    ringColor: [0.76, 0.62, 0.48],
    paletteOverrides: {
      low: [0.42, 0.28, 0.18],
      mid: [0.56, 0.39, 0.26],
      high: [0.72, 0.56, 0.4],
    },
    sunDir: { x: 0.88, y: 0.3, z: 0.36 },
  }),
  makePlanet({
    ...AURELIA_SYS,
    id: 'coralis-moon',
    index: 12,
    name: 'Coralis',
    designation: 'AH-003a',
    sector: 'Core Nexus',
    biome: 'oceanic',
    seed: 678401,
    featured: true,
    isMoon: true,
    parentBodyId: 'thalassa-deep',
    orbitDistance: 21_000,
    orbitAngle: 3.1,
    orbitSpeed: 0.082,
    description:
      'Turquoise 240 km tidal-ocean moon orbiting Thalassa Deep with warm coral atolls and a crisp 32 km marine sky.',
    galaxyPos: { x: 0.076, y: 0.056, z: 0.004 },
    radius: 240_000,
    terrainAmplitude: 1_900,
    surfaceGravity: 3.4,
    rotationPeriod: 31_000,
    atmosphereHeight: 32_000,
    atmosphereScaleHeight: 6_200,
    atmosphereDensity: 0.68,
    hasRings: false,
    ringInnerRatio: 1.4,
    ringOuterRatio: 1.9,
    ringColor: [0.5, 0.85, 0.95],
    sunDir: { x: 0.58, y: 0.52, z: 0.62 },
  }),
  makePlanet({
    ...AURELIA_SYS,
    id: 'nereid-b',
    index: 13,
    name: 'Nereid-B',
    designation: 'AH-003b',
    sector: 'Core Nexus',
    biome: 'barren',
    seed: 689203,
    featured: true,
    isMoon: true,
    parentBodyId: 'thalassa-deep',
    orbitDistance: 35_000,
    orbitAngle: 5.5,
    orbitSpeed: 0.054,
    description:
      'Pale 160 km outer silicate moon of Thalassa Deep, ideal as an orbital staging base above the ocean giant.',
    galaxyPos: { x: 0.072, y: 0.058, z: 0.006 },
    radius: 160_000,
    terrainAmplitude: 2_000,
    surfaceGravity: 1.75,
    rotationPeriod: 51_000,
    atmosphereHeight: 0,
    atmosphereScaleHeight: 1,
    atmosphereDensity: 0,
    hasRings: false,
    ringInnerRatio: 1.4,
    ringOuterRatio: 1.9,
    ringColor: [0.7, 0.76, 0.82],
    sunDir: { x: 0.52, y: 0.48, z: 0.7 },
  }),
  // Secondary featured frontier star systems (reachable via interstellar Space Jump!)
  makePlanet({
    systemId: 'sys-mira',
    systemName: 'Mira System',
    starName: 'Mira Amber',
    starColor: [1.0, 0.88, 0.62],
    id: 'mira-haze',
    index: 14,
    name: 'Mira Haze',
    designation: 'VE-417',
    sector: 'Vela Expanse',
    biome: 'toxic',
    seed: 112233,
    featured: true,
    isMoon: false,
    parentBodyId: null,
    orbitDistance: 1.15,
    orbitAngle: 1.4,
    orbitSpeed: 0.017,
    description:
      'Sulfur-gold 680 km super-terrestrial world in the Mira System shrouded in dense 88 km acidic clouds.',
    galaxyPos: { x: 0.14, y: -0.68, z: -0.02 },
    radius: 680_000,
    terrainAmplitude: 4_200,
    surfaceGravity: 11.4,
    rotationPeriod: 26_000,
    atmosphereHeight: 88_000,
    atmosphereScaleHeight: 14_500,
    atmosphereDensity: 1.9,
    hasRings: false,
    ringInnerRatio: 1.4,
    ringOuterRatio: 2.0,
    ringColor: [0.75, 0.82, 0.4],
    sunDir: { x: 0.65, y: 0.5, z: 0.57 },
  }),
  makePlanet({
    systemId: 'sys-nyx',
    systemName: 'Nyx System',
    starName: 'Nyx Azure',
    starColor: [0.74, 0.88, 1.0],
    id: 'nyx-monolith',
    index: 15,
    name: 'Nyx Monolith',
    designation: 'OH-991',
    sector: 'Outer Halo',
    biome: 'barren',
    seed: 129911,
    featured: true,
    isMoon: false,
    parentBodyId: null,
    orbitDistance: 1.85,
    orbitAngle: 3.4,
    orbitSpeed: 0.012,
    description:
      'Shadowed 190 km dark-slate ringed world in the Nyx System on the galactic fringe. Ultra-low gravity and crisp starlight.',
    galaxyPos: { x: 0.82, y: -0.26, z: 0.05 },
    radius: 190_000,
    terrainAmplitude: 2_800,
    surfaceGravity: 1.95,
    rotationPeriod: 52_000,
    atmosphereHeight: 0,
    atmosphereScaleHeight: 1,
    atmosphereDensity: 0,
    hasRings: true,
    ringInnerRatio: 1.55,
    ringOuterRatio: 2.15,
    ringColor: [0.55, 0.62, 0.72],
    paletteOverrides: {
      low: [0.18, 0.2, 0.25],
      mid: [0.28, 0.31, 0.38],
      high: [0.42, 0.45, 0.52],
      peak: [0.64, 0.68, 0.76],
    },
    sunDir: { x: -0.82, y: 0.28, z: 0.5 },
  }),
  makePlanet({
    systemId: 'sys-solaris',
    systemName: 'Solaris System',
    starName: 'Solaris Prime',
    starColor: [1.0, 0.96, 0.88],
    id: 'solaris-crown',
    index: 16,
    name: 'Solaris Crown',
    designation: 'CN-042',
    sector: 'Core Nexus',
    biome: 'temperate',
    seed: 145521,
    featured: true,
    isMoon: false,
    parentBodyId: null,
    orbitDistance: 1.08,
    orbitAngle: 0.85,
    orbitSpeed: 0.019,
    description:
      'Ringed 620 km sapphire garden world in the Solaris System near the galactic core. Ideal for orbital transfers between ring plane and surface.',
    galaxyPos: { x: -0.11, y: 0.14, z: 0.01 },
    radius: 620_000,
    terrainAmplitude: 3_700,
    surfaceGravity: 9.2,
    rotationPeriod: 22_800,
    atmosphereHeight: 72_000,
    atmosphereScaleHeight: 11_400,
    atmosphereDensity: 1.18,
    hasRings: true,
    ringInnerRatio: 1.48,
    ringOuterRatio: 2.2,
    ringColor: [0.85, 0.82, 0.74],
    sunDir: { x: 0.72, y: 0.44, z: 0.53 },
  }),
];

const SYLLABLES_A = [
  'Ael', 'Ar', 'Bel', 'Cael', 'Cor', 'Cyr', 'Dar', 'Drak', 'El', 'Eri', 'Fal',
  'Gal', 'Hal', 'Hel', 'Ior', 'Jor', 'Kal', 'Khar', 'Kor', 'Lyr', 'Mal', 'Mar',
  'Mir', 'Mor', 'Nar', 'Nyx', 'Oph', 'Or', 'Pel', 'Pyr', 'Qor', 'Rha', 'Sar',
  'Sel', 'Sol', 'Syl', 'Tal', 'Tar', 'Thal', 'Tor', 'Ul', 'Val', 'Var', 'Vel',
  'Ver', 'Vor', 'Xan', 'Xyl', 'Yor', 'Zel', 'Zor',
];

const SYLLABLES_B = [
  'a', 'ae', 'an', 'ar', 'el', 'en', 'er', 'ia', 'il', 'in', 'io', 'ir', 'is',
  'on', 'or', 'os', 'ul', 'un', 'ur', 'us', 'ys',
];

const SYLLABLES_C = [
  ' Prime', ' II', ' III', ' IV', ' V', ' VI', ' Minor', ' Major', ' Reach',
  ' Haven', ' Drift', ' Spire', ' Gate', ' Verge', ' Crown', ' Deep', '', '', '',
];

const BIOME_WEIGHTS: Array<{ biome: BiomeType; weight: number }> = [
  { biome: 'barren', weight: 22 },
  { biome: 'desert', weight: 16 },
  { biome: 'ice', weight: 15 },
  { biome: 'temperate', weight: 11 },
  { biome: 'volcanic', weight: 10 },
  { biome: 'oceanic', weight: 8 },
  { biome: 'gas_giant', weight: 8 },
  { biome: 'jungle', weight: 4 },
  { biome: 'toxic', weight: 4 },
  { biome: 'crystal', weight: 2 },
];

const TOTAL_BIOME_WEIGHT = BIOME_WEIGHTS.reduce((s, b) => s + b.weight, 0);

const SECTOR_DESCS: Record<BiomeType, string[]> = {
  temperate: [
    'Breathable nitrogen-oxygen world with scattered continents and inland seas.',
    'Mild terrestrial planet featuring broad coastal plains and alpine chains.',
  ],
  desert: [
    'Arid silica frontier carved by dry canyons and sweeping wind-scoured mesas.',
    'Sun-baked red dune world with thin dry air and wide landing flats.',
  ],
  ice: [
    'Sub-zero cryo-world armored in fractured ice sheets and frozen ridges.',
    'Glacial frontier bathed in pale starlight and crystalline frost.',
  ],
  volcanic: [
    'Geologically active magma world glowing with molten rifts and ash plumes.',
    'Tectonic furnace of dark obsidian plateaus and superheated skies.',
  ],
  oceanic: [
    'Deep pelagic planet dotted with volcanic atolls and rolling storm bands.',
    'Azure ocean world with warm shallow reefs and dense humid skies.',
  ],
  barren: [
    'Vacuum-exposed rocky world pockmarked with ancient craters and basalt plains.',
    'Airless silicate planetoid ideal for efficient orbital burns and landings.',
  ],
  jungle: [
    'Dense bio-rich world blanketed in canopy forests and misty equatorial valleys.',
    'Humid emerald biosphere beneath swirling tropical cloud decks.',
  ],
  toxic: [
    'High-pressure greenhouse world veiled in amber-green chemical clouds.',
    'Corrosive atmospheric world with dense clouds and heavy gravity.',
  ],
  crystal: [
    'Exotic mineral-rich world with refractive quartz ridges and violet twilight.',
    'Rare crystalline planetoid humming with geomagnetic auroras.',
  ],
  gas_giant: [
    'Massive banded gas giant with turbulent storm cells. Orbital flyby only.',
    'High-gravity Jovian world with deep cloud decks and sweeping orbital vistas.',
  ],
};

function pickBiome(rng: () => number): BiomeType {
  let r = rng() * TOTAL_BIOME_WEIGHT;
  for (const entry of BIOME_WEIGHTS) {
    r -= entry.weight;
    if (r <= 0) return entry.biome;
  }
  return 'barren';
}

const STAR_COLORS: ReadonlyArray<[number, number, number]> = [
  [1.0, 0.95, 0.84], // G-type golden
  [0.82, 0.92, 1.0], // A/B-type blue-white
  [1.0, 0.82, 0.58], // K-type amber
  [1.0, 0.64, 0.46], // M-type warm crimson
  [0.92, 0.88, 1.0], // F-type luminous white-violet
];

const MOON_BIOMES: readonly BiomeType[] = ['barren', 'ice', 'crystal', 'volcanic', 'desert'];

function generateGalaxy(): PlanetDef[] {
  const worlds: PlanetDef[] = [...FEATURED_WORLDS];
  const rng = mulberry32(20261226);
  const usedNames = new Set(worlds.map((w) => w.name));
  const usedSystemNames = new Set(['Aurelia', 'Mira', 'Nyx', 'Solaris']);

  const sectors: GalaxySector[] = [
    'Cygnus Arm',
    'Vela Expanse',
    'Perseus Rim',
    'Outer Halo',
  ];

  const makeUniqueName = (fallback: string): string => {
    for (let attempt = 0; attempt < 10; attempt++) {
      const a = SYLLABLES_A[Math.floor(rng() * SYLLABLES_A.length)];
      const b = SYLLABLES_B[Math.floor(rng() * SYLLABLES_B.length)];
      const c = SYLLABLES_C[Math.floor(rng() * SYLLABLES_C.length)];
      const candidate = `${a}${b}${c}`;
      if (!usedNames.has(candidate)) {
        usedNames.add(candidate);
        return candidate;
      }
    }
    usedNames.add(fallback);
    return fallback;
  };

  const makeUniqueSystemRoot = (sysNum: number): string => {
    for (let attempt = 0; attempt < 12; attempt++) {
      const a = SYLLABLES_A[Math.floor(rng() * SYLLABLES_A.length)];
      const b = SYLLABLES_B[Math.floor(rng() * SYLLABLES_B.length)];
      const candidate = `${a}${b}`;
      if (!usedSystemNames.has(candidate)) {
        usedSystemNames.add(candidate);
        return candidate;
      }
    }
    const fb = `Astra-${sysNum}`;
    usedSystemNames.add(fb);
    return fb;
  };

  const createProceduralBody = (
    idx: number,
    opts: {
      systemId: string;
      systemName: string;
      starName: string;
      starColor: [number, number, number];
      sector: GalaxySector;
      gx: number;
      gy: number;
      gz: number;
      isMoon: boolean;
      parentBodyId: string | null;
      orbitDistance: number;
      orbitAngle: number;
      orbitSpeed: number;
      forcedBiome?: BiomeType;
    }
  ): PlanetDef => {
    const biome = opts.forcedBiome ?? (opts.isMoon ? MOON_BIOMES[Math.floor(rng() * MOON_BIOMES.length)] : pickBiome(rng));
    const preset = BIOME_PRESETS[biome];
    const name = makeUniqueName(`Sector-${idx + 1}`);
    const isGas = !opts.isMoon && biome === 'gas_giant';

    const radius = opts.isMoon
      ? Math.round((130 + rng() * 140) * 1000)
      : isGas
        ? Math.round((1_300 + rng() * 900) * 1000)
        : biome === 'barren'
          ? Math.round((220 + rng() * 200) * 1000)
          : Math.round((420 + rng() * 340) * 1000);

    const surfaceGravity = opts.isMoon
      ? Number((1.4 + rng() * 2.4).toFixed(2))
      : isGas
        ? Number((11.5 + rng() * 6.5).toFixed(2))
        : biome === 'barren'
          ? Number((2.0 + rng() * 3.4).toFixed(2))
          : Number((4.8 + rng() * 8.2).toFixed(2));

    const hasAtmosphere = preset.hasAtmosphere && (!opts.isMoon || rng() < 0.45);
    const atmosphereHeight = hasAtmosphere
      ? Math.round(radius * (isGas ? 0.11 : 0.1 + rng() * 0.04))
      : 0;
    const atmosphereScaleHeight = hasAtmosphere ? Math.round(atmosphereHeight * 0.16) : 1;
    const atmosphereDensity = hasAtmosphere
      ? Number((0.45 + rng() * (biome === 'toxic' || isGas ? 1.5 : 0.9)).toFixed(2))
      : 0;

    const hasRings = opts.isMoon ? rng() < 0.06 : isGas ? rng() < 0.65 : rng() < 0.14;
    const seed = Math.floor(rng() * 9999999) + 17;

    const tint = (rng() - 0.5) * 0.12;
    const shift = (c: [number, number, number]): [number, number, number] => [
      Math.max(0.02, Math.min(1, c[0] + tint)),
      Math.max(0.02, Math.min(1, c[1] - tint * 0.5)),
      Math.max(0.02, Math.min(1, c[2] + tint * 0.3)),
    ];

    const descList = SECTOR_DESCS[biome];
    const baseDesc = descList[Math.floor(rng() * descList.length)];
    const description = opts.isMoon
      ? `Natural satellite in the ${opts.systemName}. ${baseDesc}`
      : `${baseDesc}`;

    const prefix = opts.sector
      .split(' ')
      .map((w) => w[0])
      .join('');

    const sunAngle = rng() * Math.PI * 2;
    const sunElev = 0.2 + rng() * 0.45;

    const body = makePlanet({
      id: `world-${idx}`,
      index: idx,
      name,
      designation: `${prefix}-${String(idx).padStart(4, '0')}`,
      sector: opts.sector,
      biome,
      seed,
      featured: false,
      description,
      galaxyPos: { x: opts.gx, y: opts.gy, z: opts.gz },
      radius,
      terrainAmplitude: isGas ? 0 : Math.round(radius * (0.0055 + rng() * 0.004)),
      surfaceGravity,
      rotationPeriod: Math.round(14_000 + rng() * 34_000),
      atmosphereHeight,
      atmosphereScaleHeight,
      atmosphereDensity,
      hasRings,
      ringInnerRatio: 1.38 + rng() * 0.16,
      ringOuterRatio: 2.0 + rng() * 0.45,
      ringColor: shift(preset.palette.peak),
      atmosphereColor: shift(preset.atmosphereColor),
      paletteOverrides: {
        low: shift(preset.palette.low),
        mid: shift(preset.palette.mid),
        high: shift(preset.palette.high),
      },
      sunDir: {
        x: Math.cos(sunAngle),
        y: sunElev,
        z: Math.sin(sunAngle),
      },
      launchpadDir: { x: 0, y: 1, z: 0 },
      systemId: opts.systemId,
      systemName: opts.systemName,
      starName: opts.starName,
      starColor: opts.starColor,
      isMoon: opts.isMoon,
      parentBodyId: opts.parentBodyId,
      orbitDistance: opts.orbitDistance,
      orbitAngle: opts.orbitAngle,
      orbitSpeed: opts.orbitSpeed,
    });
    if (!hasAtmosphere) {
      body.hasAtmosphere = false;
      body.cloudCoverage = 0;
    }
    return body;
  };

  // Populate sibling planets & moons for the 3 secondary featured systems (Mira, Nyx, Solaris)
  const featuredParents = [
    worlds.find((w) => w.id === 'mira-haze')!,
    worlds.find((w) => w.id === 'nyx-monolith')!,
    worlds.find((w) => w.id === 'solaris-crown')!,
  ];
  for (const anchor of featuredParents) {
    // 2 moons around the featured planet
    for (let m = 0; m < 2 && worlds.length < GALAXY_CONSTANTS.TOTAL_WORLDS; m++) {
      worlds.push(
        createProceduralBody(worlds.length, {
          systemId: anchor.systemId,
          systemName: anchor.systemName,
          starName: anchor.starName,
          starColor: anchor.starColor,
          sector: anchor.sector,
          gx: anchor.galaxyPos.x + (rng() - 0.5) * 0.012,
          gy: anchor.galaxyPos.y + (rng() - 0.5) * 0.012,
          gz: anchor.galaxyPos.z + (rng() - 0.5) * 0.004,
          isMoon: true,
          parentBodyId: anchor.id,
          orbitDistance: 16_000 + m * 14_000,
          orbitAngle: rng() * Math.PI * 2,
          orbitSpeed: 0.095 - m * 0.03,
        })
      );
    }
    // 3 sibling planets (each with 1 moon) in the same solar system
    const siblingAU = [0.55, 2.25, 3.4];
    for (let p = 0; p < siblingAU.length && worlds.length < GALAXY_CONSTANTS.TOTAL_WORLDS; p++) {
      const pBody = createProceduralBody(worlds.length, {
        systemId: anchor.systemId,
        systemName: anchor.systemName,
        starName: anchor.starName,
        starColor: anchor.starColor,
        sector: anchor.sector,
        gx: anchor.galaxyPos.x + (rng() - 0.5) * 0.016,
        gy: anchor.galaxyPos.y + (rng() - 0.5) * 0.016,
        gz: anchor.galaxyPos.z + (rng() - 0.5) * 0.005,
        isMoon: false,
        parentBodyId: null,
        orbitDistance: siblingAU[p],
        orbitAngle: rng() * Math.PI * 2,
        orbitSpeed: 0.022 / Math.sqrt(siblingAU[p]),
      });
      worlds.push(pBody);
      if (worlds.length < GALAXY_CONSTANTS.TOTAL_WORLDS) {
        worlds.push(
          createProceduralBody(worlds.length, {
            systemId: anchor.systemId,
            systemName: anchor.systemName,
            starName: anchor.starName,
            starColor: anchor.starColor,
            sector: anchor.sector,
            gx: pBody.galaxyPos.x + (rng() - 0.5) * 0.008,
            gy: pBody.galaxyPos.y + (rng() - 0.5) * 0.008,
            gz: pBody.galaxyPos.z + (rng() - 0.5) * 0.003,
            isMoon: true,
            parentBodyId: pBody.id,
            orbitDistance: 18_000,
            orbitAngle: rng() * Math.PI * 2,
            orbitSpeed: 0.085,
          })
        );
      }
    }
  }

  // Generate multi-planet, multi-moon solar systems across the 4-arm spiral galaxy up to 2,001 worlds
  let sysNum = 1;
  while (worlds.length < GALAXY_CONSTANTS.TOTAL_WORLDS) {
    const arm = sysNum % 4;
    const radialT = Math.pow(rng(), 0.62);
    const radiusDist = 0.06 + radialT * 0.91;
    const armAngle = (arm * Math.PI) / 2;
    const spiralTwist = radiusDist * 4.3;
    const scatter = (rng() - 0.5) * (0.4 + radiusDist * 0.34);
    const angle = armAngle + spiralTwist + scatter;

    const baseGx = Math.cos(angle) * radiusDist;
    const baseGy = Math.sin(angle) * radiusDist;
    const baseGz = (rng() - 0.5) * 0.08 * (1 - radiusDist * 0.5);

    const sector: GalaxySector =
      radiusDist < 0.24 ? 'Core Nexus' : radiusDist > 0.78 ? 'Outer Halo' : sectors[arm];
    const root = makeUniqueSystemRoot(sysNum);
    const systemId = `sys-${sysNum}`;
    const systemName = `${root} System`;
    const starName = `${root} Star`;
    const starColor = STAR_COLORS[Math.floor(rng() * STAR_COLORS.length)];
    sysNum += 1;

    const planetCount = 3 + Math.floor(rng() * 3); // 3 to 5 planets per solar system
    let au = 0.45 + rng() * 0.2;
    for (let p = 0; p < planetCount && worlds.length < GALAXY_CONSTANTS.TOTAL_WORLDS; p++) {
      const px = baseGx + (rng() - 0.5) * 0.022;
      const py = baseGy + (rng() - 0.5) * 0.022;
      const pz = baseGz + (rng() - 0.5) * 0.006;
      const planet = createProceduralBody(worlds.length, {
        systemId,
        systemName,
        starName,
        starColor,
        sector,
        gx: px,
        gy: py,
        gz: pz,
        isMoon: false,
        parentBodyId: null,
        orbitDistance: Number(au.toFixed(2)),
        orbitAngle: rng() * Math.PI * 2,
        orbitSpeed: Number((0.024 / Math.pow(au, 1.1)).toFixed(4)),
      });
      worlds.push(planet);

      const moonCount = planet.biome === 'gas_giant' ? 2 + Math.floor(rng() * 2) : 1 + Math.floor(rng() * 2);
      for (let m = 0; m < moonCount && worlds.length < GALAXY_CONSTANTS.TOTAL_WORLDS; m++) {
        worlds.push(
          createProceduralBody(worlds.length, {
            systemId,
            systemName,
            starName,
            starColor,
            sector,
            gx: px + (rng() - 0.5) * 0.008,
            gy: py + (rng() - 0.5) * 0.008,
            gz: pz + (rng() - 0.5) * 0.003,
            isMoon: true,
            parentBodyId: planet.id,
            orbitDistance: Math.round(14_000 + m * 13_000 + rng() * 4_000),
            orbitAngle: rng() * Math.PI * 2,
            orbitSpeed: Number((0.095 - m * 0.022).toFixed(4)),
          })
        );
      }

      au += 0.55 + rng() * 0.55;
    }
  }

  return worlds;
}

export const GALAXY_WORLDS: readonly PlanetDef[] = generateGalaxy();

const WORLD_MAP = new Map<string, PlanetDef>(GALAXY_WORLDS.map((w) => [w.id, w]));

function buildStarSystems(worlds: readonly PlanetDef[]): StarSystemDef[] {
  const bySystem = new Map<string, PlanetDef[]>();
  for (const w of worlds) {
    let list = bySystem.get(w.systemId);
    if (!list) {
      list = [];
      bySystem.set(w.systemId, list);
    }
    list.push(w);
  }

  const systems: StarSystemDef[] = [];
  for (const [id, bodies] of bySystem) {
    const planets = bodies
      .filter((b) => !b.isMoon)
      .sort((a, b) => a.orbitDistance - b.orbitDistance);
    const moonsByPlanetId: Record<string, PlanetDef[]> = {};
    for (const p of planets) moonsByPlanetId[p.id] = [];
    for (const b of bodies) {
      if (b.isMoon && b.parentBodyId) {
        if (!moonsByPlanetId[b.parentBodyId]) moonsByPlanetId[b.parentBodyId] = [];
        moonsByPlanetId[b.parentBodyId].push(b);
      }
    }
    for (const key of Object.keys(moonsByPlanetId)) {
      moonsByPlanetId[key].sort((a, b) => a.orbitDistance - b.orbitDistance);
    }
    const lead = planets[0] ?? bodies[0];
    systems.push({
      id,
      name: lead.systemName,
      starName: lead.starName,
      starColor: lead.starColor,
      sector: lead.sector,
      galaxyPos: { ...lead.galaxyPos },
      planets,
      moonsByPlanetId,
      allBodies: bodies,
    });
  }
  return systems;
}

export const STAR_SYSTEMS: readonly StarSystemDef[] = buildStarSystems(GALAXY_WORLDS);
const SYSTEM_MAP = new Map<string, StarSystemDef>(STAR_SYSTEMS.map((s) => [s.id, s]));

export function getPlanetById(id: string): PlanetDef {
  return WORLD_MAP.get(id) ?? GALAXY_WORLDS[0];
}

export function getSystemById(systemId: string): StarSystemDef {
  return SYSTEM_MAP.get(systemId) ?? STAR_SYSTEMS[0];
}

export function getSystemForPlanet(planetId: string): StarSystemDef {
  const planet = getPlanetById(planetId);
  return getSystemById(planet.systemId);
}

export function getFeaturedPlanets(): PlanetDef[] {
  return GALAXY_WORLDS.filter((w) => w.featured);
}
