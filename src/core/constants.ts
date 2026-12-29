export const SHIP_CONSTANTS = {
  /** Height from ship center of mass to landing gear feet (m) */
  GEAR_HEIGHT: 3.4,
  WHEEL_RADIUS: 0.42,
  /** Rear axle distance aft of the centre of mass (m). */
  REAR_AXLE: 3.33,
  /** Starboard gimbal centre, shared with the contrail emitter (m). */
  REAR_NACELLE: [6.68, -0.38, 3.45] as const,
  /** Height from ship center of mass to hull belly when gear retracted (m) */
  HULL_RADIUS: 2.2,
  /** Main forward fusion drive max acceleration (m/s^2) — ~8.7g for fun 40-60s ascents to 2.2 km/s orbit */
  MAIN_ENGINE_ACCEL: 85.0,
  /** Vertical VTOL / 360-degree sub-engine max acceleration (m/s^2) */
  VTOL_ACCEL: 36.0,
  /** Sub-engine 360-degree gimbal slew rate (rad/s) */
  SUB_ENGINE_SLEW_RATE: 5.2,
  /** Auxiliary horizontal braking thrust during Hover / Final Vertical Landing (m/s^2) */
  LATERAL_BRAKE_ACCEL: 18.0,
  /** Rotational RCS angular acceleration (rad/s^2) */
  RCS_ANGULAR_ACCEL: 3.2,
  /** Max manual angular rate (rad/s) */
  MAX_ANGULAR_RATE: 1.7,
  /** Safe touchdown vertical speed threshold (m/s) */
  SAFE_LANDING_SPEED: 14.0,
  /** Precision touchdown vertical speed threshold (m/s) */
  PRECISION_LANDING_SPEED: 4.5,
  /** Safe landing terrain slope threshold (degrees) */
  SAFE_LANDING_SLOPE_DEG: 22.0,
  /** Launchpad Alpha precision landing radius (m) */
  STARPORT_PAD_RADIUS: 35.0,
  /** Docking port magnetic capture distance (m) */
  DOCK_CAPTURE_DIST: 24.0,
  /** Max relative speed for manual magnetic docking capture (m/s) */
  DOCK_CAPTURE_SPEED: 7.5,
  /** Aerodynamic drag coefficient tuned for 2+ km/s atmospheric reentry */
  DRAG_COEFF: 0.000018,
  /** Fuel burn rate per second at full main throttle (normalized; ~60 km/s fusion delta-v) */
  FUEL_BURN_RATE: 0.0014,
} as const;

export const PHYSICS_CONSTANTS = {
  /** Max fixed integration sub-step (seconds) */
  MAX_SUBSTEP: 1 / 60,
  /** Allowed orbital time warp multipliers (up to 1000x for 36-minute KSP-scale orbits) */
  TIME_WARP_LEVELS: [1, 2, 5, 10, 25, 50, 100, 250, 1000] as const,
  /** Minimum altitude above atmosphere (or surface if airless) to engage Space Jump (m) */
  JUMP_MIN_CLEARANCE: 15_000,
  /** Space Jump phase durations (seconds) — 3.0s warp charging sequence */
  JUMP_CHARGE_DURATION: 3.0,
  JUMP_TUNNEL_DURATION: 2.6,
  JUMP_ARRIVE_DURATION: 1.1,
  /** Default capture orbit altitude factor relative to planet radius (~150 km on 600 km Aurelia) */
  CAPTURE_ORBIT_ALT_FACTOR: 0.25,
  /** Default orbital space station altitude factor relative to planet radius (~156 km on Aurelia) */
  STATION_ORBIT_ALT_FACTOR: 0.26,
} as const;

export const GALAXY_CONSTANTS = {
  TOTAL_WORLDS: 2001,
  HOMEWORLD_ID: 'aurelia-prime',
} as const;
