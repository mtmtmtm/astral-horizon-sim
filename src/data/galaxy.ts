import { GALAXY_CONSTANTS } from '../core/constants.ts';
import type { BiomeType, GalaxySector, PlanetDef, Vec3 } from '../core/types.ts';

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
  > & {
    sunDir?: Vec3;
    launchpadDir?: Vec3;
    atmosphereColor?: [number, number, number];
    paletteOverrides?: Partial<PlanetDef['palette']>;
  }
): PlanetDef {
  const preset = BIOME_PRESETS[partial.biome];
  const mu = partial.surfaceGravity * partial.radius * partial.radius;
  return {
    ...partial,
    mu,
    seaLevel: 0,
    hasOcean: preset.hasOcean,
    hasAtmosphere: preset.hasAtmosphere,
    landable: preset.landable,
    atmosphereColor: partial.atmosphereColor ?? preset.atmosphereColor,
    sunsetColor: preset.sunsetColor,
    palette: { ...preset.palette, ...(partial.paletteOverrides ?? {}) },
    cloudCoverage: preset.cloudCoverage,
    sunDir: normalizeVec3(partial.sunDir ?? { x: 0.76, y: 0.35, z: 0.54 }),
    launchpadDir: normalizeVec3(partial.launchpadDir ?? { x: 0, y: 1, z: 0 }),
  };
}

/**
 * KSP-scale planetary catalog (Aurelia Prime = 600 km radius, 70 km atmosphere,
 * ~150 km low orbit at ~2.17 km/s).
 */
const FEATURED_WORLDS: PlanetDef[] = [
  makePlanet({
    id: GALAXY_CONSTANTS.HOMEWORLD_ID,
    index: 0,
    name: 'Aurelia Prime',
    designation: 'AH-001',
    sector: 'Core Nexus',
    biome: 'temperate',
    seed: 104729,
    featured: true,
    description:
      'Temperate 600 km cradle world of the Astral Horizon Initiative. Deep oceans, 3.8 km alpine ranges, a 70 km atmosphere, and Launchpad Alpha.',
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
    id: 'selene-iv',
    index: 1,
    name: 'Selene IV',
    designation: 'AH-002',
    sector: 'Core Nexus',
    biome: 'barren',
    seed: 204811,
    featured: true,
    description:
      'Airless 220 km silver-grey moon scarred by ancient impact basins. Low gravity yields ~0.65 km/s orbits and crisp lunar landings.',
    galaxyPos: { x: 0.13, y: 0.07, z: 0.02 },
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
    id: 'pyros-forge',
    index: 2,
    name: 'Pyros Forge',
    designation: 'CG-118',
    sector: 'Cygnus Arm',
    biome: 'volcanic',
    seed: 339917,
    featured: true,
    description:
      'Tidally stressed 660 km basalt world split by glowing magma trenches under an 82 km ember haze. High gravity demands disciplined burns.',
    galaxyPos: { x: 0.42, y: 0.26, z: -0.02 },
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
    id: 'glaciem-reach',
    index: 3,
    name: 'Glaciem Reach',
    designation: 'PR-402',
    sector: 'Perseus Rim',
    biome: 'ice',
    seed: 441209,
    featured: true,
    description:
      'Crystalline 520 km glacial world encircled by pale ice rings. Thin, frigid 58 km nitrogen skies yield breathtaking orbital sunrises.',
    galaxyPos: { x: -0.56, y: 0.38, z: 0.03 },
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
    id: 'kharis-dune',
    index: 4,
    name: 'Kharis Dune',
    designation: 'VE-209',
    sector: 'Vela Expanse',
    biome: 'desert',
    seed: 558813,
    featured: true,
    description:
      'Sun-scorched 560 km ochre world of endless sandstone mesas and amber dust skies. Ideal for high-speed canyon runs.',
    galaxyPos: { x: 0.34, y: -0.44, z: -0.01 },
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
    id: 'thalassa-deep',
    index: 5,
    name: 'Thalassa Deep',
    designation: 'VE-311',
    sector: 'Vela Expanse',
    biome: 'oceanic',
    seed: 662107,
    featured: true,
    description:
      'Archipelago 640 km ocean world with turquoise shallows, towering storm clouds, and volcanic island landing pads.',
    galaxyPos: { x: -0.22, y: -0.52, z: 0.02 },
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
    id: 'veridia-canopy',
    index: 6,
    name: 'Veridia Canopy',
    designation: 'CG-245',
    sector: 'Cygnus Arm',
    biome: 'jungle',
    seed: 774319,
    featured: true,
    description:
      'Lush 610 km emerald biosphere wrapped in thick humid air and teal seas. High atmospheric drag assists steep reentry braking.',
    galaxyPos: { x: 0.64, y: 0.12, z: 0.01 },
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
    id: 'aetheris-spire',
    index: 7,
    name: 'Aetheris Spire',
    designation: 'OH-808',
    sector: 'Outer Halo',
    biome: 'crystal',
    seed: 881923,
    featured: true,
    description:
      'Luminous 460 km violet mineral world orbiting a pale blue star at the edge of the Outer Halo, framed by twin amethyst rings.',
    galaxyPos: { x: -0.78, y: -0.34, z: 0.04 },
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
    id: 'kronos-major',
    index: 8,
    name: 'Kronos Major',
    designation: 'PR-500',
    sector: 'Perseus Rim',
    biome: 'gas_giant',
    seed: 993101,
    featured: true,
    description:
      'Colossal 1,800 km golden-ochre gas giant with sweeping planetary rings. Non-landable — orbit at ~4.5 km/s or skim its upper cloud deck.',
    galaxyPos: { x: -0.44, y: 0.62, z: -0.03 },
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
  makePlanet({
    id: 'mira-haze',
    index: 9,
    name: 'Mira Haze',
    designation: 'VE-417',
    sector: 'Vela Expanse',
    biome: 'toxic',
    seed: 112233,
    featured: true,
    description:
      'Sulfur-gold 680 km super-terrestrial world shrouded in dense 88 km acidic clouds. Strong gravity challenges reentry pilots.',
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
    id: 'nyx-monolith',
    index: 10,
    name: 'Nyx Monolith',
    designation: 'OH-991',
    sector: 'Outer Halo',
    biome: 'barren',
    seed: 129911,
    featured: true,
    description:
      'Shadowed 190 km dark-slate rogue planetoid on the galactic fringe. Ultra-low gravity and crisp starlight with zero atmosphere.',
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
    id: 'solaris-crown',
    index: 11,
    name: 'Solaris Crown',
    designation: 'CN-042',
    sector: 'Core Nexus',
    biome: 'temperate',
    seed: 145521,
    featured: true,
    description:
      'Ringed 620 km sapphire garden world near the galactic core. Ideal for orbital transfers between ring plane and surface.',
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

function generateGalaxy(): PlanetDef[] {
  const worlds: PlanetDef[] = [...FEATURED_WORLDS];
  const rng = mulberry32(20261226);
  const usedNames = new Set(worlds.map((w) => w.name));

  const sectors: GalaxySector[] = [
    'Cygnus Arm',
    'Vela Expanse',
    'Perseus Rim',
    'Outer Halo',
  ];

  for (let i = worlds.length; i < GALAXY_CONSTANTS.TOTAL_WORLDS; i++) {
    // Logarithmic 4-arm spiral galaxy distribution
    const arm = i % 4;
    const radialT = Math.pow(rng(), 0.62); // denser near core
    const radiusDist = 0.05 + radialT * 0.92;
    const armAngle = (arm * Math.PI) / 2;
    const spiralTwist = radiusDist * 4.3;
    const scatter = (rng() - 0.5) * (0.42 + radiusDist * 0.35);
    const angle = armAngle + spiralTwist + scatter;

    const gx = Math.cos(angle) * radiusDist;
    const gy = Math.sin(angle) * radiusDist;
    const gz = (rng() - 0.5) * 0.08 * (1 - radiusDist * 0.5);

    const sector: GalaxySector =
      radiusDist < 0.24 ? 'Core Nexus' : radiusDist > 0.78 ? 'Outer Halo' : sectors[arm];

    const biome = pickBiome(rng);
    const preset = BIOME_PRESETS[biome];

    // Generate unique name
    let name = '';
    for (let attempt = 0; attempt < 8; attempt++) {
      const a = SYLLABLES_A[Math.floor(rng() * SYLLABLES_A.length)];
      const b = SYLLABLES_B[Math.floor(rng() * SYLLABLES_B.length)];
      const c = SYLLABLES_C[Math.floor(rng() * SYLLABLES_C.length)];
      const candidate = `${a}${b}${c}`;
      if (!usedNames.has(candidate)) {
        name = candidate;
        break;
      }
    }
    if (!name) {
      name = `Sector-${i + 1}`;
    }
    usedNames.add(name);

    const isGas = biome === 'gas_giant';
    const radius = isGas
      ? Math.round((1_300 + rng() * 900) * 1000)
      : biome === 'barren'
        ? Math.round((160 + rng() * 240) * 1000)
        : Math.round((420 + rng() * 340) * 1000);

    const surfaceGravity = isGas
      ? Number((11.5 + rng() * 6.5).toFixed(2))
      : biome === 'barren'
        ? Number((1.6 + rng() * 3.8).toFixed(2))
        : Number((4.8 + rng() * 8.2).toFixed(2));

    const hasAtmosphere = preset.hasAtmosphere;
    const atmosphereHeight = hasAtmosphere
      ? Math.round(radius * (isGas ? 0.11 : 0.1 + rng() * 0.04))
      : 0;
    const atmosphereScaleHeight = hasAtmosphere ? Math.round(atmosphereHeight * 0.16) : 1;
    const atmosphereDensity = hasAtmosphere
      ? Number((0.55 + rng() * (biome === 'toxic' || isGas ? 1.5 : 0.95)).toFixed(2))
      : 0;

    const hasRings = isGas ? rng() < 0.65 : rng() < 0.14;
    const seed = Math.floor(rng() * 9999999) + 17;

    // Slight hue jitter on palette so every planet feels distinct
    const tint = (rng() - 0.5) * 0.12;
    const shift = (c: [number, number, number]): [number, number, number] => [
      Math.max(0.02, Math.min(1, c[0] + tint)),
      Math.max(0.02, Math.min(1, c[1] - tint * 0.5)),
      Math.max(0.02, Math.min(1, c[2] + tint * 0.3)),
    ];

    const descList = SECTOR_DESCS[biome];
    const description = descList[Math.floor(rng() * descList.length)];
    const prefix = sector
      .split(' ')
      .map((w) => w[0])
      .join('');

    const sunAngle = rng() * Math.PI * 2;
    const sunElev = 0.2 + rng() * 0.45;

    worlds.push(
      makePlanet({
        id: `world-${i}`,
        index: i,
        name,
        designation: `${prefix}-${String(i).padStart(4, '0')}`,
        sector,
        biome,
        seed,
        featured: false,
        description,
        galaxyPos: { x: gx, y: gy, z: gz },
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
      })
    );
  }

  return worlds;
}

export const GALAXY_WORLDS: readonly PlanetDef[] = generateGalaxy();

const WORLD_MAP = new Map<string, PlanetDef>(GALAXY_WORLDS.map((w) => [w.id, w]));

export function getPlanetById(id: string): PlanetDef {
  return WORLD_MAP.get(id) ?? GALAXY_WORLDS[0];
}

export function getFeaturedPlanets(): PlanetDef[] {
  return GALAXY_WORLDS.filter((w) => w.featured);
}
