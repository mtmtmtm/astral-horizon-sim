export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface Quat {
  x: number;
  y: number;
  z: number;
  w: number;
}

export type BiomeType =
  | 'temperate'
  | 'desert'
  | 'ice'
  | 'volcanic'
  | 'oceanic'
  | 'barren'
  | 'jungle'
  | 'toxic'
  | 'crystal'
  | 'gas_giant';

export type GalaxySector =
  | 'Core Nexus'
  | 'Cygnus Arm'
  | 'Vela Expanse'
  | 'Perseus Rim'
  | 'Outer Halo';

export interface PlanetDef {
  id: string;
  index: number;
  name: string;
  designation: string;
  sector: GalaxySector;
  biome: BiomeType;
  seed: number;
  featured: boolean;
  landable: boolean;
  description: string;

  /** Position on the 2D/3D galaxy atlas, normalized roughly in [-1, 1] */
  galaxyPos: { x: number; y: number; z: number };

  /** Physical parameters in meters & seconds (playable orbital scale) */
  radius: number; // Mean surface radius (m), e.g., 2400 m
  terrainAmplitude: number; // Max terrain height offset (m), e.g., 140 m
  seaLevel: number; // Relative to radius (m); if hasOcean is true, water is at radius + seaLevel
  hasOcean: boolean;
  surfaceGravity: number; // g0 at mean radius (m/s^2)
  mu: number; // Standard gravitational parameter GM = g0 * R^2 (m^3/s^2)
  rotationPeriod: number; // Sidereal rotation period (s)

  /** Atmosphere parameters */
  hasAtmosphere: boolean;
  atmosphereHeight: number; // Top of atmosphere above radius (m)
  atmosphereScaleHeight: number; // Exponential density falloff height (m)
  atmosphereDensity: number; // Sea-level density relative to Earth (kg/m^3)
  atmosphereColor: [number, number, number]; // RGB in [0, 1]
  sunsetColor: [number, number, number]; // RGB in [0, 1]

  /** Visual palette */
  palette: {
    deep: [number, number, number];
    low: [number, number, number];
    mid: [number, number, number];
    high: [number, number, number];
    peak: [number, number, number];
    ocean: [number, number, number];
    clouds: [number, number, number];
    star: [number, number, number];
  };
  cloudCoverage: number; // 0..1
  hasRings: boolean;
  ringInnerRatio: number;
  ringOuterRatio: number;
  ringColor: [number, number, number];

  /** Sun direction in planet-frame (unit vector) */
  sunDir: Vec3;

  /** Preferred safe landing / launchpad normal unit vector */
  launchpadDir: Vec3;

  /** Solar system membership & hierarchy */
  systemId: string;
  systemName: string;
  starName: string;
  starColor: [number, number, number];
  isMoon: boolean;
  /** Parent planet ID if this body is a moon, otherwise null */
  parentBodyId: string | null;
  /** Orbital distance (AU around star for planets; km around parent for moons) */
  orbitDistance: number;
  /** Initial orbital phase angle (radians) */
  orbitAngle: number;
  /** Visual orbital angular speed (rad/s) for system orrery & sky placement */
  orbitSpeed: number;
}

export interface StarSystemDef {
  id: string;
  name: string;
  starName: string;
  starColor: [number, number, number];
  sector: GalaxySector;
  galaxyPos: { x: number; y: number; z: number };
  planets: readonly PlanetDef[];
  moonsByPlanetId: Readonly<Record<string, readonly PlanetDef[]>>;
  allBodies: readonly PlanetDef[];
}

export interface ManeuverNodeState {
  id: string;
  /** Burn point in active-planet world coordinates (m) */
  position: Vec3;
  /** Predicted seconds until reaching the node along the current orbit */
  timeToNode: number;
  /** Planned delta-v in orbital RTN frame (m/s) */
  progradeDv: number;
  normalDv: number;
  radialDv: number;
  /** Planned total delta-v magnitude (m/s) */
  totalDv: number;
  /** Remaining delta-v during execution (m/s) */
  remainingDv: number;
  /** True while flight computer is warping/aligning/burning the maneuver */
  executing: boolean;
  phase: 'PLANNED' | 'WARPING' | 'ALIGNING' | 'BURNING';
}

export interface LandingTargetState {
  /** Unit surface normal on the active body */
  normal: Vec3;
  /** World-space target position on terrain/ocean surface (m) */
  position: Vec3;
  /** Surface latitude/longitude in degrees */
  latDeg: number;
  lonDeg: number;
  /** 3D distance from ship to target (m) */
  distanceToShip: number;
  label: string;
}

export type SASMode =
  | 'OFF'
  | 'STAB'
  | 'PROGRADE'
  | 'RETROGRADE'
  | 'NORMAL'
  | 'ANTI_NORMAL'
  | 'RADIAL_OUT'
  | 'RADIAL_IN'
  | 'SURFACE_LEVEL';

export type CameraMode = 'CHASE' | 'COCKPIT' | 'ORBITAL';

export type FlightPhase =
  | 'LANDED'
  | 'ATMOSPHERIC'
  | 'SUBORBITAL'
  | 'ORBIT'
  | 'ESCAPE'
  | 'JUMPING';

export type JumpPhase = 'IDLE' | 'CHARGING' | 'JUMPING' | 'ARRIVING';

export type DockingPhase = 'FREE' | 'RENDEZVOUS' | 'APPROACH' | 'DOCKED';

export type LandingStage = 'DEORBIT' | 'TRAJECTORY' | 'BRAKING' | 'FINAL_VERTICAL' | 'RUNWAY' | 'FLARE' | 'ROLLOUT';

export type OrbitStage = 'LAUNCH' | 'GRAVITY_TURN' | 'COAST_AP' | 'CIRCULARIZE';

export type NpcShipVariant = 'freighter' | 'courier' | 'corvette' | 'shuttle';

export interface SpaceStationState {
  name: string;
  position: Vec3;
  velocity: Vec3;
  orientation: Quat;
  /** World-space position of the illuminated docking port collar */
  dockPortPosition: Vec3;
  /** Outward unit vector extending away from the docking port along the approach axis */
  dockPortNormal: Vec3;
  orbitRadius: number;
  distanceToShip: number;
  relativeSpeed: number;
  /** Cosine alignment [0..1] of ship approach toward docking port */
  alignment: number;
}

export interface NpcShipState {
  id: string;
  callsign: string;
  variant: NpcShipVariant;
  position: Vec3;
  velocity: Vec3;
  orientation: Quat;
  accentColor: [number, number, number];
}

export interface JumpState {
  phase: JumpPhase;
  targetPlanetId: string | null;
  /** 0..1 progress within current phase */
  phaseProgress: number;
  /** 0..1 overall visual intensity of hyperspace tunnel */
  tunnelIntensity: number;
  /** Reason jump cannot be initiated, or null if ready */
  blockedReason: string | null;
}

/**
 * Ship local coordinate convention (Three.js right-handed):
 * - Forward (Nose): (0, 0, -1)  -> Main engine accelerates along local -Z
 * - Up (Dorsal):    (0, 1,  0)  -> VTOL hover thruster accelerates along local +Y
 * - Right (Stbd):   (1, 0,  0)
 */
export interface ShipState {
  /** Position relative to active planet center (meters, Float64) */
  position: Vec3;
  /** Velocity relative to active planet center (m/s, Float64) */
  velocity: Vec3;
  /** Orientation quaternion (local -> world) */
  orientation: Quat;
  /** Angular velocity in ship local frame (rad/s: pitch x, yaw y, roll z) */
  angularVelocity: Vec3;

  /** Control & propulsion state */
  throttle: number; // 0..1 main engine throttle
  vtolThrottle: number; // 0..1 vertical/VTOL thruster output
  /**
   * 4 outboard 360-degree vectoring sub-engines (pitch gimbal around local X axis):
   * - 0          = nozzles aft (+Z), pushing ship forward
   * - +PI/2      = nozzles down (-Y), VTOL upward lift
   * - PI / -PI   = nozzles forward (-Z), reverse deceleration brake
   * - -PI/2      = nozzles up (+Y), ventral downward push
   */
  subEngineAngle: number; // Continuous 360-degree gimbal angle (radians)
  subEngineThrottle: number; // 0..1 combined output of the 4 rotating sub-engines
  retroBrake: boolean; // True while actively firing reverse deceleration thrust
  rcsThrust: Vec3; // -1..1 pitch/yaw/roll visual feedback
  fuel: number; // 0..1 normalized propellant (auto-refuels when landed or docked)
  gearMode: 'PADS' | 'WHEELS';
  wheelAngle: number;
  takeoffStage: 'ROLL' | 'ROTATE' | 'CLIMB' | 'ABORT' | null;
  gearDeployed: boolean;
  gearProgress: number; // 0..1 animation
  spotlightOn: boolean; // Forward/downward high-beam hull spotlights (F / LIGHT)
  hoverAssist: boolean;
  autoLandAssist: boolean; // Pad or runway landing computer
  landingStage: LandingStage | null;
  orbitAssist: boolean; // Physical orbital ascent & circularization maneuver computer
  orbitStage: OrbitStage | null;
  dockingAssist: boolean; // Automated orbital rendezvous & station docking computer
  dockingPhase: DockingPhase;
  sasMode: SASMode;

  /** Pilot commands and actuator positions (0 folded, 1 fully extended). */
  wingsDeployed: boolean;
  wingProgress: number;
  airbrakeDeployed: boolean;
  airbrakeProgress: number;

  /** Ground-effect exhaust smoke & shake intensity for takeoff & landing (0..1) */
  takeoffSmokeIntensity: number;

  /** Derived surface & environment telemetry */
  landed: boolean;
  altitudeASL: number; // Distance from planet center minus planet.radius (m)
  altitudeAGL: number; // Height of ship belly/gear above local terrain/ocean (m)
  verticalSpeed: number; // Radial speed relative to planet (m/s)
  horizontalSpeed: number; // Tangential speed relative to planet (m/s)
  speed: number; // |velocity| (m/s)
  atmosphericDensity: number; // kg/m^3 at current altitude
  atmosphereGas: string;
  airTemperature: number; // K, zero in vacuum
  staticPressure: number; // ambient Pa
  nozzleEfficiency: number; // fraction of vacuum specific impulse
  dynamicPressure: number; // 0.5 * rho * v^2 (Pa)
  peakDynamicPressure: number; // Pa since launch
  wingDamage: number; // fraction of wing lift lost
  thrustOffset: number | null; // shortest distance from CG to resultant thrust line, m
  mach: number; // Atmospheric Mach number (0 in vacuum)
  aoaDeg: number; // Aerodynamic angle of attack in degrees (0 in vacuum/landed)
  liftG: number; // Aerodynamic lifting acceleration in Earth g's
  liftOffset: number | null; // Longitudinal CL relative to CG in metres (+aft), null without lift
  reentryHeat: number; // 0..1 thermal glow intensity
  gForce: number; // Felt proper acceleration in Earth g's
  twr: number; // Local Thrust-to-Weight Ratio (max main accel / local g)
  orbitalDeltaV: number; // Estimated remaining propellant delta-v (m/s)
  surfaceNormal: Vec3; // Local terrain normal directly beneath ship
  terrainSlopeDeg: number; // Local ground slope angle in degrees (0 = flat)
  distanceToPad: number; // Surface arc / 3D distance to Launchpad Alpha (m)
  suicideBurnAltitude: number; // Estimated VTOL stopping height for current sink rate (m)
  lastTouchdownSpeed: number; // m/s on most recent landing
  landingScore: string | null; // Quality badge from most recent landing
  flightPhase: FlightPhase;
}

export interface OrbitElements {
  valid: boolean;
  /** Specific orbital energy (J/kg). < 0 bound ellipse, >= 0 escape hyperbola */
  specificEnergy: number;
  /** Specific angular momentum vector h = r x v */
  angularMomentum: Vec3;
  /** Eccentricity vector */
  eccentricityVec: Vec3;
  eccentricity: number;
  semiMajorAxis: number; // meters (negative for hyperbola)
  semiLatusRectum: number; // p = h^2 / mu (meters)
  periapsisRadius: number; // meters from planet center
  apoapsisRadius: number; // meters from planet center (Infinity if escape)
  periapsisAltitude: number; // meters above planet.radius
  apoapsisAltitude: number; // meters above planet.radius (Infinity if escape)
  inclination: number; // radians [0, pi]
  trueAnomaly: number; // radians
  period: number; // orbital period in seconds (Infinity if escape)
  timeToApoapsis: number; // seconds (NaN if escape)
  timeToPeriapsis: number; // seconds
  circularSpeed: number; // sqrt(mu / r) at current radius
  escapeSpeed: number; // sqrt(2 * mu / r) at current radius
  isBound: boolean;
  isStableOrbit: boolean; // bound AND periapsis clears terrain + atmosphere
  apoapsisPoint: Vec3 | null;
  periapsisPoint: Vec3 | null;
}

export interface OrbitPathSample {
  points: Vec3[];
  isEscape: boolean;
  impactsSurface: boolean;
  apoapsisPoint: Vec3 | null;
  periapsisPoint: Vec3 | null;
  /** Predicted terrain contact coordinate when trajectory intersects planet surface */
  impactPoint: Vec3 | null;
  /** Predicted atmospheric entry coordinate when descending from vacuum into atmosphere */
  atmoEntryPoint: Vec3 | null;
}

export interface FlightInput {
  pitch: number; // -1..1 (S pitches nose up / W pitches nose down)
  yaw: number; // -1..1 (A yaws left / D yaws right)
  roll: number; // -1..1 (Q rolls left / E rolls right)
  throttleDelta: number; // -1..1 continuous throttle change (Shift / Ctrl)
  setThrottle: number | null; // Instant throttle set (Z -> 1, X -> 0)
  vtolBoost: boolean; // Spacebar: vertical liftoff / hover thrust
  vtolDescend: boolean; // V/Alt optional gentle descent thrust
  retroBrake: boolean; // B / Touch BRAKE: rotate 4 sub-engines 180 deg forward to decelerate
  toggleGear: boolean;
  toggleGearMode?: boolean;
  toggleWings: boolean;
  toggleAirbrake: boolean;
  toggleSpotlight?: boolean; // F / HUD LIGHT: toggle high-beam hull spotlights
  toggleHoverAssist: boolean;
  toggleAutoLand: boolean; // L: toggle powered precision landing computer
  toggleDocking: boolean; // K: engage orbital station docking maneuver / undock
  cycleSAS: boolean;
  setSAS: SASMode | null;
  timeWarpDelta: number; // +1 or -1 step
  cycleCamera: boolean;
  toggleGalaxyMap: boolean;
  quickOrbitAssist: boolean; // O: circularize into safe orbit
}

export interface TerrainSample {
  /** Radius from planet center to solid ground (m) */
  surfaceRadius: number;
  /** Effective landing radius (max of solid ground and ocean if oceanic) */
  collisionRadius: number;
  /** Normalized elevation roughly in [-1, 1] */
  elevation: number;
  /** Surface color RGB in [0, 1] */
  color: [number, number, number];
  /** Whether point is submerged under ocean */
  isOcean: boolean;
  /** Whether point is on the flattened launchpad zone */
  isLaunchpad: boolean;
}

export interface MissionObjective {
  id: string;
  label: string;
  done: boolean;
  /** Optional 0..1 progress ratio for numeric goals */
  progress?: number;
}

export interface MissionState {
  id: string;
  index: number;
  title: string;
  subtitle: string;
  rewardCredits: number;
  recommendedPlanetId: string | null;
  objectives: readonly MissionObjective[];
  /** 0..1 overall completion ratio */
  progress: number;
}

export interface PilotProfile {
  rank: string;
  credits: number;
  missionsCompleted: number;
  visitedPlanetIds: readonly string[];
  landedPlanetIds: readonly string[];
  totalJumps: number;
  totalDockings: number;
  totalLandings: number;
}

export interface ToastEvent {
  id: number;
  kind: 'mission' | 'discovery' | 'milestone';
  title: string;
  detail: string;
  accent?: 'ice' | 'emerald' | 'amber' | 'violet';
}

export interface GameSnapshot {
  planet: PlanetDef;
  system: StarSystemDef;
  ship: ShipState;
  orbit: OrbitElements;
  jump: JumpState;
  station: SpaceStationState;
  npcShips: readonly NpcShipState[];
  maneuverNode: ManeuverNodeState | null;
  maneuverPreviewPoints: readonly Vec3[];
  landingTarget: LandingTargetState | null;
  cameraMode: CameraMode;
  timeWarp: number;
  galaxyMapOpen: boolean;
  hangarOpen: boolean;
  titleScreenOpen: boolean;
  audioMuted: boolean;
  statusMessage: string | null;
  elapsedTime: number;
  mission: MissionState;
  profile: PilotProfile;
  activeToast: ToastEvent | null;
}
