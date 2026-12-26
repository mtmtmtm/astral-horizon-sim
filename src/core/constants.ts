export const SHIP_CONSTANTS = {
  /** Height from ship center of mass to landing gear feet (m) */
  GEAR_HEIGHT: 3.4,
  /** Height from ship center of mass to hull belly when gear retracted (m) */
  HULL_RADIUS: 2.2,
  /** Main forward engine max acceleration (m/s^2) */
  MAIN_ENGINE_ACCEL: 28.0,
  /** Vertical VTOL thruster max acceleration (m/s^2) */
  VTOL_ACCEL: 24.0,
  /** Rotational RCS angular acceleration (rad/s^2) */
  RCS_ANGULAR_ACCEL: 2.8,
  /** Max manual angular rate (rad/s) */
  MAX_ANGULAR_RATE: 1.65,
  /** Safe touchdown vertical speed threshold (m/s) */
  SAFE_LANDING_SPEED: 14.0,
  /** Drag reference coefficient */
  DRAG_COEFF: 0.00055,
  /** Fuel burn rate per second at full main throttle (normalized) */
  FUEL_BURN_RATE: 0.0022,
} as const;

export const PHYSICS_CONSTANTS = {
  /** Max fixed integration sub-step (seconds) */
  MAX_SUBSTEP: 1 / 60,
  /** Allowed orbital time warp multipliers */
  TIME_WARP_LEVELS: [1, 2, 5, 10, 25, 50, 100] as const,
  /** Minimum altitude above atmosphere (or surface if airless) to engage Space Jump (m) */
  JUMP_MIN_CLEARANCE: 120,
  /** Space Jump phase durations (seconds) */
  JUMP_CHARGE_DURATION: 1.4,
  JUMP_TUNNEL_DURATION: 2.6,
  JUMP_ARRIVE_DURATION: 1.1,
  /** Default capture orbit altitude factor relative to planet radius */
  CAPTURE_ORBIT_ALT_FACTOR: 0.42,
} as const;

export const GALAXY_CONSTANTS = {
  TOTAL_WORLDS: 2001,
  HOMEWORLD_ID: 'aurelia-prime',
} as const;
