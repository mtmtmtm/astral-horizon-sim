import { PHYSICS_CONSTANTS as P, SHIP_CONSTANTS as S } from '../core/constants.ts';
import { samplePlanetTerrain } from '../core/terrainMath.ts';
import type {
  FlightInput, JumpState, LandingStage, NpcShipState, OrbitElements, OrbitPathSample, PlanetDef, Quat, SASMode,
  ShipState, SpaceStationState, Vec3,
} from '../core/types.ts';
import { getPlanetById } from '../data/galaxy.ts';
import {
  add, align, clamp, computeOrbitElements, createCircularOrbitState, createLandedState,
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
const difference = (a: Vec3, b: Vec3) => add(a, scale(b, -1));
const dockPoint = (station: StationPose, offset = 7.5) =>
  add(station.dockPortPosition, scale(station.dockPortNormal, offset));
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
 * 4. FINAL_VERTICAL: Below ~95 m AGL, pitch upright to surface normal, deploy gear,
 *    cancel remaining lateral drift, and perform a vertical VTOL touchdown & flare.
 */
function landingGuidance(s: ShipState, planet: PlanetDef, radial: Vec3, r: number): LandingGuidance {
  const { groundRadius, normal } = sampleSurfaceNormal(planet, s.position);
  const agl = Math.max(0, r - groundRadius - S.GEAR_HEIGHT);
  const g = planet.mu / (r * r);
  const vVert = dot(s.velocity, radial);
  const vDown = Math.max(0, -vVert);
  const drift = add(s.velocity, scale(radial, -vVert));
  const vHoriz = length(drift);
  const speed = length(s.velocity);
  const orbit = computeOrbitElements(s.position, s.velocity, planet);

  // Stopping-envelope estimate for curved retrograde braking before final vertical phase
  const aVtolNet = Math.max(2.5, S.VTOL_ACCEL - g);
  const aRetroEff = Math.max(8, S.MAIN_ENGINE_ACCEL * 0.72);
  const horizBrakeTime = Math.max(0, vHoriz - 10) / aRetroEff;
  const vertStopAlt = (vDown * vDown) / (2 * Math.max(4, aVtolNet * 0.72));
  const brakingStartAlt = Math.max(
    130,
    vertStopAlt * 1.45 + Math.max(vDown, 12) * horizBrakeTime * 0.58 + 75
  );

  // Stage 4: Final vertical descent & touchdown flare (last stage only!)
  const inFinalEnvelope =
    (agl <= 95 && vHoriz <= 24 && vDown <= 28) ||
    agl <= 52;
  if (inFinalEnvelope) {
    s.gearDeployed = true;
    const tilt = clamp((agl - 35) / 70) * Math.min(0.32, vHoriz * 0.018);
    const slope = clamp(1 - agl / 38);
    const up = unit(
      add(
        add(scale(radial, 1 - slope), scale(normal, slope)),
        vHoriz > 0.5 ? scale(unit(drift), -tilt) : zero()
      )
    );
    // Smooth vertical descent slowing into a 2.0 m/s flare right before touchdown
    const descent = Math.min(clamp(agl * 0.16, 2, 18), 2 + 0.28 * Math.max(0, agl - 15));
    const vtolTargetSpeed = vHoriz > 12 ? -Math.min(2.2, descent * 0.35) : -descent;
    return {
      stage: 'FINAL_VERTICAL',
      targetOrientation: null,
      level: up,
      throttle: 0,
      vtolTargetSpeed,
      lateralBrake: true,
    };
  }

  // Stage 1: De-orbit burn if periapsis has not yet dipped cleanly into the planet
  const targetPeAlt = -Math.max(120, planet.radius * 0.08);
  const needsDeorbit =
    agl > 150 &&
    vHoriz > 18 &&
    (!orbit.isBound || orbit.periapsisAltitude > targetPeAlt) &&
    (s.landingStage === 'DEORBIT' || orbit.periapsisAltitude > (planet.hasAtmosphere ? planet.atmosphereHeight * 0.2 : 10) || vVert > -6);

  if (needsDeorbit && speed > 1) {
    s.gearDeployed = false;
    const retro = scale(unit(s.velocity), -1);
    const nose = rotate(s.orientation, FORWARD);
    const aligned = dot(nose, retro) > 0.92;
    const peGap = !orbit.isBound ? 1 : clamp((orbit.periapsisAltitude - targetPeAlt) / 450, 0.28, 1);
    return {
      stage: 'DEORBIT',
      targetOrientation: facing(retro, radial),
      level: radial,
      throttle: aligned ? peGap : 0,
      vtolTargetSpeed: null,
      lateralBrake: false,
    };
  }

  // Stage 2: Follow the curved ballistic / reentry trajectory (no midair hover or braking yet!)
  if (agl > brakingStartAlt) {
    s.gearDeployed = false;
    const retro = speed > 1 ? scale(unit(s.velocity), -1) : radial;
    const target = Math.abs(dot(retro, radial)) > 0.99
      ? multiply(align(rotate(s.orientation, FORWARD), retro), s.orientation)
      : facing(retro, radial);
    return {
      stage: 'TRAJECTORY',
      targetOrientation: target,
      level: radial,
      throttle: 0,
      vtolTargetSpeed: null,
      lateralBrake: false,
    };
  }

  // Stage 3: Curved retrograde braking burn along the trajectory into the final vertical corridor
  if (agl < 165) s.gearDeployed = true;
  const retro = speed > 1 ? scale(unit(s.velocity), -1) : radial;
  // Blend slightly toward vertical-up near the bottom of braking so the transition is silky
  const uprightBlend = clamp((125 - agl) / 45) * 0.35;
  const aim = unit(add(scale(retro, 1 - uprightBlend), scale(radial, uprightBlend)));
  const target = Math.abs(dot(aim, radial)) > 0.99
    ? multiply(align(rotate(s.orientation, FORWARD), aim), s.orientation)
    : facing(aim, radial);

  const nose = rotate(s.orientation, FORWARD);
  const alignFactor = clamp((dot(nose, aim) - 0.72) / 0.24);
  // Target speed scales down smoothly with altitude so we arrive at ~95 m AGL slow & steady
  const altAboveFinal = Math.max(0, agl - 85);
  const desiredSpeed = 12 + Math.sqrt(2 * aRetroEff * 0.42 * altAboveFinal);
  const speedExcess = speed - desiredSpeed;
  const brakeThrottle = speedExcess > 0 ? clamp(speedExcess / 22, 0.15, 1) * alignFactor : 0;

  // Safety VTOL cushion only if sinking dangerously fast near the bottom of the braking stage
  const vtolSafety = agl < 135 && vDown > 22 ? -14 : null;

  return {
    stage: 'BRAKING',
    targetOrientation: target,
    level: radial,
    throttle: brakeThrottle,
    vtolTargetSpeed: vtolSafety,
    lateralBrake: false,
  };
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
  if (distance <= 130 && along >= 0) {
    s.dockingPhase = 'APPROACH';
    const lateral = difference(offset, scale(axis, along));
    const closing = clamp(distance * 0.18, 2.2, 16);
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
    const speed = Math.min(cruise, Math.sqrt(2 * 24 * length(error)), length(error) * 1.5);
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
  const height = r - planet.radius - planet.atmosphereHeight - 160;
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
  const useHover = !s.autoLandAssist && s.hoverAssist && !s.landed && r < planet.radius * 2;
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
  private ship: ShipState;
  private jump = idleJump();
  private warpIndex = 0;

  constructor(initialPlanet: PlanetDef) {
    this.planet = initialPlanet;
    this.traffic = new OrbitalTraffic(initialPlanet);
    this.ship = initialState(initialPlanet, initialPlanet.landable);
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
    const unsafe = s.landed || s.autoLandAssist || s.altitudeAGL < 250 || s.throttle > 0 || s.vtolThrottle > 0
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
    const rSafe = p.radius + Math.max(
      p.atmosphereHeight + 280,
      p.radius * P.CAPTURE_ORBIT_ALT_FACTOR
    );
    const currentR = length(s.position);
    const radial = s.landed ? this.traffic.captureRadial() : unit(s.position);
    const keepAltitude = !s.landed && currentR >= rSafe;
    const targetR = keepAltitude ? currentR : rSafe;

    // Preserve the pilot's current horizontal orbital plane or nose heading
    const vHoriz = add(s.velocity, scale(radial, -dot(s.velocity, radial)));
    const nose = rotate(s.orientation, FORWARD);
    const noseHoriz = add(nose, scale(radial, -dot(nose, radial)));
    let tangent: Vec3;
    if (s.landed) {
      tangent = cross(UP, radial);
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
    this.ship = initialState(this.planet, landed);
    this.traffic = new OrbitalTraffic(this.planet);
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
            result.statusEvent = 'Auto-land engaged — Trajectory descent';
          } else {
            s.landingStage = null;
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
        const h = Math.min(P.MAX_SUBSTEP, remaining * warp);
        this.touchdownBurst = Math.max(0, this.touchdownBurst - h / 1.5);
        if (s.dockingPhase !== 'DOCKED') this.integrate(h, input, result);
        this.traffic.advance(h);
        this.updateCapture(result);
        remaining -= h / warp;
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
    const guidance = s.autoLandAssist ? landingGuidance(s, p, radial, r) : null;
    if (guidance) {
      s.landingStage = guidance.stage;
      s.throttle = guidance.throttle;
    } else {
      s.landingStage = null;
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
    const heat = clamp(rho * speed ** 3 / 2e6);
    s.reentryHeat += (heat - s.reentryHeat) * (1 - Math.exp(-dt * 1.5));
    if (s.landed && !lifting) return;
    s.landed = false;
    s.fuel = Math.max(0, s.fuel - S.FUEL_BURN_RATE * (s.throttle + s.vtolThrottle) * dt);

    const altitude = this.drift(dt, thrust, rho);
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
    s.solarPanelDeployed = !s.landed && s.dockingPhase !== 'DOCKED' && s.atmosphericDensity < 0.005
      && s.altitudeAGL > 120 && this.jump.phase === 'IDLE';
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
