import { describe, expect, it } from 'vitest';
import { getPlanetById } from '../data/galaxy.ts';
import { GALAXY_CONSTANTS } from './constants.ts';
import { runwayDirection, runwayFrame, starportElevation } from './runway.ts';
import { samplePlanetTerrain } from './terrainMath.ts';

const prime = getPlanetById(GALAXY_CONSTANTS.HOMEWORLD_ID);
const frame = runwayFrame(prime);
const sample = (x: number, y: number) => samplePlanetTerrain(prime, runwayDirection(frame, x, y));

describe('Aurelia Prime coastal terrain', () => {
  it('keeps the port and both glide paths clear of the new ridges', () => {
    const deck = prime.radius + starportElevation(prime) * prime.terrainAmplitude;
    expect(sample(0, -2000).collisionRadius).toBeCloseTo(deck);
    for (let x = -6500; x <= 9000; x += 125) {
      for (const y of [-70, 0, 70]) {
        const ground = sample(x, y);
        expect(ground.collisionRadius).toBeLessThanOrEqual(deck + .01);
        if (x >= -3300 && x <= 2050) expect(ground.collisionRadius).toBeCloseTo(deck);
      }
    }
  });

  it('places both channels below sea level and keeps water contact at the surface', () => {
    for (const channel of [sample(0, -4090), sample(5730, 0)]) {
      expect(channel.isOcean).toBe(true);
      expect(channel.collisionRadius).toBe(prime.radius + prime.seaLevel);
      expect(channel.surfaceRadius).toBeLessThan(channel.collisionRadius - 20);
    }
  });

  it('separates the green lowlands from high snowfields', () => {
    const [r, g, b] = sample(0, 120).color;
    expect(g).toBeGreaterThan(Math.max(r, b));
    // The peak location can move when the ridgeline changes.
    for (const flank of [-1, 1]) {
      let snowfields = 0;
      for (let x = -3500; x <= 3500; x += 350) {
        for (let y = 6000; y <= 10500; y += 500) {
          const ridge = sample(x, y * flank);
          if (ridge.surfaceRadius - prime.radius > 1700 && ridge.color[2] > .7) snowfields++;
        }
      }
      expect(snowfields).toBeGreaterThan(10);
    }
  });
});
