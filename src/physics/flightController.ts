import { PHYSICS_CONSTANTS as P, SHIP_CONSTANTS as S } from '../core/constants.ts';
import { samplePlanetTerrain } from '../core/terrainMath.ts';
import type {
  FlightInput, JumpState, LandingStage, NpcShipState, OrbitElements, OrbitPathSample, PlanetDef, Quat, SASMode,
  ShipState, SpaceStationState, Vec3,
} from '../core/types.ts';
import { getPlanetById } from '../data/galaxy.ts';
import {
  add, align, captureAltitude, clamp, computeOrbitElements, createLandedState,
  cross, dot, facing, FORWARD, gravity, length, multiply, rotate, sampleOrbitPath,
  sampleSurfaceNormal, scale, unit, UP,
} from './orbitalMath.ts';
import { OrbitalTraffic, type StationPose } from './orbitalTraffic.ts';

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
const WARP_MIN_AGL = 2_500;
const COAST_SUBSTEP = 0.25;
const LANDING_COAST_RATE = 16;
const difference = (a: Vec3, b: Vec3) => add(a, scale(b, -1));
const dockPoint = (station: StationPose, offset = 7.5) =>
  add(station.dockPortPosition, scale(station.dockPortNormal, offset));
const idleJump = (): JumpState => ({
  phase: 'IDLE', phaseProgress: 0, targetPlanetId: null, tunnelIntensity: 0, blockedReason: null,
});
const clearance = (s: ShipState) => s.gearDeployed ? S.GEAR_HEIGHT : S.HULL_RADIUS;
const density = (p: PlanetDef, altitude: number) => p.hasAtmosphere && altitude < p.atmosphereHeight
  ? p.atmosphereDensity * Math.exp(-Math.max(0, altitude) / p.atmosphereScaleHeight) : 0;

function initialState(planet: PlanetDef, traffic: OrbitalTraffic, landed: boolean): ShipState {
  return {
    ...(landed ? createLandedState(planet) : traffic.captureState()),
    angularVelocity: zero(), rcsThrust: zero(), throttle: 0, vtolThrottle: 0, fuel: 1,
    gearDeployed: landed, gearProgress: landed ? 1 : 0, hoverAssist: false, autoLandAssist: false,
    landingStage: null, dockingAssist: false, dockingPhase: 'FREE',
    solarPanelDeployed: false, solarPanelProgress: 0, solarPanelAngle: 0, takeoffSmokeIntensity: 0,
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

function updateAttitude(
  s: ShipState, radial: Vec3, dt: number, input?: FlightInput, level = radial, dockingTarget?: Quat,
) {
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
  } else if (input || dockingTarget) {
    const target = dockingTarget ?? sasTarget(s, radial, level);
    if (target) {
      const q = s.orientation;
      const error = multiply({ x: -q.x, y: -q.y, z: -q.z, w: q.w }, target);
      const angle = 2 * Math.atan2(length(error), Math.abs(error.w));
      const rate = Math.min(4 * angle, Math.sqrt(1.5 * S.RCS_ANGULAR_ACCEL * angle), S.MAX_ANGULAR_RATE);
      desired = scale(unit(error), error.w < 0 ? -rate : rate);
    }
    if (manual) desired.y = input.yaw * S.MAX_ANGULAR_RATE;
  }
  const damping = !input && !dockingTarget ? 3
    : !manual && !s.autoLandAssist && s.sasMode === 'OFF' && !s.landed ? 0.15 : 10;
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

interface LandingGuidance {
  stage: LandingStage;
  targetOrientation: Quat | null;
  level: Vec3;
  throttle: number;
  vtolTargetSpeed: number | null;
  lateralBrake: boolean;
}

/**
 * Multi-stage spacecraft landing procedure:
 * 1. DEORBIT: Burn retrograde in orbit until periapsis dips below the surface.
 * 2. TRAJECTORY: Coast/aerobrake along the natural curved descent arc facing retrograde.
 * 3. BRAKING: Fire main engines retrograde along the curved trajectory to shed speed.
 * 4. FINAL_VERTICAL: Below ~105 m AGL, pitch upright to surface normal, deploy gear,
 *    cancel remaining lateral drift, and perform a vertical VTOL touchdown & flare.
 */
function landingGuidance(
  s: ShipState, planet: PlanetDef, radial: Vec3, r: number, headingHint: Vec3 | null,
): LandingGuidance {
  const groundRadius = samplePlanetTerrain(planet, radial).collisionRadius;
  const agl = Math.max(0, r - groundRadius - S.GEAR_HEIGHT);
  // The landing clock also checks clearance between rendered frames.
  s.altitudeAGL = agl;
  const g = planet.mu / (r * r);
  const vVert = dot(s.velocity, radial);
  const vDown = Math.max(0, -vVert);
  const drift = add(s.velocity, scale(radial, -vVert));
  const vHoriz = length(drift);
  const speed = length(s.velocity);
  const finalAltitude = 105;

  if (agl <= finalAltitude || s.landingStage === 'FINAL_VERTICAL') {
    const { normal } = sampleSurfaceNormal(planet, s.position);
    s.gearDeployed = true;
    const tilt = clamp((agl - 35) / 70) * Math.min(0.32, vHoriz * 0.018);
    const slope = clamp(1 - agl / 38);
    const up = unit(
      add(
        add(scale(radial, 1 - slope), scale(normal, slope)),
        vHoriz > 0.5 ? scale(unit(drift), -tilt) : zero()
      )
    );
    // Swing the nose forward along the descent heading instead of descending backward from retrograde braking.
    const desiredFwd = headingHint ?? (vHoriz > 0.5 ? unit(drift) : rotate(s.orientation, FORWARD));
    const fwdProj = add(desiredFwd, scale(up, -dot(desiredFwd, up)));
    const targetOrientation = length(fwdProj) > 1e-4 ? facing(unit(fwdProj), up) : null;
    // Smooth vertical descent slowing into a 2.0 m/s flare right before touchdown
    const descent = Math.min(clamp(agl * 0.16, 2, 18), 2 + 0.28 * Math.max(0, agl - 15));
    const vtolTargetSpeed = vHoriz > 12 ? -Math.min(2.2, descent * 0.35) : -descent;
    return {
      stage: 'FINAL_VERTICAL',
      targetOrientation,
      level: up,
      throttle: 0,
      vtolTargetSpeed,
      lateralBrake: true,
    };
  }

  const retro = speed > 1 ? scale(unit(s.velocity), -1) : radial;
  const nose = rotate(s.orientation, FORWARD);
  const target = Math.abs(dot(retro, radial)) > 0.99
    ? multiply(align(nose, retro), s.orientation) : facing(retro, radial);
  const guidance = { targetOrientation: target, level: radial, vtolTargetSpeed: null, lateralBrake: false };
  s.gearDeployed = false;

  // Once committed to the descent, drag and local relief must never restart deorbit.
  if ((s.landingStage === null || s.landingStage === 'DEORBIT') && agl > 2_500 && vHoriz > 18) {
    const orbit = computeOrbitElements(s.position, s.velocity, planet);
    const gap = orbit.periapsisAltitude + planet.radius * 0.28;
    if (!orbit.isBound || gap > 0) {
      const throttle = orbit.isBound ? clamp(gap / (planet.radius * 0.45), 0.16, 1) : 1;
      return { ...guidance, stage: 'DEORBIT', throttle: dot(nose, retro) > 0.98 ? throttle : 0 };
    }
  }

  // Allow time to cancel the full velocity vector. During that burn gravity
  // steepens the flight path, even when initial radial speed is near zero.
  const aRetro = S.MAIN_ENGINE_ACCEL * 0.75 - g;
  const burnTime = speed / aRetro;
  const stopDistance = (vDown + 0.5 * g * burnTime) * burnTime / 2;
  const handoffSpeed = 16;
  const cushion = handoffSpeed ** 2 / (2 * (S.VTOL_ACCEL - g));
  // Leave extra clearance on a shallow approach over rising ground. This
  // margin shrinks with lateral speed so it vanishes for a vertical descent.
  const brakingStartAlt = finalAltitude + cushion + 20 + stopDistance + 0.85 * vHoriz;
  if (s.landingStage !== 'BRAKING' && agl > brakingStartAlt) {
    return { ...guidance, stage: 'TRAJECTORY', throttle: 0 };
  }

  // Track the stopping distance continuously as drag, gravity and terrain change.
  const demand = clamp(0.6 + (brakingStartAlt - agl) / (10 + stopDistance * 0.025));
  const aligned = clamp((dot(nose, retro) - 0.72) / 0.24);
  const throttle = Math.min(demand, clamp((speed - handoffSpeed) / 5)) * aligned;
  return { ...guidance, stage: 'BRAKING', throttle };
}

/** Steer in the station's rotating frame, following the short arc above the atmosphere. */
function dockingGuidance(s: ShipState, station: StationPose, planet: PlanetDef, radial: Vec3) {
  const axis = station.dockPortNormal;
  const outward = unit(station.position);
  const r = length(s.position);
  // Outside the station orbit, limit frame speed to orbital speed, even on escape trajectories.
  const omega = scale(cross(outward, station.velocity), 1 / Math.max(r, station.orbitRadius));
  const frameVelocity = cross(omega, s.position);
  const relative = difference(s.velocity, frameVelocity);
  const offset = difference(s.position, dockPoint(station));
  const along = dot(offset, axis);
  const distance = length(offset);
  const maxThrust = S.MAIN_ENGINE_ACCEL * 1.4;
  let desired: Vec3;
  if (distance <= 130 && (along >= 45 || (s.dockingPhase === 'APPROACH' && along >= 0))) {
    s.dockingPhase = 'APPROACH';
    const lateral = difference(offset, scale(axis, along));
    const closing = clamp(distance * 0.21, 2.2, 20);
    desired = add(scale(axis, -Math.min(closing, Math.max(0, along - length(lateral) * 0.45))),
      scale(lateral, -Math.min(1, 20 / (length(lateral) || 1))));
  } else {
    s.dockingPhase = 'RENDEZVOUS';
    // Pass under the station spine when overtaking from astern.
    const stage = dockPoint(station, 75);
    const waypoint = add(stage, scale(outward, -85 * clamp(-along / 80) * clamp((600 - distance) / 300)));
    const tangent = difference(waypoint, scale(radial, dot(waypoint, radial)));
    const arc = r * Math.atan2(length(tangent), dot(waypoint, radial));
    const direction = length(tangent) > 1e-8 ? unit(tangent) : axis;
    const error = add(scale(direction, arc), scale(radial, length(waypoint) - r));
    // Reserve acceleration for braking by limiting the centripetal force.
    const alongTrack = dot(direction, frameVelocity);
    const crossTrack = difference(frameVelocity, scale(direction, alongTrack));
    const cruise = Math.sqrt(planet.mu / r + maxThrust * 0.7 * r - dot(crossTrack, crossTrack)) - alongTrack;
    const speed = Math.min(cruise, Math.sqrt(2 * 26 * length(error)), length(error) * 1.5);
    desired = scale(unit(error), speed);
  }
  // Compensate for the rotating frame, orbital curvature and gravity. Limit
  // the actual applied thrust so approach and cancellation preserve momentum.
  const drift = difference(relative, scale(radial, dot(radial, relative)));
  const frame = cross(omega, add(s.velocity, relative));
  const correction = scale(difference(desired, relative), 3);
  const acceleration = add(add(frame, correction), scale(radial, -dot(drift, drift) / r));
  let thrust = difference(acceleration, gravity(s.position, planet.mu));
  thrust = scale(thrust, Math.min(1, maxThrust / (length(thrust) || 1)));
  const height = r - planet.radius - planet.atmosphereHeight - 8_000;
  const sink = -dot(s.velocity, radial);
  if (sink > 0 && height < sink ** 2 / (2 * 24) + 5) thrust = scale(radial, maxThrust);
  const aim = s.dockingPhase === 'APPROACH' ? scale(axis, -1) : unit(thrust);
  s.throttle = length(thrust) / maxThrust;
  return { thrust, target: facing(aim, outward) };
}

function propulsion(
  s: ShipState, planet: PlanetDef, input: FlightInput, radial: Vec3, r: number, guidance?: LandingGuidance | null,
) {
  if (s.fuel <= 0) {
    s.throttle = s.vtolThrottle = 0;
    return zero();
  }
  const main = scale(rotate(s.orientation, FORWARD), s.throttle * S.MAIN_ENGINE_ACCEL);
  const up = rotate(s.orientation, UP);
  let lift = input.vtolBoost ? S.VTOL_ACCEL : 0;
  let brake = zero();

  const useAutoVtol = guidance && guidance.vtolTargetSpeed !== null;
  const useHover = !s.autoLandAssist && s.hoverAssist && !s.landed && r < planet.radius * 1.5;
  if (useAutoVtol || useHover) {
    const targetSpeed = useAutoVtol
      ? guidance.vtolTargetSpeed!
      : (input.vtolBoost ? 14 : input.vtolDescend ? -5 : 0);
    const vertical = dot(s.velocity, radial);
    const drift = add(s.velocity, scale(radial, -vertical));
    const centrifugal = dot(drift, drift) / r;
    const required = planet.mu / (r * r) - centrifugal - dot(main, radial) + 2.5 * (targetSpeed - vertical);
    const projection = dot(up, radial);
    if (projection > 0.15) lift = clamp(required / projection, 0, S.VTOL_ACCEL);
    if ((guidance && guidance.lateralBrake) || (useHover && s.throttle < 0.05)) {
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
  private traffic: OrbitalTraffic;
  private clearingPort = false;
  private touchdownBurst = 0;
  private landingHeading: Vec3 | null = null;
  private ship: ShipState;
  private jump = idleJump();
  private warpIndex = 0;

  constructor(initialPlanet: PlanetDef) {
    this.planet = initialPlanet;
    this.traffic = new OrbitalTraffic(initialPlanet);
    this.ship = initialState(initialPlanet, this.traffic, initialPlanet.landable);
    this.refreshTelemetry();
  }

  getPlanet(): PlanetDef { return this.planet; }
  getStationState(): SpaceStationState {
    const station = this.traffic.station();
    const s = this.ship;
    return {
      ...station, distanceToShip: length(difference(s.position, station.position)),
      relativeSpeed: length(difference(s.velocity, station.velocity)),
      alignment: clamp(-dot(rotate(s.orientation, FORWARD), station.dockPortNormal)),
    };
  }
  getNpcShips(): NpcShipState[] { return this.traffic.npcShips(); }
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
    const unsafe = s.landed || s.autoLandAssist || s.hoverAssist || s.altitudeAGL < WARP_MIN_AGL || s.throttle > 0 || s.vtolThrottle > 0
      || (this.planet.hasAtmosphere && s.altitudeASL < this.planet.atmosphereHeight)
      || s.dockingAssist || s.dockingPhase === 'DOCKED' || this.jump.phase !== 'IDLE';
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
      if (this.ship.dockingPhase === 'DOCKED') this.undock();
      this.ship.dockingAssist = false;
      this.ship.dockingPhase = 'FREE';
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
    if (s.dockingPhase === 'DOCKED') return;
    const rSafe = p.radius + captureAltitude(p);
    const currentR = length(s.position);
    const capture = s.landed ? this.traffic.captureState() : null;
    const radial = unit(capture?.position ?? s.position);
    const keepAltitude = !s.landed && currentR >= rSafe;
    const targetR = capture ? this.traffic.orbitRadius : Math.max(currentR, rSafe);

    // Preserve the pilot's current horizontal orbital plane or nose heading
    const vHoriz = add(s.velocity, scale(radial, -dot(s.velocity, radial)));
    const nose = rotate(s.orientation, FORWARD);
    const noseHoriz = add(nose, scale(radial, -dot(nose, radial)));
    let tangent: Vec3;
    if (capture) {
      tangent = unit(capture.velocity);
    } else if (length(vHoriz) > 2) {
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
    s.dockingAssist = false;
    s.dockingPhase = 'FREE';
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
    this.traffic = new OrbitalTraffic(this.planet);
    this.ship = initialState(this.planet, this.traffic, landed);
    this.clearingPort = false;
    this.touchdownBurst = 0;
    this.jump = idleJump();
    this.warpIndex = 0;
    this.refreshTelemetry();
  }

  private advanceJump(dt: number, result: StepResult) {
    const jump = this.jump;
    while (dt > 0 && jump.phase !== 'IDLE') {
      const duration = PHASE_SECONDS[jump.phase];
      const elapsed = Math.min(dt, duration * (1 - jump.phaseProgress));
      this.traffic.advance(elapsed);
      dt -= elapsed;
      jump.phaseProgress = Math.min(1, jump.phaseProgress + elapsed / duration);
      const t = jump.phaseProgress;
      const smooth = t * t * (3 - 2 * t);
      if (jump.phase === 'CHARGING') {
        // Continue coasting while charging, especially during port separation.
        for (let remaining = elapsed; remaining > 1e-12; remaining -= P.MAX_SUBSTEP) {
          const h = Math.min(remaining, P.MAX_SUBSTEP);
          updateAttitude(this.ship, unit(this.ship.position), h);
          this.drift(h, zero(), density(this.planet, length(this.ship.position) - this.planet.radius));
        }
        jump.tunnelIntensity = smooth * 0.42;
      } else {
        if (jump.phase === 'ARRIVING') Object.assign(this.ship, this.traffic.captureState());
        jump.tunnelIntensity = jump.phase === 'JUMPING' ? 1 : 1 - smooth;
      }
      if (t < 1 - 1e-12) break;
      jump.phaseProgress = 0;
      if (jump.phase === 'CHARGING') {
        jump.phase = 'JUMPING';
        jump.tunnelIntensity = 1;
      } else if (jump.phase === 'JUMPING') {
        this.planet = getPlanetById(jump.targetPlanetId!);
        this.traffic = new OrbitalTraffic(this.planet);
        this.clearingPort = false;
        this.touchdownBurst = 0;
        this.ship = initialState(this.planet, this.traffic, false);
        jump.phase = 'ARRIVING';
        result.justArrivedPlanet = this.planet;
        result.statusEvent = 'Orbital capture — ' + this.planet.name;
      } else {
        this.jump = idleJump();
        break;
      }
    }
  }

  private undock() {
    const station = this.traffic.station();
    const s = this.ship;
    s.position = dockPoint(station, 10.5);
    s.velocity = add(station.velocity, scale(station.dockPortNormal, 6.5));
    s.dockingPhase = 'FREE';
    s.dockingAssist = false;
    s.sasMode = 'STAB';
    // Separation starts inside the magnetic capture volume.
    this.clearingPort = true;
    return 'Undocked from ' + station.name;
  }

  private dockingControls(input: FlightInput, result: StepResult) {
    const s = this.ship;
    if (s.dockingPhase === 'DOCKED') {
      if (input.toggleDocking) result.statusEvent = this.undock();
      return;
    }
    const override = (input.setThrottle ?? 0) > 0.15 || input.throttleDelta > 0.15
      || input.vtolBoost || Math.abs(input.pitch) > 0.3 || Math.abs(input.yaw) > 0.3;
    if (s.dockingAssist && (input.toggleDocking || override || input.toggleAutoLand)) {
      s.dockingAssist = false;
      s.dockingPhase = 'FREE';
      s.throttle = 0;
      result.statusEvent = 'Docking maneuver cancelled';
    } else if (input.toggleDocking) {
      if (s.landed || (this.planet.hasAtmosphere && s.altitudeASL < this.planet.atmosphereHeight)) {
        result.statusEvent = 'Reach orbit above atmosphere to engage Docking Maneuver';
      } else if (!override) {
        s.dockingAssist = true;
        s.dockingPhase = 'RENDEZVOUS';
        s.autoLandAssist = s.hoverAssist = s.gearDeployed = false;
        s.throttle = s.vtolThrottle = 0;
        s.sasMode = 'STAB';
        this.warpIndex = 0;
        result.statusEvent = 'Docking maneuver engaged → ' + this.traffic.station().name;
      }
    }
  }

  private updateCapture(result: StepResult) {
    const s = this.ship;
    if (s.landed) return;
    // Most free-flight substeps are nowhere near the station's orbital shell.
    if (Math.abs(length(s.position) - this.traffic.orbitRadius) > S.DOCK_CAPTURE_DIST + 2) {
      this.clearingPort = false;
      return;
    }
    const station = this.traffic.station();
    const position = dockPoint(station);
    const distance = length(difference(s.position, position));
    if (distance > S.DOCK_CAPTURE_DIST) this.clearingPort = false;
    if (s.dockingPhase !== 'DOCKED') {
      const speed = length(difference(s.velocity, station.velocity));
      const capture = s.dockingAssist
        ? s.dockingPhase === 'APPROACH' && distance <= 10.5 && speed <= 5.5
        : !this.clearingPort && distance <= S.DOCK_CAPTURE_DIST && speed <= S.DOCK_CAPTURE_SPEED;
      if (!capture) return;
      result.statusEvent = 'Docked at ' + station.name + ' — Propellant 100%';
      this.warpIndex = 0;
      s.dockingPhase = 'DOCKED';
      s.dockingAssist = s.autoLandAssist = s.hoverAssist = s.gearDeployed = false;
      s.angularVelocity = zero();
      s.rcsThrust = zero();
      s.sasMode = 'STAB';
      s.gForce = s.throttle = s.vtolThrottle = 0;
      s.fuel = 1;
    }
    s.position = position;
    s.velocity = station.velocity;
    s.orientation = facing(scale(station.dockPortNormal, -1), unit(station.position));
  }

  step(dt: number, input: FlightInput): StepResult {
    const result: StepResult = {
      justLanded: false, touchdownSpeed: 0, justArrivedPlanet: null, statusEvent: null,
    };
    if (!Number.isFinite(dt) || dt < 0) return result;
    if (this.jump.phase !== 'IDLE') {
      this.advanceJump(dt, result);
    } else if (input.quickOrbitAssist && this.ship.dockingPhase !== 'DOCKED') {
      this.insertIntoQuickOrbit();
      result.statusEvent = 'Circular orbit established';
    } else {
      const s = this.ship;
      this.dockingControls(input, result);
      if (s.dockingPhase === 'FREE') {
        if (input.toggleGear && !s.landed) s.gearDeployed = !s.gearDeployed;
        if (input.toggleHoverAssist) s.hoverAssist = !s.hoverAssist;
        if (input.cycleSAS) s.sasMode = SAS_MODES[(SAS_MODES.indexOf(s.sasMode) + 1) % SAS_MODES.length];
        if (input.setSAS) s.sasMode = input.setSAS;
        s.throttle = s.autoLandAssist
          ? s.throttle
          : clamp(input.setThrottle ?? s.throttle + input.throttleDelta * dt * 0.5);
      }
      if (input.toggleAutoLand && s.dockingPhase === 'FREE') {
        if (!this.planet.landable) result.statusEvent = 'Auto-land unavailable on gas giants';
        else if (s.landed) result.statusEvent = 'Auto-land unavailable while landed';
        else {
          s.autoLandAssist = !s.autoLandAssist;
          if (s.autoLandAssist) {
            s.hoverAssist = false;
            s.sasMode = 'STAB';
            s.throttle = 0;
            s.landingStage = null;
            this.landingHeading = null;
            result.statusEvent = 'Auto-land engaged — Trajectory descent';
          } else {
            s.landingStage = null;
            this.landingHeading = null;
            s.throttle = 0;
            result.statusEvent = 'Auto-land disengaged';
          }
        }
      }
      const pilotLandOverride =
        input.vtolBoost ||
        (input.setThrottle !== null && input.setThrottle > 0.15) ||
        input.throttleDelta > 0.15;
      if (s.autoLandAssist && pilotLandOverride) {
        s.autoLandAssist = false;
        s.landingStage = null;
        s.throttle = clamp(input.setThrottle ?? s.throttle + input.throttleDelta * dt * 0.5);
        result.statusEvent = 'Auto-land disengaged by pilot';
      }
      this.setTimeWarpIndex(input.vtolBoost ? 0 : this.warpIndex + input.timeWarpDelta);
      // Consume wall time at the current warp so entry into unsafe airspace
      // immediately slows even a long frame down to real time.
      let remaining = dt;
      while (remaining > 1e-12) {
        const warp = this.getTimeWarp();
        const coast = warp > 5 && !s.throttle && !s.vtolThrottle && !s.atmosphericDensity;
        // Compress only the unpowered part of long automatic descents. Keep
        // the full physics cadence in air and return to real time on ignition.
        const pace = s.autoLandAssist && s.landingStage === 'TRAJECTORY' && s.altitudeAGL > WARP_MIN_AGL
          ? LANDING_COAST_RATE : warp;
        let h = Math.min(coast ? COAST_SUBSTEP : P.MAX_SUBSTEP, remaining * pace);
        if (coast) {
          // Resolve the last part of a fast approach at normal precision so
          // even a high-speed crossing cannot skip the warp cutoff.
          const p = this.planet;
          const floor = Math.max(p.atmosphereHeight, p.terrainAmplitude * 2 + WARP_MIN_AGL + clearance(s));
          if (length(s.position) - p.radius - floor <= length(s.velocity) * h + 1) {
            h = Math.min(h, P.MAX_SUBSTEP);
          }
        }
        this.touchdownBurst = Math.max(0, this.touchdownBurst - h / 1.5);
        if (s.dockingPhase !== 'DOCKED') this.integrate(h, input, result);
        this.traffic.advance(h);
        this.updateCapture(result);
        remaining -= h / pace;
      }
    }
    this.refreshTelemetry(dt);
    return result;
  }

  private integrate(dt: number, input: FlightInput, result: StepResult) {
    const s = this.ship;
    const p = this.planet;
    const r = length(s.position);
    const radial = scale(s.position, 1 / r);
    const g = p.mu / (r * r);
    if (s.autoLandAssist && s.landingStage !== 'FINAL_VERTICAL') {
      const drift = add(s.velocity, scale(radial, -dot(s.velocity, radial)));
      if (length(drift) > 2) this.landingHeading = unit(drift);
    }
    const guidance = s.autoLandAssist
      ? landingGuidance(s, p, radial, r, this.landingHeading)
      : null;
    if (guidance) {
      s.landingStage = guidance.stage;
      s.throttle = guidance.throttle;
    } else {
      s.landingStage = null;
      this.landingHeading = null;
    }
    s.gearProgress = clamp(s.gearProgress + (s.gearDeployed ? 1 : -1) * dt * 1.5);
    const docking = s.dockingAssist ? dockingGuidance(s, this.traffic.station(), p, radial) : null;
    const autoTarget = docking?.target ?? guidance?.targetOrientation ?? undefined;
    updateAttitude(
      s,
      radial,
      dt,
      docking || guidance?.targetOrientation ? undefined : input,
      guidance?.level ?? (s.landed ? s.surfaceNormal : radial),
      autoTarget
    );
    const thrust = docking?.thrust ?? propulsion(s, p, input, radial, r, guidance);
    const lifting = dot(thrust, radial) > g;
    const rho = density(p, r - p.radius);
    const speed = length(s.velocity);
    const heat = clamp(rho * speed ** 3 / 3.2e8);
    s.reentryHeat += (heat - s.reentryHeat) * (1 - Math.exp(-dt * 1.5));
    if (s.landed && !lifting) return;
    s.landed = false;
    s.fuel = Math.max(0, s.fuel - S.FUEL_BURN_RATE * (s.throttle + s.vtolThrottle) * dt);

    const altitude = this.drift(dt, thrust, rho);
    if ((p.hasAtmosphere && altitude < p.atmosphereHeight) || s.vtolThrottle > 0) this.warpIndex = 0;
    // Terrain noise is bounded well below twice its amplitude. Skip the
    // expensive sampler in deep space, but check exact AGL near the warp limit.
    const margin = this.warpIndex > 0 ? WARP_MIN_AGL : 0;
    if (altitude > Math.max(p.terrainAmplitude * 2, p.seaLevel) + clearance(s) + margin) return;
    const ground = samplePlanetTerrain(p, s.position).collisionRadius;
    const agl = altitude + p.radius - ground - clearance(s);
    if (agl < WARP_MIN_AGL) this.warpIndex = 0;
    if (agl <= 0) this.contact(ground, result);
  }

  // Velocity Verlet. Center both gravity kicks on the drift, with drag
  // evaluated using the predicted end velocity for the second kick.
  private drift(dt: number, thrust: Vec3, rho: number) {
    const s = this.ship;
    const p = this.planet;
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
    return altitude;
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
      s.dockingAssist = false;
      s.dockingPhase = 'FREE';
      this.touchdownBurst = 1;
      s.autoLandAssist = false;
      s.landingStage = null;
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

  private refreshTelemetry(dt = 0) {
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
    s.solarPanelDeployed = !s.landed && s.dockingPhase !== 'DOCKED' && s.atmosphericDensity < 0.002
      && s.altitudeAGL > 2_000 && this.jump.phase === 'IDLE';
    s.solarPanelProgress = clamp(s.solarPanelProgress + dt * (s.solarPanelDeployed ? 0.65 : -1.1));
    if (s.solarPanelProgress > 0.02) {
      s.solarPanelAngle = (s.solarPanelAngle + dt * 0.55 * s.solarPanelProgress) % (2 * Math.PI);
    }
    const exhaust = p.landable && s.altitudeAGL < 85
      ? (1 - s.altitudeAGL / 85) * clamp(s.throttle * 1.15 + s.vtolThrottle * 1.1) : 0;
    const smoke = clamp(exhaust + this.touchdownBurst * 0.85);
    const rate = smoke > s.takeoffSmokeIntensity ? 9 : 2.8;
    s.takeoffSmokeIntensity += (smoke - s.takeoffSmokeIntensity) * (1 - Math.exp(-dt * rate));
    s.dynamicPressure = 0.5 * s.atmosphericDensity * s.speed ** 2;
    s.twr = S.MAIN_ENGINE_ACCEL / Math.max(0.1, g);
    s.orbitalDeltaV = s.fuel / S.FUEL_BURN_RATE * S.MAIN_ENGINE_ACCEL;
    s.suicideBurnAltitude = !s.landed && s.verticalSpeed < -0.5 && S.VTOL_ACCEL > g
      ? s.verticalSpeed ** 2 / (2 * (S.VTOL_ACCEL - g)) : 0;
    if (s.landed) s.gForce = g / 9.81;
    if (this.jump.phase !== 'IDLE') s.flightPhase = 'JUMPING';
    else if (s.dockingPhase === 'DOCKED') s.flightPhase = 'ORBIT';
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
