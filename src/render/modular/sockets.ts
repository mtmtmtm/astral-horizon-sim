import { SHIP_CONSTANTS } from '../../core/constants.ts';
import { v3, type Triple } from '../shipParts.ts';

/**
 * Canonical locked ship datums and reserved non-clipping envelopes.
 * Every modular variant in all 7 slots MUST obey these hardpoint coordinates
 * and keep-out volumes so any combination fits cleanly with zero clipping.
 */
export const SHIP_SOCKETS = {
  /** Pilot's eye position in hull coordinates (shared across all bridges). */
  COCKPIT_EYE: v3(0, 1.38, -4.88),

  /** Forward bridge-to-spine circular bolted bulkhead interface. */
  BOW_FLANGE: [0, 0.12, -2.5] as Triple,

  /** Aft spine-to-main-drive structural thrust flange. */
  AFT_FLANGE: [0, 0.15, 2.15] as Triple,
  AFT_Y: 0.15,
  ENGINE_EXIT_Z: 7.25,
  JUMP_RING_Z: 7.36,
  /**
   * Kept <= 2.38 m so aft ring clears the runway cleanly during 14.9° (0.26 rad)
   * takeoff rotation around REAR_AXLE (z = 3.33, y = -3.40).
   */
  JUMP_RING_RADIUS: 2.34,

  /** Starboard wing slewing-bearing pivot (port is mirrored across X). */
  WING_PIVOT: [4.2, 1.68, -1.1] as Triple,

  /**
   * Four 360° vectoring sub-engine gimbal centers (mirrored across X).
   * Aft pair sits further outboard so reverse exhaust clears forward nacelles.
   */
  SUB_ENGINE_MOUNTS: [
    { pos: [5.42, -0.38, -4.3] as Triple, root: [4.03, -0.14, -4.3] as Triple, front: true },
    { pos: [SHIP_CONSTANTS.REAR_NACELLE[0], SHIP_CONSTANTS.REAR_NACELLE[1], SHIP_CONSTANTS.REAR_NACELLE[2]] as Triple, root: [4.03, -0.14, 3.45] as Triple, front: false },
  ] as const,
  SUB_ENGINE_SCALE: 1.34,
  SUB_ENGINE_REACH: 1.14,
  SUB_ENGINE_HALF_WIDTH: 0.38 * 1.34,

  /** Standardized dorsal spine rail for decoupled Airbrake assemblies (|x| <= 2.4 m). */
  DORSAL_BRAKE_MOUNT: [0, 1.56, 0.95] as Triple,

  /** Belly plane & undercarriage hinge datums (locked to GEAR_HEIGHT = 3.4, REAR_AXLE = 3.33). */
  BELLY_Y: -1.25,
  GEAR_HINGE_X: 3.04,
  GEAR_HINGE_Y: -0.85,
  GEAR_FRONT_Z: -4.19,
  GEAR_REAR_Z: SHIP_CONSTANTS.REAR_AXLE - 0.38,
  ANKLE_HEIGHT: 0.3,

  /** Nose & belly spotlight emitters. */
  HEADLAMP: [0.69, -0.32, -7.96] as Triple,
} as const;

/**
 * Reserved motion envelopes verified by Vitest for every modular part.
 */
export const CLEARANCE_ENVELOPES = {
  /** Wings must stay strictly above boom & sub-engine deck across all sweep angles. */
  WING_MIN_Y: 1.25,
  WING_MIN_X_STARBOARD: 2.95,
  WING_FOLDED_MAX_Z: 8.5,

  /** Dorsal airbrakes stay strictly inboard of folded wing corridor and above spine deck. */
  AIRBRAKE_MAX_ABS_X: 2.8,
  AIRBRAKE_MIN_Y: 1.25,

  /** Sub-engine nacelles must stay inside this local radius around X gimbal axis for 360° clearance. */
  SUB_ENGINE_MAX_LOCAL_RADIUS: 1.16,

  /** Aft drive radius limit at z = 7.4 for runway takeoff rotation clearance. */
  DRIVE_MAX_AFT_RADIUS: 2.42,
} as const;
