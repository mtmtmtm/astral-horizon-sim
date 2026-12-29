import { SHIP_CONSTANTS } from './constants.ts';
import {
  BOUNDED_STAT_LIMITS,
  FINISH_CATALOG,
  type EffectiveShipConstants,
  type FinishId,
} from './shipConfig.ts';

/** Size of one universal modular build cube in meters. */
export const BLOCK_GRID = 1.6;

/** Allowed integer grid extents in the Shipworks Hangar bay. */
export const BUILD_BOUNDS = {
  minX: -7,
  maxX: 7,
  minY: -3,
  maxY: 4,
  minZ: -7,
  maxZ: 7,
  maxBlocks: 120,
} as const;

export type BlockCategory = 'command' | 'hull' | 'aero' | 'propulsion' | 'gear';

export type BlockTypeId =
  | 'cockpit-bastion'
  | 'cockpit-birdcage'
  | 'hull-cube'
  | 'hull-wedge'
  | 'hull-truss'
  | 'fuel-tank'
  | 'reactor-core'
  | 'wing-sweep'
  | 'tail-fin'
  | 'airbrake-jaw'
  | 'engine-main'
  | 'engine-vtol'
  | 'jump-ring'
  | 'gear-oleo';

export interface BlockDefinition {
  id: BlockTypeId;
  category: BlockCategory;
  code: string;
  name: string;
  tagline: string;
  massTons: number;
  /** True for command bridges (exactly one required). */
  isCommand?: boolean;
  /** Performance contribution used by computeBlockShipSpec() */
  perf: {
    mainThrust?: number;
    vtolThrust?: number;
    glideLift?: number;
    airbrakeDrag?: number;
    rcsBonus?: number;
    fuelCapacity?: number;
    gearStrength?: number;
  };
  /** Visual preview swatch accent */
  swatch: string;
}

export interface PlacedBlock {
  id: string;
  type: BlockTypeId;
  x: number;
  y: number;
  z: number;
  /** 90-degree Y-axis rotation: 0 = default (-Z forward), 1 = +90° CCW, 2 = 180°, 3 = -90° */
  rotY: 0 | 1 | 2 | 3;
  /** Mirrors asymmetric blocks (e.g. folding wings) across local X */
  mirrorX?: boolean;
}

export interface BlockShipBlueprint {
  version: 2;
  name: string;
  blocks: PlacedBlock[];
  finish: FinishId;
  wear: number;
}

export interface BlockShipSpec {
  blueprint: BlockShipBlueprint;
  constants: EffectiveShipConstants;
  dryMassTons: number;
  blockCount: number;
  counts: {
    command: number;
    mainEngines: number;
    vtolPods: number;
    wings: number;
    airbrakes: number;
    fuelTanks: number;
    gearPods: number;
    jumpRings: number;
  };
  ratios: {
    mainThrust: number;
    vtolThrust: number;
    glideLift: number;
    airbrakeDrag: number;
    agility: number;
    fuelEfficiency: number;
    gearTolerance: number;
  };
  warnings: string[];
  certified: boolean;
}

export const BLOCK_CATEGORIES: ReadonlyArray<{ id: BlockCategory; label: string }> = [
  { id: 'hull', label: 'HULL' },
  { id: 'propulsion', label: 'ENGINES' },
  { id: 'aero', label: 'AERO' },
  { id: 'gear', label: 'GEAR' },
  { id: 'command', label: 'BRIDGE' },
];

export const BLOCK_CATALOG: readonly BlockDefinition[] = [
  // Command Bridges
  {
    id: 'cockpit-bastion',
    category: 'command',
    code: 'CMD-01',
    name: 'Bastion Bridge',
    tagline: 'Armored gunship brow · twin chin lamps · blast panes',
    massTons: 8.5,
    isCommand: true,
    perf: { rcsBonus: 0.12 },
    swatch: '#e39b24',
  },
  {
    id: 'cockpit-birdcage',
    category: 'command',
    code: 'CMD-02',
    name: 'Birdcage Glasshouse',
    tagline: 'External steel roll-cage · panoramic crane cab',
    massTons: 7.2,
    isCommand: true,
    perf: { rcsBonus: 0.2 },
    swatch: '#4de2ff',
  },

  // Structural Hull & Core Modules
  {
    id: 'hull-cube',
    category: 'hull',
    code: 'HL-01',
    name: 'Armored Hull Box',
    tagline: 'Chamfered steel block · bolted collars on all 6 faces',
    massTons: 2.6,
    perf: { gearStrength: 0.2 },
    swatch: '#9aa6b4',
  },
  {
    id: 'hull-wedge',
    category: 'hull',
    code: 'HL-02',
    name: 'Sloped Armor Wedge',
    tagline: '45° prow armor casting · rotatable aero fairing',
    massTons: 1.9,
    perf: { glideLift: 0.03, rcsBonus: 0.04 },
    swatch: '#bec5cc',
  },
  {
    id: 'hull-truss',
    category: 'hull',
    code: 'HL-03',
    name: 'Gantry I-Beam Truss',
    tagline: 'Open flanged spaceframe · ultralight agile connector',
    massTons: 1.0,
    perf: { rcsBonus: 0.08 },
    swatch: '#6f7a86',
  },
  {
    id: 'fuel-tank',
    category: 'hull',
    code: 'HL-04',
    name: 'Strapped Fuel Drum',
    tagline: 'Clamped cylindrical tank · copper lines · +Delta-V',
    massTons: 2.2,
    perf: { fuelCapacity: 1.0 },
    swatch: '#d99622',
  },
  {
    id: 'reactor-core',
    category: 'hull',
    code: 'HL-05',
    name: 'Fusion Reactor Core',
    tagline: 'Glowing containment drum · boosts main & VTOL power',
    massTons: 4.5,
    perf: { mainThrust: 0.14, vtolThrust: 0.12 },
    swatch: '#38dcff',
  },

  // Propulsion
  {
    id: 'engine-main',
    category: 'propulsion',
    code: 'PR-01',
    name: 'Furnace Main Drive',
    tagline: 'Ribbed fusion bell · copper manifolds · Mach plume',
    massTons: 4.8,
    perf: { mainThrust: 0.45 },
    swatch: '#38dcff',
  },
  {
    id: 'engine-vtol',
    category: 'propulsion',
    code: 'PR-02',
    name: '360° Vector Pod',
    tagline: 'Toothed trunnion drum · VTOL lift & reverse brake',
    massTons: 2.4,
    perf: { vtolThrust: 0.25 },
    swatch: '#c8743c',
  },
  {
    id: 'jump-ring',
    category: 'propulsion',
    code: 'PR-03',
    name: 'Jump Stator Ring',
    tagline: 'Concentric hyperspace rotor · charging field halo',
    massTons: 3.6,
    perf: { fuelCapacity: 0.35 },
    swatch: '#9b6bff',
  },

  // Aerodynamics & Control Surfaces
  {
    id: 'wing-sweep',
    category: 'aero',
    code: 'AE-01',
    name: 'Lockjaw Folding Wing',
    tagline: 'Toothed slew ring · live hydraulic sweep ram [J]',
    massTons: 3.4,
    perf: { glideLift: 0.48, rcsBonus: 0.06 },
    swatch: '#bec5cc',
  },
  {
    id: 'tail-fin',
    category: 'aero',
    code: 'AE-02',
    name: 'Canted Stabilizer Fin',
    tagline: 'Heavy vertical armor fin · wingtip strobe · +RCS',
    massTons: 1.5,
    perf: { rcsBonus: 0.14, glideLift: 0.06 },
    swatch: '#e39b24',
  },
  {
    id: 'airbrake-jaw',
    category: 'aero',
    code: 'AE-03',
    name: 'Crocodile Airbrake',
    tagline: 'Toothed dorsal blast jaw · live chrome scissor rams [I]',
    massTons: 1.8,
    perf: { airbrakeDrag: 0.55 },
    swatch: '#e26224',
  },

  // Undercarriage
  {
    id: 'gear-oleo',
    category: 'gear',
    code: 'LG-01',
    name: 'Atlas Gear Pod',
    tagline: 'Chrome oleo · live bounce · WHEELS & PADS [G / U]',
    massTons: 1.8,
    perf: { gearStrength: 1.0 },
    swatch: '#d69226',
  },
];

const BLOCK_MAP = new Map<BlockTypeId, BlockDefinition>(BLOCK_CATALOG.map((b) => [b.id, b]));

export function getBlockDef(type: BlockTypeId): BlockDefinition {
  return BLOCK_MAP.get(type) ?? BLOCK_CATALOG[2];
}

export function cellKey(x: number, y: number, z: number): string {
  return `${x},${y},${z}`;
}

export function isWithinBuildBounds(x: number, y: number, z: number): boolean {
  return (
    x >= BUILD_BOUNDS.minX &&
    x <= BUILD_BOUNDS.maxX &&
    y >= BUILD_BOUNDS.minY &&
    y <= BUILD_BOUNDS.maxY &&
    z >= BUILD_BOUNDS.minZ &&
    z <= BUILD_BOUNDS.maxZ
  );
}

export function mirrorRotY(rotY: 0 | 1 | 2 | 3): 0 | 1 | 2 | 3 {
  if (rotY === 1) return 3;
  if (rotY === 3) return 1;
  return rotY;
}

let blockSeq = 1;
function makeBlock(
  type: BlockTypeId,
  x: number,
  y: number,
  z: number,
  rotY: 0 | 1 | 2 | 3 = 0,
  mirrorX = false
): PlacedBlock {
  return { id: `b-${blockSeq++}`, type, x, y, z, rotY, mirrorX: mirrorX || undefined };
}

function mirrorPair(
  type: BlockTypeId,
  x: number,
  y: number,
  z: number,
  rotY: 0 | 1 | 2 | 3 = 0
): PlacedBlock[] {
  if (x === 0) return [makeBlock(type, 0, y, z, rotY, false)];
  return [
    makeBlock(type, x, y, z, rotY, false),
    makeBlock(type, -x, y, z, mirrorRotY(rotY), true),
  ];
}

/** Curated starter presets built purely from connected heavy-mecha blocks. */
export const BLOCK_SHIP_PRESETS: ReadonlyArray<{
  id: string;
  name: string;
  tagline: string;
  create: () => BlockShipBlueprint;
}> = [
  {
    id: 'rivetkeel-heavy',
    name: 'Rivetkeel Heavy',
    tagline: 'Twin-boom spaceplane · folding wings · 4 vector pods · jump ring',
    create: () => ({
      version: 2,
      name: 'Rivetkeel Heavy',
      finish: 'yard-steel',
      wear: 0.32,
      blocks: [
        // Central bridge & spine
        makeBlock('cockpit-bastion', 0, 1, -2),
        makeBlock('hull-wedge', 0, 0, -3),
        makeBlock('hull-cube', 0, 0, -2),
        makeBlock('hull-cube', 0, 0, -1),
        makeBlock('reactor-core', 0, 0, 0),
        makeBlock('fuel-tank', 0, 0, 1),
        makeBlock('hull-cube', 0, 0, 2),
        makeBlock('engine-main', 0, 0, 3),
        makeBlock('jump-ring', 0, 0, 4),
        // Dorsal spine airbrakes
        makeBlock('airbrake-jaw', 0, 1, 0),
        makeBlock('airbrake-jaw', 0, 1, 1),
        // Open Warren trusses connecting to twin booms
        ...mirrorPair('hull-truss', 1, 0, -2),
        ...mirrorPair('fuel-tank', 1, 0, -1),
        ...mirrorPair('hull-truss', 1, 0, 0),
        ...mirrorPair('fuel-tank', 1, 0, 1),
        ...mirrorPair('hull-truss', 1, 0, 2),
        // Twin armored side keels
        ...mirrorPair('hull-wedge', 2, 0, -3),
        ...mirrorPair('hull-cube', 2, 0, -2),
        ...mirrorPair('hull-cube', 2, 0, -1),
        ...mirrorPair('hull-cube', 2, 0, 0),
        ...mirrorPair('hull-cube', 2, 0, 1),
        ...mirrorPair('hull-cube', 2, 0, 2),
        // Folding wings & canted stabilizers
        ...mirrorPair('wing-sweep', 2, 1, -1),
        ...mirrorPair('tail-fin', 2, 1, 2),
        // Four 360° vectoring sub-engine pods
        ...mirrorPair('engine-vtol', 3, 0, -2),
        ...mirrorPair('engine-vtol', 3, 0, 2),
        // Four Atlas undercarriage pods
        ...mirrorPair('gear-oleo', 2, -1, -2),
        ...mirrorPair('gear-oleo', 2, -1, 2),
      ],
    }),
  },
  {
    id: 'ironclad-gunship',
    name: 'Ironclad Gunship',
    tagline: 'Compact armored VTOL brick · twin furnace drives · heavy gear',
    create: () => ({
      version: 2,
      name: 'Ironclad Gunship',
      finish: 'hazard-ochre',
      wear: 0.45,
      blocks: [
        makeBlock('cockpit-birdcage', 0, 1, -2),
        makeBlock('hull-wedge', 0, 0, -3),
        makeBlock('hull-cube', 0, 0, -2),
        makeBlock('reactor-core', 0, 0, -1),
        makeBlock('reactor-core', 0, 0, 0),
        makeBlock('fuel-tank', 0, 0, 1),
        makeBlock('airbrake-jaw', 0, 1, 0),
        makeBlock('jump-ring', 0, 0, 2),
        ...mirrorPair('hull-wedge', 1, 0, -2),
        ...mirrorPair('hull-cube', 1, 0, -1),
        ...mirrorPair('fuel-tank', 1, 0, 0),
        ...mirrorPair('hull-cube', 1, 0, 1),
        ...mirrorPair('engine-main', 1, 0, 2),
        ...mirrorPair('tail-fin', 1, 1, 1),
        ...mirrorPair('wing-sweep', 2, 0, 0),
        ...mirrorPair('engine-vtol', 2, 0, -1),
        ...mirrorPair('engine-vtol', 2, 0, 1),
        ...mirrorPair('gear-oleo', 1, -1, -1),
        ...mirrorPair('gear-oleo', 1, -1, 1),
      ],
    }),
  },
  {
    id: 'condor-glider',
    name: 'Condor Sky-Glider',
    tagline: 'Sleek atmospheric spaceplane · double wings · runway racer',
    create: () => ({
      version: 2,
      name: 'Condor Sky-Glider',
      finish: 'expedition-ceramic',
      wear: 0.2,
      blocks: [
        makeBlock('hull-wedge', 0, 0, -4),
        makeBlock('cockpit-bastion', 0, 1, -3),
        makeBlock('hull-cube', 0, 0, -3),
        makeBlock('fuel-tank', 0, 0, -2),
        makeBlock('fuel-tank', 0, 0, -1),
        makeBlock('reactor-core', 0, 0, 0),
        makeBlock('hull-cube', 0, 0, 1),
        makeBlock('hull-cube', 0, 0, 2),
        makeBlock('engine-main', 0, 0, 3),
        makeBlock('jump-ring', 0, 0, 4),
        makeBlock('airbrake-jaw', 0, 1, 1),
        ...mirrorPair('hull-truss', 1, 0, -1),
        ...mirrorPair('hull-cube', 1, 0, 0),
        ...mirrorPair('hull-cube', 1, 0, 1),
        ...mirrorPair('wing-sweep', 2, 0, -1),
        ...mirrorPair('wing-sweep', 2, 0, 1),
        ...mirrorPair('tail-fin', 1, 1, 2),
        ...mirrorPair('engine-vtol', 2, 0, -2),
        ...mirrorPair('engine-vtol', 2, 0, 2),
        makeBlock('gear-oleo', 0, -1, -3),
        ...mirrorPair('gear-oleo', 1, -1, 1),
      ],
    }),
  },
  {
    id: 'starter-core',
    name: 'Bare Core (Scratch)',
    tagline: 'Minimal flyable frame · snap your own boxes freely',
    create: () => ({
      version: 2,
      name: 'Bare Core',
      finish: 'burnt-gunmetal',
      wear: 0.25,
      blocks: [
        makeBlock('cockpit-bastion', 0, 1, -1),
        makeBlock('hull-cube', 0, 0, -1),
        makeBlock('reactor-core', 0, 0, 0),
        makeBlock('fuel-tank', 0, 0, 1),
        makeBlock('engine-main', 0, 0, 2),
        ...mirrorPair('engine-vtol', 1, 0, 0),
        ...mirrorPair('gear-oleo', 1, -1, 0),
      ],
    }),
  },
];

export function createDefaultBlueprint(): BlockShipBlueprint {
  return BLOCK_SHIP_PRESETS[0].create();
}

export function cloneBlueprint(bp: BlockShipBlueprint): BlockShipBlueprint {
  return {
    version: 2,
    name: bp.name,
    finish: bp.finish,
    wear: bp.wear,
    blocks: bp.blocks.map((b) => ({ ...b })),
  };
}

export function sanitizeBlueprint(raw?: Partial<BlockShipBlueprint> | null): BlockShipBlueprint {
  if (!raw || !Array.isArray(raw.blocks) || raw.blocks.length === 0) {
    return createDefaultBlueprint();
  }
  const finish: FinishId = FINISH_CATALOG.some((f) => f.id === raw.finish)
    ? (raw.finish as FinishId)
    : 'yard-steel';
  const wear = typeof raw.wear === 'number' && Number.isFinite(raw.wear)
    ? Math.max(0, Math.min(1, raw.wear))
    : 0.32;

  const seen = new Set<string>();
  const clean: PlacedBlock[] = [];
  for (const b of raw.blocks) {
    if (!b || !BLOCK_MAP.has(b.type)) continue;
    const x = Math.round(b.x);
    const y = Math.round(b.y);
    const z = Math.round(b.z);
    if (!isWithinBuildBounds(x, y, z)) continue;
    const key = cellKey(x, y, z);
    if (seen.has(key)) continue;
    seen.add(key);
    const rotY = (((Math.round(b.rotY ?? 0) % 4) + 4) % 4) as 0 | 1 | 2 | 3;
    clean.push({
      id: typeof b.id === 'string' && b.id ? b.id : `b-${blockSeq++}`,
      type: b.type,
      x,
      y,
      z,
      rotY,
      mirrorX: b.mirrorX ? true : undefined,
    });
    if (clean.length >= BUILD_BOUNDS.maxBlocks) break;
  }

  // Ensure at least one command cockpit always exists
  if (!clean.some((b) => getBlockDef(b.type).isCommand)) {
    clean.unshift(makeBlock('cockpit-bastion', 0, 1, -2));
  }

  return {
    version: 2,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 32) : 'Custom Craft',
    blocks: clean,
    finish,
    wear,
  };
}

/**
 * Adds a block at (x,y,z) — and optionally its X-mirrored partner when mirrorSymmetry is true.
 * Returns a new blueprint (immutable) or null if the target cell is occupied/out-of-bounds.
 */
export function placeBlockOnBlueprint(
  bp: BlockShipBlueprint,
  type: BlockTypeId,
  x: number,
  y: number,
  z: number,
  rotY: 0 | 1 | 2 | 3,
  mirrorSymmetry: boolean,
  explicitMirrorX?: boolean
): BlockShipBlueprint | null {
  if (!isWithinBuildBounds(x, y, z)) return null;
  const occupied = new Set(bp.blocks.map((b) => cellKey(b.x, b.y, b.z)));
  if (occupied.has(cellKey(x, y, z))) return null;

  const def = getBlockDef(type);
  const next = cloneBlueprint(bp);

  // Command block replaces existing command block style if placed on a new cell or swaps cleanly
  if (def.isCommand) {
    // Allow placing a new command bridge by converting existing command blocks to hull-cube
    for (const existing of next.blocks) {
      if (getBlockDef(existing.type).isCommand) {
        existing.type = 'hull-cube';
      }
    }
    next.blocks.push(makeBlock(type, x, y, z, rotY, false));
    return sanitizeBlueprint(next);
  }

  const primaryMirrorX = explicitMirrorX ?? (x < 0);
  next.blocks.push(makeBlock(type, x, y, z, rotY, primaryMirrorX));

  if (mirrorSymmetry && x !== 0) {
    const mx = -x;
    if (isWithinBuildBounds(mx, y, z) && !occupied.has(cellKey(mx, y, z))) {
      next.blocks.push(makeBlock(type, mx, y, z, mirrorRotY(rotY), !primaryMirrorX));
    }
  }
  return sanitizeBlueprint(next);
}

/**
 * Removes the block at (x,y,z) — and optionally its mirrored counterpart.
 * Refuses to delete the last command cockpit or leave the ship empty.
 */
export function removeBlockFromBlueprint(
  bp: BlockShipBlueprint,
  x: number,
  y: number,
  z: number,
  mirrorSymmetry: boolean
): BlockShipBlueprint | null {
  const target = bp.blocks.find((b) => b.x === x && b.y === y && b.z === z);
  if (!target) return null;
  const commandCount = bp.blocks.filter((b) => getBlockDef(b.type).isCommand).length;
  if (getBlockDef(target.type).isCommand && commandCount <= 1) return null;
  if (bp.blocks.length <= 1) return null;

  const removeKeys = new Set<string>([cellKey(x, y, z)]);
  if (mirrorSymmetry && x !== 0) {
    const twin = bp.blocks.find((b) => b.x === -x && b.y === y && b.z === z);
    if (twin && !(getBlockDef(twin.type).isCommand && commandCount <= 1)) {
      removeKeys.add(cellKey(-x, y, z));
    }
  }
  const remaining = bp.blocks.filter((b) => !removeKeys.has(cellKey(b.x, b.y, b.z)));
  if (remaining.length === 0) return null;
  return sanitizeBlueprint({ ...bp, blocks: remaining });
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Derives autopilot-safe bounded flight constants from any player-built block ship.
 * The default Rivetkeel Heavy preset lands cleanly near baseline SHIP_CONSTANTS,
 * while adding thrusters, wings, fuel drums, airbrakes, or gear visibly shifts
 * performance inside certified autopilot bounds.
 */
export function computeBlockShipSpec(raw?: Partial<BlockShipBlueprint> | null): BlockShipSpec {
  const blueprint = sanitizeBlueprint(raw);
  let dryMassTons = 0;
  let mainScore = 0;
  let vtolScore = 0;
  let glideScore = 0;
  let brakeScore = 0;
  let rcsBonus = 0;
  let fuelScore = 0;
  let gearScore = 0;

  const counts = {
    command: 0,
    mainEngines: 0,
    vtolPods: 0,
    wings: 0,
    airbrakes: 0,
    fuelTanks: 0,
    gearPods: 0,
    jumpRings: 0,
  };

  for (const b of blueprint.blocks) {
    const def = getBlockDef(b.type);
    dryMassTons += def.massTons;
    mainScore += def.perf.mainThrust ?? 0;
    vtolScore += def.perf.vtolThrust ?? 0;
    glideScore += def.perf.glideLift ?? 0;
    brakeScore += def.perf.airbrakeDrag ?? 0;
    rcsBonus += def.perf.rcsBonus ?? 0;
    fuelScore += def.perf.fuelCapacity ?? 0;
    gearScore += def.perf.gearStrength ?? 0;

    if (def.isCommand) counts.command++;
    if (b.type === 'engine-main') counts.mainEngines++;
    if (b.type === 'engine-vtol') counts.vtolPods++;
    if (b.type === 'wing-sweep') counts.wings++;
    if (b.type === 'airbrake-jaw') counts.airbrakes++;
    if (b.type === 'fuel-tank') counts.fuelTanks++;
    if (b.type === 'gear-oleo') counts.gearPods++;
    if (b.type === 'jump-ring') counts.jumpRings++;
  }

  // Reference baseline: Rivetkeel Heavy (~76 t, 1 main + 1 reactor => 0.59, 4 vtol => 1.12, 2 wings => 1.17, 2 brakes => 1.1, 3 fuel => 3.35, 4 gear => 6.4)
  const massFactor = clamp(76 / Math.max(24, dryMassTons), 0.78, 1.24);
  const mainRatio = clamp((0.68 + mainScore * 0.54) * (0.6 + 0.4 * massFactor), 0.87, 1.15);
  const vtolRatio = clamp((0.68 + vtolScore * 0.285) * (0.65 + 0.35 * massFactor), 0.89, 1.16);
  const glideRatio = clamp(0.86 + glideScore * 0.125, 0.85, 1.25);
  const brakeRatio = clamp(0.9 + brakeScore * 0.11, 0.9, 1.4);
  const rcsRatio = clamp((0.76 + rcsBonus * 0.24) * (0.55 + 0.45 * massFactor), 0.88, 1.18);
  const fuelBurnRatio = clamp(1.12 - fuelScore * 0.036, 0.84, 1.16);
  const gearBonusSpeed = clamp((gearScore - 4.0) * 0.65, 0, 5.0);
  const gearBonusSlope = clamp((gearScore - 4.0) * 1.1, 0, 8.0);

  const L = BOUNDED_STAT_LIMITS;
  const constants: EffectiveShipConstants = {
    GEAR_HEIGHT: SHIP_CONSTANTS.GEAR_HEIGHT,
    WHEEL_RADIUS: SHIP_CONSTANTS.WHEEL_RADIUS,
    REAR_AXLE: SHIP_CONSTANTS.REAR_AXLE,
    HULL_RADIUS: SHIP_CONSTANTS.HULL_RADIUS,
    MAIN_ENGINE_ACCEL: clamp(SHIP_CONSTANTS.MAIN_ENGINE_ACCEL * mainRatio, L.MAIN_ENGINE_ACCEL[0], L.MAIN_ENGINE_ACCEL[1]),
    VTOL_ACCEL: clamp(SHIP_CONSTANTS.VTOL_ACCEL * vtolRatio, L.VTOL_ACCEL[0], L.VTOL_ACCEL[1]),
    SUB_ENGINE_SLEW_RATE: SHIP_CONSTANTS.SUB_ENGINE_SLEW_RATE,
    LATERAL_BRAKE_ACCEL: SHIP_CONSTANTS.LATERAL_BRAKE_ACCEL,
    RCS_ANGULAR_ACCEL: clamp(SHIP_CONSTANTS.RCS_ANGULAR_ACCEL * rcsRatio, L.RCS_ANGULAR_ACCEL[0], L.RCS_ANGULAR_ACCEL[1]),
    MAX_ANGULAR_RATE: SHIP_CONSTANTS.MAX_ANGULAR_RATE,
    SAFE_LANDING_SPEED: clamp(SHIP_CONSTANTS.SAFE_LANDING_SPEED + gearBonusSpeed, L.SAFE_LANDING_SPEED[0], L.SAFE_LANDING_SPEED[1]),
    PRECISION_LANDING_SPEED: SHIP_CONSTANTS.PRECISION_LANDING_SPEED,
    SAFE_LANDING_SLOPE_DEG: clamp(SHIP_CONSTANTS.SAFE_LANDING_SLOPE_DEG + gearBonusSlope, L.SAFE_LANDING_SLOPE_DEG[0], L.SAFE_LANDING_SLOPE_DEG[1]),
    STARPORT_PAD_RADIUS: SHIP_CONSTANTS.STARPORT_PAD_RADIUS,
    DOCK_CAPTURE_DIST: SHIP_CONSTANTS.DOCK_CAPTURE_DIST,
    DOCK_CAPTURE_SPEED: SHIP_CONSTANTS.DOCK_CAPTURE_SPEED,
    DRAG_COEFF: SHIP_CONSTANTS.DRAG_COEFF,
    FUEL_BURN_RATE: clamp(SHIP_CONSTANTS.FUEL_BURN_RATE * fuelBurnRatio, L.FUEL_BURN_RATE[0], L.FUEL_BURN_RATE[1]),
    GLIDE_LIFT_MUL: clamp(glideRatio, L.GLIDE_LIFT_MUL[0], L.GLIDE_LIFT_MUL[1]),
    AIRBRAKE_DRAG_MUL: clamp(brakeRatio, L.AIRBRAKE_DRAG_MUL[0], L.AIRBRAKE_DRAG_MUL[1]),
  };

  const warnings: string[] = [];
  if (counts.mainEngines === 0) warnings.push('No Furnace Main Drive — backup thruster active');
  if (counts.vtolPods === 0) warnings.push('No 360° Vector Pods — backup VTOL active');
  if (counts.gearPods === 0) warnings.push('No Atlas Gear Pods — belly skid touchdown');

  return {
    blueprint,
    constants,
    dryMassTons: Math.round(dryMassTons * 10) / 10,
    blockCount: blueprint.blocks.length,
    counts,
    ratios: {
      mainThrust: constants.MAIN_ENGINE_ACCEL / SHIP_CONSTANTS.MAIN_ENGINE_ACCEL,
      vtolThrust: constants.VTOL_ACCEL / SHIP_CONSTANTS.VTOL_ACCEL,
      glideLift: constants.GLIDE_LIFT_MUL,
      airbrakeDrag: constants.AIRBRAKE_DRAG_MUL,
      agility: constants.RCS_ANGULAR_ACCEL / SHIP_CONSTANTS.RCS_ANGULAR_ACCEL,
      fuelEfficiency: SHIP_CONSTANTS.FUEL_BURN_RATE / constants.FUEL_BURN_RATE,
      gearTolerance: constants.SAFE_LANDING_SPEED / SHIP_CONSTANTS.SAFE_LANDING_SPEED,
    },
    warnings,
    certified: warnings.length === 0,
  };
}

const STORAGE_KEY = 'astral-horizon:block-ship:v2';

export function loadSavedBlueprint(): BlockShipBlueprint {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return createDefaultBlueprint();
    return sanitizeBlueprint(JSON.parse(raw) as Partial<BlockShipBlueprint>);
  } catch {
    return createDefaultBlueprint();
  }
}

export function saveBlueprint(bp: BlockShipBlueprint): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(sanitizeBlueprint(bp)));
  } catch {
    // Ignore private-mode storage restrictions
  }
}

const TYPE_LIST: readonly BlockTypeId[] = BLOCK_CATALOG.map((b) => b.id);

/** Encodes a block blueprint into a compact copyable string (AH2-...). */
export function encodeBlueprintCode(bp: BlockShipBlueprint): string {
  const clean = sanitizeBlueprint(bp);
  const finIdx = Math.max(0, FINISH_CATALOG.findIndex((f) => f.id === clean.finish));
  const wearByte = Math.round(clean.wear * 15) & 15;
  const packed = clean.blocks
    .map((b) => {
      const ti = TYPE_LIST.indexOf(b.type);
      const flags = (b.rotY & 3) | (b.mirrorX ? 4 : 0);
      return `${ti.toString(36)}.${(b.x + 16).toString(36)}${(b.y + 16).toString(36)}${(b.z + 16).toString(36)}${flags.toString(36)}`;
    })
    .join(',');
  return `AH2-${finIdx.toString(36)}${wearByte.toString(16).toUpperCase()}-${packed}`;
}

export function decodeBlueprintCode(code: string): BlockShipBlueprint | null {
  const trimmed = code.trim();
  if (!trimmed.startsWith('AH2-')) return null;
  const firstDash = trimmed.indexOf('-');
  const secondDash = trimmed.indexOf('-', firstDash + 1);
  if (secondDash < 0) return null;
  const header = trimmed.slice(firstDash + 1, secondDash);
  const body = trimmed.slice(secondDash + 1);
  if (header.length < 2 || !body) return null;
  const finIdx = Number.parseInt(header[0], 36);
  const wearNibble = Number.parseInt(header[1], 16);
  const finish = FINISH_CATALOG[finIdx]?.id ?? 'yard-steel';
  const blocks: PlacedBlock[] = [];
  for (const token of body.split(',')) {
    const dot = token.indexOf('.');
    if (dot < 0 || token.length < dot + 5) continue;
    const ti = Number.parseInt(token.slice(0, dot), 36);
    const type = TYPE_LIST[ti];
    if (!type) continue;
    const x = Number.parseInt(token[dot + 1], 36) - 16;
    const y = Number.parseInt(token[dot + 2], 36) - 16;
    const z = Number.parseInt(token[dot + 3], 36) - 16;
    const flags = Number.parseInt(token[dot + 4], 36);
    blocks.push(makeBlock(type, x, y, z, (flags & 3) as 0 | 1 | 2 | 3, Boolean(flags & 4)));
  }
  if (blocks.length === 0) return null;
  return sanitizeBlueprint({
    version: 2,
    name: 'Imported Craft',
    finish,
    wear: Number.isFinite(wearNibble) ? wearNibble / 15 : 0.32,
    blocks,
  });
}
