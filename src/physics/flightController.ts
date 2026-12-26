import { PHYSICS_CONSTANTS as P, SHIP_CONSTANTS as S } from '../core/constants.ts';
import { samplePlanetTerrain } from '../core/terrainMath.ts';
import type {
  FlightInput, JumpState, OrbitElements, OrbitPathSample, PlanetDef, Quat, SASMode, ShipState, Vec3,
} from '../core/types.ts';
import { getPlanetById } from '../data/galaxy.ts';
import {
  add, align, clamp, computeOrbitElements, createCircularOrbitState, createLandedState,
  cross, dot, facing, FORWARD, gravity, length, multiply, rotate, sampleOrbitPath,
  sampleSurfaceNormal, scale, unit, UP,
} from './orbitalMath.ts';

interface StepResult {
  justLanded: boolean;
  touchdownSpeed: number;
  justArrivedPlanet: PlanetDef | null;
  statusEvent: string | null;
}

const SAS_MODES: SASMode[] = [
  'OFF', 'STAB', 'PROGRADE', 'RETROGRADE', 'NORMAL', 'ANTI_NORMAL',
  'RADIAL_OUT', 'RADIAL_IN', 'SURFACE_LEVEL',
];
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
    gearDeployed: landed, gearProgress: landed ? 1 : 0, hoverAssist: false, autoLandAssist: false,
    sasMode: landed ? 'SURFACE_LEVEL' : 'STAB', landed,
    altitudeASL: 0, altitudeAGL: 0, verticalSpeed: 0, horizontalSpeed: 0, speed: 0,
    atmosphericDensity: 0, dynamicPressure: 0, reentryHeat: 0, gForce: 0, twr: 0, orbitalDeltaV: 0,
    surfaceNormal: { ...UP }, terrainSlopeDeg: 0, distanceToPad: Infinity, suicideBurnAltitude: 0,
    lastTouchdownSpeed: 0, landingScore: null,
    flightPhase: landed ? 'LANDED' : 'ORBIT',
  };
}

function sasTarget(s: ShipState, radial: Vec3, level: Vec3): Quat | null {
  const q = s.orientation;
  const nose = rotate(q, FORWARD);
  const levelAttitude = () => multiply(align(rotate(q, UP), level), q);
  if (s.autoLandAssist) return levelAttitude();
  switch (s.sasMode) {
    case 'PROGRADE':
    case 'RETROGRADE': {
      if (length(s.velocity) < 0.1) return null;
      const aim = scale(unit(s.velocity), s.sasMode === 'PROGRADE' ? 1 : -1);
      // Preserve roll where the local horizon is undefined.
      return Math.abs(dot(aim, radial)) > 0.995
        ? multiply(align(nose, aim), q) : facing(aim, radial);
    }
    case 'NORMAL':
    case 'ANTI_NORMAL': {
      const h = cross(s.position, s.velocity);
      if (length(h) <= 1e-3) return null;
      const aim = scale(unit(h), s.sasMode === 'NORMAL' ? 1 : -1);
      return multiply(align(nose, aim), q);
    }
    case 'RADIAL_OUT':
    case 'RADIAL_IN':
      return multiply(align(nose, s.sasMode === 'RADIAL_OUT' ? radial : scale(radial, -1)), q);
    case 'SURFACE_LEVEL':
      return levelAttitude();
    default:
      return s.landed ? levelAttitude() : null;
  }
}

function updateAttitude(s: ShipState, radial: Vec3, dt: number, input?: FlightInput, level = radial) {
  const manual = input && !s.autoLandAssist && (input.pitch || input.yaw || input.roll);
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
  if (manual && !(s.sasMode === 'SURFACE_LEVEL' && !input.pitch && !input.roll)) {
    desired = scale({ x: input.pitch, y: input.yaw, z: input.roll }, S.MAX_ANGULAR_RATE);
  } else if (input) {
    const target = sasTarget(s, radial, level);
    if (target) {
      const q = s.orientation;
      const error = multiply({ x: -q.x, y: -q.y, z: -q.z, w: q.w }, target);
      const angle = 2 * Math.atan2(length(error), Math.abs(error.w));
      const rate = Math.min(4 * angle, Math.sqrt(1.5 * S.RCS_ANGULAR_ACCEL * angle), S.MAX_ANGULAR_RATE);
      desired = scale(unit(error), error.w < 0 ? -rate : rate);
    }
    if (manual) desired.y = input.yaw * S.MAX_ANGULAR_RATE;
  }
  const damping = !input ? 3 : !manual && !s.autoLandAssist && s.sasMode === 'OFF' && !s.landed ? 0.15 : 10;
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

function landingGuidance(s: ShipState, planet: PlanetDef, radial: Vec3, r: number) {
  const { groundRadius, normal } = sampleSurfaceNormal(planet, s.position);
  const agl = r - groundRadius - S.GEAR_HEIGHT;
  if (agl < 180) s.gearDeployed = true;
  const drift = add(s.velocity, scale(radial, -dot(s.velocity, radial)));
  const speed = length(drift);
  // Lean into the braking burn at altitude, then match the local slope at the feet.
  const tilt = clamp((agl - 40) / 100) * Math.min(0.45, speed * 0.02);
  const slope = clamp(1 - agl / 35);
  const up = unit(add(add(scale(radial, 1 - slope), scale(normal, slope)), scale(unit(drift), -tilt)));
  // Start the flare just above 15 m so actual sink rate can settle below 2.5 m/s.
  const descent = Math.min(clamp(agl * 0.16, 2, 26), 2 + 0.3 * Math.max(0, agl - 15));
  const targetSpeed = speed > 12 ? -Math.min(2, descent * 0.25) : -descent;
  return { up, targetSpeed };
}

function propulsion(
  s: ShipState, planet: PlanetDef, input: FlightInput, radial: Vec3, r: number, landingSpeed?: number,
) {
  if (s.fuel <= 0) {
    s.throttle = s.vtolThrottle = 0;
    return zero();
  }
  const main = scale(rotate(s.orientation, FORWARD), s.throttle * S.MAIN_ENGINE_ACCEL);
  const up = rotate(s.orientation, UP);
  let lift = input.vtolBoost ? S.VTOL_ACCEL : 0;
  let brake = zero();
  if (s.autoLandAssist || (s.hoverAssist && !s.landed && r < planet.radius * 2)) {
    const targetSpeed = landingSpeed ?? (input.vtolBoost ? 14 : input.vtolDescend ? -5 : 0);
    const vertical = dot(s.velocity, radial);
    const drift = add(s.velocity, scale(radial, -vertical));
    const centrifugal = dot(drift, drift) / r;
    const required = planet.mu / (r * r) - centrifugal - dot(main, radial) + 2.5 * (targetSpeed - vertical);
    const projection = dot(up, radial);
    if (projection > 0.15) lift = clamp(required / projection, 0, S.VTOL_ACCEL);
    if (s.autoLandAssist || s.throttle < 0.05) {
      // Cancel tilt-induced sideways thrust at low speeds without cancelling a high-speed braking burn.
      const lateralLift = scale(add(up, scale(radial, -projection)), lift);
      const demand = add(scale(drift, -2.5), scale(lateralLift, -1));
      brake = scale(demand, Math.min(1, S.LATERAL_BRAKE_ACCEL / (length(demand) || 1)));
    }
  }
  s.vtolThrottle = lift / S.VTOL_ACCEL;
  return add(add(main, scale(up, lift)), brake);
}

function aerodynamicForce(velocity: Vec3, rho: number, nose: Vec3): Vec3 {
  if (rho <= 0) return zero();
  const speed = length(velocity);
  const crossFlow = add(velocity, scale(nose, -dot(velocity, nose)));
  const stability = 0.25 * clamp((speed - 20) / 80);
  return scale(add(velocity, scale(crossFlow, stability)), -S.DRAG_COEFF * rho * speed);
}

function padDistance(planet: PlanetDef, position: Vec3) {
  if (!planet.landable) return Infinity;
  const { collisionRadius } = samplePlanetTerrain(planet, planet.launchpadDir);
  return length(add(position, scale(planet.launchpadDir, -collisionRadius)));
}

function landingScore(impact: number, distance: number, slope: number) {
  if (distance <= S.STARPORT_PAD_RADIUS && impact <= S.SAFE_LANDING_SPEED) return 'STARPORT PAD TOUCHDOWN';
  if (impact <= S.PRECISION_LANDING_SPEED && slope <= S.SAFE_LANDING_SLOPE_DEG) return 'PRECISION LANDING';
  if (impact <= 8.5) return 'SOFT TOUCHDOWN';
  if (impact <= S.SAFE_LANDING_SPEED) return 'FIRM LANDING';
  return 'HARD LANDING';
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
      surfaceNormal: { ...s.surfaceNormal },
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
    const unsafe = s.landed || s.autoLandAssist || s.altitudeAGL < 250 || s.throttle > 0 || s.vtolThrottle > 0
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
      this.ship.autoLandAssist = false;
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
    s.autoLandAssist = false;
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
      if (input.toggleAutoLand) {
        if (!this.planet.landable) result.statusEvent = 'Auto-land unavailable on gas giants';
        else if (s.landed) result.statusEvent = 'Auto-land unavailable while landed';
        else {
          s.autoLandAssist = !s.autoLandAssist;
          result.statusEvent = s.autoLandAssist ? 'Auto-land engaged' : 'Auto-land disengaged';
          if (s.autoLandAssist) {
            s.hoverAssist = false;
            s.sasMode = 'STAB';
          }
        }
      }
      if (s.autoLandAssist && (input.vtolBoost || s.throttle > 0.15)) {
        s.autoLandAssist = false;
        result.statusEvent = 'Auto-land disengaged by pilot';
      }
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
    const guidance = s.autoLandAssist ? landingGuidance(s, p, radial, r) : null;
    if (guidance && input.throttleDelta <= 0) s.throttle = Math.max(0, s.throttle - dt);
    s.gearProgress = clamp(s.gearProgress + (s.gearDeployed ? 1 : -1) * dt * 1.5);
    updateAttitude(s, radial, dt, input, guidance?.up ?? (s.landed ? s.surfaceNormal : radial));
    const thrust = propulsion(s, p, input, radial, r, guidance?.targetSpeed);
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
    const nose = rotate(s.orientation, FORWARD);
    const force = add(thrust, aerodynamicForce(s.velocity, rho, nose));
    const accel = add(gravity(s.position, p.mu), force);
    const half = add(s.velocity, scale(accel, dt / 2));
    s.position = add(s.position, scale(half, dt));
    const altitude = length(s.position) - p.radius;
    const endDensity = density(p, altitude);
    const predicted = add(half, scale(accel, dt / 2));
    const endForce = add(thrust, aerodynamicForce(predicted, endDensity, nose));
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
    if (agl <= 0) this.contact(ground, result);
  }

  private contact(ground: number, result: StepResult) {
    const s = this.ship;
    const radial = unit(s.position);
    const vertical = dot(s.velocity, radial);
    const impact = Math.max(0, -vertical);
    s.position = scale(radial, ground + clearance(s));
    if (!this.planet.landable) {
      const rebound = clamp(impact * 0.25, 8, 22);
      s.velocity = add(s.velocity, scale(radial, Math.max(0, rebound - vertical)));
      result.statusEvent = 'Crush warning — dense cloud deck';
    } else if (vertical <= 0) {
      const gearUp = !s.gearDeployed;
      s.gearDeployed = true;
      s.position = scale(radial, ground + S.GEAR_HEIGHT);
      const surface = sampleSurfaceNormal(this.planet, radial);
      s.surfaceNormal = surface.normal;
      s.orientation = multiply(align(rotate(s.orientation, UP), surface.normal), s.orientation);
      s.angularVelocity = zero();
      s.rcsThrust = zero();
      s.velocity = zero();
      s.landed = true;
      s.autoLandAssist = false;
      s.fuel = 1;
      s.throttle = s.vtolThrottle = 0;
      s.sasMode = 'SURFACE_LEVEL';
      s.lastTouchdownSpeed = result.touchdownSpeed = impact;
      s.landingScore = landingScore(impact, padDistance(this.planet, s.position), surface.slopeDeg);
      result.justLanded = true;
      const warning = impact > S.SAFE_LANDING_SPEED ? 'Hard landing! Gear absorbed impact. ' : '';
      const gear = gearUp ? 'Gear auto-deployed. ' : '';
      result.statusEvent = warning + gear + s.landingScore + ' · ' + impact.toFixed(1) + ' m/s';
    }
  }

  private refreshTelemetry() {
    const s = this.ship;
    const p = this.planet;
    const r = length(s.position);
    const g = p.mu / (r * r);
    const surface = sampleSurfaceNormal(p, s.position);
    s.surfaceNormal = surface.normal;
    s.terrainSlopeDeg = surface.slopeDeg;
    s.distanceToPad = padDistance(p, s.position);
    s.altitudeASL = r - p.radius;
    s.altitudeAGL = s.landed ? 0 : Math.max(0, r - surface.groundRadius - clearance(s));
    s.verticalSpeed = dot(s.position, s.velocity) / r;
    s.speed = length(s.velocity);
    s.horizontalSpeed = Math.sqrt(Math.max(0, dot(s.velocity, s.velocity) - s.verticalSpeed ** 2));
    s.atmosphericDensity = density(p, s.altitudeASL);
    s.dynamicPressure = 0.5 * s.atmosphericDensity * s.speed ** 2;
    s.twr = S.MAIN_ENGINE_ACCEL / Math.max(0.1, g);
    s.orbitalDeltaV = s.fuel / S.FUEL_BURN_RATE * S.MAIN_ENGINE_ACCEL;
    s.suicideBurnAltitude = !s.landed && s.verticalSpeed < -0.5 && S.VTOL_ACCEL > g
      ? s.verticalSpeed ** 2 / (2 * (S.VTOL_ACCEL - g)) : 0;
    if (s.landed) s.gForce = g / 9.81;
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
