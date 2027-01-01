import type { BiomeType, PlanetDef } from '../core/types.ts';
import { clamp } from './orbitalMath.ts';

// Effective gas properties for the fictional worlds. Density and scale height
// remain planet-specific, including on procedurally generated moons.
interface Gas {
  name: string;
  R: number; // specific gas constant, J/(kg K)
  gamma: number;
  surfaceK: number;
  upperK: number;
}
const air = { name: 'N₂/O₂', R: 287, gamma: 1.4, surfaceK: 340 ** 2 / (287 * 1.4), upperK: 295 ** 2 / (287 * 1.4) };
const gases: Record<BiomeType, Gas> = {
  temperate: air, barren: air,
  jungle: { ...air, surfaceK: 305 },
  oceanic: { ...air, surfaceK: 292 },
  volcanic: { name: 'CO₂', R: 189, gamma: 1.29, surfaceK: 502, upperK: 270 },
  desert: { name: 'CO₂/N₂', R: 218, gamma: 1.32, surfaceK: 338, upperK: 185 },
  ice: { name: 'N₂', R: 297, gamma: 1.4, surfaceK: 210, upperK: 115 },
  toxic: { name: 'CO₂/SO₂', R: 172, gamma: 1.28, surfaceK: 425, upperK: 260 },
  crystal: { name: 'Ar/N₂', R: 242, gamma: 1.52, surfaceK: 264, upperK: 168 },
  gas_giant: { name: 'H₂/He', R: 3600, gamma: 1.42, surfaceK: 160, upperK: 100 },
};

export const density = (p: PlanetDef, altitude: number) => p.hasAtmosphere && altitude < p.atmosphereHeight
  ? p.atmosphereDensity * Math.exp(-Math.max(0, altitude) / p.atmosphereScaleHeight) : 0;

export const dynamicPressure = (rho: number, airspeed: number) => 0.5 * rho * airspeed ** 2;
export const WING_WARNING = 110_000;
export const WING_LIMIT = 135_000;

const vacuum = { rho: 0, gas: '', temperature: 0, pressure: 0, soundSpeed: 0, efficiency: 1 };

export function atmosphereAt(planet: PlanetDef, altitude: number) {
  const rho = density(planet, altitude);
  if (!rho) return vacuum;
  const gas = gases[planet.biome];
  const fraction = Math.sqrt(rho / planet.atmosphereDensity);
  const temperature = gas.upperK + (gas.surfaceK - gas.upperK) * fraction;
  const pressure = rho * gas.R * temperature;
  // Pressure-compensated engines maintain rated thrust by spending more
  // propellant. Cap the penalty in very dense gas-giant atmospheres.
  const efficiency = 1 / (1 + 0.12 * clamp(pressure / 101325, 0, 3));
  return { rho, gas: gas.name, temperature, pressure, soundSpeed: Math.sqrt(gas.gamma * gas.R * temperature), efficiency };
}
