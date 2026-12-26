import { PHYSICS_CONSTANTS as P, SHIP_CONSTANTS as S } from '../core/constants.ts';
import { samplePlanetTerrain } from '../core/terrainMath.ts';
import type {
  FlightInput, JumpState, OrbitElements, OrbitPathSample, PlanetDef, Quat, SASMode, ShipState, Vec3,
} from '../core/types.ts';
import { getPlanetById } from '../data/galaxy.ts';
import {
  add, align, clamp, computeOrbitElements, createCircularOrbitState, createLandedState,
  dot, facing, FORWARD, gravity, length, multiply, rotate, sampleOrbitPath, scale, unit, UP,
} from './orbitalMath.ts';

interface StepResult {
  justLanded: boolean;
  touchdownSpeed: number;
  justArrivedPlanet: PlanetDef | null;
  statusEvent: string | null;
}

const SAS_MODES: SASMode[] = ['OFF', 'STAB', 'PROGRADE', 'RETROGRADE', 'RADIAL_OUT', 'SURFACE_LEVEL'];
const PHASE_SECONDS = {
  CHARGING: P.JUMP_CHARGE_DURATION,
  JUMPING: P.JUMP_TUNNEL_DURATION,
  ARRIVING: P.JUMP_ARRIVE_DURATION,
};
const zero = (): Vec3 => ({ x: 0, y: 0, z: 0 });
const idleJump = (): JumpState => ({
  phase: 'IDLE', phaseProgress: 0, targetPlanetId: null, tunnelIntensity: 0, blockedReason: null,
});
const clearance = (s: ShipState) => s.gearDeployed ? S.GEAR_HEIGHT : S.HULL_RADIUS;
const density = (p: PlanetDef, altitude: number) => p.hasAtmosphere && altitude < p.atmosphereHeight
  ? p.atmosphereDensity * Math.exp(-Math.max(0, altitude) / p.atmosphereScaleHeight) : 0;

function initialState(planet: PlanetDef, landed: boolean): ShipState {
  return {
    ...(landed ? createLandedState(planet) : createCircularOrbitState(planet)),
    angularVelocity: zero(), rcsThrust: zero(), throttle: 0, vtolThrottle: 0, fuel: 1,
    gearDeployed: landed, gearProgress: landed ? 1 : 0, hoverAssist: false,
    sasMode: landed ? 'SURFACE_LEVEL' : 'STAB', landed,
    altitudeASL: 0, altitudeAGL: 0, verticalSpeed: 0, horizontalSpeed: 0, speed: 0,
    atmosphericDensity: 0, reentryHeat: 0, gForce: 0, lastTouchdownSpeed: 0,
    flightPhase: landed ? 'LANDED' : 'ORBIT',
  };
}

function sasTarget(s: ShipState, radial: Vec3): Quat | null {
  const q = s.orientation;
  const nose = rotate(q, FORWARD);
  switch (s.sasMode) {
    case 'PROGRADE':
    case 'RETROGRADE': {
      if (length(s.velocity) < 0.1) return null;
      const aim = scale(unit(s.velocity), s.sasMode === 'PROGRADE' ? 1 : -1);
      // Preserve roll where the local horizon is undefined.
      return Math.abs(dot(aim, radial)) > 0.995
        ? multiply(align(nose, aim), q) : facing(aim, radial);
    }
    case 'RADIAL_OUT':
      return multiply(align(nose, radial), q);
    case 'SURFACE_LEVEL':
      return multiply(align(rotate(q, UP), radial), q);
    default:
      return s.landed ? multiply(align(rotate(q, UP), radial), q) : null;
  }
}

function updateAttitude(s: ShipState, radial: Vec3, dt: number, input?: FlightInput) {
  const manual = input && (input.pitch || input.yaw || input.roll);
  // Manual steering while airborne releases auto-tracking SAS locks into STAB
  // so the ship holds the pilot's new attitude instead of snapping back.
  if (manual && !s.landed && s.sasMode !== 'OFF' && s.sasMode !== 'STAB') {
    const pitchOrRoll = Math.abs(input.pitch) > 0.05 || Math.abs(input.roll) > 0.05;
    const anySteer = pitchOrRoll || Math.abs(input.yaw) > 0.05;
    if (s.sasMode === 'SURFACE_LEVEL' ? pitchOrRoll : anySteer) {
      s.sasMode = 'STAB';
    }
  }
  let desired = zero();
  if (manual) {
    desired = scale({ x: input.pitch, y: input.yaw, z: input.roll }, S.MAX_ANGULAR_RATE);
  } else if (input) {
    const target = sasTarget(s, radial);
    if (target) {
      const q = s.orientation;
      const error = multiply({ x: -q.x, y: -q.y, z: -q.z, w: q.w }, target);
      const angle = 2 * Math.atan2(length(error), Math.abs(error.w));
      const rate = Math.min(4 * angle, Math.sqrt(1.5 * S.RCS_ANGULAR_ACCEL * angle), S.MAX_ANGULAR_RATE);
      desired = scale(unit(error), error.w < 0 ? -rate : rate);
    }
  }
  const damping = !input ? 3 : !manual && s.sasMode === 'OFF' && !s.landed ? 0.15 : 10;
  const change = add(desired, scale(s.angularVelocity, -1));
  const maxStep = S.RCS_ANGULAR_ACCEL * dt;
  const delta = scale(change, Math.min(1 - Math.exp(-damping * dt), maxStep / (length(change) || 1)));
  s.angularVelocity = add(s.angularVelocity, delta);
  s.rcsThrust = scale(delta, 1 / maxStep);
  const rate = length(s.angularVelocity);
  if (rate > 1e-12) {
    const halfAngle = rate * dt / 2;
    s.orientation = multiply(s.orientation, {
      ...scale(s.angularVelocity, Math.sin(halfAngle) / rate), w: Math.cos(halfAngle),
    });
  }
}

function propulsion(s: ShipState, planet: PlanetDef, input: FlightInput, radial: Vec3, r: number) {
  if (s.fuel <= 0) s.throttle = 0;
  const main = scale(rotate(s.orientation, FORWARD), s.throttle * S.MAIN_ENGINE_ACCEL);
  const up = rotate(s.orientation, UP);
  let lift = input.vtolBoost ? S.VTOL_ACCEL : 0;
  if (s.hoverAssist && !s.landed && r < planet.radius * 2 && dot(up, radial) > 0.15) {
    const targetSpeed = input.vtolBoost ? 12 : input.vtolDescend ? -4 : 0;
    const vertical = dot(s.velocity, radial);
    const centrifugal = (dot(s.velocity, s.velocity) - vertical ** 2) / r;
    const required = planet.mu / (r * r) - centrifugal - dot(main, radial) + 2.5 * (targetSpeed - vertical);
    lift = clamp(required / dot(up, radial), 0, S.VTOL_ACCEL);
  }
  if (s.fuel <= 0) lift = 0;
  s.vtolThrottle = lift / S.VTOL_ACCEL;
  return add(main, scale(up, lift));
}

export class FlightController {
  private planet: PlanetDef;
  private ship: ShipState;
  private jump = idleJump();
  private warpIndex = 0;

  constructor(initialPlanet: PlanetDef) {
    this.planet = initialPlanet;
    this.ship = initialState(initialPlanet, initialPlanet.landable);
    this.refreshTelemetry();
  }

  getPlanet(): PlanetDef { return this.planet; }
  getShipState(): ShipState {
    const s = this.ship;
    return {
      ...s, position: { ...s.position }, velocity: { ...s.velocity }, orientation: { ...s.orientation },
      angularVelocity: { ...s.angularVelocity }, rcsThrust: { ...s.rcsThrust },
    };
  }
  getOrbitElements(): OrbitElements {
    return computeOrbitElements(this.ship.position, this.ship.velocity, this.planet);
  }
  getOrbitPath(segments?: number): OrbitPathSample {
    return sampleOrbitPath(this.ship.position, this.ship.velocity, this.planet, segments);
  }
  getJumpState(): JumpState { return { ...this.jump }; }
  getTimeWarp(): number { return P.TIME_WARP_LEVELS[this.warpIndex]; }

  setTimeWarpIndex(index: number): void {
    const s = this.ship;
    const unsafe = s.landed || s.altitudeAGL < 250 || s.throttle > 0 || s.vtolThrottle > 0
      || (this.planet.hasAtmosphere && s.altitudeASL < this.planet.atmosphereHeight)
      || this.jump.phase !== 'IDLE';
    this.warpIndex = unsafe || !Number.isFinite(index) ? 0
      : clamp(Math.trunc(index), 0, P.TIME_WARP_LEVELS.length - 1);
  }

  canInitiateJump(targetPlanetId: string) {
    let reason = this.jump.blockedReason;
    if (this.jump.phase !== 'IDLE') reason = 'Space Jump already in progress';
    else if (!reason && targetPlanetId === this.planet.id) reason = 'Already at this planet';
    else if (!reason && getPlanetById(targetPlanetId).id !== targetPlanetId) reason = 'Unknown destination';
    return { ok: reason === null, reason };
  }

  initiateJump(targetPlanetId: string) {
    const result = this.canInitiateJump(targetPlanetId);
    if (result.ok) {
      this.warpIndex = 0;
      this.ship.throttle = this.ship.vtolThrottle = 0;
      this.jump = { ...idleJump(), phase: 'CHARGING', targetPlanetId };
      this.refreshTelemetry();
    }
    return result;
  }

  insertIntoQuickOrbit(): void {
    const p = this.planet;
    const s = this.ship;
    const rSafe = p.radius + Math.max(
      p.atmosphereHeight + 280,
      p.radius * P.CAPTURE_ORBIT_ALT_FACTOR
    );
    const currentR = length(s.position);
    const radial = currentR > 1e-6 ? scale(s.position, 1 / currentR) : unit(p.launchpadDir);
    const keepAltitude = !s.landed && currentR >= rSafe;
    const targetR = keepAltitude ? currentR : rSafe;

    // Preserve the pilot's current horizontal orbital plane or nose heading
    const vHoriz = add(s.velocity, scale(radial, -dot(s.velocity, radial)));
    const nose = rotate(s.orientation, FORWARD);
    const noseHoriz = add(nose, scale(radial, -dot(nose, radial)));
    let tangent: Vec3;
    if (length(vHoriz) > 2) {
      tangent = unit(vHoriz);
    } else if (length(noseHoriz) > 0.1) {
      tangent = unit(noseHoriz);
    } else {
      const east = { x: radial.z, y: 0, z: -radial.x };
      tangent = length(east) > 1e-6 ? unit(east) : FORWARD;
    }

    s.position = scale(radial, targetR);
    s.velocity = scale(tangent, Math.sqrt(p.mu / targetR));
    if (!keepAltitude) {
      s.orientation = facing(tangent, radial);
    }
    s.angularVelocity = zero();
    s.rcsThrust = zero();
    s.throttle = 0;
    s.vtolThrottle = 0;
    s.fuel = Math.max(s.fuel, 0.5);
    s.gearDeployed = false;
    s.gearProgress = 0;
    s.hoverAssist = false;
    s.landed = false;
    s.sasMode = 'STAB';
    this.jump = idleJump();
    this.warpIndex = 0;
    this.refreshTelemetry();
  }

  resetToSurface(): void {
    this.reset(this.planet.landable);
  }

  private reset(landed: boolean) {
    this.ship = initialState(this.planet, landed);
    this.jump = idleJump();
    this.warpIndex = 0;
    this.refreshTelemetry();
  }

  private advanceJump(dt: number, result: StepResult) {
    const jump = this.jump;
    while (dt > 0 && jump.phase !== 'IDLE') {
      const duration = PHASE_SECONDS[jump.phase];
      const elapsed = Math.min(dt, duration * (1 - jump.phaseProgress));
      dt -= elapsed;
      jump.phaseProgress = Math.min(1, jump.phaseProgress + elapsed / duration);
      const t = jump.phaseProgress;
      const smooth = t * t * (3 - 2 * t);
      if (jump.phase === 'CHARGING') {
        if (elapsed > 0) updateAttitude(this.ship, unit(this.ship.position), elapsed);
        jump.tunnelIntensity = smooth * 0.35;
      } else {
        jump.tunnelIntensity = jump.phase === 'JUMPING' ? 1 : 1 - smooth;
      }
      if (t < 1 - 1e-12) break;
      jump.phaseProgress = 0;
      if (jump.phase === 'CHARGING') {
        jump.phase = 'JUMPING';
        jump.tunnelIntensity = 1;
      } else if (jump.phase === 'JUMPING') {
        this.planet = getPlanetById(jump.targetPlanetId!);
        this.ship = initialState(this.planet, false);
        jump.phase = 'ARRIVING';
        result.justArrivedPlanet = this.planet;
        result.statusEvent = 'Orbital capture — ' + this.planet.name;
      } else {
        this.jump = idleJump();
        break;
      }
    }
  }

  step(dt: number, input: FlightInput): StepResult {
    const result: StepResult = {
      justLanded: false, touchdownSpeed: 0, justArrivedPlanet: null, statusEvent: null,
    };
    if (!Number.isFinite(dt) || dt < 0) return result;
    if (this.jump.phase !== 'IDLE') {
      this.advanceJump(dt, result);
    } else if (input.quickOrbitAssist) {
      this.insertIntoQuickOrbit();
      result.statusEvent = 'Circular orbit established';
    } else {
      const s = this.ship;
      if (input.toggleGear && !s.landed) s.gearDeployed = !s.gearDeployed;
      if (input.toggleHoverAssist) s.hoverAssist = !s.hoverAssist;
      if (input.cycleSAS) s.sasMode = SAS_MODES[(SAS_MODES.indexOf(s.sasMode) + 1) % SAS_MODES.length];
      if (input.setSAS) s.sasMode = input.setSAS;
      s.throttle = clamp(input.setThrottle ?? s.throttle + input.throttleDelta * dt * 0.5);
      this.setTimeWarpIndex(input.vtolBoost ? 0 : this.warpIndex + input.timeWarpDelta);
      // Consume wall time at the current warp so entry into unsafe airspace
      // immediately slows even a long frame down to real time.
      let remaining = dt;
      while (remaining > 1e-12) {
        const warp = this.getTimeWarp();
        const h = Math.min(P.MAX_SUBSTEP, remaining * warp);
        this.integrate(h, input, result);
        remaining -= h / warp;
      }
    }
    this.refreshTelemetry();
    return result;
  }

  private integrate(dt: number, input: FlightInput, result: StepResult) {
    const s = this.ship;
    const p = this.planet;
    const r = length(s.position);
    const radial = scale(s.position, 1 / r);
    const g = p.mu / (r * r);
    s.gearProgress = clamp(s.gearProgress + (s.gearDeployed ? 1 : -1) * dt * 1.5);
    updateAttitude(s, radial, dt, input);
    const thrust = propulsion(s, p, input, radial, r);
    const lifting = dot(thrust, radial) > g;
    const rho = density(p, r - p.radius);
    const speed = length(s.velocity);
    const heat = clamp(rho * speed ** 3 / 2e6);
    s.reentryHeat += (heat - s.reentryHeat) * (1 - Math.exp(-dt * 1.5));
    if (s.landed && !lifting) return;
    s.landed = false;
    s.fuel = Math.max(0, s.fuel - S.FUEL_BURN_RATE * (s.throttle + s.vtolThrottle) * dt);

    // Velocity Verlet. Center both gravity kicks on the drift, with drag
    // evaluated using the predicted end velocity for the second kick.
    const force = add(thrust, scale(s.velocity, -S.DRAG_COEFF * rho * speed));
    const accel = add(gravity(s.position, p.mu), force);
    const half = add(s.velocity, scale(accel, dt / 2));
    s.position = add(s.position, scale(half, dt));
    const altitude = length(s.position) - p.radius;
    const endDensity = density(p, altitude);
    const predicted = add(half, scale(accel, dt / 2));
    const endForce = add(thrust, scale(predicted, -S.DRAG_COEFF * endDensity * length(predicted)));
    s.velocity = add(half, scale(add(gravity(s.position, p.mu), endForce), dt / 2));
    s.gForce = length(endForce) / 9.81;

    if ((p.hasAtmosphere && altitude < p.atmosphereHeight) || s.vtolThrottle > 0) this.warpIndex = 0;
    // Terrain noise is bounded well below twice its amplitude. Skip the
    // expensive sampler in deep space, but check exact AGL near the warp limit.
    const margin = this.warpIndex > 0 ? 250 : 0;
    if (altitude > Math.max(p.terrainAmplitude * 2, p.seaLevel) + clearance(s) + margin) return;
    const ground = samplePlanetTerrain(p, s.position).collisionRadius;
    const agl = altitude + p.radius - ground - clearance(s);
    if (agl < 250) this.warpIndex = 0;
    if (agl <= 0) this.contact(ground, lifting, result);
  }

  private contact(ground: number, lifting: boolean, result: StepResult) {
    const s = this.ship;
    const radial = unit(s.position);
    const vertical = dot(s.velocity, radial);
    const impact = Math.max(0, -vertical);
    s.position = scale(radial, ground + clearance(s));
    if (!this.planet.landable) {
      const rebound = clamp(impact * 0.25, 8, 22);
      s.velocity = add(s.velocity, scale(radial, Math.max(0, rebound - vertical)));
      result.statusEvent = 'Crush warning — dense cloud deck';
    } else if (lifting || vertical > 0) {
      s.velocity = add(s.velocity, scale(radial, impact));
    } else {
      const gearUp = !s.gearDeployed;
      s.gearDeployed = true;
      s.position = scale(radial, ground + S.GEAR_HEIGHT);
      s.velocity = zero();
      s.landed = true;
      s.fuel = 1;
      s.throttle = s.vtolThrottle = 0;
      s.sasMode = 'SURFACE_LEVEL';
      s.lastTouchdownSpeed = result.touchdownSpeed = impact;
      result.justLanded = true;
      result.statusEvent = impact > S.SAFE_LANDING_SPEED
        ? 'Hard landing! Gear absorbed impact'
        : (gearUp ? 'Gear auto-deployed' : 'Touchdown confirmed') + ' — ' + impact.toFixed(1) + ' m/s';
    }
  }

  private refreshTelemetry() {
    const s = this.ship;
    const p = this.planet;
    const r = length(s.position);
    s.altitudeASL = r - p.radius;
    s.altitudeAGL = s.landed ? 0 : Math.max(0, r - samplePlanetTerrain(p, s.position).collisionRadius - clearance(s));
    s.verticalSpeed = dot(s.position, s.velocity) / r;
    s.speed = length(s.velocity);
    s.horizontalSpeed = Math.sqrt(Math.max(0, dot(s.velocity, s.velocity) - s.verticalSpeed ** 2));
    s.atmosphericDensity = density(p, s.altitudeASL);
    if (s.landed) s.gForce = p.mu / (r * r * 9.81);
    if (this.jump.phase !== 'IDLE') s.flightPhase = 'JUMPING';
    else if (s.landed) s.flightPhase = 'LANDED';
    else if (p.hasAtmosphere && s.altitudeASL < p.atmosphereHeight) s.flightPhase = 'ATMOSPHERIC';
    else {
      const orbit = this.getOrbitElements();
      s.flightPhase = !orbit.isBound ? 'ESCAPE' : orbit.isStableOrbit ? 'ORBIT' : 'SUBORBITAL';
    }
    if (s.landed) this.jump.blockedReason = 'Take off and clear atmosphere before Space Jump';
    else if (p.hasAtmosphere && s.altitudeASL < p.atmosphereHeight + P.JUMP_MIN_CLEARANCE)
      this.jump.blockedReason = 'Climb above atmosphere to engage Jump Drive';
    else if (!p.hasAtmosphere && s.altitudeAGL < P.JUMP_MIN_CLEARANCE)
      this.jump.blockedReason = 'Gain safe orbital clearance before Space Jump';
    else this.jump.blockedReason = null;
  }
}
