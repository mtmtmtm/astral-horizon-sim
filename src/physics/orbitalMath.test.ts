import { describe, expect, it } from 'vitest';
import { PHYSICS_CONSTANTS as P, SHIP_CONSTANTS as S } from '../core/constants.ts';
import { samplePlanetTerrain } from '../core/terrainMath.ts';
import type { FlightInput, Vec3 } from '../core/types.ts';
import { GALAXY_WORLDS, getPlanetById } from '../data/galaxy.ts';
import { FlightController } from './flightController.ts';
import {
  computeOrbitElements, createCircularOrbitState, createLandedState, dot, FORWARD,
  length, rotate, sampleOrbitPath, scale, unit, UP,
} from './orbitalMath.ts';

const home = getPlanetById('aurelia-prime');
const moon = getPlanetById('selene-iv');
const neutral: FlightInput = {
  pitch: 0, yaw: 0, roll: 0, throttleDelta: 0, setThrottle: null,
  vtolBoost: false, vtolDescend: false, toggleGear: false, toggleHoverAssist: false,
  cycleSAS: false, setSAS: null, timeWarpDelta: 0, cycleCamera: false,
  toggleGalaxyMap: false, quickOrbitAssist: false,
};

describe('two-body mechanics', () => {
  it('gives the exact speed, energy, apsides and attitude for an inclined circular orbit', () => {
    const { position, velocity, orientation } = createCircularOrbitState(home, 1200, 0.73);
    const r = home.radius + 1200;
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
    expect(path.points).toHaveLength(161);
    expect(path.points[0]).toEqual(path.points[160]);
    for (const point of path.points) {
      expect(length(point)).toBeCloseTo(r, 9);
      expect(dot(point, unit(orbit.angularMomentum))).toBeCloseTo(0, 9);
    }
  });

  it('recovers apsidal positions and times on an eccentric ellipse at E = pi/2', () => {
    const a = 5000;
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

  it('keeps radius and energy stable throughout three full orbits at 100x', () => {
    const flight = new FlightController(home);
    flight.step(0, { ...neutral, quickOrbitAssist: true });
    flight.setTimeWarpIndex(6);
    expect(flight.getTimeWarp()).toBe(100);
    const start = flight.getOrbitElements();
    const r = start.semiMajorAxis;
    let maxError = 0;
    for (let i = 0; i < 360; i++) {
      flight.step(start.period / (120 * 100), neutral);
      maxError = Math.max(maxError, Math.abs(length(flight.getShipState().position) / r - 1));
    }
    expect(maxError).toBeLessThan(0.005);
    expect(length(flight.getShipState().position)).toBeCloseTo(r, 4);
    expect(flight.getOrbitElements().specificEnergy).toBeCloseTo(start.specificEnergy, 6);
    expect(flight.getShipState().fuel).toBe(1);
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
    expect(beforeAlt).toBeGreaterThan(1300);

    flight.insertIntoQuickOrbit();
    const afterShip = flight.getShipState();
    const afterOrbit = flight.getOrbitElements();
    expect(afterShip.altitudeASL).toBeCloseTo(beforeAlt, 3);
    expect(dot(rotate(afterShip.orientation, FORWARD), beforeNose)).toBeCloseTo(1, 6);
    expect(afterOrbit.eccentricity).toBeLessThan(1e-10);
    expect(afterShip.sasMode).toBe('STAB');
  });
});

describe('flight, guidance and surface contact', () => {
  it('starts level on the pad and lifts off with dorsal thrust', () => {
    const pad = createLandedState(home);
    const terrain = samplePlanetTerrain(home, home.launchpadDir);
    expect(length(pad.position)).toBeCloseTo(terrain.collisionRadius + S.GEAR_HEIGHT, 10);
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

  it('holds altitude, descends at 4 m/s, auto-deploys gear and reports one touchdown', () => {
    const flight = new FlightController(home);
    flight.step(2, { ...neutral, vtolBoost: true, toggleHoverAssist: true });
    expect(flight.getShipState().verticalSpeed).toBeCloseTo(12, 0);
    flight.step(4, { ...neutral, toggleGear: true });
    expect(flight.getShipState().gearProgress).toBe(0);
    expect(Math.abs(flight.getShipState().verticalSpeed)).toBeLessThan(0.01);
    const landing = flight.step(10, { ...neutral, vtolDescend: true });
    expect(landing.justLanded).toBe(true);
    expect(landing.touchdownSpeed).toBeCloseTo(4, 1);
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
    flight.setTimeWarpIndex(6);
    expect(flight.getTimeWarp()).toBe(100);
    flight.step(0.5, neutral);
    expect(flight.getTimeWarp()).toBe(1);
    expect(flight.getShipState().reentryHeat).toBeGreaterThan(0);
    expect(flight.step(30, neutral).statusEvent).toContain('Crush warning');
    expect(flight.getShipState().landed).toBe(false);
    expect(length(flight.getShipState().position)).toBeGreaterThan(gas.radius);
  });
});

describe('Space Jump', () => {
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
    expect(flight.getJumpState()).toMatchObject({ phase: 'CHARGING', tunnelIntensity: 0.175 });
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
  });
});
