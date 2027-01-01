import { describe, expect, it } from 'vitest';
import { BLOCK_SHIP_PRESETS, placeBlockOnBlueprint } from '../core/blockShip.ts';
import { Airframe } from './airframe.ts';
import { atmosphereAt, dynamicPressure, WING_LIMIT } from './atmosphere.ts';
import { ThrustLayout } from './thrust.ts';
import { PHYSICS_CONSTANTS as P, SHIP_CONSTANTS as S } from '../core/constants.ts';
import { RUNWAY, runwayCoordinates, runwayDirection, runwayFrame } from '../core/runway.ts';
import { samplePlanetTerrain } from '../core/terrainMath.ts';
import type { FlightInput, Vec3 } from '../core/types.ts';
import { GALAXY_WORLDS, getPlanetById } from '../data/galaxy.ts';
import { ballisticTerminalSpeed, FlightController } from './flightController.ts';
import {
  add, computeOrbitElements, createCircularOrbitState, createLandedState, dot, FORWARD,
  length, multiply, orbitNodeState, rotate, sampleOrbitPath, sampleSurfaceNormal, scale, unit, UP,
} from './orbitalMath.ts';
import { OrbitalTraffic } from './orbitalTraffic.ts';

const home = getPlanetById('aurelia-prime');
const moon = getPlanetById('selene-iv');
const neutral: FlightInput = {
  pitch: 0, yaw: 0, roll: 0, throttleDelta: 0, setThrottle: null,
  vtolBoost: false, vtolDescend: false, retroBrake: false, toggleWings: false, toggleAirbrake: false, toggleGear: false, toggleHoverAssist: false,
  toggleAutoLand: false, cycleSAS: false, setSAS: null, timeWarpDelta: 0, cycleCamera: false,
  toggleGalaxyMap: false, quickOrbitAssist: false, toggleDocking: false,
};

describe('static pressure and aerodynamic load', () => {
  it('separates ambient pressure at rest from the load due to airspeed', () => {
    const ship = new FlightController(home).getShipState();
    expect(ship.staticPressure).toBeGreaterThan(90_000);
    expect(ship.dynamicPressure).toBe(0);
    const surface = atmosphereAt(home, 0);
    expect(surface.pressure).toBeCloseTo(surface.rho * 287 * surface.temperature);
    expect(dynamicPressure(surface.rho, 200)).toBe(4 * dynamicPressure(surface.rho, 100));
    const high = atmosphereAt(home, home.atmosphereScaleHeight);
    expect(high.pressure).toBeLessThan(surface.pressure);
    expect(high.efficiency).toBeGreaterThan(surface.efficiency);
    expect(high.temperature).toBeLessThan(surface.temperature);
    const hot = atmosphereAt(getPlanetById('pyros-forge'), 0);
    expect(hot.gas).not.toBe(surface.gas);
    expect(hot.pressure).toBeGreaterThan(surface.pressure);
    expect(atmosphereAt(home, home.atmosphereHeight)).toEqual(atmosphereAt(moon, 0));
    expect(atmosphereAt(moon, 0)).toMatchObject({ pressure: 0, rho: 0, efficiency: 1 });
  });

  it('spends more propellant for the same burn in dense air', () => {
    const burn = (altitude: number) => {
      const f = new FlightController(home);
      Object.assign(f['ship'], { landed: false, position: scale(UP, home.radius + altitude), sasMode: 'OFF' });
      f.step(0.2, { ...neutral, setThrottle: 1 });
      return 1 - f.getShipState().fuel;
    };
    const vacuum = burn(150000);
    expect(burn(500) / vacuum).toBeCloseTo(1 / atmosphereAt(home, 500).efficiency, 3);
  });
});

describe('engine layout and thrust moments', () => {
  const base = BLOCK_SHIP_PRESETS.find(p => p.id === 'starter-core')!.create();
  const cg = { x: 0, y: 0, z: 0 };
  const right = { id: 'right', type: 'engine-main', x: 1, y: 0, z: 2, rotY: 0 } as const;
  const left = { ...right, id: 'left', x: -1 };
  const pod = { ...right, type: 'engine-trunnion', z: 0 } as const;

  it('centers paired engines and trims an offset CG without changing net power', () => {
    const layout = new ThrustLayout({ ...base, blocks: [left, right] });
    expect(layout.solve(cg, 50, 0, 0).offset).toBe(0);
    const shifted = { ...cg, x: 0.2 };
    const raw = layout.solve(shifted, 50, 0, 0);
    const trimmed = layout.solve(shifted, 50, 0, 0, true);
    expect(raw.offset).toBeCloseTo(0.2);
    expect(trimmed.offset).toBeCloseTo(0);
    expect(trimmed.force.z).toBeCloseTo(raw.force.z);
    expect(layout.solve(cg, 0, 0, 0).center).toBeNull();
  });

  it('uses each bearing, including mixed thrust, reversed jets and pure couples', () => {
    const layout = new ThrustLayout({ ...base, blocks: [left, pod] });
    const mix = layout.solve(cg, 10, 5, Math.PI / 2);
    expect(mix.force.y).toBeCloseTo(5);
    expect(mix.force.z).toBeCloseTo(-10);
    expect(mix.moment.z).toBeCloseTo(5 * (1.6 + 1.06));
    expect(mix.moment.y).toBeCloseTo(-16);
    expect(layout.solve(cg, 0, 5, Math.PI).force.z).toBeCloseTo(5);
    const opposing = new ThrustLayout({ ...base, blocks: [left, { ...right, rotY: 2 }] });
    const couple = opposing.solve(cg, 10, 0, 0);
    expect(couple.center).toBeNull();
    expect(couple.moment.y).toBeCloseTo(-16);
  });

  it('turns under asymmetric power in vacuum and uses RCS to hold attitude with SAS', () => {
    const run = (assist: boolean, x: number, y: number) => {
      const f = new FlightController(home);
      const bp = placeBlockOnBlueprint(base, 'engine-main', x, y, 2, 0, false)!;
      f.setBlockBlueprint(bp);
      f.insertIntoQuickOrbit();
      f.step(0.1, { ...neutral, setSAS: assist ? 'STAB' : 'OFF', setThrottle: 1 });
      return f.getShipState();
    };
    const free = run(false, 1, 0);
    expect(free.thrustOffset).toBeGreaterThan(0.1);
    expect(free.angularVelocity.y).toBeGreaterThan(0);
    expect(run(false, -1, 0).angularVelocity.y).toBeLessThan(0);
    expect(run(false, 0, 1).angularVelocity.x).toBeLessThan(0);
    const held = run(true, 1, 0);
    expect(length(held.angularVelocity)).toBeLessThan(1e-6);
    expect(length(held.rcsThrust)).toBeGreaterThan(0);
  });
});

describe('two-body mechanics', () => {
  it.each([
    [home, 150_000, 2.170], [moon, 55_000, 0.650], [getPlanetById('kronos-major'), 450_000, 4.569],
  ] as const)('places $name in a scaled circular orbit', (planet, altitude, speed) => {
    const { position, velocity } = createCircularOrbitState(planet);
    expect(length(position) - planet.radius).toBe(altitude);
    expect(length(velocity) / 1_000).toBeCloseTo(speed, 3);
    expect(computeOrbitElements(position, velocity, planet).isStableOrbit).toBe(true);
  });

  it.each([[home, 64_400], [moon, 4_600]] as const)('checks periapsis clearance on $name', (planet, threshold) => {
    for (const delta of [-1, 1]) {
      const { position, velocity } = createCircularOrbitState(planet, threshold + delta);
      expect(computeOrbitElements(position, velocity, planet).isStableOrbit).toBe(delta > 0);
    }
  });

  it('gives the exact speed, energy, apsides and attitude for an inclined circular orbit', () => {
    const { position, velocity, orientation } = createCircularOrbitState(home, undefined, 0.73);
    const r = home.radius + 150_000;
    const orbit = computeOrbitElements(position, velocity, home);
    expect(orbit.valid && orbit.isStableOrbit).toBe(true);
    expect(orbit.specificEnergy).toBeCloseTo(-home.mu / (2 * r), 9);
    expect(orbit.eccentricity).toBeLessThan(1e-12);
    expect(orbit.semiMajorAxis).toBeCloseTo(r, 9);
    expect(orbit.periapsisRadius).toBeCloseTo(r, 9);
    expect(orbit.apoapsisRadius).toBeCloseTo(r, 9);
    expect(orbit.inclination).toBeCloseTo(0.73, 12);
    expect(orbit.circularSpeed).toBeCloseTo(length(velocity), 12);
    expect(orbit.escapeSpeed).toBeCloseTo(Math.SQRT2 * length(velocity), 12);
    expect(orbit.period).toBeCloseTo(2 * Math.PI * Math.sqrt(r ** 3 / home.mu), 10);
    expect(dot(rotate(orientation, FORWARD), unit(velocity))).toBeCloseTo(1, 12);
    expect(dot(rotate(orientation, UP), unit(position))).toBeCloseTo(1, 12);
    const path = sampleOrbitPath(position, velocity, home);
    expect(path).toMatchObject({ impactPoint: null, atmoEntryPoint: null });
    expect(path.points).toHaveLength(161);
    expect(path.points[0]).toEqual(path.points[160]);
    for (const point of path.points) {
      expect(length(point)).toBeCloseTo(r, 9);
      expect(dot(point, unit(orbit.angularMomentum))).toBeCloseTo(0, 9);
    }
  });

  it('recovers apsidal positions and times on an eccentric ellipse at E = pi/2', () => {
    const a = 1_000_000;
    const e = 0.25;
    const position = { x: -a * e, y: 0, z: -a * Math.sqrt(1 - e ** 2) };
    const velocity = { x: -Math.sqrt(home.mu / a), y: 0, z: 0 };
    const orbit = computeOrbitElements(position, velocity, home);
    expect(orbit.eccentricity).toBeCloseTo(e, 12);
    expect(orbit.periapsisPoint?.x).toBeCloseTo(a * (1 - e), 9);
    expect(orbit.apoapsisPoint?.x).toBeCloseTo(-a * (1 + e), 9);
    expect(orbit.trueAnomaly).toBeCloseTo(Math.acos(-e), 12);
    const n = Math.sqrt(home.mu / a ** 3);
    expect(orbit.timeToApoapsis).toBeCloseTo((Math.PI / 2 + e) / n, 10);
    expect(orbit.timeToPeriapsis).toBeCloseTo((3 * Math.PI / 2 + e) / n, 10);
    const node = orbitNodeState(position, orbit, orbit.apoapsisPoint!, home)!;
    expect(node.timeToNode).toBeCloseTo(orbit.timeToApoapsis, 9);
    expect(length(node.velocity)).toBeCloseTo(Math.sqrt(home.mu * (2 / orbit.apoapsisRadius - 1 / a)), 9);
    const again = orbitNodeState(orbit.apoapsisPoint!, computeOrbitElements(node.position, node.velocity, home), position, home)!;
    expect(again.timeToNode).toBeCloseTo(orbit.period - orbit.timeToApoapsis, 9);
    expect(length(add(again.velocity, scale(velocity, -1)))).toBeLessThan(1e-8);
  });

  it.each([1, 1.3])('limits open paths to the visible branch at %s times escape speed', (factor) => {
    const { position } = createCircularOrbitState(home);
    const v = Math.sqrt(2 * home.mu / length(position)) * factor;
    const velocity = { x: v * 0.6, y: 0, z: -v * 0.8 };
    const orbit = computeOrbitElements(position, velocity, home);
    expect(orbit.isBound).toBe(false);
    expect(orbit.apoapsisRadius).toBe(Infinity);
    expect(orbit.period).toBe(Infinity);
    expect(orbit.timeToApoapsis).toBeNaN();
    expect(orbit.timeToPeriapsis).toBeLessThan(0);
    expect(orbit.apoapsisPoint).toBeNull();
    expect(orbit.periapsisPoint).toBeNull();
    const path = sampleOrbitPath(position, velocity, home, 60);
    expect(path.isEscape).toBe(true);
    expect(path.points[30].x).toBeCloseTo(position.x, 8);
    expect(Math.max(...path.points.map(length))).toBeCloseTo(home.radius * 8, 7);
    expect(orbitNodeState(position, orbit, path.points[29], home)).toBeNull();
    expect(orbitNodeState(position, orbit, path.points[31], home)!.timeToNode).toBeGreaterThan(0);
  });

  it('keeps vertical trajectories finite at rest, on ascent and in free fall', () => {
    const position = { x: 0, y: home.radius + 50, z: 0 };
    for (const speed of [0, 8, -40, 300]) {
      const velocity = scale(UP, speed);
      const orbit = computeOrbitElements(position, velocity, home);
      expect(orbit.valid).toBe(false);
      expect(orbit.periapsisPoint).toBeNull();
      expect(orbit.apoapsisPoint).toBeNull();
      if (orbit.isBound) expect(orbit.apoapsisRadius).toBeCloseTo(2 * orbit.semiMajorAxis, 9);
      const path = sampleOrbitPath(position, velocity, home);
      expect(path.impactsSurface).toBe(true);
      expect(path.points.length).toBeGreaterThan(1);
      expect(path.points.every((v: Vec3) => Number.isFinite(length(v)))).toBe(true);
    }
  });

  it('finds the first descending atmospheric and terrain crossings after de-orbit', () => {
    const { position, velocity } = createCircularOrbitState(home, 150_000, 0.35);
    const slower = scale(velocity, 0.8);
    const orbit = computeOrbitElements(position, slower, home);
    const path = sampleOrbitPath(position, slower, home, 16);
    const entry = path.atmoEntryPoint!;
    const impact = path.impactPoint!;
    expect(path.impactsSurface).toBe(true);
    expect(length(entry)).toBeCloseTo(home.radius + home.atmosphereHeight, 6);
    expect(length(impact)).toBeCloseTo(samplePlanetTerrain(home, impact).collisionRadius, 6);
    expect(dot(unit(position), unit(entry))).toBeGreaterThan(dot(unit(position), unit(impact)));
    for (const pt of [entry, impact]) {
      expect(dot(pt, velocity)).toBeGreaterThan(0);
      expect(dot(pt, unit(orbit.angularMomentum))).toBeCloseTo(0, 8);
      expect(length(pt) + dot(orbit.eccentricityVec, pt)).toBeCloseTo(orbit.semiLatusRectum, 1);
    }
  });

  it('predicts future ballistic impacts, excluding an outbound escape and already entered air', () => {
    const pos = scale(home.launchpadDir, home.radius + 150_000);
    const falling = sampleOrbitPath(pos, scale(home.launchpadDir, -10), home);
    expect(length(falling.atmoEntryPoint!)).toBeCloseTo(home.radius + home.atmosphereHeight, 6);
    expect(length(falling.impactPoint!)).toBeCloseTo(samplePlanetTerrain(home, pos).collisionRadius, 2);
    const steep = sampleOrbitPath(pos, add(scale(home.launchpadDir, -500), scale(FORWARD, 25)), home, 16);
    expect(length(steep.atmoEntryPoint!)).toBeCloseTo(home.radius + home.atmosphereHeight, 6);
    expect(steep.points.at(-1)).toEqual(steep.impactPoint);
    expect(length(steep.impactPoint!)).toBeCloseTo(samplePlanetTerrain(home, steep.impactPoint!).collisionRadius, 6);
    const inside = sampleOrbitPath(scale(home.launchpadDir, home.radius + 2_000), scale(UP, 0), home);
    expect(inside.atmoEntryPoint).toBeNull();
    expect(inside.impactPoint).not.toBeNull();
    for (const lateral of [0, 70]) {
      const outbound = sampleOrbitPath(scale(UP, home.radius + 90_000), { x: lateral, y: 3_500, z: 0 }, home);
      expect(outbound).toMatchObject({ isEscape: true, impactsSurface: false, atmoEntryPoint: null, impactPoint: null });
    }
  });

  it('distinguishes an atmospheric skim from an inbound hyperbolic impact', () => {
    const { position, velocity } = createCircularOrbitState(home, 150_000);
    const periapsis = home.radius + 40_000;
    const skim = sampleOrbitPath(position, scale(velocity, Math.sqrt(2 * periapsis / (length(position) + periapsis))), home);
    expect(length(skim.atmoEntryPoint!)).toBeCloseTo(home.radius + home.atmosphereHeight, 6);
    expect(skim.impactPoint).toBeNull();
    const inbound = sampleOrbitPath(position, { x: -3_400, y: 0, z: -850 }, home);
    expect(inbound.isEscape).toBe(true);
    expect(inbound.atmoEntryPoint!.z).toBeLessThan(0);
    expect(inbound.impactPoint!.z).toBeLessThan(inbound.atmoEntryPoint!.z);
    expect(length(inbound.impactPoint!)).toBeCloseTo(samplePlanetTerrain(home, inbound.impactPoint!).collisionRadius, 6);
  });

  it('keeps radius and energy stable throughout three full orbits at 1000x', () => {
    const flight = new FlightController(home);
    flight.step(1, { ...neutral, vtolBoost: true });
    flight.insertIntoQuickOrbit();
    expect(flight.getShipState().altitudeASL).toBeCloseTo(150_000);
    flight.setTimeWarpIndex(8);
    expect(flight.getTimeWarp()).toBe(1000);
    const start = flight.getOrbitElements();
    const fuel = flight.getShipState().fuel;
    const r = start.semiMajorAxis;
    let maxError = 0;
    for (let i = 0; i < 360; i++) {
      flight.step(start.period / (120 * 1000), neutral);
      maxError = Math.max(maxError, Math.abs(length(flight.getShipState().position) / r - 1));
    }
    expect(maxError).toBeLessThan(0.0001);
    expect(length(flight.getShipState().position)).toBeCloseTo(r, 4);
    expect(flight.getOrbitElements().specificEnergy).toBeCloseTo(start.specificEnergy, 6);
    expect(flight.getShipState().fuel).toBe(fuel);
  });

  it('releases PROGRADE lock into STAB on manual steering and reshapes orbit under thrust', () => {
    const flight = new FlightController(home);
    flight.insertIntoQuickOrbit();
    flight.step(0.1, { ...neutral, setSAS: 'PROGRADE' });
    expect(flight.getShipState().sasMode).toBe('PROGRADE');

    // Steer off-prograde manually (yaw toward normal/anti-normal)
    const startNose = rotate(flight.getShipState().orientation, FORWARD);
    flight.step(0.6, { ...neutral, yaw: 1 });
    expect(flight.getShipState().sasMode).toBe('STAB');

    // Release stick and verify attitude holds instead of snapping back to PROGRADE
    flight.step(2.0, neutral);
    const heldNose = rotate(flight.getShipState().orientation, FORWARD);
    expect(dot(heldNose, startNose)).toBeLessThan(0.85);

    // Burn along the new manual attitude and verify orbit elements actually change
    const before = flight.getOrbitElements();
    flight.step(2.0, { ...neutral, setThrottle: 1 });
    const after = flight.getOrbitElements();
    expect(Math.abs(after.inclination - before.inclination) + Math.abs(after.eccentricity - before.eccentricity))
      .toBeGreaterThan(0.05);
  });

  it('preserves altitude, attitude, and orbital plane when circularizing in space', () => {
    const flight = new FlightController(home);
    flight.insertIntoQuickOrbit();
    // Climb to a higher altitude and steer to a custom attitude
    flight.step(2.5, { ...neutral, setThrottle: 1 });
    flight.step(12, { ...neutral, setThrottle: 0 });
    flight.step(0.4, { ...neutral, pitch: 0.8 });
    const beforeShip = flight.getShipState();
    const beforeAlt = beforeShip.altitudeASL;
    const beforeNose = rotate(beforeShip.orientation, FORWARD);
    expect(beforeAlt).toBeGreaterThan(156_000);

    flight.insertIntoQuickOrbit();
    const afterShip = flight.getShipState();
    const afterOrbit = flight.getOrbitElements();
    expect(afterShip.altitudeASL).toBeCloseTo(beforeAlt, 3);
    expect(dot(rotate(afterShip.orientation, FORWARD), beforeNose)).toBeCloseTo(1, 6);
    expect(afterOrbit.eccentricity).toBeLessThan(1e-10);
    expect(afterShip.sasMode).toBe('STAB');
  });

  it.each(['NORMAL', 'ANTI_NORMAL'] as const)('changes inclination during a %s burn', mode => {
    const flight = new FlightController(home);
    flight.insertIntoQuickOrbit();
    flight.step(4, { ...neutral, setSAS: mode });
    const before = flight.getOrbitElements();
    const nose = rotate(flight.getShipState().orientation, FORWARD);
    const sign = mode === 'NORMAL' ? 1 : -1;
    expect(dot(nose, unit(before.angularMomentum)) * sign).toBeGreaterThan(0.999);
    flight.step(0.75, { ...neutral, setThrottle: 1 });
    expect(Math.abs(flight.getOrbitElements().inclination - before.inclination)).toBeGreaterThan(0.01);
    flight.step(0.1, { ...neutral, roll: 1 });
    expect(flight.getShipState().sasMode).toBe('STAB');
  });

  it.each(['RADIAL_IN', 'RADIAL_OUT'] as const)('changes eccentricity during a %s burn', mode => {
    const flight = new FlightController(home);
    flight.insertIntoQuickOrbit();
    flight.step(4, { ...neutral, setSAS: mode });
    const s = flight.getShipState();
    const sign = mode === 'RADIAL_OUT' ? 1 : -1;
    expect(dot(rotate(s.orientation, FORWARD), unit(s.position)) * sign).toBeGreaterThan(0.999);
    flight.step(0.75, { ...neutral, setThrottle: 1 });
    expect(flight.getOrbitElements().eccentricity).toBeCloseTo(0.75 * S.MAIN_ENGINE_ACCEL / s.speed, 4);
    expect(flight.getShipState().verticalSpeed * sign).toBeGreaterThan(15);
    flight.step(0.1, { ...neutral, yaw: 1 });
    expect(flight.getShipState().sasMode).toBe('STAB');
  });
});

describe('flight, guidance and surface contact', () => {
  it('keeps oceans and gas decks radial and resolves outward terrain normals on land', () => {
    for (const p of [home, getPlanetById('kronos-major')]) {
      expect(sampleSurfaceNormal(p, UP)).toMatchObject({ normal: UP, slopeDeg: 0, groundRadius: p.radius });
    }
    const slope = sampleSurfaceNormal(moon, FORWARD);
    expect(length(slope.normal)).toBeCloseTo(1, 10);
    expect(slope.slopeDeg).toBeGreaterThan(0);
    expect(dot(slope.normal, FORWARD)).toBeCloseTo(Math.cos(slope.slopeDeg * Math.PI / 180), 10);
  });

  it('keeps surface level through yaw and releases it on pitch', () => {
    const flight = new FlightController(home);
    flight.step(2, { ...neutral, vtolBoost: true, yaw: 1 });
    const level = flight.getShipState();
    expect(level.sasMode).toBe('SURFACE_LEVEL');
    expect(dot(rotate(level.orientation, UP), unit(level.position))).toBeGreaterThan(0.999);
    flight.step(0.1, { ...neutral, pitch: 0.5 });
    expect(flight.getShipState().sasMode).toBe('STAB');
  });

  it('brakes horizontal drift while hovering with the main engine idle', () => {
    const flight = new FlightController(moon);
    flight.step(3, { ...neutral, vtolBoost: true, toggleHoverAssist: true });
    // With no downward thruster, allow the moon's weak gravity to arrest the climb.
    flight.step(9, neutral);
    expect(Math.abs(flight.getShipState().verticalSpeed)).toBeLessThan(0.01);
    flight.step(1, { ...neutral, setThrottle: 1 });
    const initial = flight.getShipState().horizontalSpeed;
    expect(initial).toBeGreaterThan(25);
    flight.step(0.5, { ...neutral, setThrottle: 0 });
    expect(flight.getShipState().horizontalSpeed).toBeCloseTo(initial - S.LATERAL_BRAKE_ACCEL * 0.5, 0);
    flight.step(7, neutral);
    expect(flight.getShipState().horizontalSpeed).toBeLessThan(0.01);
    expect(Math.abs(flight.getShipState().verticalSpeed)).toBeLessThan(0.01);
  });

  it('brakes, deploys gear, and lands flush on a slope from 250 m with substantial drift', () => {
    const flight = new FlightController(home);
    flight.step(17.45, { ...neutral, toggleHoverAssist: true, vtolBoost: true });
    flight.step(4, { ...neutral, toggleGear: true });
    flight.step(1.5, { ...neutral, setThrottle: 1 });
    const initial = flight.getShipState();
    expect(initial.altitudeAGL).toBeGreaterThan(240);
    expect(initial.altitudeAGL).toBeLessThan(260);
    expect(initial.horizontalSpeed).toBeGreaterThan(40);
    flight.step(1, { ...neutral, toggleAutoLand: true, setThrottle: 0.1 });
    expect(flight.getShipState()).toMatchObject({ autoLandAssist: true, gearDeployed: false });
    expect(['TRAJECTORY', 'BRAKING']).toContain(flight.getShipState().landingStage);
    for (let i = 0; i < 160 && flight.getShipState().landingStage !== 'FINAL_VERTICAL'; i++) {
      flight.step(0.1, neutral);
    }
    const descent = flight.getShipState();
    expect(descent.landingStage).toBe('FINAL_VERTICAL');
    expect(descent.altitudeAGL).toBeGreaterThan(20);
    expect(descent.altitudeAGL).toBeLessThanOrEqual(25);
    expect(descent.gearDeployed).toBe(true);
    flight.step(3, neutral);
    const vertical = flight.getShipState();
    expect(vertical.gearProgress).toBe(1);
    expect(vertical.horizontalSpeed).toBeLessThan(2);
    const g = home.mu / length(vertical.position) ** 2;
    expect(vertical.suicideBurnAltitude).toBeCloseTo(vertical.verticalSpeed ** 2 / (2 * (S.VTOL_ACCEL - g)));
    expect(vertical.dynamicPressure).toBeCloseTo(0.5 * vertical.atmosphericDensity * vertical.speed ** 2);
    expect(vertical.twr).toBeCloseTo(S.MAIN_ENGINE_ACCEL / g);
    expect(vertical.orbitalDeltaV).toBeCloseTo(vertical.fuel / S.FUEL_BURN_RATE * S.MAIN_ENGINE_ACCEL);
    for (let i = 0; i < 200 && flight.getShipState().altitudeAGL > 15; i++) flight.step(0.1, neutral);
    const final = flight.getShipState();
    expect(final.altitudeAGL).toBeGreaterThan(14);
    expect(final.altitudeAGL).toBeLessThanOrEqual(15);
    expect(final.verticalSpeed).toBeGreaterThan(-2.5);
    const landing = flight.step(30, neutral);
    const s = flight.getShipState();
    expect(landing.justLanded).toBe(true);
    expect(landing.touchdownSpeed).toBeGreaterThan(0);
    expect(landing.touchdownSpeed).toBeLessThan(4);
    expect(landing.statusEvent).toContain('PRECISION LANDING');
    expect(s).toMatchObject({ landed: true, autoLandAssist: false, landingScore: 'PRECISION LANDING' });
    expect(s.terrainSlopeDeg).toBeGreaterThan(0);
    expect(dot(rotate(s.orientation, UP), s.surfaceNormal)).toBeCloseTo(1, 9);
    flight.step(0.2, { ...neutral, vtolBoost: true });
    expect(flight.getShipState().altitudeAGL).toBeGreaterThan(0);
  });

  it('gives Launchpad Alpha priority over a precision score', () => {
    const flight = new FlightController(home);
    flight.step(2, { ...neutral, vtolBoost: true });
    const result = flight.step(40, { ...neutral, toggleAutoLand: true });
    expect(result.touchdownSpeed).toBeCloseTo(2, 1);
    expect(result.statusEvent).toContain('STARPORT PAD TOUCHDOWN');
    expect(flight.getShipState().landingScore).toBe('STARPORT PAD TOUCHDOWN');
    expect(flight.getShipState().distanceToPad).toBeCloseTo(S.GEAR_HEIGHT);
  });

  it('guards landing availability, forces real time and yields to either pilot override', () => {
    const gas = new FlightController(getPlanetById('kronos-major'));
    const engage = { ...neutral, toggleAutoLand: true };
    expect(gas.step(0, engage).statusEvent).toContain('gas giant');
    expect(gas.getShipState().distanceToPad).toBe(Infinity);
    const flight = new FlightController(home);
    expect(flight.step(0, engage).statusEvent).toContain('landed');
    for (const override of [{ setThrottle: 0.2 }, { vtolBoost: true }]) {
      flight.insertIntoQuickOrbit();
      flight.setTimeWarpIndex(5);
      flight.step(0, engage);
      expect(flight.getShipState().autoLandAssist).toBe(true);
      expect(flight.getTimeWarp()).toBe(1);
      flight.step(0.1, { ...neutral, ...override });
      expect(flight.getShipState().autoLandAssist).toBe(false);
    }
  });

  it('starts level on the pad and lifts off with dorsal thrust', () => {
    const pad = createLandedState(home);
    const terrain = samplePlanetTerrain(home, home.launchpadDir);
    expect(length(pad.position)).toBeCloseTo(terrain.collisionRadius + S.GEAR_HEIGHT, 8);
    expect(dot(rotate(pad.orientation, UP), home.launchpadDir)).toBeCloseTo(1, 12);
    expect(dot(rotate(pad.orientation, FORWARD), home.launchpadDir)).toBeCloseTo(0, 12);
    const flight = new FlightController(home);
    expect(flight.getShipState().landed).toBe(true);
    flight.step(1, { ...neutral, vtolBoost: true, timeWarpDelta: 4 });
    const s = flight.getShipState();
    expect(s.landed).toBe(false);
    expect(s.altitudeAGL).toBeGreaterThan(6);
    expect(s.verticalSpeed).toBeGreaterThan(12);
    expect(s.fuel).toBeLessThan(1);
    expect(s.flightPhase).toBe('ATMOSPHERIC');
    expect(flight.getTimeWarp()).toBe(1);
  });

  it('checks VTOL clearance or stable gas giant insertion across the entire catalog', () => {
    const failed = GALAXY_WORLDS.filter(planet => {
      const flight = new FlightController(planet);
      if (!planet.landable) return !flight.getOrbitElements().isStableOrbit;
      flight.step(0.1, { ...neutral, vtolBoost: true });
      return !(flight.getShipState().altitudeAGL > 0);
    });
    expect(failed.map(p => p.id)).toEqual([]);
  });

  it('holds altitude, descends at 5 m/s, auto-deploys gear and reports one touchdown', () => {
    const flight = new FlightController(home);
    flight.step(2, { ...neutral, vtolBoost: true, toggleHoverAssist: true });
    expect(flight.getShipState().verticalSpeed).toBeCloseTo(14, 0);
    flight.step(4, { ...neutral, toggleGear: true });
    expect(flight.getShipState().gearProgress).toBe(0);
    expect(Math.abs(flight.getShipState().verticalSpeed)).toBeLessThan(0.01);
    const landing = flight.step(10, { ...neutral, vtolDescend: true });
    expect(landing.justLanded).toBe(true);
    expect(landing.touchdownSpeed).toBeCloseTo(5, 1);
    expect(landing.statusEvent).toContain('Gear auto-deployed');
    expect(flight.step(1, neutral).justLanded).toBe(false);
    expect(flight.getShipState()).toMatchObject({
      landed: true, gearDeployed: true, gearProgress: 1, fuel: 1, speed: 0,
      lastTouchdownSpeed: landing.touchdownSpeed,
    });
    expect(flight.getShipState().altitudeAGL).toBeCloseTo(0, 9);
  });

  it('aligns the nose outward and launches under main thrust alone', () => {
    const flight = new FlightController(moon);
    flight.step(3, { ...neutral, setSAS: 'RADIAL_OUT' });
    const pad = flight.getShipState();
    expect(dot(rotate(pad.orientation, FORWARD), unit(pad.position))).toBeGreaterThan(0.999);
    flight.step(1, { ...neutral, setThrottle: 1 });
    expect(flight.getShipState().verticalSpeed).toBeGreaterThan(24);
    expect(flight.getJumpState().blockedReason).toContain('orbital clearance');
  });

  it('retains manual rates in OFF and damps all three local axes in STAB', () => {
    const flight = new FlightController(home);
    flight.insertIntoQuickOrbit();
    flight.step(1, { ...neutral, setSAS: 'OFF', pitch: 0.4, yaw: -0.6, roll: 0.25 });
    flight.step(0.25, neutral);
    const { angularVelocity } = flight.getShipState();
    expect(angularVelocity.x).toBeGreaterThan(0.5);
    expect(angularVelocity.y).toBeLessThan(-0.8);
    expect(angularVelocity.z).toBeGreaterThan(0.3);
    flight.step(2, { ...neutral, cycleSAS: true });
    const s = flight.getShipState();
    expect(s.sasMode).toBe('STAB');
    expect(length(s.angularVelocity)).toBeLessThan(1e-6);
    expect(dot(s.orientation, s.orientation) + s.orientation.w ** 2).toBeCloseTo(1, 12);
  });

  it('absorbs a hard impact and permits an immediate second launch', () => {
    const flight = new FlightController(home);
    flight.step(1.5, { ...neutral, vtolBoost: true });
    const landing = flight.step(10, neutral);
    expect(landing.touchdownSpeed).toBeGreaterThan(S.SAFE_LANDING_SPEED);
    expect(landing.statusEvent).toContain('Hard landing');
    expect(flight.getShipState().landed).toBe(true);
    flight.step(0.2, { ...neutral, vtolBoost: true });
    expect(flight.getShipState().altitudeAGL).toBeGreaterThan(0);
  });

  it('cuts warp on a burn and during atmospheric entry, then rebounds from a gas giant', () => {
    const gas = getPlanetById('kronos-major');
    const flight = new FlightController(gas);
    flight.step(5, { ...neutral, setSAS: 'RETROGRADE' });
    flight.setTimeWarpIndex(6);
    flight.step(5, { ...neutral, setThrottle: 1 });
    expect(flight.getTimeWarp()).toBe(1);
    flight.step(0, { ...neutral, setThrottle: 0 });
    flight.setTimeWarpIndex(8);
    expect(flight.getTimeWarp()).toBe(1000);
    flight.step(1, neutral);
    expect(flight.getTimeWarp()).toBe(1);
    expect(flight.getShipState().reentryHeat).toBeGreaterThan(0);
    expect(flight.step(260, neutral).statusEvent).toContain('Crush warning');
    expect(flight.getShipState().landed).toBe(false);
    expect(length(flight.getShipState().position)).toBeGreaterThan(gas.radius);
  });
});

describe('Space Jump', () => {
  it.each([home, moon])('requires 15 km above atmosphere or terrain on $name', planet => {
    const flight = new FlightController(planet);
    const destination = planet === home ? moon.id : home.id;
    for (let i = 0; i < 100; i++) {
      flight.step(1, { ...neutral, vtolBoost: true });
      const s = flight.getShipState();
      const clearance = planet.hasAtmosphere ? s.altitudeASL - planet.atmosphereHeight : s.altitudeAGL;
      expect(flight.canInitiateJump(destination).ok).toBe(clearance >= 15_000);
      if (clearance >= 15_000) return;
    }
    throw new Error('Failed to reach jump clearance');
  });

  it('charges for three full seconds before the tunnel opens', () => {
    const flight = new FlightController(home);
    flight.insertIntoQuickOrbit();
    flight.step(2, neutral);
    flight.initiateJump(moon.id);
    flight.step(2.999, neutral);
    expect(flight.getJumpState().phase).toBe('CHARGING');
    expect(flight.getJumpState().tunnelIntensity).toBeCloseTo(0.42, 6);
    flight.step(0.001, neutral);
    expect(flight.getJumpState()).toMatchObject({ phase: 'JUMPING', tunnelIntensity: 1 });
  });

  it('requires clearance and validates destinations before charging', () => {
    const flight = new FlightController(home);
    expect(flight.initiateJump(moon.id).reason).toContain('Take off');
    flight.step(1, { ...neutral, vtolBoost: true });
    expect(flight.initiateJump(moon.id).reason).toContain('Climb above atmosphere');
    flight.insertIntoQuickOrbit();
    expect(flight.canInitiateJump('missing-world').ok).toBe(false);
    expect(flight.canInitiateJump(home.id).ok).toBe(false);
    expect(flight.canInitiateJump(moon.id)).toEqual({ ok: true, reason: null });
  });

  it('switches worlds exactly once on exit from the tunnel, then fades into circular orbit', () => {
    const flight = new FlightController(home);
    flight.insertIntoQuickOrbit();
    flight.setTimeWarpIndex(6);
    expect(flight.initiateJump(moon.id).ok).toBe(true);
    expect(flight.initiateJump('glaciem-reach').ok).toBe(false);
    expect(flight.getTimeWarp()).toBe(1);
    flight.step(P.JUMP_CHARGE_DURATION / 2, neutral);
    expect(flight.getJumpState()).toMatchObject({ phase: 'CHARGING', tunnelIntensity: 0.21 });
    flight.step(P.JUMP_CHARGE_DURATION / 2 + P.JUMP_TUNNEL_DURATION / 2, neutral);
    expect(flight.getJumpState()).toMatchObject({ phase: 'JUMPING', tunnelIntensity: 1 });
    expect(flight.getPlanet()).toBe(home);
    const transition = flight.step(P.JUMP_TUNNEL_DURATION / 2, neutral);
    expect(transition.justArrivedPlanet).toBe(moon);
    expect(flight.getPlanet()).toBe(moon);
    expect(flight.getJumpState().phase).toBe('ARRIVING');
    expect(flight.getShipState()).toMatchObject({
      landed: false, gearDeployed: false, throttle: 0, sasMode: 'STAB',
    });
    expect(flight.step(P.JUMP_ARRIVE_DURATION, neutral).justArrivedPlanet).toBeNull();
    expect(flight.getJumpState()).toMatchObject({ phase: 'IDLE', tunnelIntensity: 0, targetPlanetId: null });
    expect(flight.getOrbitElements().isStableOrbit).toBe(true);
    expect(flight.getOrbitElements().eccentricity).toBeLessThan(1e-12);
    expect(flight.getShipState().flightPhase).toBe('ORBIT');
    expect(flight.getStationState().distanceToShip).toBeCloseTo(1_500, 2);
  });
});

describe('vacuum and ground effects', () => {
  it('cuts warp below 2.5 km on an airless descent', () => {
    const flight = new FlightController(moon);
    const boost = { ...neutral, vtolBoost: true };
    flight.step(10.8, boost);
    expect(flight.getShipState().altitudeAGL).toBeLessThan(2_000);
    flight.step(0.4, boost);
    flight.step(0.01, neutral);
    expect(flight.getShipState().altitudeAGL).toBeGreaterThan(2_000);
    flight.setTimeWarpIndex(8);
    expect(flight.getTimeWarp()).toBe(1);
    flight.step(1.5, boost);
    flight.step(0.01, neutral);
    flight.setTimeWarpIndex(8);
    expect(flight.getTimeWarp()).toBe(1000);
    flight.step(0.5, neutral);
    expect(flight.getTimeWarp()).toBe(1);
    expect(flight.getShipState().altitudeAGL).toBeLessThan(2_500);
    expect(flight.getShipState().altitudeAGL).toBeGreaterThan(2_300);
  });

  it('deploys, reverses mid-sweep and folds the wings independently of the brakes', () => {
    const flight = new FlightController(home);
    const wings = { ...neutral, toggleWings: true };
    const brakes = { ...neutral, toggleAirbrake: true };
    expect(flight.getShipState().wingProgress).toBe(0);
    flight.step(0.75, wings);
    expect(flight.getShipState().wingProgress).toBeCloseTo(0.5);
    flight.step(0.25, wings);
    expect(flight.getShipState().wingProgress).toBeCloseTo(1 / 3);
    flight.step(0.6, brakes);
    expect(flight.getShipState()).toMatchObject({ wingProgress: 0, airbrakeProgress: 1 });
    flight.step(1.6, wings);
    expect(flight.getShipState()).toMatchObject({ wingProgress: 1, airbrakeProgress: 1 });
    flight.step(0.5, brakes);
    expect(flight.getShipState()).toMatchObject({ wingProgress: 1, airbrakeProgress: 0 });
  });

  it('stows flight surfaces for orbital ascent and leaves them folded in vacuum', () => {
    const flight = new FlightController(home);
    const deploy = { ...neutral, toggleWings: true, toggleAirbrake: true };
    flight.step(2, deploy);
    flight.step(2, { ...neutral, quickOrbitAssist: true });
    expect(flight.getShipState()).toMatchObject({ wingProgress: 0, airbrakeProgress: 0 });
    flight.insertIntoQuickOrbit();
    flight.step(2, deploy);
    expect(flight.getShipState()).toMatchObject({ wingsDeployed: false, airbrakeDeployed: false });
    const moonFlight = new FlightController(moon);
    moonFlight.step(2, deploy);
    expect(moonFlight.getShipState()).toMatchObject({ wingProgress: 0, airbrakeProgress: 0 });
  });

  it('swells under VTOL thrust, fades at altitude and bursts again on contact', () => {
    const flight = new FlightController(home);
    expect(flight.getShipState().takeoffSmokeIntensity).toBe(0);
    flight.step(0.5, { ...neutral, vtolBoost: true });
    expect(flight.getShipState().takeoffSmokeIntensity).toBeGreaterThan(0.8);
    flight.step(4, { ...neutral, vtolBoost: true });
    flight.step(2, neutral);
    expect(flight.getShipState().altitudeAGL).toBeGreaterThan(85);
    expect(flight.getShipState().takeoffSmokeIntensity).toBeLessThan(0.01);
    for (let i = 0; i < 300 && !flight.getShipState().landed; i++) flight.step(0.1, neutral);
    expect(flight.getShipState().landed).toBe(true);
    flight.step(0.2, neutral);
    expect(flight.getShipState().takeoffSmokeIntensity).toBeGreaterThan(0.5);
    flight.step(4, neutral);
    expect(flight.getShipState().takeoffSmokeIntensity).toBeLessThan(0.01);
  });
});

describe('lifting-body flight', () => {
  // Rotate about the flight path before pitching, keeping slip zero even in a bank.
  function glide(degrees: number, speed = 175, bank = 0, altitude = 3_000) {
    const flight = new FlightController(home);
    const halfPitch = degrees * Math.PI / 360;
    const orientation = multiply(
      { x: 0, y: 0, z: Math.sin(bank / 2), w: Math.cos(bank / 2) },
      { x: Math.sin(halfPitch), y: 0, z: 0, w: Math.cos(halfPitch) },
    );
    Object.assign(flight['ship'], {
      landed: false, gearDeployed: false, sasMode: 'STAB', orientation,
      position: scale(UP, home.radius + altitude), velocity: scale(FORWARD, speed),
    });
    flight.step(0, neutral);
    return flight;
  }

  function wingTrial(x: number, z: number, assisted = false, altitude = 3000) {
    const core = BLOCK_SHIP_PRESETS.find((p) => p.id === 'starter-core')!.create();
    const bp = placeBlockOnBlueprint(core, 'wing-carrier', x || 2, 0, z, 0, x === 0)!;
    const flight = glide(8, 145, 0, altitude);
    flight.setBlockBlueprint(bp);
    Object.assign(flight['ship'], { wingsDeployed: true, wingProgress: 1, sasMode: assisted ? 'STAB' : 'OFF' });
    flight.step(0.25, neutral);
    return flight.getShipState();
  }

  it('records peak Q and reduces only exposed wing lift above the load limit', () => {
    const bp = BLOCK_SHIP_PRESETS[0].create();
    const flight = glide(0, 700);
    flight.setBlockBlueprint(bp);
    Object.assign(flight['ship'], { wingsDeployed: true, wingProgress: 1 });
    flight.step(0.5, neutral);
    const s = flight.getShipState();
    expect(s.peakDynamicPressure).toBeGreaterThan(WING_LIMIT);
    expect(s.peakDynamicPressure).toBeGreaterThan(s.dynamicPressure);
    expect(s.wingDamage).toBeGreaterThan(0);
    const model = new Airframe(bp);
    expect(model.sample(1, 1, 100, s.wingDamage).span).toBeLessThan(model.sample(1, 1, 100).span);
    flight.step(0.1, { ...neutral, toggleWings: true });
    expect(flight.getShipState().wingDamage).toBe(s.wingDamage);
  });

  it('moves the CG toward loaded tanks without moving the wing lift stations', () => {
    const core = BLOCK_SHIP_PRESETS.find((p) => p.id === 'starter-core')!.create();
    const model = new Airframe(core);
    const empty = model.sample(0, 1);
    const full = model.sample(1, 1);
    expect(full.massTons - empty.massTons).toBeCloseTo(2.5);
    expect(full.cg.z).toBeGreaterThan(empty.cg.z);
    expect(full.cl).toEqual(empty.cl);
    expect(full.loadingFactor).toBeLessThan(empty.loadingFactor);
    expect(full.span).toBe(0);
    expect(full).toEqual(model.sample(1, 0));
  });

  it('tracks the lift and inertia of folding wings in the hangar and flight model', () => {
    const model = new Airframe(BLOCK_SHIP_PRESETS.find((p) => p.id === 'mastiff')!.create());
    const folded = model.sample(1, 0);
    const open = model.sample(1, 1);
    expect(folded.span).toBe(0);
    expect(open.span).toBe(1);
    expect(open.massTons).toBeCloseTo(folded.massTons);
    expect(open.inertia.z).toBeGreaterThan(folded.inertia.z);
    expect(open.cl.z).toBeLessThan(folded.cl.z);
    expect(open.arm.x).toBeCloseTo(0);
    expect(model.sample(1, 1, 2000).span).toBe(0);
  });

  it('pitches up with forward wings and down with aft wings, with less drift under STAB', () => {
    const forward = wingTrial(0, -2);
    const aft = wingTrial(0, 2);
    expect(forward.liftOffset).toBeLessThan(0);
    expect(aft.liftOffset).toBeGreaterThan(0);
    expect(forward.angularVelocity.x).toBeGreaterThan(0.1);
    expect(aft.angularVelocity.x).toBeLessThan(-0.1);
    expect(aft.angularVelocity.z).toBeCloseTo(0);
    expect(Math.abs(wingTrial(0, 2, true).angularVelocity.x)).toBeLessThan(Math.abs(aft.angularVelocity.x));
  });

  it('rolls toward the missing wing and produces no aerodynamic torque in vacuum', () => {
    const right = wingTrial(2, 0);
    const left = wingTrial(-2, 0);
    expect(right.angularVelocity.z).toBeGreaterThan(0.1);
    expect(left.angularVelocity.z).toBeCloseTo(-right.angularVelocity.z);
    const space = wingTrial(2, 0, false, home.atmosphereHeight + 10000);
    expect(space.liftOffset).toBeNull();
    expect(space.liftG).toBe(0);
    expect(length(space.angularVelocity)).toBeCloseTo(0);
  });

  it('keeps wingless lift unchanged when toggling the deployment control', () => {
    const flight = glide(8, 145);
    flight.setBlockBlueprint(BLOCK_SHIP_PRESETS.find((p) => p.id === 'argent')!.create());
    const initial = flight.getShipState().liftG;
    expect(initial).toBeGreaterThan(0);
    Object.assign(flight['ship'], { wingsDeployed: true, wingProgress: 1 });
    flight.step(0, neutral);
    expect(flight.getShipState().liftG).toBeCloseTo(initial);
  });

  it('balances ballistic drag against local gravity at altitude and has no terminal speed in vacuum', () => {
    const low = ballisticTerminalSpeed(home, 1_000);
    const high = ballisticTerminalSpeed(home, 35_000);
    expect(high).toBeGreaterThan(low * 3);
    for (const altitude of [1_000, 12_000, 35_000]) {
      const speed = ballisticTerminalSpeed(home, altitude);
      const rho = home.atmosphereDensity * Math.exp(-altitude / home.atmosphereScaleHeight);
      expect(S.DRAG_COEFF * rho * speed ** 2).toBeCloseTo(home.mu / (home.radius + altitude) ** 2, 8);
    }
    expect(ballisticTerminalSpeed(home, home.atmosphereHeight)).toBe(Infinity);
    expect(ballisticTerminalSpeed(moon, 100)).toBe(Infinity);
  });

  it('accelerates below local terminal speed and decelerates above it at different altitudes', () => {
    for (const altitude of [3_000, 18_000, 35_000]) {
      const terminal = ballisticTerminalSpeed(home, altitude);
      for (const ratio of [0.9, 1.1]) {
        // Fall tail first to isolate axial drag from lift and crossflow.
        const flight = glide(90, 0, 0, altitude);
        flight['ship'].velocity = scale(UP, -terminal * ratio);
        flight.step(0.01, neutral);
        const change = flight.getShipState().speed - terminal * ratio;
        expect(Math.sign(change)).toBe(Math.sign(1 - ratio));
      }
    }
  });

  it('supports slower engine-off glides with extended wings', () => {
    const folded = glide(8, 145);
    const extended = glide(8, 145);
    extended.step(2, { ...neutral, toggleWings: true });
    folded.step(2, neutral);
    const a = extended.getShipState();
    const b = folded.getShipState();
    expect(a.liftG).toBeGreaterThan(b.liftG + 0.2);
    expect(a.verticalSpeed).toBeGreaterThan(b.verticalSpeed + 4);
    expect(a.fuel).toBe(1);
  });

  it.each([true, false])('slows in air without fuel or reverse thrust (wings %s)', wings => {
    const clean = glide(8);
    const braking = glide(8);
    for (const flight of [clean, braking]) {
      flight.step(1.6, { ...neutral, toggleWings: wings });
      flight.step(2, { ...neutral, toggleAirbrake: flight === braking });
    }
    const ship = braking.getShipState();
    expect(ship.speed).toBeLessThan(clean.getShipState().speed - 10);
    expect(ship).toMatchObject({ fuel: 1, throttle: 0, subEngineThrottle: 0, retroBrake: false });
  });

  it('reports local Mach, signed pitch-plane AoA and lift only in flight', () => {
    const zeroAir = { mach: 0, aoaDeg: 0, liftG: 0 };
    expect(new FlightController(home).getShipState()).toMatchObject(zeroAir);
    expect(glide(8, 340, 0, 0).getShipState().mach).toBeCloseTo(1, 6);
    expect(glide(8, 295, 0, 69_000).getShipState().mach).toBeCloseTo(1, 1);
    expect(glide(10, 4).getShipState().aoaDeg).toBe(0);
    for (const angle of [-170, -12, 17, 160]) {
      const flight = glide(angle);
      flight['ship'].velocity.x = 60;
      flight.step(0, neutral);
      expect(flight.getShipState().aoaDeg).toBeCloseTo(angle, 8);
    }
    const flight = glide(-8);
    expect(flight.getShipState().liftG).toBeGreaterThan(0);
    flight.insertIntoQuickOrbit();
    expect(flight.getShipState()).toMatchObject(zeroAir);
  });

  it('measures actual lift and drag in a glide and loses lift progressively after stall', () => {
    for (const angle of [4, 8, 12, 16]) {
      const flight = glide(angle);
      const before = flight.getShipState();
      const dt = 0.0001;
      flight.step(dt, neutral);
      const after = flight.getShipState();
      const lift = after.velocity.y / dt + home.mu / length(before.position) ** 2;
      const drag = (before.speed - after.speed) / dt;
      expect(before.liftG).toBeCloseTo(lift / 9.81, 4);
      expect(lift / drag).toBeGreaterThan(7.7);
      expect(lift / drag).toBeLessThan(9.2);
    }
    const peak = glide(24).getShipState().liftG;
    const partial = glide(34).getShipState().liftG;
    expect(partial).toBeLessThan(peak);
    expect(partial).toBeGreaterThan(peak * 0.5);
    expect(glide(50).getShipState().liftG).toBeLessThan(peak * 0.2);
  });

  it('carves opposite coordinated turns with low sideslip under opposite banks', () => {
    for (const sign of [-1, 1]) {
      const flight = glide(9, 175, sign * 0.7);
      flight.step(5, neutral);
      const s = flight.getShipState();
      const right = rotate(s.orientation, { x: 1, y: 0, z: 0 });
      expect(-sign * s.velocity.x).toBeGreaterThan(24);
      expect(Math.abs(dot(right, s.velocity))).toBeLessThan(1);
      expect(s.throttle).toBe(0);
    }
  });

  it('lets nose-up hypersonic entry bend the trajectory without suppressing heat', () => {
    const level = glide(0, 2_250, 0, 48_000);
    const raised = glide(15, 2_250, 0, 48_000);
    for (const flight of [level, raised]) {
      flight['ship'].velocity.y = -20;
      flight.step(3, neutral);
      expect(flight.getShipState().reentryHeat).toBeGreaterThan(0.9);
    }
    expect(level.getShipState().verticalSpeed).toBeLessThan(0);
    expect(raised.getShipState().verticalSpeed).toBeGreaterThan(0);
    expect(raised.getShipState().liftG).toBeLessThan(1.5);
  });
});

describe('orbital traffic and docking', () => {
  const toggle = { ...neutral, toggleDocking: true };

  it.each([home, moon, getPlanetById('kronos-major')])('keeps both patrols clear of the $name collar throughout an orbit', world => {
    const traffic = new OrbitalTraffic(world);
    const period = 2 * Math.PI * Math.sqrt(traffic.orbitRadius ** 3 / world.mu);
    let maxBank = 0;
    for (let i = 0; i < 32; i++) {
      const station = traffic.station();
      const patrols = traffic.npcShips().filter(ship => ship.variant === 'shuttle');
      expect(patrols).toHaveLength(2);
      for (const ship of patrols) {
        const offset = add(ship.position, scale(station.dockPortPosition, -1));
        expect(length(offset)).toBeGreaterThan(500);
        expect(length(offset)).toBeLessThan(700);
        expect(dot(rotate(ship.orientation, FORWARD), unit(ship.velocity))).toBeCloseTo(1, 10);
        maxBank = Math.max(maxBank, Math.acos(dot(rotate(ship.orientation, UP), unit(ship.position))));
      }
      traffic.advance(period / 32);
    }
    expect(maxBank).toBeGreaterThan(0.25);
  });

  it('propagates deterministic circular traffic at 100× and replaces it on arrival', () => {
    const flight = new FlightController(home);
    flight.insertIntoQuickOrbit();
    const station = flight.getStationState();
    const ships = flight.getNpcShips();
    expect(ships).toHaveLength(8);
    expect(new Set(ships.map(s => s.callsign)).size).toBe(8);
    expect(ships).toEqual(new FlightController(home).getNpcShips());
    expect(station.name).toBe('Aurelia Gateway');
    expect(station.orbitRadius).toBe(home.radius + 156_000);
    const nearby = ships.filter(ship => {
      const d = length(add(ship.position, scale(station.position, -1)));
      return d >= 2_000 && d <= 15_000;
    });
    expect(nearby).toHaveLength(4);
    for (const ship of ships) {
      expect(length(ship.position)).toBeGreaterThanOrEqual(home.radius + 120_000);
      expect(length(ship.position)).toBeLessThanOrEqual(home.radius + 270_000);
    }
    expect(station.dockPortPosition).toEqual(add(station.position, scale(station.dockPortNormal, 32)));
    expect(dot(rotate(station.orientation, FORWARD), station.dockPortNormal)).toBeCloseTo(1, 10);
    flight.setTimeWarpIndex(6);
    flight.step(6, neutral);
    expect(flight.getTimeWarp()).toBe(100);
    const initial = [station, ...ships];
    for (const [i, body] of [flight.getStationState(), ...flight.getNpcShips()].entries()) {
      const orbit = computeOrbitElements(body.position, body.velocity, home);
      expect(orbit.isStableOrbit).toBe(true);
      expect(orbit.eccentricity).toBeLessThan(1e-12);
      expect(length(body.position)).toBeCloseTo(length(initial[i].position), 9);
      expect(dot(unit(body.position), unit(initial[i].position)))
        .toBeCloseTo(Math.cos(600 * 2 * Math.PI / orbit.period), 9);
      expect(dot(rotate(body.orientation, FORWARD), unit(body.velocity))).toBeCloseTo(1, 10);
    }
    flight.initiateJump(moon.id);
    flight.step(P.JUMP_CHARGE_DURATION + P.JUMP_TUNNEL_DURATION, neutral);
    expect(flight.getStationState().name).toContain('Selene');
    expect(flight.getNpcShips()).toEqual(new FlightController(moon).getNpcShips());
  });

  it('rendezvouses, approaches, refuels, tracks the moving collar and separates', () => {
    const flight = new FlightController(home);
    expect(flight.step(0, toggle).statusEvent).toContain('Reach orbit');
    flight.step(80, neutral);
    flight.insertIntoQuickOrbit();
    expect(flight.getStationState().distanceToShip).toBeCloseTo(1_500, 2);
    flight.setTimeWarpIndex(6);
    expect(flight.step(0, toggle).statusEvent).toContain('engaged');
    expect(flight.getTimeWarp()).toBe(1);
    expect(flight.getShipState().dockingPhase).toBe('RENDEZVOUS');
    let approached = false;
    let event = null;
    let i = 0;
    for (; i < 220; i++) {
      event = flight.step(0.1, neutral).statusEvent;
      const s = flight.getShipState();
      if (s.dockingPhase === 'DOCKED') break;
      if (s.dockingPhase === 'APPROACH') {
        approached = true;
        expect(s.fuel).toBeLessThan(1);
      }
      expect(s.gForce * 9.81).toBeLessThanOrEqual(S.MAIN_ENGINE_ACCEL * 1.4 + 1e-8);
    }
    expect(i).toBeGreaterThanOrEqual(149);
    expect(approached).toBe(true);
    expect(event).toContain('Propellant 100%');
    const before = flight.getStationState();
    flight.step(5, { ...neutral, setThrottle: 1, vtolBoost: true });
    const station = flight.getStationState();
    expect(station.position).not.toEqual(before.position);
    expect(station.relativeSpeed).toBe(0);
    expect(station.alignment).toBeCloseTo(1, 10);
    expect(flight.getShipState()).toMatchObject({
      dockingPhase: 'DOCKED', dockingAssist: false, throttle: 0, vtolThrottle: 0,
      fuel: 1, landed: false, flightPhase: 'ORBIT', wingProgress: 0, airbrakeProgress: 0,
      position: add(station.dockPortPosition, scale(station.dockPortNormal, 7.5)),
    });
    expect(flight.step(0, toggle).statusEvent).toContain('Undocked');
    expect(flight.getStationState().relativeSpeed).toBeCloseTo(6.5, 9);
    flight.step(4, neutral);
    expect(flight.getShipState()).toMatchObject({ dockingPhase: 'FREE', dockingAssist: false, sasMode: 'STAB' });
    expect(flight.getStationState().distanceToShip).toBeGreaterThan(59.5);
  });

  it('clears the atmosphere on a far-side intercept and auto-undocks to charge', () => {
    const flight = new FlightController(home);
    flight.insertIntoQuickOrbit();
    // Raise apoapsis so the station laps us by nearly half an orbit.
    flight.step(3, { ...neutral, setThrottle: 1 });
    flight.step(0, { ...neutral, setThrottle: 0 });
    flight.setTimeWarpIndex(8);
    flight.step(2.4, neutral);
    expect(flight.getStationState().distanceToShip).toBeGreaterThan(1_800_000);
    flight.step(0, toggle);
    for (let i = 0; i < 1_400 && flight.getShipState().dockingAssist; i++) {
      flight.step(0.5, neutral);
      expect(flight.getShipState().altitudeASL).toBeGreaterThan(home.atmosphereHeight + 8_000);
    }
    expect(flight.getShipState().dockingPhase).toBe('DOCKED');
    expect(flight.initiateJump(moon.id).ok).toBe(true);
    expect(flight.getShipState().dockingPhase).toBe('FREE');
    expect(flight.getJumpState().phase).toBe('CHARGING');
    flight.step(1, neutral);
    expect(flight.getStationState().distanceToShip).toBeCloseTo(49, 0);
  });

  it('yields to pilot input and captures a slow manual approach', () => {
    const flight = new FlightController(home);
    for (const override of [toggle, { pitch: 0.4 }, { yaw: -0.5 }, { vtolBoost: true }, { setThrottle: 1 }]) {
      flight.insertIntoQuickOrbit();
      flight.step(0.1, toggle);
      flight.step(0.01, { ...neutral, ...override });
      expect(flight.getShipState()).toMatchObject({ dockingAssist: false, dockingPhase: 'FREE' });
    }
    flight.step(0, toggle);
    for (let i = 0; i < 300 && flight.getStationState().distanceToShip > 55; i++) flight.step(0.1, neutral);
    expect(flight.getShipState().dockingPhase).toBe('APPROACH');
    flight.step(0, toggle);
    expect(flight.getShipState().dockingPhase).toBe('FREE');
    expect(flight.step(0.1, neutral).statusEvent).toContain('Docked at');
  });

});

describe('maneuver planning and automated burns', () => {
  it('wraps forward, previews the adjusted RTN burn and executes a timed apoapsis raise', () => {
    const flight = new FlightController(home);
    expect(flight.planManeuverNode(UP)).toBeNull();
    expect(flight.getManeuverPreviewPath()).toEqual([]);
    flight.insertIntoQuickOrbit();
    const s = flight.getShipState();
    const orbit = flight.getOrbitElements();
    const r = length(s.position);
    const ahead = scale(unit(s.velocity), r);
    expect(flight.planManeuverNode(s.position)!.timeToNode).toBe(0);
    expect(flight.planManeuverNode(scale(ahead, -1))!.timeToNode).toBeCloseTo(orbit.period * 0.75, 8);
    const node = flight.planManeuverNode(ahead)!;
    expect(node).toMatchObject({ progradeDv: 150, radialDv: 0, normalDv: 0, executing: false, phase: 'PLANNED' });
    expect(node.timeToNode).toBeCloseTo(orbit.period / 4, 8);
    flight.updateManeuverNode(120, 30, -40);
    expect(flight.getManeuverNode()).toMatchObject({ totalDv: 130, remainingDv: 130, id: node.id });
    const preview = flight.getManeuverPreviewPath(64);
    expect(preview).toHaveLength(65);
    expect(preview[0]).toEqual(node.position);
    const normal = unit(orbit.angularMomentum);
    expect(dot(preview[1], normal)).toBeGreaterThan(0);
    expect(length(preview[1])).toBeLessThan(r);
    flight.step(3, neutral);
    expect(flight.getManeuverNode()!.timeToNode).toBeCloseTo(node.timeToNode - 3, 5);
    flight.updateManeuverNode(120, 0, 0);
    const ap = 2 / (2 / r - (s.speed + 120) ** 2 / home.mu) - r;
    expect(Math.max(...flight.getManeuverPreviewPath().map(length))).toBeCloseTo(ap, 2);
    expect(flight.executeManeuverNode()).toBe(true);
    const phases = new Set<string>();
    let previous = 120;
    let completed = false;
    for (let i = 0; i < 400; i++) {
      const event = flight.step(0.1, neutral);
      const next = flight.getManeuverNode();
      if (!next) {
        expect(event.statusEvent).toBe('Maneuver burn complete');
        completed = true;
        break;
      }
      phases.add(next.phase);
      expect(flight.getTimeWarp()).toBe(next.phase === 'WARPING' ? 50 : 1);
      if (next.phase === 'BURNING') {
        expect(next.remainingDv).toBeLessThan(previous);
        previous = next.remainingDv;
      } else expect(flight.getShipState().throttle).toBe(0);
    }
    expect(completed).toBe(true);
    expect([...phases]).toEqual(['WARPING', 'ALIGNING', 'BURNING']);
    expect(flight.getShipState()).toMatchObject({ throttle: 0, sasMode: 'STAB' });
    expect(flight.getManeuverPreviewPath()).toEqual([]);
    const result = flight.getOrbitElements();
    expect(result.apoapsisRadius).toBeGreaterThan(r);
    // A finite burn stops within 1.2 m/s of the requested impulse.
    const achieved = Math.sqrt(home.mu * (2 / r - 2 / (r + result.apoapsisRadius))) - s.speed;
    expect(Math.abs(achieved - 120)).toBeLessThan(1.2);
    expect(Math.abs(result.periapsisRadius - r)).toBeLessThan(2);
  });

  it('takes control from other assists and relinquishes throttle and warp on pilot override', () => {
    const flight = new FlightController(home);
    flight.insertIntoQuickOrbit();
    for (const override of [{ pitch: 1 }, { yaw: -1 }, { setThrottle: 0 }, { throttleDelta: -1 },
      { vtolBoost: true }, { vtolDescend: true }, { retroBrake: true }]) {
      flight.step(0, { ...neutral, toggleAutoLand: true });
      flight.planManeuverNode(flight.getShipState().velocity);
      expect(flight.executeManeuverNode()).toBe(true);
      expect(flight.getShipState().autoLandAssist).toBe(false);
      flight.step(0.1, neutral);
      flight.step(0.01, { ...neutral, ...override });
      expect(flight.getTimeWarp()).toBe(1);
      expect(flight.getManeuverNode()).toBeNull();
      expect(flight.getShipState().throttle).toBe(0);
    }
  });

  it('stops thrust immediately when the pilot interrupts a burn at the current position', () => {
    const flight = new FlightController(home);
    flight.insertIntoQuickOrbit();
    flight.planManeuverNode(flight.getShipState().position);
    expect(flight.executeManeuverNode()).toBe(true);
    flight.step(0.5, neutral);
    expect(flight.getManeuverNode()).toMatchObject({ phase: 'BURNING', timeToNode: 0 });
    expect(flight.getShipState().throttle).toBe(1);
    flight.step(0.1, { ...neutral, pitch: -0.8 });
    expect(flight.getManeuverNode()).toBeNull();
    expect(flight.getShipState()).toMatchObject({ throttle: 0, sasMode: 'STAB' });
  });
});

describe('landing sites and spotlights', () => {
  it('toggles the initially lit spotlights on the ground and in orbit', () => {
    const flight = new FlightController(home);
    expect(flight.getShipState().spotlightOn).toBe(true);
    const toggle = { ...neutral, toggleSpotlight: true };
    expect(flight.step(0.1, toggle).statusEvent).toBe('Ship spotlights OFF');
    expect(flight.getShipState().spotlightOn).toBe(false);
    flight.insertIntoQuickOrbit();
    expect(flight.step(0.1, toggle).statusEvent).toBe('Ship spotlights ON');
    expect(flight.getShipState().spotlightOn).toBe(true);
  });

  it('rejects invalid sites and clears planet-specific navigation on jump', () => {
    expect(new FlightController(getPlanetById('kronos-major')).setLandingTarget(UP)).toBeNull();
    const flight = new FlightController(home);
    expect(flight.setLandingTarget(scale(UP, 0))).toBeNull();
    flight.insertIntoQuickOrbit();
    flight.setLandingTarget(UP);
    flight.clearLandingTarget();
    expect(flight.getLandingTarget()).toBeNull();
    flight.setLandingTarget(UP);
    flight.planManeuverNode(flight.getShipState().velocity);
    flight.executeManeuverNode();
    expect(flight.initiateJump(moon.id).ok).toBe(true);
    expect(flight.getLandingTarget()).toBeNull();
    expect(flight.getManeuverNode()).toBeNull();
  });

  it.each([home, moon, getPlanetById('pyros-forge')])('lands at an off-plane site on $name', planet => {
    const flight = new FlightController(planet);
    flight.insertIntoQuickOrbit();
    const site = flight.setLandingTarget({ x: 4, y: 5, z: -6 }, 'Survey')!;
    expect(site.label).toBe('Survey');
    expect(length(site.normal)).toBeCloseTo(1, 12);
    expect(site.latDeg).toBeCloseTo(Math.asin(5 / Math.sqrt(77)) * 180 / Math.PI);
    expect(site.lonDeg).toBeCloseTo(Math.atan2(-6, 4) * 180 / Math.PI);
    expect(length(site.position)).toBeCloseTo(samplePlanetTerrain(planet, site.normal).collisionRadius, 8);
    flight.step(0, { ...neutral, toggleAutoLand: true });
    let finalHeight: number | undefined;
    let forwardAt50 = 0;
    for (let i = 0; i < 1100 && !flight.getShipState().landed; i++) {
      flight.step(0.1, neutral);
      const approach = flight.getShipState();
      if (approach.altitudeAGL >= 50) forwardAt50 = approach.horizontalSpeed;
      if (approach.landingStage === 'FINAL_VERTICAL') finalHeight ??= approach.altitudeAGL;
    }
    expect(forwardAt50).toBeGreaterThan(10);
    expect(finalHeight).toBeGreaterThanOrEqual(20);
    expect(finalHeight).toBeLessThanOrEqual(25);
    const s = flight.getShipState();
    expect(s.landed).toBe(true);
    expect(s.lastTouchdownSpeed).toBeCloseTo(2, 2);
    expect(flight.getLandingTarget()!.distanceToShip).toBeCloseTo(length(add(site.position, scale(s.position, -1))), 8);
    expect(flight.getLandingTarget()!.distanceToShip).toBeLessThan(S.GEAR_HEIGHT + 1);
  });

  it('clears the steep ramp before descending onto the raised lunar pad', () => {
    const flight = new FlightController(moon);
    flight.insertIntoQuickOrbit();
    flight.setLandingTarget(moon.launchpadDir, 'Launchpad Alpha');
    const result = flight.step(100, { ...neutral, toggleAutoLand: true });
    expect(result.touchdownSpeed).toBeCloseTo(2, 2);
    expect(flight.getShipState().landingScore).toBe('STARPORT PAD TOUCHDOWN');
  });
});

describe('landing gear and automatic flight surfaces', () => {
  it('lines up at the threshold from the starting pad and uses the selected gear on reset', () => {
    const flight = new FlightController(home);
    const frame = runwayFrame(home);
    const select = { ...neutral, toggleGearMode: true };
    flight.step(0, select);
    const ready = flight.getShipState();
    const runway = runwayCoordinates(frame, unit(ready.position));
    expect(runway.lateral).toBeCloseTo(0, 4);
    expect(runway.along).toBeGreaterThan(RUNWAY.start);
    expect(runway.along).toBeLessThan(RUNWAY.start + 100);
    expect(ready.speed).toBe(0);
    flight.step(0, select);
    expect(flight.getShipState().distanceToPad).toBeLessThan(5);
    flight.step(2, { ...select, setThrottle: 0.5 });
    flight.resetToSurface();
    expect(flight.getShipState()).toMatchObject({ position: ready.position, takeoffStage: null, speed: 0 });
  });

  it.each([home, moon])('rolls, rotates and climbs clear of the runway on $name', planet => {
    const flight = new FlightController(planet);
    const frame = runwayFrame(planet);
    flight.step(0, { ...neutral, toggleGearMode: true, toggleAutoLand: true });
    flight.step(5, neutral);
    const rolling = flight.getShipState();
    expect(rolling).toMatchObject({
      takeoffStage: 'ROLL', landed: true, gearProgress: 1, vtolThrottle: 0,
      wingsDeployed: planet.hasAtmosphere, airbrakeDeployed: false,
    });
    expect(rolling.horizontalSpeed).toBeGreaterThan(45);
    expect(rolling.wheelAngle).not.toBe(0);
    let noseUp = false;
    for (let i = 0; i < 300 && flight.getShipState().landed; i++) {
      flight.step(0.02, neutral);
      const s = flight.getShipState();
      noseUp ||= s.landed && s.takeoffStage === 'ROTATE' && dot(rotate(s.orientation, FORWARD), unit(s.position)) > 0.04;
    }
    expect(noseUp).toBe(true);
    const liftoff = flight.getShipState();
    expect(liftoff).toMatchObject({ landed: false, takeoffStage: 'CLIMB', gearDeployed: true, vtolThrottle: 0 });
    expect(dot(liftoff.velocity, frame.forward)).toBeGreaterThan(75);
    const runway = runwayCoordinates(frame, unit(liftoff.position));
    expect(Math.abs(runway.lateral)).toBeLessThan(1);
    expect(runway.along).toBeGreaterThan(RUNWAY.start + 250);
    expect(runway.along).toBeLessThan(RUNWAY.end);
    expect(flight.step(7, neutral).justLanded).toBe(false);
    const climb = flight.getShipState();
    expect(climb).toMatchObject({ takeoffStage: null, gearProgress: 0, orbitAssist: false });
    expect(climb.altitudeAGL).toBeGreaterThan(60);
    expect(climb.verticalSpeed).toBeGreaterThan(0);
  });

  it.each([{ retroBrake: true }, { setThrottle: 0 }, { toggleAutoLand: true }, { quickOrbitAssist: true }])(
    'brakes to a stop after rejecting a runway departure with %o', command => {
      const flight = new FlightController(home);
      flight.step(5, { ...neutral, toggleGearMode: true, quickOrbitAssist: true });
      flight.step(0.1, { ...neutral, ...command });
      expect(flight.getShipState()).toMatchObject({ takeoffStage: 'ABORT', orbitAssist: false, throttle: 0 });
      flight.step(6, neutral);
      expect(flight.getShipState()).toMatchObject({ takeoffStage: null, landed: true, speed: 0 });
    }
  );

  it('continues a rolling departure into orbit without a vertical launch', () => {
    const flight = new FlightController(home);
    flight.step(3, { ...neutral, toggleGearMode: true, quickOrbitAssist: true });
    expect(flight.getShipState()).toMatchObject({ landed: true, orbitAssist: true, takeoffStage: 'ROLL' });
    for (let i = 0; i < 160 && flight.getShipState().orbitAssist; i++) {
      flight.step(1, neutral);
      expect(flight.getShipState().orbitStage).not.toBe('LAUNCH');
    }
    expect(flight.getOrbitElements().isStableOrbit).toBe(true);
    expect(flight.getShipState()).toMatchObject({ landed: false, orbitAssist: false, gearDeployed: false, wingsDeployed: false });
  });

  it('taxis on wheels, inhibits a rolling changeover and stops with wheel brakes', () => {
    const flight = new FlightController(home);
    const select = { ...neutral, toggleGearMode: true };
    const start = flight.getShipState();
    expect(start.gearMode).toBe('PADS');
    flight.step(0, select);
    flight.step(2, { ...neutral, setThrottle: 0.7 });
    const rolling = flight.getShipState();
    expect(rolling).toMatchObject({ gearMode: 'WHEELS', gearDeployed: true, landed: true });
    expect(rolling.speed).toBeGreaterThan(4);
    expect(rolling.wheelAngle).not.toBe(0);
    expect(rolling.distanceToPad).toBeGreaterThan(start.distanceToPad);
    expect(flight.step(0, select).statusEvent).toContain('Stop rolling');
    flight.step(2, { ...neutral, retroBrake: true, setThrottle: 0 });
    expect(flight.getShipState().speed).toBeCloseTo(0, 6);
    flight.step(0, select);
    expect(flight.getShipState().gearMode).toBe('PADS');
  });

  it('retains forward speed at wheel contact and can take off again', () => {
    const flight = new FlightController(home);
    flight.step(1, { ...neutral, toggleGearMode: true, vtolBoost: true });
    flight.step(0.3, { ...neutral, setThrottle: 0.45 });
    flight.step(0, { ...neutral, setThrottle: 0 });
    for (let i = 0; i < 100 && !flight.getShipState().landed; i++) flight.step(0.1, neutral);
    expect(flight.getShipState().landed).toBe(true);
    expect(flight.getShipState().speed).toBeGreaterThan(3);
    flight.step(1, { ...neutral, vtolBoost: true });
    expect(flight.getShipState().landed).toBe(false);
    flight.step(1, { ...neutral, toggleGear: true });
    expect(flight.getShipState()).toMatchObject({ gearMode: 'WHEELS', gearProgress: 0 });
  });

  it.each([home, moon])('flies a runway approach, flare and automatic rollout on $name', planet => {
    const flight = new FlightController(planet);
    flight.insertIntoQuickOrbit();
    flight.step(0, { ...neutral, toggleGearMode: true, toggleAutoLand: true });
    let sawWings = false;
    let sawBrake = false;
    let sawFinal = false;
    let sawFlare = false;
    const frame = runwayFrame(planet);
    for (let i = 0; i < 1200; i++) {
      flight.step(0.1, neutral);
      const ship = flight.getShipState();
      if (!ship.atmosphericDensity) expect(ship.wingsDeployed || ship.airbrakeDeployed).toBe(false);
      sawWings ||= ship.wingProgress === 1;
      sawBrake ||= ship.airbrakeProgress === 1;
      expect(ship.landingStage).not.toBe('FINAL_VERTICAL');
      if (ship.landingStage === 'RUNWAY' && ship.altitudeAGL < 50) {
        sawFinal = true;
        expect(ship.horizontalSpeed).toBeGreaterThan(70);
        expect(ship.verticalSpeed / ship.horizontalSpeed).toBeCloseTo(-Math.tan(3.5 * Math.PI / 180), 2);
        expect(ship.airbrakeProgress).toBe(0);
      }
      if (ship.landingStage === 'FLARE') {
        sawFlare = true;
        expect(dot(rotate(ship.orientation, FORWARD), frame.forward)).toBeGreaterThan(0.98);
        expect(ship.gearProgress).toBe(1);
      }
      if (ship.landed) break;
    }
    expect(sawWings).toBe(planet.hasAtmosphere);
    expect(sawBrake).toBe(planet.hasAtmosphere);
    expect(sawFinal && sawFlare).toBe(true);
    const contact = flight.getShipState();
    expect(contact).toMatchObject({
      landed: true, gearMode: 'WHEELS', gearProgress: 1, airbrakeDeployed: false, landingStage: 'ROLLOUT',
    });
    const touchdown = runwayCoordinates(frame, unit(contact.position));
    expect(Math.abs(touchdown.lateral)).toBeLessThan(1);
    expect(Math.abs(touchdown.along)).toBeLessThan(60);
    expect(contact.lastTouchdownSpeed).toBeLessThan(2.5);
    expect(dot(contact.velocity, frame.forward)).toBeGreaterThan(70);
    expect(dot(rotate(contact.orientation, FORWARD), unit(contact.position))).toBeGreaterThan(0.08);
    flight.step(2.5, neutral);
    const rolling = flight.getShipState();
    expect(dot(rotate(rolling.orientation, FORWARD), unit(rolling.position))).toBeCloseTo(0, 3);
    expect(rolling.horizontalSpeed).toBeGreaterThan(60);
    flight.step(17.5, neutral);
    const stopped = flight.getShipState();
    expect(stopped).toMatchObject({ landed: true, landingStage: null, speed: 0 });
    const stop = runwayCoordinates(frame, unit(stopped.position));
    expect(Math.abs(stop.lateral)).toBeLessThan(2);
    expect(stop.along).toBeGreaterThan(touchdown.along + 500);
    expect(stop.along).toBeLessThan(RUNWAY.end);
    flight.step(0, { ...neutral, setThrottle: 1 });
    expect(flight.getShipState()).toMatchObject({ position: stopped.position, takeoffStage: 'ROLL' });
    flight.step(10, neutral);
    expect(flight.getShipState()).toMatchObject({ landed: false, takeoffStage: 'CLIMB' });
  });

  it('flies a circuit after local liftoff and keeps the custom pad target available', () => {
    const flight = new FlightController(home);
    flight.setLandingTarget(home.launchpadDir, 'Alpha');
    flight.step(2, { ...neutral, vtolBoost: true });
    flight.step(0, { ...neutral, toggleGearMode: true, toggleAutoLand: true });
    for (let i = 0; i < 120 && !flight.getShipState().landed; i++) flight.step(1, neutral);
    expect(flight.getShipState()).toMatchObject({ landingStage: 'ROLLOUT', landingScore: 'RUNWAY TOUCHDOWN' });
    flight.step(7, { ...neutral, retroBrake: true });
    expect(flight.getShipState().speed).toBe(0);
    flight.step(0, { ...neutral, toggleGearMode: true });
    expect(flight.getLandingTarget()?.label).toBe('Alpha');
  });

  it('grades the full width of each runway to the same height as the rendered deck', () => {
    for (const world of GALAXY_WORLDS.filter(w => w.landable)) {
      const frame = runwayFrame(world);
      for (const along of [RUNWAY.start, 0, RUNWAY.end]) {
        for (const side of [-1, 1]) {
          const dir = runwayDirection(frame, along, side * RUNWAY.halfWidth);
          const terrain = samplePlanetTerrain(world, dir);
          expect(terrain.collisionRadius).toBeCloseTo(frame.radius, 4);
          expect(terrain.isOcean).toBe(false);
        }
      }
    }
  });

  it('uses a lower braking threshold for a short atmospheric approach', () => {
    const flight = new FlightController(home);
    flight.step(17, { ...neutral, toggleHoverAssist: true, vtolBoost: true });
    flight.step(1.3, { ...neutral, setThrottle: 1 });
    flight.step(0.6, { ...neutral, setThrottle: 0, toggleAutoLand: true });
    expect(flight.getShipState()).toMatchObject({ wingsDeployed: true, airbrakeProgress: 1 });
    expect(flight.step(45, neutral).touchdownSpeed).toBeCloseTo(2, 2);
  });

  it('lets the pilot override each automatic surface during the approach', () => {
    const flight = new FlightController(home);
    flight.insertIntoQuickOrbit();
    flight.step(0, { ...neutral, toggleAutoLand: true });
    for (let i = 0; i < 800 && !flight.getShipState().wingsDeployed; i++) flight.step(0.1, neutral);
    expect(flight.getShipState()).toMatchObject({ wingsDeployed: true, airbrakeDeployed: true });
    flight.step(0.2, { ...neutral, toggleWings: true });
    expect(flight.getShipState()).toMatchObject({ wingsDeployed: false, airbrakeDeployed: true });
    flight.step(2, { ...neutral, toggleAirbrake: true });
    expect(flight.getShipState()).toMatchObject({ autoLandAssist: true, wingProgress: 0, airbrakeProgress: 0 });
  });
});

describe('trajectory-first landing', () => {
  for (const world of [home, moon, getPlanetById('pyros-forge')]) {
    it.each(['station lane', '150 km'])('lands on ' + world.name + ' from %s', start => {
      const flight = new FlightController(world);
      flight.insertIntoQuickOrbit();
      if (start === '150 km') {
        // Seed the exact same reference altitude independently of the world's station.
        Object.assign(flight['ship'], createCircularOrbitState(world, 150_000));
      }
      flight.step(0, { ...neutral, toggleAutoLand: true });
      const stages: string[] = [];
      let maxHeat = 0;
      let maxCoastThrust = 0;
      let minForwardAlignment = 1;
      let maxMainThrottle = 0;
      let maxReverseAngle = 0;
      let brakingThrottle = 0;
      let approachHeading: Vec3 | null = null;
      let forwardAt50 = 0;
      let touchdown = Infinity;
      let time = 0;
      for (let i = 1; i <= 1_100; i++) {
        const res = flight.step(0.1, neutral);
        const s = flight.getShipState();
        if (s.altitudeAGL >= 50) forwardAt50 = s.horizontalSpeed;
        maxHeat = Math.max(maxHeat, s.reentryHeat);
        if (s.landingStage === 'BRAKING' && s.horizontalSpeed > 5) {
          const rad = unit(s.position);
          approachHeading = unit(add(s.velocity, scale(rad, -dot(s.velocity, rad))));
        }
        if (s.landingStage && stages.at(-1) !== s.landingStage) {
          stages.push(s.landingStage);
          if (s.landingStage === 'TRAJECTORY') {
            expect(flight.getOrbitElements().periapsisAltitude).toBeLessThan(-0.28 * world.radius);
            expect(s.horizontalSpeed).toBeGreaterThan(400);
          } else if (s.landingStage === 'BRAKING') {
            expect(s.altitudeAGL).toBeGreaterThan(world.hasAtmosphere ? 12_000 : 1_000);
            expect(s.altitudeAGL).toBeLessThan(35_000);
            expect(s.gearDeployed).toBe(false);
          } else if (s.landingStage === 'FINAL_VERTICAL') {
            expect(forwardAt50).toBeGreaterThan(10);
            expect(s.altitudeAGL).toBeGreaterThan(24);
            expect(s.altitudeAGL).toBeLessThanOrEqual(25);
            expect(s.horizontalSpeed).toBeLessThan(4);
            expect(s.speed).toBeLessThan(22);
            expect(s.reentryHeat).toBeLessThan(0.01);
            expect(s.gearDeployed).toBe(true);
          }
        }
        if (s.landingStage && s.landingStage !== 'DEORBIT') {
          const horizontal = add(s.velocity, scale(unit(s.position), -s.verticalSpeed));
          if (length(horizontal) > 1e-5) {
            minForwardAlignment = Math.min(minForwardAlignment, dot(rotate(s.orientation, FORWARD), unit(horizontal)));
          }
          maxMainThrottle = Math.max(maxMainThrottle, s.throttle);
        }
        if (s.landingStage === 'TRAJECTORY') {
          maxCoastThrust = Math.max(maxCoastThrust, s.throttle + s.vtolThrottle + s.subEngineThrottle);
        }
        if (s.landingStage === 'BRAKING' && s.retroBrake) {
          brakingThrottle = Math.max(brakingThrottle, s.subEngineThrottle);
          maxReverseAngle = Math.max(maxReverseAngle, s.subEngineAngle);
        }
        if (res.justLanded) {
          touchdown = res.touchdownSpeed;
          time = i / 10;
          break;
        }
      }
      expect(stages).toEqual(['DEORBIT', 'TRAJECTORY', 'BRAKING', 'FINAL_VERTICAL']);
      expect(maxCoastThrust).toBe(0);
      expect(maxMainThrottle).toBe(0);
      expect(minForwardAlignment).toBeGreaterThan(0.9);
      expect(maxReverseAngle).toBeGreaterThan(3);
      expect(brakingThrottle).toBeCloseTo(1);
      if (world.hasAtmosphere) expect(maxHeat).toBeGreaterThan(0.9);
      else expect(maxHeat).toBe(0);
      expect(time).toBeGreaterThan(45);
      expect(time).toBeLessThanOrEqual(110);
      expect(touchdown).toBeCloseTo(2, 2);
      const landed = flight.getShipState();
      expect(dot(rotate(landed.orientation, UP), landed.surfaceNormal)).toBeCloseTo(1, 9);
      if (approachHeading) {
        expect(dot(rotate(landed.orientation, FORWARD), approachHeading)).toBeGreaterThan(0.9);
      }
    });
  }

  it('releases reentry airbrakes in time for a forward approach with wings deployed', () => {
    const flight = new FlightController(home);
    flight.insertIntoQuickOrbit();
    flight.step(0, { ...neutral, toggleAutoLand: true });
    let deployed = false;
    for (let i = 0; i < 1200; i++) {
      const ship = flight.getShipState();
      if (ship.altitudeAGL < 100) break;
      const deploy: boolean = !deployed && ship.atmosphericDensity > 0.005;
      flight.step(0.1, { ...neutral, toggleAirbrake: deploy, toggleWings: deploy });
      deployed ||= deploy;
    }
    const approach = flight.getShipState();
    expect(approach).toMatchObject({ wingProgress: 1, airbrakeProgress: 0, landingStage: 'BRAKING' });
    expect(approach.altitudeAGL).toBeLessThan(100);
    expect(approach.horizontalSpeed).toBeGreaterThan(15);
    expect(flight.step(30, neutral).touchdownSpeed).toBeCloseTo(2, 2);
  });

  it('rotates 4 sub-engines across 360 degrees for VTOL, forward boost, descent, and reverse deceleration', () => {
    const flight = new FlightController(home);
    // Landed: pods point downward (+PI/2) ready for VTOL liftoff
    expect(flight.getShipState().subEngineAngle).toBeCloseTo(Math.PI / 2, 5);

    // Liftoff via VTOL keeps pods pointed down (+PI/2)
    flight.step(0.6, { ...neutral, vtolBoost: true });
    expect(flight.getShipState().subEngineAngle).toBeCloseTo(Math.PI / 2, 2);
    expect(flight.getShipState().subEngineThrottle).toBeCloseTo(1, 2);

    // In orbit: firing reverse brake swivels pods 180 deg forward (PI) and decelerates while facing prograde
    flight.insertIntoQuickOrbit();
    const speedBefore = flight.getShipState().speed;
    flight.step(1.5, { ...neutral, retroBrake: true });
    const braking = flight.getShipState();
    expect(Math.abs(Math.abs(braking.subEngineAngle) - Math.PI)).toBeLessThan(0.05);
    expect(braking.retroBrake).toBe(true);
    expect(braking.subEngineThrottle).toBeCloseTo(1, 2);
    expect(braking.speed).toBeLessThan(speedBefore - 30);

    // Gentle descent swivels pods upward (-PI/2) to push downward
    flight.step(1.2, { ...neutral, vtolDescend: true });
    expect(flight.getShipState().subEngineAngle).toBeCloseTo(-Math.PI / 2, 2);

    // Forward main thrust aligns pods aft (0 rad)
    flight.step(1.2, { ...neutral, setThrottle: 1 });
    expect(Math.abs(flight.getShipState().subEngineAngle)).toBeLessThan(0.05);
  });

  it('glides like a lifting-body plane in atmosphere and generates obvious reentry heat at high speed', () => {
    const flight = new FlightController(home);
    // Climb to ~2,500 m, pitch nose slightly up, accelerate to ~175 m/s forward airspeed, then cut engines to glide
    flight.step(12, { ...neutral, vtolBoost: true });
    flight.step(2.1, { ...neutral, setThrottle: 1 });
    flight.step(0.1, { ...neutral, setThrottle: 0, setSAS: 'STAB', pitch: 0.12 });
    const startGlide = flight.getShipState();
    expect(startGlide.horizontalSpeed).toBeGreaterThan(150);

    // Glide engine-off for 6 seconds: aerodynamic lift should prevent free-fall (free-fall would be ~-58 m/s!)
    flight.step(6, { ...neutral, setThrottle: 0 });
    const gliding = flight.getShipState();
    expect(gliding.verticalSpeed).toBeGreaterThan(-18);
    expect(gliding.horizontalSpeed).toBeGreaterThan(100);

    // Bank into a roll and confirm the lift vector carves a smooth horizontal turn
    const dirBefore = unit(gliding.velocity);
    flight.step(0.6, { ...neutral, roll: 1 });
    flight.step(2.5, neutral);
    const dirAfter = unit(flight.getShipState().velocity);
    expect(dot(dirBefore, dirAfter)).toBeLessThan(0.995);

    // Verify pronounced atmospheric reentry heating during upper-atmosphere entry (45 km @ 1.8 km/s)
    const entry = createCircularOrbitState(home, 45_000);
    Object.assign(flight['ship'], entry);
    flight.step(2.5, neutral);
    expect(flight.getShipState().reentryHeat).toBeGreaterThan(0.8);
  });

  it('trims excess orbital speed and radial drift, and disengages on fuel depletion', () => {
    const flight = new FlightController(home);
    flight.insertIntoQuickOrbit();
    const s = flight['ship'];
    s.velocity = add(scale(s.velocity, 1.1), scale(unit(s.position), 80));
    flight.step(0.1, { ...neutral, quickOrbitAssist: true });
    expect(s.orbitStage).toBe('CIRCULARIZE');
    flight.step(15, neutral);
    expect(s.orbitAssist).toBe(false);
    expect(s.sasMode).toBe('PROGRADE');
    expect(flight.getOrbitElements().eccentricity).toBeLessThan(0.008);
    s.fuel = 0;
    s.velocity = scale(s.velocity, 0.9);
    const result = flight.step(0.1, { ...neutral, quickOrbitAssist: true });
    expect(result.statusEvent).toContain('fuel depleted');
    expect(s.orbitAssist).toBe(false);
    expect(s.throttle).toBe(0);
  });

  it.each([home, moon, getPlanetById('pyros-forge')])('flies a continuous four-stage orbit burn from $name', world => {
    const flight = new FlightController(world);
    // Pressing ORBIT while landed engages physical maneuver (does NOT instantaneously teleport to 150 km!)
    flight.step(0.05, { ...neutral, quickOrbitAssist: true });
    expect(flight.getShipState().orbitAssist).toBe(true);
    expect(flight.getShipState().altitudeASL).toBeLessThan(1_000);

    const stages: string[] = [];
    let achieved = false;
    let retractionHeight = 0;
    let maxTurnRate = 0;
    let maxOvershoot = -Infinity;
    for (let i = 0; i < 1200 && !achieved; i++) {
      const res = flight.step(0.1, neutral);
      const s = flight.getShipState();
      if (!s.gearDeployed && !retractionHeight) retractionHeight = s.altitudeAGL;
      if (s.orbitStage && stages.at(-1) !== s.orbitStage) stages.push(s.orbitStage);
      if (s.orbitStage === 'GRAVITY_TURN') maxTurnRate = Math.max(maxTurnRate, length(s.angularVelocity));
      if (s.orbitStage === 'COAST_AP') expect(s.throttle + s.vtolThrottle).toBe(0);
      if (s.orbitStage === 'CIRCULARIZE') {
        maxOvershoot = Math.max(maxOvershoot, s.horizontalSpeed - flight.getOrbitElements().circularSpeed);
      }
      if (!s.orbitAssist && flight.getOrbitElements().isStableOrbit) {
        achieved = true;
        expect(res.statusEvent).toContain('Stable circular orbit');
      }
    }
    expect(achieved).toBe(true);
    expect(stages).toEqual(['LAUNCH', 'GRAVITY_TURN', 'COAST_AP', 'CIRCULARIZE']);
    expect(retractionHeight).toBeGreaterThan(60);
    expect(retractionHeight).toBeLessThan(75);
    expect(maxTurnRate).toBeLessThan(0.2);
    expect(maxOvershoot).toBeLessThanOrEqual(0);
    expect(flight.getShipState()).toMatchObject({
      gearDeployed: false, gearProgress: 0, sasMode: 'PROGRADE', throttle: 0, orbitStage: null,
    });
    const orbit = flight.getOrbitElements();
    expect(orbit.isStableOrbit).toBe(true);
    expect(orbit.eccentricity).toBeLessThan(0.02);
    expect(orbit.periapsisAltitude).toBeGreaterThan(Math.max(world.atmosphereHeight, 2 * world.terrainAmplitude));
    expect(flight.getShipState().fuel).toBeLessThan(1);
    const fuel = flight.getShipState().fuel;
    flight.step(10, neutral);
    expect(flight.getShipState().fuel).toBe(fuel);
    expect(flight.getOrbitElements().eccentricity).toBeCloseTo(orbit.eccentricity, 7);
  });
});
