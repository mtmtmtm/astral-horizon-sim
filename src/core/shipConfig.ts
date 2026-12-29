import { SHIP_CONSTANTS } from './constants.ts';

export type MechanicalSlotId =
  | 'bridge'
  | 'spine'
  | 'wings'
  | 'subEngines'
  | 'mainDrive'
  | 'airbrakes'
  | 'gear';

export type FinishId =
  | 'yard-steel'
  | 'hazard-ochre'
  | 'burnt-gunmetal'
  | 'expedition-ceramic';

export interface PartStatModifiers {
  /** Additive multiplier delta around 1.0 (e.g. +0.06 = +6%) */
  mainAccelDelta?: number;
  vtolAccelDelta?: number;
  glideLiftDelta?: number;
  airbrakeDragDelta?: number;
  rcsAccelDelta?: number;
  fuelBurnDelta?: number;
  /** Additive bonus to safe landing vertical speed (m/s) */
  safeLandingSpeedBonus?: number;
  /** Additive bonus to safe landing terrain slope (deg) */
  safeLandingSlopeBonus?: number;
  /** Dry mass contribution in metric tonnes (flavor + display) */
  massTons: number;
}

export interface PartDefinition {
  id: string;
  slot: MechanicalSlotId;
  code: string;
  name: string;
  tagline: string;
  description: string;
  /** True when geometry is built and selectable; false for planned Phase 2 blueprints */
  available: boolean;
  stats: PartStatModifiers;
}

export interface FinishDefinition {
  id: FinishId;
  code: string;
  name: string;
  tagline: string;
  /** Primary armor plate tint */
  primary: number;
  /** Secondary structural armor tint */
  secondary: number;
  /** Dark cast-steel endoskeleton tint */
  frame: number;
  /** High-visibility accent / latch / hazard tint */
  accent: number;
  /** Machined steel / trim tint */
  steel: number;
  /** Hydraulic line / manifold copper or bronze tint */
  copper: number;
  /** Thermal belly tile tint */
  thermal: number;
  /** Preview swatch CSS hexes [primary, accent, frame] */
  swatches: readonly [string, string, string];
}

export interface ShipConfig {
  version: 1;
  bridge: string;
  spine: string;
  wings: string;
  subEngines: string;
  mainDrive: string;
  airbrakes: string;
  gear: string;
  finish: FinishId;
  /** 0 = factory satin, 1 = heavy orbital soot & hydraulic grime */
  wear: number;
}

/**
 * Runtime flight constants derived from ShipConfig.
 * Geometric datums (GEAR_HEIGHT, REAR_AXLE, WHEEL_RADIUS, HULL_RADIUS) remain
 * strictly invariant so runway rotation, gear contact, and docking never drift.
 */
export interface EffectiveShipConstants {
  GEAR_HEIGHT: number;
  WHEEL_RADIUS: number;
  REAR_AXLE: number;
  HULL_RADIUS: number;
  MAIN_ENGINE_ACCEL: number;
  VTOL_ACCEL: number;
  SUB_ENGINE_SLEW_RATE: number;
  LATERAL_BRAKE_ACCEL: number;
  RCS_ANGULAR_ACCEL: number;
  MAX_ANGULAR_RATE: number;
  SAFE_LANDING_SPEED: number;
  PRECISION_LANDING_SPEED: number;
  SAFE_LANDING_SLOPE_DEG: number;
  STARPORT_PAD_RADIUS: number;
  DOCK_CAPTURE_DIST: number;
  DOCK_CAPTURE_SPEED: number;
  DRAG_COEFF: number;
  FUEL_BURN_RATE: number;
  GLIDE_LIFT_MUL: number;
  AIRBRAKE_DRAG_MUL: number;
}

export interface ShipSpec {
  config: ShipConfig;
  constants: EffectiveShipConstants;
  dryMassTons: number;
  /** Normalized ratios relative to baseline SHIP_CONSTANTS */
  ratios: {
    mainThrust: number;
    vtolThrust: number;
    glideLift: number;
    airbrakeDrag: number;
    agility: number;
    fuelEfficiency: number;
    gearTolerance: number;
  };
  /** True when all derived constants lie inside the autopilot-certified envelope */
  certified: boolean;
}

/** Strict autopilot-safe bounds enforced on every modular build. */
export const BOUNDED_STAT_LIMITS = {
  MAIN_ENGINE_ACCEL: [74, 98] as const,
  VTOL_ACCEL: [32, 42] as const,
  GLIDE_LIFT_MUL: [0.85, 1.25] as const,
  AIRBRAKE_DRAG_MUL: [0.9, 1.4] as const,
  RCS_ANGULAR_ACCEL: [2.8, 3.8] as const,
  FUEL_BURN_RATE: [0.00118, 0.00162] as const,
  SAFE_LANDING_SPEED: [14.0, 19.0] as const,
  SAFE_LANDING_SLOPE_DEG: [22.0, 30.0] as const,
} as const;

export const SLOT_META: ReadonlyArray<{
  id: MechanicalSlotId;
  label: string;
  shortLabel: string;
  cameraFocus: { yaw: number; pitch: number; distance: number; target: readonly [number, number, number] };
}> = [
  {
    id: 'bridge',
    label: 'Bridge & Bow',
    shortLabel: 'BRIDGE',
    cameraFocus: { yaw: 2.55, pitch: 0.24, distance: 16.5, target: [0, 0.9, -5.0] },
  },
  {
    id: 'spine',
    label: 'Core Spine & Chassis',
    shortLabel: 'SPINE',
    cameraFocus: { yaw: 0.95, pitch: 0.42, distance: 24.5, target: [0, 0.2, -0.5] },
  },
  {
    id: 'wings',
    label: 'Folding Wings [J]',
    shortLabel: 'WINGS',
    cameraFocus: { yaw: 0.72, pitch: 0.48, distance: 26.0, target: [3.2, 1.4, 0.5] },
  },
  {
    id: 'subEngines',
    label: '4× Vector Pods',
    shortLabel: 'PODS',
    cameraFocus: { yaw: 1.48, pitch: 0.12, distance: 18.0, target: [5.0, -0.2, -0.4] },
  },
  {
    id: 'mainDrive',
    label: 'Main Drive & Jump',
    shortLabel: 'DRIVE',
    cameraFocus: { yaw: 0.42, pitch: 0.18, distance: 19.5, target: [0, 0.3, 5.2] },
  },
  {
    id: 'airbrakes',
    label: 'Dorsal Airbrakes [I]',
    shortLabel: 'BRAKES',
    cameraFocus: { yaw: 0.65, pitch: 0.52, distance: 16.5, target: [0, 2.0, 1.8] },
  },
  {
    id: 'gear',
    label: 'Undercarriage [G/U]',
    shortLabel: 'GEAR',
    cameraFocus: { yaw: 1.25, pitch: -0.22, distance: 18.5, target: [0, -1.9, -0.2] },
  },
];

export const PART_CATALOG: Readonly<Record<MechanicalSlotId, readonly PartDefinition[]>> = {
  bridge: [
    {
      id: 'bastion',
      slot: 'bridge',
      code: 'BR-01',
      name: 'Bastion Armored Visor',
      tagline: 'Sloped gunship brow · recessed blast panes · twin chin lamps',
      description:
        'Heavy cast-steel forward pressure cab with thick faceted armored mullions, bolt-flanged sensor snout, and twin caged landing headlamps.',
      available: true,
      stats: { massTons: 12.5 },
    },
    {
      id: 'birdcage',
      slot: 'bridge',
      code: 'BR-02',
      name: 'Crane-Deck Birdcage',
      tagline: 'Underslung glasshouse · external roll-cage girders',
      description: 'Maximum downward VTOL sightlines inside an exposed riveted steel roll cage.',
      available: false,
      stats: { rcsAccelDelta: 0.06, massTons: 10.2 },
    },
    {
      id: 'ironclad',
      slot: 'bridge',
      code: 'BR-03',
      name: 'Ironclad Casemate',
      tagline: 'Submarine pressure hull · bolted turret ring · narrow slit',
      description: 'Ultra-rigid armored prow engineered for high-g atmospheric penetration.',
      available: false,
      stats: { safeLandingSpeedBonus: 1.0, rcsAccelDelta: -0.05, massTons: 15.8 },
    },
    {
      id: 'mandible',
      slot: 'bridge',
      code: 'BR-04',
      name: 'Mandible Split-Tusk',
      tagline: 'Twin armored sensor prongs · recessed collar bridge',
      description: 'Forward-swept heavy salvage prongs flanking a deeply protected flight deck.',
      available: false,
      stats: { rcsAccelDelta: 0.04, fuelBurnDelta: 0.02, massTons: 13.4 },
    },
  ],
  spine: [
    {
      id: 'twin-keel',
      slot: 'spine',
      code: 'SP-01',
      name: 'Twin-Keel Gantry',
      tagline: 'Dual armored booms · open I-beam trusses · strapped tanks',
      description:
        'Heavy twin outrigger keels bridged by flanged Warren I-beam trusses, exposing armored fuel manifolds and six standardized bolted mounting collars.',
      available: true,
      stats: { massTons: 28.0 },
    },
    {
      id: 'box-gantry',
      slot: 'spine',
      code: 'SP-02',
      name: 'Open Box-Truss',
      tagline: 'Exposed spaceframe · clamped hex fuel drums',
      description: 'Lightweight skeletal freighter backbone trading armor bulk for agile RCS response.',
      available: false,
      stats: { rcsAccelDelta: 0.1, fuelBurnDelta: -0.05, massTons: 22.5 },
    },
    {
      id: 'ingot',
      slot: 'spine',
      code: 'SP-03',
      name: 'Ingot Bunker Monocoque',
      tagline: 'Stepped cast-armor lifting shell · recessed service bays',
      description: 'Massive armored lifting-body core with reinforced thermal belly plating.',
      available: false,
      stats: { glideLiftDelta: 0.08, rcsAccelDelta: -0.08, massTons: 34.0 },
    },
    {
      id: 'ribcage',
      slot: 'spine',
      code: 'SP-04',
      name: 'Ribcage Reactor Spine',
      tagline: 'Circular hoop frames · exposed finned fusion barrel',
      description: 'Segmented structural hoop ribs clamping a high-output central reactor core.',
      available: false,
      stats: { mainAccelDelta: 0.04, fuelBurnDelta: 0.03, massTons: 26.5 },
    },
  ],
  wings: [
    {
      id: 'lockjaw-mk2',
      slot: 'wings',
      code: 'WG-01',
      name: 'Lockjaw Mk-II Sweep',
      tagline: 'Toothed slew rings · twin 22cm hydraulic sweep rams',
      description:
        'Heavy cranked industrial airfoils sweeping 55° on giant exposed slewing-ring gears driven by dual live chrome hydraulic rams.',
      available: true,
      stats: { massTons: 11.4 },
    },
    {
      id: 'knuckle-fold',
      slot: 'wings',
      code: 'WG-02',
      name: 'Naval Knuckle-Fold',
      tagline: 'Mid-span hydraulic elbow · upward folding outer panels',
      description: 'High-aspect lifting wings that fold cleanly upward via visible knuckle actuators.',
      available: false,
      stats: { glideLiftDelta: 0.14, rcsAccelDelta: -0.04, massTons: 12.2 },
    },
    {
      id: 'telescope',
      slot: 'wings',
      code: 'WG-03',
      name: 'Telescope Rail Spar',
      tagline: 'Boxed girder rail · racking outboard wing extensions',
      description: 'Long-span aerodynamic panels that rack smoothly out of armored root rails.',
      available: false,
      stats: { glideLiftDelta: 0.18, rcsAccelDelta: -0.06, massTons: 13.0 },
    },
    {
      id: 'forklift',
      slot: 'wings',
      code: 'WG-04',
      name: 'Forklift Bi-Plane Box',
      tagline: 'Twin braced stub-blades · armored wingtip endplates',
      description: 'Compact high-roll-authority braced box wings built for heavy crosswinds.',
      available: false,
      stats: { glideLiftDelta: -0.08, rcsAccelDelta: 0.1, massTons: 10.6 },
    },
  ],
  subEngines: [
    {
      id: 'cyclops-trunnion',
      slot: 'subEngines',
      code: 'VT-01',
      name: 'Cyclops Trunnion Pods',
      tagline: 'Toothed gimbal collar · faceted drum · ribbed bell',
      description:
        'Four heavy 360° vectoring thruster drums with exposed indexing ring gears, armored heat louvers, intake stators, and cooled titanium bells.',
      available: true,
      stats: { massTons: 9.6 },
    },
    {
      id: 'ducted-turbine',
      slot: 'subEngines',
      code: 'VT-02',
      name: 'Ducted Tilt-Shrouds',
      tagline: 'Heavy annular shroud · visible compressor stator vanes',
      description: 'High-efficiency atmospheric ducted fans paired with vacuum vector cores.',
      available: false,
      stats: { vtolAccelDelta: 0.08, fuelBurnDelta: -0.04, massTons: 10.8 },
    },
    {
      id: 'twin-hammer',
      slot: 'subEngines',
      code: 'VT-03',
      name: 'Twin-Hammer Racks',
      tagline: 'Paired stacked bells · open steel thruster cages',
      description: 'Maximum vertical lift and reverse braking power from dual high-thrust bells per pylon.',
      available: false,
      stats: { vtolAccelDelta: 0.14, fuelBurnDelta: 0.06, massTons: 11.5 },
    },
    {
      id: 'slab-clam',
      slot: 'subEngines',
      code: 'VT-04',
      name: 'Slab-Block Clamshells',
      tagline: 'Armored square housing · snapping thrust-reverser jaws',
      description: 'Brutalist rectangular retro-thrusters optimized for rapid attitude trim and braking.',
      available: false,
      stats: { vtolAccelDelta: 0.02, rcsAccelDelta: 0.06, massTons: 10.2 },
    },
  ],
  mainDrive: [
    {
      id: 'furnace-monobell',
      slot: 'mainDrive',
      code: 'MD-01',
      name: 'Furnace Monobell',
      tagline: 'Hooped fusion nozzle · 6 thrust struts · jump stator ring',
      description:
        'Monumental single ribbed fusion bell anchored to a bolted aft thrust frame with copper coolant manifolds, twin canted stabilizers, and a runway-cleared jump ring.',
      available: true,
      stats: { massTons: 14.5 },
    },
    {
      id: 'foundry-tri',
      slot: 'mainDrive',
      code: 'MD-02',
      name: 'Foundry Tri-Cluster',
      tagline: 'Three clustered bells · open steel thrust cradle',
      description: 'Triple-chamber heavy lifter drive delivering peak ascent TWR at higher burn.',
      available: false,
      stats: { mainAccelDelta: 0.12, fuelBurnDelta: 0.09, massTons: 16.4 },
    },
    {
      id: 'aerospike-wedge',
      slot: 'mainDrive',
      code: 'MD-03',
      name: 'Linear Aerospike',
      tagline: 'Ceramic ramp core · armored radiator side cowls',
      description: 'Altitude-compensating fusion aerospike tuned for long-range delta-v economy.',
      available: false,
      stats: { mainAccelDelta: -0.06, fuelBurnDelta: -0.1, massTons: 13.8 },
    },
    {
      id: 'cathedral-iris',
      slot: 'mainDrive',
      code: 'MD-04',
      name: 'Cathedral Iris Drive',
      tagline: '12 ram-driven nozzle petals · concentric jump coils',
      description: 'Variable-geometry articulated petal nozzle balancing crisp thrust and economy.',
      available: false,
      stats: { mainAccelDelta: 0.02, fuelBurnDelta: -0.04, massTons: 15.1 },
    },
  ],
  airbrakes: [
    {
      id: 'crocodile-jaws',
      slot: 'airbrakes',
      code: 'AB-01',
      name: 'Crocodile Dorsal Jaws',
      tagline: 'Opposing toothed blast leaves · 4 live chrome scissor rams',
      description:
        'Dorsal spine-mounted heavy armored clamshell blast plates that flare 64° into the airstream on dual hydraulic rams, exposing glowing heat baffles.',
      available: true,
      stats: { massTons: 3.4 },
    },
    {
      id: 'barn-doors',
      slot: 'airbrakes',
      code: 'AB-02',
      name: 'Barn-Door Slabs',
      tagline: 'Massive twin hydraulic dorsal shields · high drag',
      description: 'Oversized armored deceleration slabs delivering peak atmospheric braking.',
      available: false,
      stats: { airbrakeDragDelta: 0.24, rcsAccelDelta: -0.03, massTons: 4.5 },
    },
    {
      id: 'pantograph',
      slot: 'airbrakes',
      code: 'AB-03',
      name: 'Pantograph Spoiler',
      tagline: 'Rising perforated plate on chrome scissor trusses',
      description: 'Elevating steel spoiler deck that lifts cleanly into undisturbed dorsal airflow.',
      available: false,
      stats: { airbrakeDragDelta: 0.16, massTons: 3.8 },
    },
    {
      id: 'grid-fins',
      slot: 'airbrakes',
      code: 'AB-04',
      name: 'Titanium Grid-Fins',
      tagline: 'Four folding honeycomb lattice fins · low mass',
      description: 'Compact supersonic titanium waffle fins deploying from armored dorsal cassettes.',
      available: false,
      stats: { airbrakeDragDelta: 0.06, rcsAccelDelta: 0.05, massTons: 2.6 },
    },
  ],
  gear: [
    {
      id: 'atlas-oleo',
      slot: 'gear',
      code: 'LG-01',
      name: 'Atlas Twin-Oleo',
      tagline: 'Fat chrome shock struts · torque scissor links · dual bogies',
      description:
        'Heavy-duty hydraulic oleo legs with live touchdown suspension compression, articulated drag braces, dual runway tires, and hex VTOL pads.',
      available: true,
      stats: { massTons: 5.8 },
    },
    {
      id: 'trailing-link',
      slot: 'gear',
      code: 'LG-02',
      name: 'Trailing-Link Swingarm',
      tagline: 'Heavy cast swingarms · exposed coil-over shocks',
      description: 'Forgiving runway touchdown suspension built for high-speed plane approaches.',
      available: false,
      stats: { safeLandingSpeedBonus: 2.5, safeLandingSlopeBonus: 1.5, massTons: 6.4 },
    },
    {
      id: 'excavator-knee',
      slot: 'gear',
      code: 'LG-03',
      name: 'Excavator Knee-Legs',
      tagline: 'Two-joint articulated legs · external hydraulic rams',
      description: 'Wide-stance hydraulic spider legs engineered for rugged planetary slopes.',
      available: false,
      stats: { safeLandingSpeedBonus: 2.0, safeLandingSlopeBonus: 6.0, massTons: 7.2 },
    },
    {
      id: 'crawler-jacks',
      slot: 'gear',
      code: 'LG-04',
      name: 'Crawler Drop-Jacks',
      tagline: 'Armored track pods · telescoping screw columns',
      description: 'Industrial heavy-load columns with armored bogie shrouds and spiked pads.',
      available: false,
      stats: { safeLandingSpeedBonus: 3.5, safeLandingSlopeBonus: 4.5, massTons: 8.1 },
    },
  ],
};

export const FINISH_CATALOG: readonly FinishDefinition[] = [
  {
    id: 'yard-steel',
    code: 'FN-01',
    name: 'Yard Titanium',
    tagline: 'Brushed orbital titanium · dark cast steel · hazard ochre',
    primary: 0xbec5cc,
    secondary: 0x6f7a86,
    frame: 0x2a313a,
    accent: 0xe39b24,
    steel: 0x9aa6b4,
    copper: 0xb96a38,
    thermal: 0x4b515a,
    swatches: ['#bec5cc', '#e39b24', '#2a313a'],
  },
  {
    id: 'hazard-ochre',
    code: 'FN-02',
    name: 'Deep-Core Hazmat',
    tagline: 'Construction ochre armor · charcoal frame · warning stripes',
    primary: 0xd99622,
    secondary: 0x4b525a,
    frame: 0x20252c,
    accent: 0xf2b938,
    steel: 0x8f9aa6,
    copper: 0xc26c34,
    thermal: 0x3b4047,
    swatches: ['#d99622', '#20252c', '#f2b938'],
  },
  {
    id: 'burnt-gunmetal',
    code: 'FN-03',
    name: 'Stealth Gunmetal',
    tagline: 'Carbon-slate plating · matte iron · burnt copper lines',
    primary: 0x56606b,
    secondary: 0x3a424b,
    frame: 0x1b2026,
    accent: 0xc95a24,
    steel: 0x7e8a96,
    copper: 0xc8743c,
    thermal: 0x2f343a,
    swatches: ['#56606b', '#c95a24', '#1b2026'],
  },
  {
    id: 'expedition-ceramic',
    code: 'FN-04',
    name: 'Expedition Ceramic',
    tagline: 'Ceramic bone dorsal · scorched belly · rescue orange',
    primary: 0xdcd7cb,
    secondary: 0x7c858f,
    frame: 0x2c333c,
    accent: 0xe26224,
    steel: 0xa2adb8,
    copper: 0xb67240,
    thermal: 0x3d4149,
    swatches: ['#dcd7cb', '#e26224', '#2c333c'],
  },
];

export const DEFAULT_SHIP_CONFIG: ShipConfig = {
  version: 1,
  bridge: 'bastion',
  spine: 'twin-keel',
  wings: 'lockjaw-mk2',
  subEngines: 'cyclops-trunnion',
  mainDrive: 'furnace-monobell',
  airbrakes: 'crocodile-jaws',
  gear: 'atlas-oleo',
  finish: 'yard-steel',
  wear: 0.35,
};

const STORAGE_KEY = 'astral-horizon:ship-config:v1';

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function getPartDef(slot: MechanicalSlotId, id: string): PartDefinition {
  const list = PART_CATALOG[slot];
  const found = list.find((p) => p.id === id && p.available);
  return found ?? list.find((p) => p.available) ?? list[0];
}

export function getFinishDef(id: FinishId): FinishDefinition {
  return FINISH_CATALOG.find((f) => f.id === id) ?? FINISH_CATALOG[0];
}

export function sanitizeShipConfig(raw?: Partial<ShipConfig> | null): ShipConfig {
  const base = DEFAULT_SHIP_CONFIG;
  if (!raw) return { ...base };
  const finish = FINISH_CATALOG.some((f) => f.id === raw.finish) ? (raw.finish as FinishId) : base.finish;
  const wear = typeof raw.wear === 'number' && Number.isFinite(raw.wear) ? clamp(raw.wear, 0, 1) : base.wear;
  return {
    version: 1,
    bridge: getPartDef('bridge', raw.bridge ?? base.bridge).id,
    spine: getPartDef('spine', raw.spine ?? base.spine).id,
    wings: getPartDef('wings', raw.wings ?? base.wings).id,
    subEngines: getPartDef('subEngines', raw.subEngines ?? base.subEngines).id,
    mainDrive: getPartDef('mainDrive', raw.mainDrive ?? base.mainDrive).id,
    airbrakes: getPartDef('airbrakes', raw.airbrakes ?? base.airbrakes).id,
    gear: getPartDef('gear', raw.gear ?? base.gear).id,
    finish,
    wear,
  };
}

/**
 * Computes autopilot-safe bounded flight constants from any modular ShipConfig.
 * Both manual flight and all autopilot routines read these live constants.
 */
export function computeShipSpec(rawConfig?: Partial<ShipConfig> | null): ShipSpec {
  const config = sanitizeShipConfig(rawConfig);
  const parts: PartDefinition[] = [
    getPartDef('bridge', config.bridge),
    getPartDef('spine', config.spine),
    getPartDef('wings', config.wings),
    getPartDef('subEngines', config.subEngines),
    getPartDef('mainDrive', config.mainDrive),
    getPartDef('airbrakes', config.airbrakes),
    getPartDef('gear', config.gear),
  ];

  let mainDelta = 0;
  let vtolDelta = 0;
  let glideDelta = 0;
  let brakeDelta = 0;
  let rcsDelta = 0;
  let burnDelta = 0;
  let safeSpeedBonus = 0;
  let safeSlopeBonus = 0;
  let dryMassTons = 0;

  for (const p of parts) {
    mainDelta += p.stats.mainAccelDelta ?? 0;
    vtolDelta += p.stats.vtolAccelDelta ?? 0;
    glideDelta += p.stats.glideLiftDelta ?? 0;
    brakeDelta += p.stats.airbrakeDragDelta ?? 0;
    rcsDelta += p.stats.rcsAccelDelta ?? 0;
    burnDelta += p.stats.fuelBurnDelta ?? 0;
    safeSpeedBonus += p.stats.safeLandingSpeedBonus ?? 0;
    safeSlopeBonus += p.stats.safeLandingSlopeBonus ?? 0;
    dryMassTons += p.stats.massTons;
  }

  const L = BOUNDED_STAT_LIMITS;
  const constants: EffectiveShipConstants = {
    GEAR_HEIGHT: SHIP_CONSTANTS.GEAR_HEIGHT,
    WHEEL_RADIUS: SHIP_CONSTANTS.WHEEL_RADIUS,
    REAR_AXLE: SHIP_CONSTANTS.REAR_AXLE,
    HULL_RADIUS: SHIP_CONSTANTS.HULL_RADIUS,
    MAIN_ENGINE_ACCEL: clamp(SHIP_CONSTANTS.MAIN_ENGINE_ACCEL * (1 + mainDelta), L.MAIN_ENGINE_ACCEL[0], L.MAIN_ENGINE_ACCEL[1]),
    VTOL_ACCEL: clamp(SHIP_CONSTANTS.VTOL_ACCEL * (1 + vtolDelta), L.VTOL_ACCEL[0], L.VTOL_ACCEL[1]),
    SUB_ENGINE_SLEW_RATE: SHIP_CONSTANTS.SUB_ENGINE_SLEW_RATE,
    LATERAL_BRAKE_ACCEL: SHIP_CONSTANTS.LATERAL_BRAKE_ACCEL,
    RCS_ANGULAR_ACCEL: clamp(SHIP_CONSTANTS.RCS_ANGULAR_ACCEL * (1 + rcsDelta), L.RCS_ANGULAR_ACCEL[0], L.RCS_ANGULAR_ACCEL[1]),
    MAX_ANGULAR_RATE: SHIP_CONSTANTS.MAX_ANGULAR_RATE,
    SAFE_LANDING_SPEED: clamp(SHIP_CONSTANTS.SAFE_LANDING_SPEED + safeSpeedBonus, L.SAFE_LANDING_SPEED[0], L.SAFE_LANDING_SPEED[1]),
    PRECISION_LANDING_SPEED: SHIP_CONSTANTS.PRECISION_LANDING_SPEED,
    SAFE_LANDING_SLOPE_DEG: clamp(SHIP_CONSTANTS.SAFE_LANDING_SLOPE_DEG + safeSlopeBonus, L.SAFE_LANDING_SLOPE_DEG[0], L.SAFE_LANDING_SLOPE_DEG[1]),
    STARPORT_PAD_RADIUS: SHIP_CONSTANTS.STARPORT_PAD_RADIUS,
    DOCK_CAPTURE_DIST: SHIP_CONSTANTS.DOCK_CAPTURE_DIST,
    DOCK_CAPTURE_SPEED: SHIP_CONSTANTS.DOCK_CAPTURE_SPEED,
    DRAG_COEFF: SHIP_CONSTANTS.DRAG_COEFF,
    FUEL_BURN_RATE: clamp(SHIP_CONSTANTS.FUEL_BURN_RATE * (1 + burnDelta), L.FUEL_BURN_RATE[0], L.FUEL_BURN_RATE[1]),
    GLIDE_LIFT_MUL: clamp(1 + glideDelta, L.GLIDE_LIFT_MUL[0], L.GLIDE_LIFT_MUL[1]),
    AIRBRAKE_DRAG_MUL: clamp(1 + brakeDelta, L.AIRBRAKE_DRAG_MUL[0], L.AIRBRAKE_DRAG_MUL[1]),
  };

  const certified =
    constants.MAIN_ENGINE_ACCEL >= L.MAIN_ENGINE_ACCEL[0] &&
    constants.VTOL_ACCEL >= L.VTOL_ACCEL[0] &&
    constants.RCS_ANGULAR_ACCEL >= L.RCS_ANGULAR_ACCEL[0] &&
    constants.GLIDE_LIFT_MUL >= L.GLIDE_LIFT_MUL[0] &&
    constants.AIRBRAKE_DRAG_MUL >= L.AIRBRAKE_DRAG_MUL[0];

  return {
    config,
    constants,
    dryMassTons: Math.round(dryMassTons * 10) / 10,
    ratios: {
      mainThrust: constants.MAIN_ENGINE_ACCEL / SHIP_CONSTANTS.MAIN_ENGINE_ACCEL,
      vtolThrust: constants.VTOL_ACCEL / SHIP_CONSTANTS.VTOL_ACCEL,
      glideLift: constants.GLIDE_LIFT_MUL,
      airbrakeDrag: constants.AIRBRAKE_DRAG_MUL,
      agility: constants.RCS_ANGULAR_ACCEL / SHIP_CONSTANTS.RCS_ANGULAR_ACCEL,
      fuelEfficiency: SHIP_CONSTANTS.FUEL_BURN_RATE / constants.FUEL_BURN_RATE,
      gearTolerance: constants.SAFE_LANDING_SPEED / SHIP_CONSTANTS.SAFE_LANDING_SPEED,
    },
    certified,
  };
}

export function loadSavedShipConfig(): ShipConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SHIP_CONFIG };
    return sanitizeShipConfig(JSON.parse(raw) as Partial<ShipConfig>);
  } catch {
    return { ...DEFAULT_SHIP_CONFIG };
  }
}

export function saveShipConfig(config: ShipConfig): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(sanitizeShipConfig(config)));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

/** Compact share code encoding 7 slot indices (2 bits each) + finish (2 bits) + wear (4 bits). */
export function encodeShipCode(config: ShipConfig): string {
  const c = sanitizeShipConfig(config);
  const idx = (slot: MechanicalSlotId, id: string): number =>
    Math.max(0, PART_CATALOG[slot].findIndex((p) => p.id === id)) & 3;
  const finishIdx = Math.max(0, FINISH_CATALOG.findIndex((f) => f.id === c.finish)) & 3;
  const wearNibble = Math.round(clamp(c.wear, 0, 1) * 15) & 15;
  const word =
    (idx('bridge', c.bridge) << 14) |
    (idx('spine', c.spine) << 12) |
    (idx('wings', c.wings) << 10) |
    (idx('subEngines', c.subEngines) << 8) |
    (idx('mainDrive', c.mainDrive) << 6) |
    (idx('airbrakes', c.airbrakes) << 4) |
    (idx('gear', c.gear) << 2) |
    finishIdx;
  return `AH1-${word.toString(16).toUpperCase().padStart(4, '0')}-${wearNibble.toString(16).toUpperCase()}`;
}

export function decodeShipCode(code: string): ShipConfig | null {
  const match = /^AH1-([0-9A-Fa-f]{4})-([0-9A-Fa-f])$/.exec(code.trim());
  if (!match) return null;
  const word = Number.parseInt(match[1], 16);
  const wearNibble = Number.parseInt(match[2], 16);
  const pick = (slot: MechanicalSlotId, shift: number): string => {
    const list = PART_CATALOG[slot];
    return list[(word >> shift) & 3]?.id ?? list[0].id;
  };
  const finish = FINISH_CATALOG[word & 3]?.id ?? DEFAULT_SHIP_CONFIG.finish;
  return sanitizeShipConfig({
    bridge: pick('bridge', 14),
    spine: pick('spine', 12),
    wings: pick('wings', 10),
    subEngines: pick('subEngines', 8),
    mainDrive: pick('mainDrive', 6),
    airbrakes: pick('airbrakes', 4),
    gear: pick('gear', 2),
    finish,
    wear: wearNibble / 15,
  });
}
