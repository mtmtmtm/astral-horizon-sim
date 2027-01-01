import { RUNWAY, runwayCoordinates, runwayDirection, runwayFrame, type RunwayFrame } from '../core/runway.ts';
import { PHYSICS_CONSTANTS as P, SHIP_CONSTANTS as S } from '../core/constants.ts';
import {
  BOUNDED_STAT_LIMITS,
  computeShipSpec,
  DEFAULT_SHIP_CONFIG,
  type EffectiveShipConstants,
  type ShipConfig,
  type ShipSpec,
} from '../core/shipConfig.ts';
import {
  computeBlockShipSpec,
  type BlockShipBlueprint,
  type BlockShipSpec,
} from '../core/blockShip.ts';
import { samplePlanetTerrain } from '../core/terrainMath.ts';
import type {
  FlightInput, JumpState, LandingStage, LandingTargetState, ManeuverNodeState, NpcShipState, OrbitElements, OrbitPathSample, OrbitStage,
  PlanetDef, Quat, SASMode, ShipState, SpaceStationState, Vec3,
} from '../core/types.ts';
import { getPlanetById } from '../data/galaxy.ts';
import {
  add, align, captureAltitude, clamp, computeOrbitElements, createLandedState,
  cross, dot, facing, FORWARD, gravity, length, multiply, orbitNodeState, rotate, sampleOrbitPath,
  sampleSurfaceNormal, scale, unit, UP,
} from './orbitalMath.ts';
import { OrbitalTraffic, type StationPose } from './orbitalTraffic.ts';
import { Airframe, angularAcceleration, liftAngularAcceleration, type FlightBalance } from './airframe.ts';
import { atmosphereAt, density, dynamicPressure, WING_LIMIT, WING_WARNING } from './atmosphere.ts';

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
const ASCENT_COAST_RATE = 16;
const LANDING_COAST_RATE = 24;
const TARGET_TRANSFER_RATE = 50;
const difference = (a: Vec3, b: Vec3) => add(a, scale(b, -1));
const dockPoint = (station: StationPose, offset = 7.5) =>
  add(station.dockPortPosition, scale(station.dockPortNormal, offset));
const idleJump = (): JumpState => ({
  phase: 'IDLE', phaseProgress: 0, targetPlanetId: null, tunnelIntensity: 0, blockedReason: null,
});
function clearance(s: ShipState) {
  if (!s.gearDeployed) return S.HULL_RADIUS;
  if (s.landingStage !== 'FLARE' && s.landingStage !== 'ROLLOUT'
    && s.takeoffStage !== 'ROTATE' && s.takeoffStage !== 'CLIMB' && s.takeoffStage !== 'ABORT') return S.GEAR_HEIGHT;
  // During rotation about the rear axle the centre of mass rides higher.
  const sine = clamp(dot(rotate(s.orientation, FORWARD), unit(s.position)));
  return S.WHEEL_RADIUS + (S.GEAR_HEIGHT - S.WHEEL_RADIUS) * Math.sqrt(1 - sine ** 2) + S.REAR_AXLE * sine;
}

function initialState(planet: PlanetDef, traffic: OrbitalTraffic, landed: boolean): ShipState {
  return {
    ...(landed ? createLandedState(planet) : traffic.captureState()),
    angularVelocity: zero(), rcsThrust: zero(), throttle: 0, vtolThrottle: 0,
    subEngineAngle: landed ? Math.PI / 2 : 0, subEngineThrottle: 0, retroBrake: false, fuel: 1,
    gearMode: 'PADS', wheelAngle: 0, takeoffStage: null,
    gearDeployed: landed, gearProgress: landed ? 1 : 0, spotlightOn: true, hoverAssist: false, autoLandAssist: false,
    landingStage: null, orbitAssist: false, orbitStage: null, dockingAssist: false, dockingPhase: 'FREE',
    wingsDeployed: false, wingProgress: 0, airbrakeDeployed: false, airbrakeProgress: 0,
    takeoffSmokeIntensity: 0,
    sasMode: landed ? 'SURFACE_LEVEL' : 'STAB', landed,
    altitudeASL: 0, altitudeAGL: 0, verticalSpeed: 0, horizontalSpeed: 0, speed: 0,
    atmosphericDensity: 0, dynamicPressure: 0, mach: 0, aoaDeg: 0, liftG: 0, liftOffset: null,
    staticPressure: 0, atmosphereGas: '', airTemperature: 0, nozzleEfficiency: 1,
    peakDynamicPressure: 0, wingDamage: 0, thrustOffset: null,
    reentryHeat: 0, gForce: 0, twr: 0, orbitalDeltaV: 0,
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
  rho = 0, localGravity = 0, c: EffectiveShipConstants = DEFAULT_CONSTANTS,
  balance?: FlightBalance, thrustMoment?: Vec3,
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
    desired = scale({ x: input.pitch, y: input.yaw, z: input.roll }, c.MAX_ANGULAR_RATE);
  } else if (input || dockingTarget) {
    const target = dockingTarget ?? sasTarget(s, radial, level);
    if (target) {
      const q = s.orientation;
      const error = multiply({ x: -q.x, y: -q.y, z: -q.z, w: q.w }, target);
      const angle = 2 * Math.atan2(length(error), Math.abs(error.w));
      const rate = Math.min(4 * angle, Math.sqrt(1.5 * c.RCS_ANGULAR_ACCEL * angle), c.MAX_ANGULAR_RATE);
      desired = scale(unit(error), error.w < 0 ? -rate : rate);
    }
    if (manual) desired.y = input.yaw * c.MAX_ANGULAR_RATE;
  }
  // Let the fin follow the airflow through a bank. With SAS off, the
  // airframe's actual lift moment governs pitch.
  let stability = 0;
  if (rho > 0 && input && !s.landed && !s.hoverAssist && (s.sasMode === 'STAB' || s.sasMode === 'OFF')) {
    const vFwd = dot(s.velocity, rotate(s.orientation, FORWARD));
    stability = smoothStep((vFwd - 30) / 90) * clamp(rho * vFwd ** 2 / 18_000);
    const slip = Math.atan2(dot(s.velocity, rotate(s.orientation, RIGHT)), vFwd);
    const alpha = angleOfAttack(vFwd, dot(s.velocity, rotate(s.orientation, UP)));
    if (!input.yaw) {
      const bank = dot(rotate(s.orientation, RIGHT), radial);
      const turnRate = localGravity * bank / Math.max(vFwd, 30);
      desired.y = stability * clamp(turnRate - 1.8 * slip, -0.55, 0.55);
    }
    if (!input.pitch && (!balance || s.sasMode === 'STAB')) {
      const response = 0.78 - 0.66 * smoothStep((vFwd - 350) / 1_000);
      // STAB estimates the angle needed to support weight at the current
      // dynamic pressure, leaving a margin below the stall.
      const loading = 0.5 * rho * vFwd ** 2 * 0.001 * liftScale(c, balance);
      const trimAlpha = balance
        ? Math.asin(clamp((localGravity / Math.max(loading, 0.1) - 0.16) / 3.8, 0.01, 0.28))
        : 0.14;
      desired.x = stability * clamp((trimAlpha - alpha) * response, -0.18, 0.18);
    }
  }
  const damping = !input && !dockingTarget ? 3
    : !manual && !s.autoLandAssist && s.sasMode === 'OFF' && !s.landed ? 0.15 + 4 * stability : 10;
  // A load displaced from the CG turns the ship without firing any jets.
  // STAB trims most of that disturbance. Tracking modes request full trim,
  // subject to the same actuator budget as steering.
  let aeroStep = zero();
  let trim = 0;
  if (balance && rho > 0 && !s.landed) {
    const { lift, alpha } = aerodynamicForce(s.velocity, rho, s, c, balance);
    aeroStep = scale(liftAngularAcceleration(balance, lift, alpha), dt);
    trim = dockingTarget || s.hoverAssist || s.autoLandAssist ? 1
      : s.sasMode === 'OFF' ? 0 : s.sasMode === 'STAB' ? 0.72 : 1;
  }
  const engineStep = balance && thrustMoment && !s.landed
    ? scale(angularAcceleration(balance, thrustMoment), dt) : zero();
  const stabilize = dockingTarget || s.hoverAssist || s.autoLandAssist || s.sasMode !== 'OFF';
  const change = add(desired, scale(s.angularVelocity, -1));
  const maxStep = c.RCS_ANGULAR_ACCEL * dt;
  const correction = add(scale(aeroStep, trim), stabilize ? engineStep : zero());
  const command = difference(scale(change, 1 - Math.exp(-damping * dt)), correction);
  const delta = scale(command, Math.min(1, maxStep / (length(command) || 1)));
  s.angularVelocity = add(s.angularVelocity, add(delta, add(aeroStep, engineStep)));
  s.rcsThrust = scale(delta, 1 / maxStep);
  let rate = length(s.angularVelocity);
  if (balance && rate > c.MAX_ANGULAR_RATE) {
    s.angularVelocity = scale(s.angularVelocity, c.MAX_ANGULAR_RATE / rate);
    rate = c.MAX_ANGULAR_RATE;
  }
  if (rate > 1e-12) {
    const halfAngle = rate * dt / 2;
    s.orientation = multiply(s.orientation, {
      ...scale(s.angularVelocity, Math.sin(halfAngle) / rate), w: Math.cos(halfAngle),
    });
  }
}

const DEFAULT_CONSTANTS: EffectiveShipConstants = computeShipSpec(DEFAULT_SHIP_CONFIG).constants;

const LINE_UP = RUNWAY.start + 45;
const TAKEOFF_ROLL_POWER = 0.13;

function runwayStart(planet: PlanetDef) {
  const frame = runwayFrame(planet);
  const up = runwayDirection(frame, LINE_UP);
  return {
    position: scale(up, frame.radius + S.GEAR_HEIGHT),
    velocity: zero(),
    orientation: facing(cross(up, frame.right), up),
  };
}

/** Ease into rotation as the wings load up. On thin-air and airless
 * departures the pitched main drive supplies the missing lift. */
function takeoffGuidance(
  s: ShipState, planet: PlanetDef, radial: Vec3, g: number, rho: number, c: EffectiveShipConstants,
  balance?: FlightBalance,
) {
  const frame = runwayFrame(planet);
  const { lateral } = runwayCoordinates(frame, radial);
  const forward = unit(cross(radial, frame.right));
  const speed = dot(s.velocity, forward);
  const availableLift = liftScale(c, balance, 1) / 1.85;
  const rotationSpeed = rho ? clamp(Math.sqrt(g / (0.0014 * rho * availableLift)), 65, 90) : 75;
  if (speed >= rotationSpeed && s.landed) s.takeoffStage = 'ROTATE';
  const rotation = s.landed ? smoothStep((speed - rotationSpeed) / 22) : 1;
  const pitch = rotation * 0.26;
  const climbPower = clamp((g + 5) / (c.MAIN_ENGINE_ACCEL * Math.sin(0.26)), 0.3, 0.9);
  // Reduce engine power progressively as the wings begin supporting the ship.
  const wingSupport = smoothStep((dynamicPressure(rho, speed) - 4000) / 8000) * (balance?.span ?? s.wingProgress);
  const power = climbPower + (0.18 - climbPower) * wingSupport;
  s.throttle = TAKEOFF_ROLL_POWER + rotation * (power - TAKEOFF_ROLL_POWER);
  s.wingsDeployed = rho > 0;
  s.airbrakeDeployed = false;
  const course = unit(add(forward, scale(frame.right, clamp(-lateral / 130, -0.1, 0.1))));
  return facing(add(scale(course, Math.cos(pitch)), scale(radial, Math.sin(pitch))), radial);
}

interface OrbitGuidance {
  stage: OrbitStage;
  targetOrientation: Quat;
  throttle: number;
  vtolFraction: number;
  done: boolean;
}

/** Coast to the start of a finite circularization burn, then trim both velocity components. */
function orbitGuidance(
  s: ShipState, planet: PlanetDef, radial: Vec3, r: number, c: EffectiveShipConstants,
): OrbitGuidance {
  const altitude = r - planet.radius;
  const target = captureAltitude(planet);
  const vVert = dot(s.velocity, radial);
  const drift = difference(s.velocity, scale(radial, vVert));
  const vHoriz = length(drift);
  const nose = rotate(s.orientation, FORWARD);
  const heading = difference(nose, scale(radial, dot(nose, radial)));
  const east = vHoriz > 12 ? unit(drift) : length(heading) > 0.1 ? unit(heading)
    : Math.abs(radial.y) < 0.99999 ? unit(cross(UP, radial)) : FORWARD;
  const pitchTarget = (pitch: number) =>
    facing(add(scale(east, Math.cos(pitch)), scale(radial, Math.sin(pitch))), radial);

  const agl = altitude > planet.terrainAmplitude * 2 + 1_000 ? altitude
    : r - samplePlanetTerrain(planet, radial).collisionRadius - clearance(s);
  const launchPitch = 1.08;
  if (s.landed || (agl < 900 && vVert < 200 && (s.orbitStage === null || s.orbitStage === 'LAUNCH'))) {
    // Blend out vertical thrust as the main drive acquires vertical authority.
    const pitch = launchPitch * smoothStep((Math.max(0, vVert) + 8) / 110);
    return {
      stage: 'LAUNCH', targetOrientation: pitchTarget(pitch),
      throttle: smoothStep((dot(nose, radial) - 0.08) / 0.42),
      vtolFraction: 1 - smoothStep((dot(nose, radial) - 0.34) / 0.4), done: false,
    };
  }

  const orbit = computeOrbitElements(s.position, s.velocity, planet);
  const gap = orbit.circularSpeed - vHoriz;
  const burnTime = Math.abs(gap) / c.MAIN_ENGINE_ACCEL;
  const safeFloor = Math.max(planet.atmosphereHeight, planet.terrainAmplitude * 2) + 2_000;
  const coasting = s.orbitStage === 'COAST_AP';
  const nearApoapsis = vVert <= 0 || orbit.timeToApoapsis <= 0.55 * burnTime + 0.5;
  const startBurn = s.orbitStage === 'CIRCULARIZE' || !orbit.isBound
    || (coasting ? nearApoapsis : altitude >= target * 0.9);

  if (altitude > safeFloor && startBurn) {
    const residual = Math.hypot(gap, vVert);
    if (residual < 0.6 && orbit.eccentricity < 0.008 && orbit.periapsisAltitude > safeFloor) {
      return { stage: 'CIRCULARIZE', targetOrientation: facing(east, radial),
        throttle: 0, vtolFraction: 0, done: true };
    }
    // Integrate g - v_t²/r assuming a linear tangential burn. This feed-forward
    // term tends to zero as circular speed is reached, leaving only trim.
    const gravityLoss = burnTime * gap * (2 * orbit.circularSpeed + vHoriz) / (3 * r);
    const dv = add(scale(east, gap), scale(radial, gravityLoss - vVert));
    const aim = unit(dv);
    const aligned = smoothStep((dot(nose, aim) - 0.95) / 0.045);
    const orientation = Math.abs(dot(aim, radial)) > 0.99
      ? multiply(align(nose, aim), s.orientation) : facing(aim, radial);
    return {
      stage: 'CIRCULARIZE', targetOrientation: orientation,
      throttle: aligned * clamp(length(dv) / 35), vtolFraction: 0, done: false,
    };
  }

  // Estimate the speed retained through the remaining exponential column
  // of air. Cut thrust only when the post-drag trajectory can reach target.
  let predictedAp = orbit.apoapsisAltitude;
  if (!coasting && vVert > 0 && predictedAp >= target && altitude < planet.atmosphereHeight) {
    const column = density(planet, altitude) * planet.atmosphereScaleHeight * length(s.velocity) / vVert;
    const retained = Math.exp(-S.DRAG_COEFF * column);
    predictedAp = computeOrbitElements(s.position, scale(s.velocity, retained), planet).apoapsisAltitude;
  }
  if (vVert > 0 && (coasting || predictedAp >= target)) {
    const pitch = Math.atan2(vVert, vHoriz);
    return { stage: 'COAST_AP', targetOrientation: pitchTarget(pitch),
      throttle: 0, vtolFraction: 0, done: false };
  }

  // Schedule pitch by speed rather than osculating apoapsis, which can
  // change very quickly during a burn. Start level with the launch command.
  const climbSpeed = Math.sqrt(2 * planet.mu * (1 / planet.radius - 1 / (planet.radius + target)));
  const progress = smoothStep((length(s.velocity) - 330) / climbSpeed);
  const pitch = launchPitch - 0.53 * progress;
  const aim = add(scale(east, Math.cos(pitch)), scale(radial, Math.sin(pitch)));
  const throttle = smoothStep((dot(nose, aim) - 0.72) / 0.24);
  return { stage: 'GRAVITY_TURN', targetOrientation: facing(aim, radial),
    throttle, vtolFraction: 0, done: false };
}

const FINAL_VERTICAL_AGL = 25;

/** Conservative terminal speed in a straight fall, excluding extra crossflow,
 * deployed brakes and lift. This is a planning reference, never a speed cap. */
export function ballisticTerminalSpeed(planet: PlanetDef, altitude: number): number {
  const rho = density(planet, altitude);
  if (!rho) return Infinity;
  const g = planet.mu / (planet.radius + altitude) ** 2;
  return Math.sqrt(g / (rho * S.DRAG_COEFF));
}

interface LandingGuidance {
  stage: LandingStage;
  targetOrientation: Quat | null;
  level: Vec3;
  throttle: number;
  vtolTargetSpeed: number | null;
  lateralBrake: boolean;
  podThrust?: Vec3;
}

/** Follow the shortest surface arc. Keep high-speed transfers above the air
 * and reserve enough height to stop both cross-track and vertical motion. */
function siteApproach(
  s: ShipState, planet: PlanetDef, radial: Vec3, r: number, agl: number, drift: Vec3,
  target: Pick<LandingTargetState, 'normal' | 'position'>, aero: Vec3, c: EffectiveShipConstants,
) {
  const projection = dot(target.normal, radial);
  const offset = difference(target.normal, scale(radial, projection));
  const range = r * Math.atan2(length(offset), projection);
  const direction = length(offset) > 1e-10 ? unit(offset) : unit(drift);
  const speed = length(drift);
  const cruise = Math.sqrt(planet.mu / r) * 0.94;
  // Leave room for the glide instead of reaching the site kilometres above it.
  // Limit closing speed by both stopping range and the time left to descend.
  const clearance = Math.min(agl, r - length(target.position) - c.GEAR_HEIGHT);
  const height = Math.max(0, clearance - FINAL_VERTICAL_AGL);
  const closing = Math.min(cruise, Math.sqrt(16 * range + 16) - 4, range * 0.62, 3.5 * range / Math.sqrt(height + 1));
  const desired = scale(direction, closing);
  let lateral = scale(difference(desired, drift), 2);
  // From hover, yaw onto the departure course before building lateral speed.
  const departure = speed <= 0.1 && range > 2 ? direction : null;
  if (departure && dot(rotate(s.orientation, FORWARD), departure) < 0.98) {
    lateral = scale(drift, -2);
  }
  // Turn around a nearly opposite course instead of braking through zero
  // into a tail-first transfer. Limit heading rate to what the RCS can track.
  if (speed > 0.1 && dot(direction, drift) < -0.8 * speed && range > 10) {
    const side = unit(cross(radial, drift));
    lateral = add(scale(unit(drift), -Math.min(25, speed * 0.4)),
      scale(side, Math.sign(dot(side, direction) || 1) * Math.min(13, 0.5 * speed)));
  }
  lateral = scale(lateral, Math.min(1, 16 / (length(lateral) || 1)));
  const g = planet.mu / (r * r);
  // Track a descending path to the site. Match its rate of descent as
  // well as its height so the ship need not stop above the target.
  const slope = 0.55;
  const path = Math.min(planet.atmosphereHeight + 5_000, range * slope);
  const error = clearance - FINAL_VERTICAL_AGL - path;
  const sink = Math.min(650, Math.sqrt(26 * height + 16));
  const vertical = dot(s.velocity, radial);
  const pathRate = path < planet.atmosphereHeight + 5_000 ? -slope * dot(drift, direction) : 0;
  const climb = range > 2 ? clamp(pathRate - error * 0.6, -sink, 250) : -sink;
  const lift = clamp(g - speed ** 2 / r - dot(aero, radial) + 1.5 * (climb - vertical), -12, c.VTOL_ACCEL);
  return { range, departure, podThrust: add(lateral, scale(radial, lift)) };
}

const GLIDE_SLOPE = Math.tan(3.5 * Math.PI / 180);
const FLARE_DISTANCE = 240;
const TOUCHDOWN_SPEED = 75;

function runwayIntercept(frame: RunwayFrame) {
  const normal = runwayDirection(frame, RUNWAY.intercept);
  return { normal, position: scale(normal, frame.radius - RUNWAY.intercept * GLIDE_SLOPE) };
}

/** Fly a coordinated turn onto final, then follow the curved surface down
 * a 3.5 degree glide path. Round out to a 1.5 m/s sink at the aiming point. */
function runwayGuidance(
  s: ShipState, frame: RunwayFrame, radial: Vec3, drift: Vec3, aero: Vec3, g: number, r: number,
): LandingGuidance {
  const { along, lateral } = runwayCoordinates(frame, radial);
  const forward = unit(cross(radial, frame.right));
  const right = cross(forward, radial);
  const speed = length(drift);
  const track = speed > 1 ? unit(drift) : forward;
  const side = cross(track, radial);
  const aim = unit(add(forward, scale(right, clamp(-lateral / 270, -1, 1))));
  const turn = Math.atan2(dot(side, aim), dot(track, aim));
  const lateralAccel = clamp(turn * speed * 0.8, -13, 13);
  const targetSpeed = TOUCHDOWN_SPEED + 32 * smoothStep(-along / 2400) * smoothStep(1 - Math.abs(turn));
  const drive = clamp((targetSpeed - speed) * 0.85, -8, 5);
  const horizontal = add(scale(side, lateralAccel), scale(track, drive));

  const height = r - frame.radius - S.GEAR_HEIGHT;
  const distance = Math.max(0, -along);
  const rounding = Math.max(0, FLARE_DISTANCE - distance);
  const change = GLIDE_SLOPE - 1.5 / TOUCHDOWN_SPEED;
  const path = distance * GLIDE_SLOPE - change * (FLARE_DISTANCE - rounding ** 2 / FLARE_DISTANCE) / 2;
  const slope = GLIDE_SLOPE - change * rounding / FLARE_DISTANCE;
  const pathRate = -dot(drift, forward) * slope;
  const sink = clamp(pathRate + (path - height) * 0.55, -Math.max(7, height * 0.075), 30);
  // Feed the curvature of the flare forward so pitch-up doesn't lag the path.
  const roundOut = rounding > 0 ? change * speed ** 2 / FLARE_DISTANCE : 0;
  const vertical = g - speed ** 2 / r + roundOut + clamp((sink - dot(s.velocity, radial)) * 2, -14, 22);
  const podThrust = difference(add(horizontal, scale(radial, vertical)), aero);
  const pitch = 0.045 + 0.09 * smoothStep(rounding / FLARE_DISTANCE);
  const bank = scale(side, lateralAccel * 0.038);
  s.gearDeployed = along > -2000 || height < 100;
  return {
    stage: rounding > 0 ? 'FLARE' : 'RUNWAY',
    targetOrientation: facing(unit(add(track, scale(radial, pitch))), unit(add(radial, bank))),
    level: radial, podThrust, throttle: 0, vtolTargetSpeed: null, lateralBrake: false,
  };
}

/** Finish the retrograde burn and turnaround before entering the forward glide. */
function landingGuidance(
  s: ShipState, planet: PlanetDef, radial: Vec3, r: number, headingHint: Vec3 | null,
  target: LandingTargetState | null, deorbitDepth: number, c: EffectiveShipConstants,
  balance?: FlightBalance,
): LandingGuidance {
  const groundRadius = samplePlanetTerrain(planet, radial).collisionRadius;
  const agl = Math.max(0, r - groundRadius - c.GEAR_HEIGHT);
  // The landing clock also checks clearance between rendered frames.
  s.altitudeAGL = agl;
  const g = planet.mu / (r * r);
  const vVert = dot(s.velocity, radial);
  const vDown = Math.max(0, -vVert);
  const drift = add(s.velocity, scale(radial, -vVert));
  const vHoriz = length(drift);
  const speed = length(s.velocity);
  const altitude = r - planet.radius;
  const aero = aerodynamicForce(s.velocity, density(planet, altitude), s, c, balance).force;
  const runway = s.gearMode === 'WHEELS' ? runwayFrame(planet) : null;
  const site = runway ? runwayIntercept(runway) : target;
  const approach = site ? siteApproach(s, planet, radial, r, agl, drift, site, aero, c) : null;
  if (runway) {
    const established = s.landingStage === 'RUNWAY' || s.landingStage === 'FLARE';
    const { along, lateral } = runwayCoordinates(runway, radial);
    const onFinal = along > RUNWAY.intercept && along < 0 && Math.abs(lateral) < Math.min(80, 5 - along * 0.05)
      && dot(drift, runway.forward) > 0.97 * vHoriz && r - runway.radius < c.GEAR_HEIGHT + 5 - along * 0.12;
    const atIntercept = approach && approach.range < 440 && r - runway.radius < 640;
    if (established || (vHoriz < 145 && (onFinal || atIntercept))) {
      return runwayGuidance(s, runway, radial, drift, aero, g, r);
    }
  } else if ((agl <= FINAL_VERTICAL_AGL && (!approach || approach.range < 2)) || s.landingStage === 'FINAL_VERTICAL') {
    const { normal } = sampleSurfaceNormal(planet, s.position);
    s.gearDeployed = true;
    const slope = smoothStep(1 - agl / FINAL_VERTICAL_AGL);
    const up = unit(add(scale(radial, 1 - slope), scale(normal, slope)));
    // Preserve the last approach heading once horizontal speed is negligible.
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

  const nose = rotate(s.orientation, FORWARD);
  const heading = approach?.departure ?? (vHoriz > 0.1 ? unit(drift) : headingHint ?? nose);
  const pitch = 0.075 * smoothStep(vHoriz / 200);
  const glide = unit(add(heading, scale(radial, pitch)));
  const guidance = { targetOrientation: facing(glide, radial), level: radial, vtolTargetSpeed: null,
    lateralBrake: false, throttle: 0 };
  s.gearDeployed = agl < 70;

  // Once committed to the descent, drag and local relief must never restart deorbit.
  if ((s.landingStage === null || s.landingStage === 'DEORBIT') && agl > 2_500 && vHoriz > 18) {
    const orbit = computeOrbitElements(s.position, s.velocity, planet);
    const gap = orbit.periapsisAltitude + planet.radius * deorbitDepth;
    if (!orbit.isBound || gap > 0) {
      const retro = scale(unit(s.velocity), -1);
      const throttle = orbit.isBound ? clamp(gap / (planet.radius * 0.45), 0.16, 1) : 1;
      return { ...guidance, stage: 'DEORBIT', targetOrientation: facing(retro, radial),
        throttle: dot(nose, retro) > 0.98 ? throttle : 0 };
    }
    if (dot(nose, glide) < 0.998) return { ...guidance, stage: 'DEORBIT' };
  }

  if (approach) {
    const braking = s.landingStage === 'BRAKING' || (approach.range < 4_000 && agl < 10_000);
    return { ...guidance, stage: braking ? 'BRAKING' : 'TRAJECTORY', podThrust: approach.podThrust };
  }

  // Reserve lift as well as reverse authority. Start early enough for a
  // steep ballistic descent, even if the atmosphere supplies no drag.
  const verticalDecel = (c.VTOL_ACCEL - g) * 0.72;
  const brakeTime = speed / (c.VTOL_ACCEL + c.LATERAL_BRAKE_ACCEL - g);
  // Integrate dv/dt = -a - k*v² at the current density. Re-evaluate every
  // substep as air thickens, keeping a separate margin for vectoring the pods.
  const terminalSpeed = ballisticTerminalSpeed(planet, altitude);
  const k = g / terminalSpeed ** 2;
  const verticalStop = k ? Math.log1p(k * vDown ** 2 / verticalDecel) / (2 * k)
    : vDown ** 2 / (2 * verticalDecel);
  const stopDistance = Math.max(verticalStop, (vDown + 0.5 * g * brakeTime) * brakeTime / 2);
  const brakingStartAlt = FINAL_VERTICAL_AGL + 30 + stopDistance + (planet.hasAtmosphere ? 0.85 : 3) * vHoriz;
  // In low gravity a shallow, near-orbital glide can skim the terrain
  // for minutes. Start bleeding speed before the coast clock slows down.
  const skimming = agl < WARP_MIN_AGL && vHoriz > 100 && vDown < 0.16 * vHoriz;
  if (s.landingStage !== 'BRAKING' && agl > brakingStartAlt && !skimming) {
    return { ...guidance, stage: 'TRAJECTORY', throttle: 0 };
  }

  // Blend from the high-speed braking envelope to a shallower flare.
  // Keep forward motion until the last few metres of the approach, but
  // never push a stationary VTOL landing away from its starting point.
  const height = Math.max(0, agl - FINAL_VERTICAL_AGL);
  const flare = Math.min(6, verticalDecel);
  const sinkLimit = Math.sqrt(16 + 2 * flare * height + 2 * (verticalDecel - flare) * Math.max(0, height - 130));
  const lift = clamp(g - vHoriz ** 2 / r - dot(aero, radial) + 3 * (vDown - sinkLimit), 0, c.VTOL_ACCEL);
  const forwardLimit = Math.min(Math.sqrt(24 * height), 0.55 * height);
  const reverse = clamp(2 * (vHoriz - forwardLimit), 0, c.LATERAL_BRAKE_ACCEL + c.VTOL_ACCEL);
  const podThrust = add(scale(radial, lift), scale(unit(drift), -reverse));
  return { ...guidance, stage: 'BRAKING', podThrust };
}

/** Steer in the station's rotating frame, following the short arc above the atmosphere. */
function dockingGuidance(
  s: ShipState, station: StationPose, planet: PlanetDef, radial: Vec3, c: EffectiveShipConstants,
) {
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
  const maxThrust = c.MAIN_ENGINE_ACCEL * 1.4;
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

/** Shortest signed angle difference from `a` to `b` in [-PI, PI]. */
function shortestAngleDelta(a: number, b: number): number {
  let d = (b - a) % (2 * Math.PI);
  if (d > Math.PI) d -= 2 * Math.PI;
  if (d < -Math.PI) d += 2 * Math.PI;
  return d;
}

/**
 * Computes propulsion from the aft main fusion drive plus the 4 outboard
 * 360-degree pitch-gimbaled sub-engine nacelles (VTOL lift, reverse braking,
 * ventral descent push, and forward boost assist).
 */
function propulsion(
  s: ShipState, planet: PlanetDef, input: FlightInput, radial: Vec3, r: number, dt: number,
  guidance?: LandingGuidance | null, vtolFraction = input.vtolBoost ? 1 : 0,
  c: EffectiveShipConstants = DEFAULT_CONSTANTS,
) {
  if (s.fuel <= 0) {
    s.throttle = s.vtolThrottle = s.subEngineThrottle = 0;
    s.retroBrake = false;
    return { main: 0, pods: 0, auxiliary: zero() };
  }
  const forward = rotate(s.orientation, FORWARD);
  const up = rotate(s.orientation, UP);
  const main = scale(forward, s.throttle * c.MAIN_ENGINE_ACCEL);

  let lift = vtolFraction * c.VTOL_ACCEL;
  let brake = zero();
  let desiredAngle = s.landed ? Math.PI / 2 : 0;
  let desiredSubThrust = 0;
  let retroActive = false;

  const useAutoVtol = guidance && guidance.vtolTargetSpeed !== null;
  const useHover = !s.autoLandAssist && s.hoverAssist && !s.landed && r < planet.radius * 1.5;

  if (guidance?.podThrust) {
    const fwd = dot(guidance.podThrust, forward);
    const dorsal = dot(guidance.podThrust, up);
    desiredAngle = Math.atan2(dorsal, fwd);
    desiredSubThrust = Math.min(c.VTOL_ACCEL, Math.hypot(fwd, dorsal));
    retroActive = fwd < -0.5;
  } else if (guidance?.stage === 'TRAJECTORY') {
    desiredAngle = Math.PI;
  } else if (useAutoVtol || useHover) {
    const targetSpeed = useAutoVtol
      ? guidance.vtolTargetSpeed!
      : (input.vtolBoost ? 14 : input.vtolDescend ? -5 : 0);
    const vertical = dot(s.velocity, radial);
    const drift = add(s.velocity, scale(radial, -vertical));
    const centrifugal = dot(drift, drift) / r;
    const required = planet.mu / (r * r) - centrifugal - dot(main, radial) + 2.5 * (targetSpeed - vertical);
    const projection = dot(up, radial);
    if (projection > 0.15) lift = clamp(required / projection, 0, c.VTOL_ACCEL);
    if ((guidance && guidance.lateralBrake) || (useHover && s.throttle < 0.05)) {
      const lateralLift = scale(add(up, scale(radial, -projection)), lift);
      // Keep a millimetre per second of forward creep through the flare so
      // numerical noise at zero drift cannot reverse the approach heading.
      const creep = useAutoVtol ? scale(unit(difference(forward, scale(radial, dot(forward, radial)))), 0.001) : zero();
      const demand = difference(scale(difference(creep, drift), 2.5), lateralLift);
      brake = scale(demand, Math.min(1, c.LATERAL_BRAKE_ACCEL / (length(demand) || 1)));
    }
    // Vector the 4 rotating pods slightly forward/back into the combined VTOL + lateral brake direction
    const fwdBrake = dot(brake, forward);
    desiredAngle = Math.atan2(Math.max(lift, 0.5), fwdBrake);
    desiredSubThrust = Math.min(c.VTOL_ACCEL, Math.hypot(lift, fwdBrake));
  } else if (input.retroBrake && !s.landed && !s.autoLandAssist) {
    // Rotate all 4 sub-engines 180 degrees forward (-Z nozzles) for full reverse deceleration
    retroActive = true;
    desiredAngle = Math.PI;
    desiredSubThrust = c.VTOL_ACCEL;
    lift = 0;
  } else if (vtolFraction > 0) {
    desiredAngle = Math.PI / 2;
    desiredSubThrust = lift;
  } else if (input.vtolDescend && !s.landed && !s.autoLandAssist) {
    // Rotate all 4 sub-engines 270 deg (-PI/2, nozzles upward) to push downward gently
    desiredAngle = -Math.PI / 2;
    desiredSubThrust = c.VTOL_ACCEL * 0.55;
  } else if (s.throttle > 0.05) {
    // Align 4 sub-engines aft (0 rad) to visibly augment forward thrust
    desiredAngle = 0;
    desiredSubThrust = s.throttle * c.VTOL_ACCEL * 0.35;
  } else if (s.landed) {
    desiredAngle = Math.PI / 2;
  } else {
    desiredAngle = 0;
  }

  // Smoothly slew the 4 rotating sub-engine nacelles through the shortest 360-degree path
  const maxTurn = c.SUB_ENGINE_SLEW_RATE * dt;
  const deltaAngle = shortestAngleDelta(s.subEngineAngle, desiredAngle);
  s.subEngineAngle += clamp(deltaAngle, -maxTurn, maxTurn);
  if (s.subEngineAngle > Math.PI) s.subEngineAngle -= 2 * Math.PI;
  if (s.subEngineAngle < -Math.PI) s.subEngineAngle += 2 * Math.PI;

  s.retroBrake = retroActive;
  s.vtolThrottle = lift / c.VTOL_ACCEL;

  // Resolve axial thrust at the actual bearing angle. Lateral verniers act
  // through the CG, so they do not add a spurious moment to the pod bank.
  const axis = add(scale(forward, Math.cos(s.subEngineAngle)), scale(up, Math.sin(s.subEngineAngle)));
  let mainPower = s.throttle * c.MAIN_ENGINE_ACCEL;
  let pods = 0;
  let auxiliary = zero();
  if (guidance?.podThrust || useAutoVtol || useHover) {
    const demand = guidance?.podThrust ?? add(scale(up, lift), brake);
    pods = clamp(dot(axis, demand), 0, c.VTOL_ACCEL);
    const correction = difference(demand, scale(axis, pods));
    auxiliary = scale(correction, Math.min(1, c.LATERAL_BRAKE_ACCEL / (length(correction) || 1)));
    if (guidance?.podThrust) {
      mainPower = 0;
      s.vtolThrottle = clamp(dot(axis, radial) * pods / c.VTOL_ACCEL);
    }
  } else if (desiredAngle === 0) {
    // Forward assist shares the certified acceleration budget.
    pods = Math.abs(s.subEngineAngle) < 1e-6 ? Math.min(desiredSubThrust, mainPower) : 0;
    mainPower -= pods;
  } else {
    pods = desiredSubThrust * clamp(Math.cos(desiredAngle - s.subEngineAngle));
  }
  s.subEngineThrottle = pods / c.VTOL_ACCEL;
  return { main: mainPower, pods, auxiliary };
}

/** Resolve the docking controller's inertial command across the drives.
 * Port-alignment verniers supply the remaining transverse correction. */
function dockingPower(s: ShipState, target: Vec3, dt: number, c: EffectiveShipConstants) {
  const forward = rotate(s.orientation, FORWARD);
  const up = rotate(s.orientation, UP);
  const fwd = dot(target, forward);
  const main = clamp(fwd, 0, c.MAIN_ENGINE_ACCEL);
  const residual = difference(target, scale(forward, main));
  const angle = length(residual) > 0.2 ? Math.atan2(dot(residual, up), fwd - main) : 0;
  const maxTurn = c.SUB_ENGINE_SLEW_RATE * dt;
  s.subEngineAngle += clamp(shortestAngleDelta(s.subEngineAngle, angle), -maxTurn, maxTurn);
  const axis = add(scale(forward, Math.cos(s.subEngineAngle)), scale(up, Math.sin(s.subEngineAngle)));
  const pods = clamp(dot(axis, residual), 0, c.VTOL_ACCEL);
  s.subEngineThrottle = pods / c.VTOL_ACCEL;
  s.retroBrake = fwd < -2;
  return { main, pods, auxiliary: difference(residual, scale(axis, pods)) };
}

const RIGHT = { x: 1, y: 0, z: 0 };

const smoothStep = (x: number) => {
  const t = clamp(x);
  return t * t * (3 - 2 * t);
};

// Pitch-plane projection excludes sideslip, including the degenerate wing-first case.
function angleOfAttack(forwardSpeed: number, upSpeed: number) {
  return Math.abs(forwardSpeed) + Math.abs(upSpeed) < 1e-8 ? 0 : Math.atan2(-upSpeed, forwardSpeed);
}

function liftScale(c: EffectiveShipConstants, balance?: FlightBalance, legacySpan = 0) {
  const rating = clamp(c.GLIDE_LIFT_MUL * (balance?.loadingFactor ?? 1), ...BOUNDED_STAT_LIMITS.GLIDE_LIFT_MUL);
  return (1 + 0.85 * (balance?.span ?? legacySpan)) * rating;
}

/** Return proper acceleration and the signed wing contribution at the same instant. */
function aerodynamicForce(
  velocity: Vec3, rho: number, ship: ShipState, c: EffectiveShipConstants = DEFAULT_CONSTANTS,
  balance?: FlightBalance,
) {
  const speed = length(velocity);
  if (rho <= 0 || speed < 1e-4) return { force: zero(), lift: 0, alpha: 0 };

  const { orientation, wingProgress, airbrakeProgress, autoLandAssist } = ship;
  const forward = rotate(orientation, FORWARD);
  const right = rotate(orientation, RIGHT);
  const wind = scale(velocity, 1 / speed);
  const vFwd = dot(velocity, forward);
  const alpha = angleOfAttack(vFwd, dot(velocity, rotate(orientation, UP)));
  const wing = smoothStep((vFwd - 5) / 25) * smoothStep(vFwd / speed);
  const crossFlow = difference(velocity, scale(forward, vFwd));
  const stability = (1 - wing) * 0.25 * clamp((speed - 20) / 80);
  let force = scale(add(velocity, scale(crossFlow, stability)), -c.DRAG_COEFF * rho * speed);
  // Speed brakes oppose motion even in a sideslip. Limit the load at entry speeds.
  const q = dynamicPressure(rho, speed);
  const brakeDrag = airbrakeProgress * 32 * c.AIRBRAKE_DRAG_MUL * Math.tanh(q * 0.001 / 32);
  force = add(force, scale(wind, -brakeDrag));
  if (!wing) return { force, lift: 0, alpha };

  // A cambered lifting body with a broad glide polar. Flow separates beyond
  // 24 degrees and compressibility progressively reduces lift during entry.
  const stallAngle = 24 * Math.PI / 180;
  const stall = smoothStep((Math.abs(alpha) - stallAngle) / (Math.PI / 6));
  const hypersonic = smoothStep((speed - 350) / 1_450);
  const cl = (0.16 * (1 - hypersonic) + 3.8 * Math.sin(clamp(alpha, -stallAngle, stallAngle)))
    * (1 - 0.9 * stall);
  // Increasing span raises effective area and reduces induced drag. The
  // lifting body still carries the ship with the wings swept aft.
  const span = balance?.span ?? smoothStep(wingProgress) * (1 - hypersonic) * (1 - ship.wingDamage);
  const loading = q * wing * 0.001 * liftScale(c, balance, span);
  const limit = 38 - 20 * hypersonic;
  // Dump lift on automatic entry to avoid skipping back out of the atmosphere.
  const lift = limit * Math.tanh(loading * cl * (1 - 0.72 * hypersonic) / limit)
    * (autoLandAssist && ship.landingStage !== 'RUNWAY' && ship.landingStage !== 'FLARE' ? 0.1 : 1) * (1 - 0.22 * airbrakeProgress);
  // Span cross velocity stays perpendicular to motion even under slip,
  // so lift can bank the flight path without adding or removing energy.
  const liftDir = unit(cross(right, wind));
  const induced = (0.082 - 0.034 * span) * lift ** 2 / loading;
  const drag = induced + loading * (0.002 + 0.009 * span + stall * 0.12);
  const keel = -24 * Math.tanh(0.00075 * rho * speed * dot(velocity, right) / 24) * wing;
  force = add(force, add(scale(wind, -drag), scale(right, keel)));
  return { force: add(force, scale(liftDir, lift)), lift, alpha };
}

function padDistance(planet: PlanetDef, position: Vec3) {
  if (!planet.landable) return Infinity;
  const { collisionRadius } = samplePlanetTerrain(planet, planet.launchpadDir);
  return length(add(position, scale(planet.launchpadDir, -collisionRadius)));
}

function landingScore(impact: number, distance: number, slope: number, c: EffectiveShipConstants) {
  if (distance <= c.STARPORT_PAD_RADIUS && impact <= c.SAFE_LANDING_SPEED) return 'STARPORT PAD TOUCHDOWN';
  if (impact <= c.PRECISION_LANDING_SPEED && slope <= c.SAFE_LANDING_SLOPE_DEG) return 'PRECISION LANDING';
  if (impact <= 8.5) return 'SOFT TOUCHDOWN';
  if (impact <= c.SAFE_LANDING_SPEED) return 'FIRM LANDING';
  return 'HARD LANDING';
}

export class FlightController {
  private planet: PlanetDef;
  private traffic: OrbitalTraffic;
  private shipSpec: ShipSpec;
  private airframe?: Airframe;
  private clearingPort = false;
  private touchdownBurst = 0;
  private manualWings = false;
  private manualBrakes = false;
  private brakeReleaseSpeed = 150;
  private landingHeading: Vec3 | null = null;
  private deorbitDepth = 0.28;
  private landingTarget: LandingTargetState | null = null;
  private maneuver: { node: ManeuverNodeState; frame: NonNullable<ReturnType<typeof orbitNodeState>> } | null = null;
  private nodeSequence = 0;
  private ship: ShipState;
  private jump = idleJump();
  private warpIndex = 0;

  constructor(initialPlanet: PlanetDef, initialShipConfig?: Partial<ShipConfig>) {
    this.planet = initialPlanet;
    this.shipSpec = computeShipSpec(initialShipConfig ?? DEFAULT_SHIP_CONFIG);
    this.traffic = new OrbitalTraffic(initialPlanet);
    this.ship = initialState(initialPlanet, this.traffic, initialPlanet.landable);
    this.refreshTelemetry();
  }

  getShipSpec(): ShipSpec { return this.shipSpec; }

  setShipConfig(config: Partial<ShipConfig>): ShipSpec {
    this.airframe = undefined;
    this.shipSpec = computeShipSpec(config);
    this.refreshTelemetry();
    return this.shipSpec;
  }

  setBlockBlueprint(blueprint: Partial<BlockShipBlueprint>): BlockShipSpec {
    const blockSpec = computeBlockShipSpec(blueprint);
    this.airframe = new Airframe(blockSpec.blueprint);
    this.shipSpec = {
      ...this.shipSpec,
      constants: blockSpec.constants,
      dryMassTons: blockSpec.dryMassTons,
      ratios: blockSpec.ratios,
      certified: blockSpec.certified,
    };
    this.refreshTelemetry();
    return blockSpec;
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

  setLandingTarget(surfaceNormal: Vec3, label = 'Landing site'): LandingTargetState | null {
    const size = length(surfaceNormal);
    if (!this.planet.landable || !Number.isFinite(size) || !size) return null;
    const normal = unit(surfaceNormal);
    const position = scale(normal, samplePlanetTerrain(this.planet, normal).collisionRadius);
    this.landingTarget = {
      normal, position, label, distanceToShip: length(difference(position, this.ship.position)),
      latDeg: Math.asin(clamp(normal.y, -1, 1)) * 180 / Math.PI,
      lonDeg: Math.atan2(normal.z, normal.x) * 180 / Math.PI,
    };
    return this.getLandingTarget();
  }

  clearLandingTarget(): void { this.landingTarget = null; }

  getLandingTarget(): LandingTargetState | null {
    const t = this.landingTarget;
    return t && { ...t, normal: { ...t.normal }, position: { ...t.position } };
  }

  planManeuverNode(worldPos: Vec3, progradeDv = 150, normalDv = 0, radialDv = 0): ManeuverNodeState | null {
    if (this.ship.landed || this.jump.phase !== 'IDLE') return null;
    const frame = orbitNodeState(this.ship.position, this.getOrbitElements(), worldPos, this.planet);
    const totalDv = Math.hypot(progradeDv, normalDv, radialDv);
    if (!frame || !Number.isFinite(totalDv)) return null;
    this.clearManeuverNode();
    this.maneuver = { frame, node: {
      id: 'node-' + ++this.nodeSequence, position: frame.position, timeToNode: frame.timeToNode,
      progradeDv, normalDv, radialDv, totalDv, remainingDv: totalDv, executing: false, phase: 'PLANNED',
    } };
    return this.getManeuverNode();
  }

  updateManeuverNode(progradeDv: number, normalDv: number, radialDv: number): void {
    const node = this.maneuver?.node;
    const totalDv = Math.hypot(progradeDv, normalDv, radialDv);
    if (!node || node.executing || !Number.isFinite(totalDv)) return;
    Object.assign(node, { progradeDv, normalDv, radialDv, totalDv, remainingDv: totalDv });
  }

  getManeuverNode(): ManeuverNodeState | null {
    const node = this.maneuver?.node;
    return node ? { ...node, position: { ...node.position } } : null;
  }

  clearManeuverNode(): void {
    if (this.maneuver?.node.executing) {
      this.warpIndex = 0;
      this.ship.throttle = this.ship.subEngineThrottle = 0;
      this.ship.sasMode = 'STAB';
    }
    this.maneuver = null;
  }

  private maneuverDeltaV(): Vec3 {
    const { frame, node } = this.maneuver!;
    return add(scale(frame.tangent, node.progradeDv),
      add(scale(frame.normal, node.normalDv), scale(frame.radial, node.radialDv)));
  }

  getManeuverPreviewPath(segments?: number): Vec3[] {
    if (!this.maneuver) return [];
    const { frame } = this.maneuver;
    return sampleOrbitPath(frame.position, add(frame.velocity, this.maneuverDeltaV()), this.planet, segments, true).points;
  }

  executeManeuverNode(): boolean {
    const s = this.ship;
    const node = this.maneuver?.node;
    if (!node || node.executing || !node.totalDv || s.landed || s.dockingPhase === 'DOCKED'
      || !s.fuel || this.jump.phase !== 'IDLE' || !this.getOrbitElements().valid) return false;
    s.autoLandAssist = s.hoverAssist = s.orbitAssist = s.dockingAssist = false;
    s.landingStage = s.orbitStage = null;
    s.dockingPhase = 'FREE';
    s.sasMode = 'STAB';
    s.throttle = s.vtolThrottle = s.subEngineThrottle = 0;
    this.warpIndex = 0;
    node.executing = true;
    node.phase = node.timeToNode > node.remainingDv / (2 * this.shipSpec.constants.MAIN_ENGINE_ACCEL) + 18 ? 'WARPING' : 'ALIGNING';
    return true;
  }

  private maneuverGuidance(result: StepResult): Quat | undefined {
    const node = this.maneuver?.node;
    if (!node?.executing) return;
    const s = this.ship;
    if (!s.fuel) {
      this.clearManeuverNode();
      result.statusEvent = 'Maneuver stopped — fuel depleted';
      return;
    }
    const nose = rotate(s.orientation, FORWARD);
    const aim = unit(this.maneuverDeltaV());
    const aligned = dot(nose, aim) > 0.96;
    if (node.timeToNode <= node.remainingDv / (2 * this.shipSpec.constants.MAIN_ENGINE_ACCEL) + 0.4 && aligned) {
      node.phase = 'BURNING';
    }
    s.throttle = node.phase === 'BURNING' && aligned ? clamp(node.remainingDv / 15) : 0;
    return multiply(align(nose, aim), s.orientation);
  }

  setTimeWarpIndex(index: number): void {
    const s = this.ship;
    const unsafe = s.landed || s.autoLandAssist || s.orbitAssist || s.hoverAssist || s.altitudeAGL < WARP_MIN_AGL || s.throttle > 0 || s.vtolThrottle > 0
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
      this.clearManeuverNode();
      this.clearLandingTarget();
      if (this.ship.dockingPhase === 'DOCKED') this.undock();
      this.ship.dockingAssist = false;
      this.ship.dockingPhase = 'FREE';
      this.warpIndex = 0;
      this.ship.throttle = this.ship.vtolThrottle = 0;
      this.ship.autoLandAssist = false;
      this.ship.landingStage = null;
      this.ship.orbitAssist = false;
      this.ship.orbitStage = null;
      this.jump = { ...idleJump(), phase: 'CHARGING', targetPlanetId };
      this.refreshTelemetry();
    }
    return result;
  }

  insertIntoQuickOrbit(): void {
    const p = this.planet;
    const s = this.ship;
    if (s.dockingPhase === 'DOCKED') return;
    this.clearManeuverNode();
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
    s.takeoffStage = null;
    s.wingsDeployed = s.airbrakeDeployed = false;
    s.wingProgress = s.airbrakeProgress = 0;
    s.thrustOffset = null;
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
    this.clearManeuverNode();
    this.clearLandingTarget();
    this.traffic = new OrbitalTraffic(this.planet);
    this.ship = { ...initialState(this.planet, this.traffic, landed), gearMode: this.ship.gearMode };
    if (landed && this.ship.gearMode === 'WHEELS') Object.assign(this.ship, runwayStart(this.planet));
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
        this.clearLandingTarget();
        this.planet = getPlanetById(jump.targetPlanetId!);
        this.traffic = new OrbitalTraffic(this.planet);
        this.clearingPort = false;
        this.touchdownBurst = 0;
        this.ship = { ...initialState(this.planet, this.traffic, false), gearMode: this.ship.gearMode, spotlightOn: this.ship.spotlightOn };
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
        s.autoLandAssist = s.orbitAssist = s.hoverAssist = s.gearDeployed = false;
        s.landingStage = s.orbitStage = null;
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
      this.clearManeuverNode();
      result.statusEvent = 'Docked at ' + station.name + ' — Propellant 100%';
      this.warpIndex = 0;
      s.dockingPhase = 'DOCKED';
      s.dockingAssist = s.autoLandAssist = s.hoverAssist = s.gearDeployed = false;
      s.angularVelocity = zero();
      s.rcsThrust = zero();
      s.sasMode = 'STAB';
      s.gForce = s.throttle = s.vtolThrottle = 0;
      s.fuel = 1;
      s.wingDamage = 0;
      s.thrustOffset = null;
    }
    s.position = position;
    s.velocity = station.velocity;
    s.orientation = facing(scale(station.dockPortNormal, -1), unit(station.position));
  }

  /** Only arm the roll on usable pavement. A stopped ship can be turned
   * onto the centreline, but never redirect a moving ship instantaneously. */
  private startTakeoff(result: StepResult) {
    const s = this.ship;
    const frame = runwayFrame(this.planet);
    const up = unit(s.position);
    const { along, lateral } = runwayCoordinates(frame, up);
    const forward = unit(cross(up, frame.right));
    const aligned = dot(rotate(s.orientation, FORWARD), forward) > 0.996;
    if (along < RUNWAY.start || along > RUNWAY.end - 850 || Math.abs(lateral) > RUNWAY.halfWidth - 12
      || (!aligned && length(s.velocity) > 0.1) || !s.fuel) {
      s.orbitAssist = false;
      s.throttle = 0;
      result.statusEvent = 'Takeoff unavailable · Use Runway Reset to line up on 09';
      return;
    }
    s.landingStage = null;
    s.landingScore = null;
    s.takeoffStage = 'ROLL';
    s.hoverAssist = false;
    s.sasMode = 'STAB';
    s.gearDeployed = true;
    s.throttle = TAKEOFF_ROLL_POWER;
    result.statusEvent = s.orbitAssist ? 'Runway 09 · Takeoff to orbit' : 'Runway 09 · Takeoff roll';
  }

  private cancelTakeoff(result: StepResult) {
    const s = this.ship;
    s.orbitAssist = false;
    s.orbitStage = null;
    s.takeoffStage = s.landed && length(s.velocity) > 0 ? 'ABORT' : null;
    if (s.landed) s.throttle = 0;
    result.statusEvent = s.landed ? 'Takeoff cancelled · Braking' : 'Takeoff assist released';
  }

  step(dt: number, input: FlightInput): StepResult {
    const result: StepResult = {
      justLanded: false, touchdownSpeed: 0, justArrivedPlanet: null, statusEvent: null,
    };
    if (!Number.isFinite(dt) || dt < 0) return result;
    if (input.toggleSpotlight) {
      this.ship.spotlightOn = !this.ship.spotlightOn;
      result.statusEvent = this.ship.spotlightOn ? 'Ship spotlights ON' : 'Ship spotlights OFF';
    }
    if (this.jump.phase !== 'IDLE') {
      this.advanceJump(dt, result);
    } else {
      const s = this.ship;
      if (this.maneuver?.node.executing && (Math.abs(input.pitch) > 0.3 || Math.abs(input.yaw) > 0.3
        || input.setThrottle !== null || input.throttleDelta || input.vtolBoost || input.vtolDescend
        || input.retroBrake || input.toggleAutoLand || input.toggleDocking || input.quickOrbitAssist
        || input.toggleHoverAssist)) {
        this.clearManeuverNode();
        result.statusEvent = 'Maneuver cancelled by pilot';
      }
      if (input.toggleGearMode) {
        if (s.landed && length(s.velocity) > 0) {
          result.statusEvent = 'Stop rolling before changing landing gear';
        } else {
          s.gearMode = s.gearMode === 'PADS' ? 'WHEELS' : 'PADS';
          if (s.autoLandAssist && s.landingStage !== 'DEORBIT') s.landingStage = 'TRAJECTORY';
          result.statusEvent = s.gearMode === 'WHEELS' ? 'Wheels selected · Auto-land uses runway 09' : 'Landing pads selected';
          // At the starting stand, gear selection also selects the departure point.
          if (s.landed && s.gearMode === 'WHEELS' && s.distanceToPad <= S.STARPORT_PAD_RADIUS) {
            Object.assign(s, runwayStart(this.planet));
            s.throttle = 0;
            result.statusEvent = 'Runway 09 · TAKEOFF for flight or ORBIT for ascent';
          } else if (s.landed && s.gearMode === 'PADS' && length(difference(s.position, runwayStart(this.planet).position)) < 0.1) {
            Object.assign(s, createLandedState(this.planet));
          }
        }
      }
      if (input.toggleWings || input.toggleAirbrake) {
        if (!s.atmosphericDensity) {
          result.statusEvent = 'Wings and airbrakes require atmosphere';
        } else if (s.orbitAssist) {
          result.statusEvent = 'Cancel orbit burn to use flight surfaces';
        } else {
          if (input.toggleWings) {
            if (s.autoLandAssist) this.manualWings = true;
            s.wingsDeployed = !s.wingsDeployed;
            result.statusEvent = s.wingsDeployed ? 'Deploying wings' : 'Folding wings';
          }
          if (input.toggleAirbrake) {
            if (s.autoLandAssist) this.manualBrakes = true;
            s.airbrakeDeployed = !s.airbrakeDeployed;
            result.statusEvent = s.airbrakeDeployed ? 'Airbrakes extended' : 'Airbrakes retracted';
          }
        }
      }
      if (input.quickOrbitAssist && s.dockingPhase !== 'DOCKED' && s.takeoffStage !== 'ABORT') {
        s.orbitAssist = !s.orbitAssist;
        if (s.orbitAssist) {
          s.wingsDeployed = s.airbrakeDeployed = false;
          s.autoLandAssist = false;
          s.landingStage = null;
          s.dockingAssist = false;
          s.dockingPhase = 'FREE';
          s.hoverAssist = false;
          s.orbitStage = null;
          s.sasMode = 'STAB';
          s.throttle = 0;
          this.warpIndex = 0;
          result.statusEvent = s.landed
            ? 'Orbital ascent maneuver engaged'
            : 'Orbital insertion burn engaged';
        } else {
          s.orbitStage = null;
          s.throttle = 0;
          result.statusEvent = 'Orbit maneuver cancelled';
        }
      }
      this.dockingControls(input, result);
      if (s.dockingPhase === 'FREE') {
        if (input.toggleGear && !s.landed) s.gearDeployed = !s.gearDeployed;
        if (input.toggleHoverAssist) s.hoverAssist = !s.hoverAssist;
        if (input.cycleSAS) s.sasMode = SAS_MODES[(SAS_MODES.indexOf(s.sasMode) + 1) % SAS_MODES.length];
        if (input.setSAS) s.sasMode = input.setSAS;
        s.throttle = s.autoLandAssist || s.orbitAssist
          ? s.throttle
          : clamp(input.setThrottle ?? s.throttle + input.throttleDelta * dt * 0.5);
      }
      const wheelGround = s.landed && s.gearMode === 'WHEELS';
      const runwayCommand = wheelGround && input.toggleAutoLand;
      if (s.takeoffStage === 'ABORT') {
        s.throttle = 0;
      } else if (s.takeoffStage) {
        const manual = input.retroBrake || input.vtolBoost || input.vtolDescend || s.gearMode !== 'WHEELS'
          || input.toggleWings || input.toggleAirbrake || input.toggleHoverAssist || input.toggleGear
          || input.setThrottle === 0 || input.throttleDelta < 0 || input.toggleAutoLand
          || Math.abs(input.pitch) > 0.1 || Math.abs(input.roll) > 0.1 || Math.abs(input.yaw) > 0.1;
        if (manual || (input.quickOrbitAssist && !s.orbitAssist)) {
          this.cancelTakeoff(result);
          if (!s.landed && input.setThrottle !== null) s.throttle = clamp(input.setThrottle);
        }
      } else if (wheelGround && !input.vtolBoost && !input.retroBrake
        && (runwayCommand || s.orbitAssist || s.throttle >= 0.95)) {
        this.startTakeoff(result);
      }
      if (input.toggleAutoLand && !runwayCommand && s.dockingPhase === 'FREE') {
        if (!this.planet.landable) result.statusEvent = 'Auto-land unavailable on gas giants';
        else if (s.landed) result.statusEvent = 'Auto-land unavailable while landed';
        else {
          s.autoLandAssist = !s.autoLandAssist;
          if (s.autoLandAssist) {
            this.manualWings = this.manualBrakes = false;
            // Short atmospheric approaches need a lower braking band than orbital entries.
            this.brakeReleaseSpeed = clamp(s.horizontalSpeed * 0.55, 40, 150);
            // Freeze the burn cutoff before the target starts moving under the orbit.
            const site = s.gearMode === 'WHEELS' ? runwayIntercept(runwayFrame(this.planet)) : this.landingTarget;
            const arc = site && Math.acos(clamp(dot(site.normal, unit(s.position)), -1, 1));
            this.deorbitDepth = arc === null ? 0.28 : clamp(0.5 - arc / 4, 0.12, 0.5);
            s.orbitAssist = false;
            s.orbitStage = null;
            s.hoverAssist = false;
            s.sasMode = 'STAB';
            s.throttle = 0;
            s.landingStage = null;
            this.landingHeading = null;
            result.statusEvent = s.gearMode === 'WHEELS' ? 'Auto-land · Runway 09' : 'Auto-land engaged — Trajectory descent';
          } else {
            s.landingStage = null;
            this.landingHeading = null;
            s.throttle = 0;
            if (!this.manualBrakes) s.airbrakeDeployed = false;
            result.statusEvent = 'Auto-land disengaged';
          }
        }
      }
      const pilotOverride =
        input.vtolBoost ||
        input.retroBrake ||
        (input.setThrottle !== null && input.setThrottle > 0.15) ||
        input.throttleDelta > 0.15;
      if (s.autoLandAssist && pilotOverride) {
        s.autoLandAssist = false;
        s.landingStage = null;
        s.throttle = clamp(input.setThrottle ?? s.throttle + input.throttleDelta * dt * 0.5);
        if (!this.manualBrakes) s.airbrakeDeployed = false;
        result.statusEvent = 'Auto-land disengaged by pilot';
      }
      const pilotOrbitOverride =
        pilotOverride || input.vtolDescend || Math.abs(input.pitch) > 0.35 || Math.abs(input.yaw) > 0.35;
      if (s.orbitAssist && pilotOrbitOverride && !s.takeoffStage) {
        s.orbitAssist = false;
        s.orbitStage = null;
        s.throttle = clamp(input.setThrottle ?? s.throttle + input.throttleDelta * dt * 0.5);
        result.statusEvent = 'Orbit maneuver disengaged by pilot';
      }
      this.setTimeWarpIndex(input.vtolBoost || input.retroBrake ? 0 : this.warpIndex + input.timeWarpDelta);
      // Consume wall time at the current warp so entry into unsafe airspace
      // immediately slows even a long frame down to real time.
      let remaining = dt;
      while (remaining > 1e-12) {
        const node = this.maneuver?.node;
        let warpBudget = Infinity;
        if (node?.executing) {
          if (node.phase === 'WARPING') {
            const untilAlign = node.timeToNode - node.remainingDv / (2 * this.shipSpec.constants.MAIN_ENGINE_ACCEL) - 12;
            if (untilAlign <= 1e-8) node.phase = 'ALIGNING';
            else warpBudget = untilAlign;
          }
          if (node.phase !== 'WARPING') this.warpIndex = 0;
          else if (this.warpIndex || remaining === dt) this.setTimeWarpIndex(P.TIME_WARP_LEVELS.indexOf(50));
        }
        const warp = this.getTimeWarp();
        const coast = warp > 5 && !s.throttle && !s.vtolThrottle && !s.subEngineThrottle && !s.atmosphericDensity;
        // Keep integration at flight precision through compressed automatic approaches.
        const approach = s.autoLandAssist && s.landingStage === 'TRAJECTORY' && s.altitudeAGL > WARP_MIN_AGL;
        const ascent = s.orbitAssist && s.orbitStage === 'COAST_AP' && !s.atmosphericDensity && s.altitudeAGL > WARP_MIN_AGL;
        const pace = approach ? (this.landingTarget || s.gearMode === 'WHEELS' ? TARGET_TRANSFER_RATE : LANDING_COAST_RATE)
          : ascent ? ASCENT_COAST_RATE : warp;
        let h = Math.min(coast ? COAST_SUBSTEP : P.MAX_SUBSTEP, remaining * pace, warpBudget);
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
    if (s.orbitAssist && s.fuel <= 0) {
      s.orbitAssist = false;
      s.throttle = 0;
      result.statusEvent = 'Orbit maneuver stopped — fuel depleted';
    }
    if (s.takeoffStage === 'CLIMB' && r - runwayFrame(p).radius - S.GEAR_HEIGHT > 60) {
      s.takeoffStage = null;
      s.gearDeployed = false;
      if (s.orbitAssist) {
        s.wingsDeployed = false;
        s.orbitStage = 'GRAVITY_TURN';
      } else {
        result.statusEvent = 'Positive climb · Gear up · You have control';
      }
    }
    const c = this.shipSpec.constants;
    const departing = s.takeoffStage && s.takeoffStage !== 'ABORT';
    const air = atmosphereAt(p, r - p.radius);
    const { rho } = air;
    const speed = length(s.velocity);
    const q = dynamicPressure(rho, speed);
    if (s.landed && !speed) s.peakDynamicPressure = 0;
    s.peakDynamicPressure = Math.max(s.peakDynamicPressure, q);
    const balance = rho && (departing || s.autoLandAssist)
      ? this.airframe?.sample(s.fuel, s.wingProgress, speed, s.wingDamage) : undefined;
    const departureTarget = departing ? takeoffGuidance(s, p, radial, g, rho, c, balance) : null;
    const orbitGuid = s.orbitAssist && !departing ? orbitGuidance(s, p, radial, r, c) : null;
    if (orbitGuid) {
      if (orbitGuid.done) {
        s.orbitAssist = false;
        s.orbitStage = null;
        s.throttle = 0;
        s.sasMode = 'PROGRADE';
        result.statusEvent = 'Stable circular orbit achieved — SAS PROGRADE';
      } else {
        s.orbitStage = orbitGuid.stage;
        s.throttle = orbitGuid.throttle;
      }
    } else {
      s.orbitStage = null;
    }
    const guidance = s.autoLandAssist
      ? landingGuidance(s, p, radial, r, this.landingHeading, this.landingTarget, this.deorbitDepth, c, balance)
      : null;
    if (guidance) {
      s.landingStage = guidance.stage;
      s.throttle = guidance.throttle;
    } else {
      if (s.landingStage !== 'ROLLOUT' || s.throttle > 0 || input.vtolBoost || input.yaw) s.landingStage = null;
      this.landingHeading = null;
    }
    s.gearProgress = clamp(s.gearProgress + (s.gearDeployed ? 1 : -1) * dt * 1.5);
    const docking = s.dockingAssist ? dockingGuidance(s, this.traffic.station(), p, radial, c) : null;
    const maneuverTarget = this.maneuverGuidance(result);
    const autoTarget =
      maneuverTarget ??
      docking?.target ??
      departureTarget ??
      orbitGuid?.targetOrientation ??
      guidance?.targetOrientation ??
      undefined;
    if (!rho) {
      s.wingsDeployed = s.airbrakeDeployed = false;
    } else if (guidance && guidance.stage !== 'DEORBIT') {
      // Keep the surfaces tucked through hot entry. Hysteresis prevents
      // cycling near the deployment limits or during a terrain correction.
      if (!this.manualWings) {
        if (speed < 650 && q < WING_WARNING) s.wingsDeployed = true;
        if (speed > 750 || q > WING_LIMIT) s.wingsDeployed = false;
      }
      if (!this.manualBrakes) {
        const horizontal = length(cross(radial, s.velocity));
        const release = this.brakeReleaseSpeed;
        const flare = guidance.stage === 'FINAL_VERTICAL' || s.altitudeAGL < 80;
        if (flare || speed > 750 || q < 300 || horizontal < release) s.airbrakeDeployed = false;
        else if (speed < 650 && q > 800 && horizontal > release + 25) s.airbrakeDeployed = true;
      }
    }
    s.wingProgress = clamp(s.wingProgress + (s.wingsDeployed ? 1 : -1) * dt / 1.5);
    s.airbrakeProgress = clamp(s.airbrakeProgress + (s.airbrakeDeployed ? 1 : -1) * dt / 0.4);
    if (s.wingsDeployed && q > WING_LIMIT && (this.airframe?.hasWings ?? true)) {
      const overload = clamp(q / WING_LIMIT - 1);
      s.wingDamage = Math.min(0.5, s.wingDamage + dt * overload * s.wingProgress ** 2 * 0.15);
    }
    const deployed = this.airframe?.sample(s.fuel, s.wingProgress, speed, s.wingDamage);
    const burnFrame = s.orientation;
    const demand = docking ? dockingPower(s, docking.thrust, dt, c)
      : propulsion(s, p, input, radial, r, dt, guidance, orbitGuid?.vtolFraction, c);
    const assist = !!autoTarget || s.hoverAssist || s.autoLandAssist || s.sasMode !== 'OFF';
    const drive = deployed && (demand.main || demand.pods)
      ? this.airframe?.drives.solve(deployed.cg, demand.main, demand.pods, s.subEngineAngle, assist) : null;
    s.thrustOffset = drive?.offset ?? null;
    if (s.landingStage !== 'ROLLOUT') {
      updateAttitude(
        s, radial, dt, autoTarget ? undefined : input,
        guidance?.level ?? (s.landed ? s.surfaceNormal : radial), autoTarget, rho, g, c, deployed, drive?.moment
      );
    }
    const bodyForce = drive?.force ?? {
      x: 0, y: demand.pods * Math.sin(s.subEngineAngle), z: -demand.main - demand.pods * Math.cos(s.subEngineAngle),
    };
    // Docking verniers were resolved in the pre-steering frame. Keep both
    // parts in that frame so rotation cannot add power to a capped burn.
    const applied = add(rotate(docking ? burnFrame : s.orientation, bodyForce), demand.auxiliary);
    const thrust = docking ? scale(applied, Math.min(1, length(docking.thrust) / (length(applied) || 1))) : applied;
    const rotating = s.takeoffStage === 'ROTATE';
    const groundForce = departing && s.landed ? add(thrust, aerodynamicForce(s.velocity, rho, s, c, deployed).force) : thrust;
    const lifting = dot(groundForce, radial) > g && s.takeoffStage !== 'ROLL' && s.takeoffStage !== 'ABORT';
    // Pronounced atmospheric reentry heating across upper/mid entry speeds (> 220 m/s)
    const heat = rho > 0 && speed > 220
      ? clamp((rho ** 0.72) * ((speed - 220) ** 2.35) / 2.6e6)
      : 0;
    s.reentryHeat += (heat - s.reentryHeat) * (1 - Math.exp(-dt * 2.2));
    if (s.landed && !lifting) {
      if (s.gearMode === 'WHEELS') this.rollOnWheels(dt, radial, input.retroBrake, groundForce, air.efficiency);
      return;
    }
    if (s.landed && rotating) {
      s.takeoffStage = 'CLIMB';
      // Keep the vertical velocity gained by rotating around the rear wheels.
      s.velocity = add(s.velocity, scale(radial, Math.max(0, s.angularVelocity.x) * c.REAR_AXLE));
    }
    s.landed = false;
    s.fuel = Math.max(0, s.fuel - c.FUEL_BURN_RATE * (s.throttle + Math.max(s.vtolThrottle, s.subEngineThrottle * 0.6)) * dt / air.efficiency);

    const entryBraking = s.autoLandAssist && this.manualBrakes && s.airbrakeDeployed
      && length(cross(radial, s.velocity)) >= 280;
    const altitude = this.drift(dt, thrust, rho);
    if (entryBraking && length(cross(unit(s.position), s.velocity)) < 280) s.airbrakeDeployed = false;
    const node = this.maneuver?.node;
    if (node?.executing) {
      // Freeze the planned inertial frame through the finite burn. The osculating
      // orbit changes under thrust and the node clock must not wrap mid-burn.
      node.timeToNode = Math.max(0, node.timeToNode - dt);
      if (node.phase === 'BURNING') {
        node.remainingDv -= dt * dot(thrust, unit(this.maneuverDeltaV()));
        if (node.remainingDv <= 1.2) {
          this.clearManeuverNode();
          result.statusEvent = 'Maneuver burn complete';
        }
      }
    }
    if (s.orbitAssist && s.gearDeployed
      && altitude + p.radius - samplePlanetTerrain(p, s.position).collisionRadius - S.GEAR_HEIGHT > 60) {
      s.gearDeployed = false;
    }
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
    const c = this.shipSpec.constants;
    const balance = rho ? this.airframe?.sample(s.fuel, s.wingProgress, length(s.velocity), s.wingDamage) : undefined;
    const force = add(thrust, aerodynamicForce(s.velocity, rho, s, c, balance).force);
    const accel = add(gravity(s.position, p.mu), force);
    const half = add(s.velocity, scale(accel, dt / 2));
    s.position = add(s.position, scale(half, dt));
    const altitude = length(s.position) - p.radius;
    const endDensity = density(p, altitude);
    const predicted = add(half, scale(accel, dt / 2));
    const endBalance = endDensity ? this.airframe?.sample(s.fuel, s.wingProgress, length(predicted), s.wingDamage) : undefined;
    const endForce = add(thrust, aerodynamicForce(predicted, endDensity, s, c, endBalance).force);
    s.velocity = add(half, scale(add(gravity(s.position, p.mu), endForce), dt / 2));
    s.gForce = length(endForce) / 9.81;
    return altitude;
  }

  /** Wheel rollout follows the local tangent. Low-speed taxi uses main
   * throttle and yaw, with friction brakes independent of reverse thrust. */
  private rollOnWheels(dt: number, radial: Vec3, braking: boolean, force: Vec3, efficiency: number) {
    const s = this.ship;
    const nose = rotate(s.orientation, FORWARD);
    const forward = unit(difference(nose, scale(radial, dot(nose, radial))));
    const speed = dot(s.velocity, forward);
    const departing = s.takeoffStage === 'ROLL' || s.takeoffStage === 'ROTATE';
    const stopping = braking || s.takeoffStage === 'ABORT';
    const taxi = s.throttle * 6 * clamp(1 - speed / 40);
    const drive = stopping || !s.fuel ? 0 : departing ? dot(force, forward) : taxi;
    const rolling = speed + drive * dt;
    const decel = stopping ? 12 : s.landingStage === 'ROLLOUT' ? 4.5 : 0.7;
    const next = Math.sign(rolling) * Math.max(0, Math.abs(rolling) - decel * dt);
    if (!next) {
      s.landingStage = null;
      if (s.takeoffStage === 'ABORT') s.takeoffStage = null;
    }
    if (!next && !speed) return;
    const distance = (speed + next) * dt / 2;
    const newUp = unit(add(s.position, scale(forward, distance)));
    const ground = samplePlanetTerrain(this.planet, newUp).collisionRadius;
    s.surfaceNormal = sampleSurfaceNormal(this.planet, newUp).normal;
    const tangent = unit(difference(forward, scale(s.surfaceNormal, dot(forward, s.surfaceNormal))));
    // Settle the front axle over the first two seconds of braking.
    const currentPitch = Math.asin(clamp(dot(nose, radial)));
    const pitch = departing ? currentPitch : s.landingStage === 'ROLLOUT' || stopping ? Math.max(0, currentPitch - 0.065 * dt) : 0;
    s.orientation = facing(add(scale(tangent, Math.cos(pitch)), scale(s.surfaceNormal, Math.sin(pitch))), s.surfaceNormal);
    s.position = scale(newUp, ground + clearance(s));
    s.velocity = scale(unit(difference(forward, scale(newUp, dot(newUp, forward)))), next);
    s.wheelAngle = (s.wheelAngle - distance / S.WHEEL_RADIUS) % (2 * Math.PI);
    const c = this.shipSpec.constants;
    const power = departing ? s.throttle : drive / c.MAIN_ENGINE_ACCEL;
    s.fuel = Math.max(0, s.fuel - c.FUEL_BURN_RATE * power * dt / efficiency);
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
      this.clearManeuverNode();
      const gearUp = !s.gearDeployed;
      s.gearDeployed = true;
      const runway = runwayCoordinates(runwayFrame(this.planet), radial);
      const onRunway = s.gearMode === 'WHEELS' && Math.abs(runway.lateral) <= RUNWAY.halfWidth
        && runway.along >= RUNWAY.start && runway.along <= RUNWAY.end;
      const flaring = onRunway && s.landingStage === 'FLARE';
      s.position = scale(radial, ground + (flaring ? clearance(s) : S.GEAR_HEIGHT));
      const surface = sampleSurfaceNormal(this.planet, radial);
      s.surfaceNormal = surface.normal;
      if (!flaring) s.orientation = multiply(align(rotate(s.orientation, UP), surface.normal), s.orientation);
      s.angularVelocity = zero();
      s.rcsThrust = zero();
      // Preserve longitudinal momentum on wheels. Pads arrest all motion.
      const nose = rotate(s.orientation, FORWARD);
      const tangent = unit(difference(nose, scale(radial, dot(nose, radial))));
      const roll = dot(s.velocity, tangent);
      s.velocity = s.gearMode === 'WHEELS' && Math.abs(roll) > 0.1 ? scale(tangent, roll) : zero();
      s.airbrakeDeployed = false;
      s.landed = true;
      s.takeoffStage = null;
      s.dockingAssist = false;
      s.dockingPhase = 'FREE';
      this.touchdownBurst = 1;
      s.landingStage = s.autoLandAssist && onRunway && roll > 0.1 ? 'ROLLOUT' : null;
      s.autoLandAssist = false;
      s.orbitAssist = false;
      s.orbitStage = null;
      s.fuel = 1;
      s.wingDamage = 0;
      s.thrustOffset = null;
      s.throttle = s.vtolThrottle = s.subEngineThrottle = 0;
      s.retroBrake = false;
      s.sasMode = 'SURFACE_LEVEL';
      const c = this.shipSpec.constants;
      s.lastTouchdownSpeed = result.touchdownSpeed = impact;
      s.landingScore = onRunway && impact <= c.PRECISION_LANDING_SPEED ? 'RUNWAY TOUCHDOWN'
        : landingScore(impact, padDistance(this.planet, s.position), surface.slopeDeg, c);
      result.justLanded = true;
      const warning = impact > c.SAFE_LANDING_SPEED ? 'Hard landing! Gear absorbed impact. ' : '';
      const gear = gearUp ? 'Gear auto-deployed. ' : '';
      result.statusEvent = warning + gear + s.landingScore + ' · ' + impact.toFixed(1) + ' m/s';
    }
  }

  private refreshTelemetry(dt = 0) {
    const s = this.ship;
    const p = this.planet;
    if (this.landingTarget) this.landingTarget.distanceToShip = length(difference(s.position, this.landingTarget.position));
    if (this.maneuver && !this.maneuver.node.executing) {
      const { node } = this.maneuver;
      const frame = orbitNodeState(s.position, this.getOrbitElements(), node.position, p);
      if (frame) {
        this.maneuver.frame = frame;
        node.position = frame.position;
        node.timeToNode = frame.timeToNode;
      } else this.clearManeuverNode();
    }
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
    const air = atmosphereAt(p, s.altitudeASL);
    s.atmosphericDensity = air.rho;
    s.staticPressure = air.pressure;
    s.airTemperature = air.temperature;
    s.atmosphereGas = air.gas;
    s.nozzleEfficiency = air.efficiency;
    const c = this.shipSpec.constants;
    if (!s.landed && s.atmosphericDensity > 0.0005) {
      const balance = this.airframe?.sample(s.fuel, s.wingProgress, s.speed, s.wingDamage);
      const { alpha, lift } = aerodynamicForce(s.velocity, s.atmosphericDensity, s, c, balance);
      s.liftOffset = balance && Math.abs(lift) > 0.01 ? balance.arm.z : null;
      s.mach = s.speed / air.soundSpeed;
      s.aoaDeg = s.speed < 5 ? 0 : clamp(alpha * 180 / Math.PI, -180, 180);
      s.liftG = Math.abs(lift) / 9.81;
    } else {
      s.mach = s.aoaDeg = s.liftG = 0;
      s.liftOffset = null;
    }
    const exhaust = p.landable && s.altitudeAGL < 85
      ? (1 - s.altitudeAGL / 85) * clamp(s.throttle * 1.15 + s.vtolThrottle * 1.1) : 0;
    const smoke = clamp(exhaust + this.touchdownBurst * 0.85);
    const rate = smoke > s.takeoffSmokeIntensity ? 9 : 2.8;
    s.takeoffSmokeIntensity += (smoke - s.takeoffSmokeIntensity) * (1 - Math.exp(-dt * rate));
    s.dynamicPressure = dynamicPressure(air.rho, s.speed);
    s.peakDynamicPressure = Math.max(s.peakDynamicPressure, s.dynamicPressure);
    s.twr = c.MAIN_ENGINE_ACCEL / Math.max(0.1, g);
    s.orbitalDeltaV = s.fuel / c.FUEL_BURN_RATE * c.MAIN_ENGINE_ACCEL;
    s.suicideBurnAltitude = !s.landed && s.verticalSpeed < -0.5 && c.VTOL_ACCEL > g
      ? s.verticalSpeed ** 2 / (2 * (c.VTOL_ACCEL - g)) : 0;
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
