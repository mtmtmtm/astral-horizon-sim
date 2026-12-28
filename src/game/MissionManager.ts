import { GALAXY_CONSTANTS } from '../core/constants.ts';
import type {
  BiomeType,
  GameSnapshot,
  JumpState,
  MissionObjective,
  MissionState,
  OrbitElements,
  PilotProfile,
  PlanetDef,
  ShipState,
  SpaceStationState,
  ToastEvent,
} from '../core/types.ts';
import { GALAXY_WORLDS, getPlanetById } from '../data/galaxy.ts';

const STORAGE_KEY = 'astral-horizon-profile-v1';

interface SavedProgress {
  credits: number;
  missionsCompleted: number;
  visitedPlanetIds: string[];
  landedPlanetIds: string[];
  totalJumps: number;
  totalDockings: number;
  totalLandings: number;
  supersonicAchieved?: boolean;
}

interface MissionDef {
  id: string;
  title: string;
  subtitle: string;
  rewardCredits: number;
  recommendedPlanetId: string | null;
  evaluate: (ctx: EvalContext) => MissionObjective[];
}

interface EvalContext {
  planet: PlanetDef;
  ship: ShipState;
  orbit: OrbitElements;
  jump: JumpState;
  station: SpaceStationState;
  justLanded: boolean;
  justDocked: boolean;
  justArrivedPlanet: PlanetDef | null;
  flags: MissionFlags;
}

interface MissionFlags {
  liftedOff: boolean;
  climbed5km: boolean;
  glidedInAtmo: boolean;
  reachedOrbit: boolean;
  dockedStation: boolean;
  jumpedToNewWorld: boolean;
  survivedReentry: boolean;
  landedOnTarget: boolean;
  skimmedLowAlt: boolean;
  reachedMach2: boolean;
  retroBraked: boolean;
  visitedTargetPlanet: boolean;
}

const RANKS: ReadonlyArray<{ minMissions: number; minWorlds: number; title: string }> = [
  { minMissions: 0, minWorlds: 1, title: 'CADET' },
  { minMissions: 1, minWorlds: 1, title: 'PILOT' },
  { minMissions: 2, minWorlds: 1, title: 'FLIGHT OFFICER' },
  { minMissions: 4, minWorlds: 2, title: 'COMMANDER' },
  { minMissions: 6, minWorlds: 4, title: 'STAR CAPTAIN' },
  { minMissions: 9, minWorlds: 7, title: 'VANGUARD' },
  { minMissions: 13, minWorlds: 12, title: 'ADMIRAL' },
  { minMissions: 18, minWorlds: 20, title: 'PATHFINDER' },
];

function computeRank(missionsCompleted: number, visitedCount: number): string {
  let rank = RANKS[0].title;
  for (const r of RANKS) {
    if (missionsCompleted >= r.minMissions && visitedCount >= r.minWorlds) {
      rank = r.title;
    }
  }
  return rank;
}

function emptyFlags(): MissionFlags {
  return {
    liftedOff: false,
    climbed5km: false,
    glidedInAtmo: false,
    reachedOrbit: false,
    dockedStation: false,
    jumpedToNewWorld: false,
    survivedReentry: false,
    landedOnTarget: false,
    skimmedLowAlt: false,
    reachedMach2: false,
    retroBraked: false,
    visitedTargetPlanet: false,
  };
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

export interface MissionStepResult {
  missionCompleted: boolean;
  newWorldDiscovered: boolean;
  milestoneTriggered: boolean;
}

/**
 * Campaign + endless procedural exploration mission system with localStorage persistence.
 * Tracks pilot rank, credits, visited/landed worlds across the 2,001-world galaxy, and
 * emits celebratory toast events for discoveries, milestones, and completed contracts.
 */
export class MissionManager {
  private credits = 0;
  private missionsCompleted = 0;
  private missionCursor = 0;
  private visited = new Set<string>([GALAXY_CONSTANTS.HOMEWORLD_ID]);
  private landed = new Set<string>([GALAXY_CONSTANTS.HOMEWORLD_ID]);
  private totalJumps = 0;
  private totalDockings = 0;
  private totalLandings = 0;
  private supersonicAchieved = false;

  private flags: MissionFlags = emptyFlags();
  private activeMissionDef: MissionDef;
  private lastMissionState: MissionState;

  private toastQueue: ToastEvent[] = [];
  private activeToast: ToastEvent | null = null;
  private toastExpiresAt = 0;
  private nextToastId = 1;
  private lastElapsed = 0;

  constructor(initialPlanet: PlanetDef) {
    this.loadProgress();
    this.missionCursor = this.missionsCompleted;
    this.visited.add(initialPlanet.id);
    this.activeMissionDef = this.buildMissionForIndex(this.missionCursor, initialPlanet);
    this.lastMissionState = this.evaluateMission({
      planet: initialPlanet,
      ship: null as unknown as ShipState,
      orbit: null as unknown as OrbitElements,
      jump: null as unknown as JumpState,
      station: null as unknown as SpaceStationState,
      justLanded: false,
      justDocked: false,
      justArrivedPlanet: null,
      flags: this.flags,
    });
  }

  public getProfile(): PilotProfile {
    return {
      rank: computeRank(this.missionsCompleted, this.visited.size),
      credits: this.credits,
      missionsCompleted: this.missionsCompleted,
      visitedPlanetIds: Array.from(this.visited),
      landedPlanetIds: Array.from(this.landed),
      totalJumps: this.totalJumps,
      totalDockings: this.totalDockings,
      totalLandings: this.totalLandings,
    };
  }

  public getMission(): MissionState {
    return this.lastMissionState;
  }

  public getActiveToast(): ToastEvent | null {
    return this.activeToast;
  }

  public skipCurrentMission(currentPlanet: PlanetDef): void {
    this.flags = emptyFlags();
    this.missionCursor += 1;
    this.activeMissionDef = this.buildMissionForIndex(this.missionCursor, currentPlanet);
    this.lastMissionState = this.evaluateMission({
      planet: currentPlanet,
      ship: null as unknown as ShipState,
      orbit: null as unknown as OrbitElements,
      jump: null as unknown as JumpState,
      station: null as unknown as SpaceStationState,
      justLanded: false,
      justDocked: false,
      justArrivedPlanet: null,
      flags: this.flags,
    });
    this.pushToast({
      kind: 'milestone',
      title: 'CONTRACT CYCLED',
      detail: this.activeMissionDef.title,
      accent: 'ice',
    });
  }

  public update(
    planet: PlanetDef,
    ship: ShipState,
    orbit: OrbitElements,
    jump: JumpState,
    station: SpaceStationState,
    elapsedTime: number,
    events: {
      justLanded: boolean;
      justDocked: boolean;
      justArrivedPlanet: PlanetDef | null;
    }
  ): MissionStepResult {
    this.lastElapsed = elapsedTime;
    let missionCompleted = false;
    let newWorldDiscovered = false;
    let milestoneTriggered = false;

    // 1. Track world arrivals & discoveries
    if (events.justArrivedPlanet) {
      this.totalJumps += 1;
      const dest = events.justArrivedPlanet;
      if (!this.visited.has(dest.id)) {
        this.visited.add(dest.id);
        this.credits += 150;
        newWorldDiscovered = true;
        this.pushToast({
          kind: 'discovery',
          title: `NEW WORLD DISCOVERED`,
          detail: `${dest.name} (${dest.designation}) · +150 CR`,
          accent: 'violet',
        });
      }
      if (dest.id !== GALAXY_CONSTANTS.HOMEWORLD_ID) {
        this.flags.jumpedToNewWorld = true;
      }
      if (
        this.activeMissionDef.recommendedPlanetId &&
        dest.id === this.activeMissionDef.recommendedPlanetId
      ) {
        this.flags.visitedTargetPlanet = true;
      }
      this.saveProgress();
    }

    // 2. Track landings
    if (events.justLanded) {
      this.totalLandings += 1;
      const firstSurface = !this.landed.has(planet.id);
      if (firstSurface) {
        this.landed.add(planet.id);
        this.credits += 250;
        newWorldDiscovered = true;
        this.pushToast({
          kind: 'discovery',
          title: `FIRST TOUCHDOWN · ${planet.name.toUpperCase()}`,
          detail: `${ship.landingScore ?? 'CLEAN LANDING'} · +250 CR`,
          accent: 'emerald',
        });
      }
      if (
        !this.activeMissionDef.recommendedPlanetId ||
        planet.id === this.activeMissionDef.recommendedPlanetId
      ) {
        this.flags.landedOnTarget = true;
      }
      this.saveProgress();
    }

    // 3. Track docking
    if (events.justDocked) {
      this.totalDockings += 1;
      this.flags.dockedStation = true;
      this.credits += 100;
      this.saveProgress();
    }

    // 4. Track flight milestones & mission flags
    if (!ship.landed && ship.altitudeAGL > 25) {
      this.flags.liftedOff = true;
    }
    if (!ship.landed && ship.altitudeASL >= 5_000) {
      this.flags.climbed5km = true;
    }
    if (!ship.landed && ship.atmosphericDensity > 0.05 && ship.liftG >= 0.25 && ship.speed > 75) {
      this.flags.glidedInAtmo = true;
    }
    if (!ship.landed && orbit.isStableOrbit) {
      this.flags.reachedOrbit = true;
    }
    if (ship.reentryHeat >= 0.28) {
      this.flags.survivedReentry = true;
    }
    if (ship.retroBrake && ship.subEngineThrottle > 0.2) {
      this.flags.retroBraked = true;
    }
    if (planet.hasAtmosphere && !ship.landed && ship.mach >= 1.0 && !this.supersonicAchieved) {
      this.supersonicAchieved = true;
      this.credits += 100;
      milestoneTriggered = true;
      this.pushToast({
        kind: 'milestone',
        title: 'MACH 1.0 · SOUND BARRIER BROKEN',
        detail: `${planet.name} atmosphere · +100 CR`,
        accent: 'amber',
      });
      this.saveProgress();
    }
    if (planet.hasAtmosphere && !ship.landed && ship.mach >= 2.0) {
      this.flags.reachedMach2 = true;
    }
    if (!ship.landed && ship.altitudeAGL < 1_500 && ship.speed > 180) {
      this.flags.skimmedLowAlt = true;
    }
    if (
      this.activeMissionDef.recommendedPlanetId &&
      planet.id === this.activeMissionDef.recommendedPlanetId
    ) {
      this.flags.visitedTargetPlanet = true;
    }

    // 5. Evaluate current mission objectives
    const evalCtx: EvalContext = {
      planet,
      ship,
      orbit,
      jump,
      station,
      justLanded: events.justLanded,
      justDocked: events.justDocked,
      justArrivedPlanet: events.justArrivedPlanet,
      flags: this.flags,
    };
    this.lastMissionState = this.evaluateMission(evalCtx);

    // 6. Complete mission & advance to next contract!
    if (this.lastMissionState.progress >= 1 && this.lastMissionState.objectives.length > 0) {
      const finished = this.activeMissionDef;
      this.missionsCompleted += 1;
      this.credits += finished.rewardCredits;
      missionCompleted = true;
      this.pushToast({
        kind: 'mission',
        title: `MISSION COMPLETE · ${finished.title.toUpperCase()}`,
        detail: `+${finished.rewardCredits} CR · Rank: ${computeRank(this.missionsCompleted, this.visited.size)}`,
        accent: 'emerald',
      });
      this.flags = emptyFlags();
      this.missionCursor = Math.max(this.missionCursor + 1, this.missionsCompleted);
      this.activeMissionDef = this.buildMissionForIndex(this.missionCursor, planet);
      this.lastMissionState = this.evaluateMission({ ...evalCtx, flags: this.flags });
      this.saveProgress();
    }

    // 7. Advance toast queue
    if (this.activeToast && elapsedTime >= this.toastExpiresAt) {
      this.activeToast = null;
    }
    if (!this.activeToast && this.toastQueue.length > 0) {
      this.activeToast = this.toastQueue.shift() ?? null;
      this.toastExpiresAt = elapsedTime + 5.2;
    }

    return { missionCompleted, newWorldDiscovered, milestoneTriggered };
  }

  private evaluateMission(ctx: EvalContext): MissionState {
    const objectives = ctx.ship ? this.activeMissionDef.evaluate(ctx) : this.initialObjectives();
    const doneCount = objectives.filter((o) => o.done).length;
    const partialSum = objectives.reduce(
      (sum, o) => sum + (o.done ? 1 : clamp01(o.progress ?? 0)),
      0
    );
    const progress =
      objectives.length === 0
        ? 0
        : doneCount === objectives.length
          ? 1
          : clamp01(partialSum / objectives.length);

    return {
      id: this.activeMissionDef.id,
      index: this.missionsCompleted + 1,
      title: this.activeMissionDef.title,
      subtitle: this.activeMissionDef.subtitle,
      rewardCredits: this.activeMissionDef.rewardCredits,
      recommendedPlanetId: this.activeMissionDef.recommendedPlanetId,
      objectives,
      progress,
    };
  }

  private initialObjectives(): MissionObjective[] {
    return [
      { id: 'init', label: this.activeMissionDef.subtitle, done: false, progress: 0 },
    ];
  }

  private pushToast(toast: Omit<ToastEvent, 'id'>): void {
    const item: ToastEvent = { ...toast, id: this.nextToastId++ };
    if (!this.activeToast) {
      this.activeToast = item;
      this.toastExpiresAt = this.lastElapsed + 5.2;
    } else {
      this.toastQueue.push(item);
      if (this.toastQueue.length > 4) this.toastQueue.shift();
    }
  }

  private pickUnvisitedWorld(
    currentPlanetId: string,
    preferredBiomes: readonly BiomeType[],
    landableOnly: boolean
  ): PlanetDef {
    const featured = GALAXY_WORLDS.filter(
      (w) =>
        w.id !== currentPlanetId &&
        (!landableOnly || w.landable) &&
        preferredBiomes.includes(w.biome)
    );
    const unvisitedFeatured = featured.filter((w) => !this.visited.has(w.id));
    if (unvisitedFeatured.length > 0) return unvisitedFeatured[0];
    if (featured.length > 0) return featured[this.missionsCompleted % featured.length];

    const fallback = GALAXY_WORLDS.filter(
      (w) => w.id !== currentPlanetId && (!landableOnly || w.landable)
    );
    const unvisitedFallback = fallback.filter((w) => !this.visited.has(w.id));
    if (unvisitedFallback.length > 0) return unvisitedFallback[0];
    return fallback[this.missionsCompleted % Math.max(1, fallback.length)] ?? getPlanetById(GALAXY_CONSTANTS.HOMEWORLD_ID);
  }

  private buildMissionForIndex(index: number, currentPlanet: PlanetDef): MissionDef {
    // 5-mission guided introductory campaign covering every core flight mechanic
    if (index === 0) {
      return {
        id: 'campaign-liftoff',
        title: 'Maiden Flight',
        subtitle: 'Take off and test atmospheric flight',
        rewardCredits: 300,
        recommendedPlanetId: null,
        evaluate: ({ ship, flags }) => [
          {
            id: 'liftoff',
            label: ship.gearMode === 'WHEELS' ? 'Take off from the runway (L / TAKEOFF)' : 'Lift off from the pad (hold SPACE / VTOL LIFT)',
            done: flags.liftedOff,
          },
          {
            id: 'climb',
            label: 'Climb past 5 km altitude',
            done: flags.climbed5km,
            progress: clamp01(ship.altitudeASL / 5_000),
          },
          {
            id: 'glide',
            label: 'Fly & pitch horizontal in atmosphere',
            done: flags.glidedInAtmo || ship.altitudeASL > 25_000,
            progress: ship.atmosphericDensity > 0.05 ? clamp01(ship.liftG / 0.25) : 0,
          },
        ],
      };
    }

    if (index === 1) {
      return {
        id: 'campaign-orbit',
        title: 'Achieve Orbit',
        subtitle: 'Reach a stable vacuum orbit around the planet (manual or press O)',
        rewardCredits: 500,
        recommendedPlanetId: null,
        evaluate: ({ planet, ship, orbit, flags }) => {
          const minPe = planet.hasAtmosphere ? planet.atmosphereHeight : planet.terrainAmplitude + 20_000;
          const peProg = orbit.valid ? clamp01(orbit.periapsisAltitude / Math.max(1, minPe)) : 0;
          return [
            {
              id: 'clear-atmo',
              label: 'Escape atmosphere into vacuum space',
              done: !ship.landed && ship.atmosphericDensity < 0.001,
              progress: clamp01(ship.altitudeASL / Math.max(1, minPe)),
            },
            {
              id: 'stable-orbit',
              label: 'Lock stable orbit (PE above atmosphere)',
              done: flags.reachedOrbit || orbit.isStableOrbit,
              progress: peProg,
            },
          ];
        },
      };
    }

    if (index === 2) {
      return {
        id: 'campaign-dock',
        title: 'Orbital Rendezvous',
        subtitle: 'Dock with the local orbital station to refuel (press K)',
        rewardCredits: 650,
        recommendedPlanetId: null,
        evaluate: ({ ship, station, flags }) => [
          {
            id: 'approach',
            label: `Close within 2 km of ${station.name}`,
            done: flags.dockedStation || station.distanceToShip < 2_000,
            progress: clamp01(1 - (station.distanceToShip - 2_000) / 18_000),
          },
          {
            id: 'dock',
            label: 'Complete magnetic docking clamp (press K / DOCK)',
            done: flags.dockedStation || ship.dockingPhase === 'DOCKED',
          },
        ],
      };
    }

    if (index === 3) {
      const target = this.pickUnvisitedWorld(currentPlanet.id, ['crystal', 'ice', 'volcanic', 'oceanic'], true);
      return {
        id: 'campaign-jump',
        title: 'Interstellar Space Jump',
        subtitle: `Open Galaxy Atlas (M), charge the 3s Warp Drive, and jump to ${target.name}`,
        rewardCredits: 800,
        recommendedPlanetId: target.id,
        evaluate: ({ orbit, flags }) => [
          {
            id: 'orbit-ready',
            label: 'Hold stable orbit for Warp Drive lock',
            done: flags.jumpedToNewWorld || orbit.isStableOrbit,
          },
          {
            id: 'jump',
            label: `Jump to ${target.name} (or any new star system)`,
            done: flags.jumpedToNewWorld,
          },
        ],
      };
    }

    if (index === 4) {
      const target = currentPlanet.landable
        ? currentPlanet
        : this.pickUnvisitedWorld(currentPlanet.id, ['temperate', 'oceanic', 'desert', 'ice'], true);
      return {
        id: 'campaign-landing',
        title: 'Atmospheric Entry & Touchdown',
        subtitle: `Descend and land cleanly on ${target.name} (manual or press L)`,
        rewardCredits: 950,
        recommendedPlanetId: target.id,
        evaluate: ({ ship, planet, flags }) => {
          const onWorld = planet.id === target.id;
          const items: MissionObjective[] = [];
          if (!onWorld) {
            items.push({
              id: 'arrive',
              label: `Jump to ${target.name}`,
              done: flags.visitedTargetPlanet,
            });
          }
          if (target.hasAtmosphere) {
            items.push({
              id: 'reentry',
              label: 'Enter atmosphere (plasma heat or glide descent)',
              done: flags.survivedReentry || (onWorld && ship.altitudeASL < target.atmosphereHeight * 0.6 && !ship.landed),
              progress: onWorld ? clamp01(ship.reentryHeat / 0.28) : 0,
            });
          }
          items.push({
            id: 'touchdown',
            label: `Touch down safely on ${target.name}`,
            done: flags.landedOnTarget,
          });
          return items;
        },
      };
    }

    // Endless procedural frontier exploration contracts
    const cycle = (index - 5) % 4;
    if (cycle === 0) {
      const target = this.pickUnvisitedWorld(currentPlanet.id, ['volcanic', 'crystal', 'toxic'], true);
      return {
        id: `contract-survey-${index}`,
        title: `Frontier Survey · ${target.name}`,
        subtitle: `Jump to ${target.name} (${target.sector}) and touch down on its surface`,
        rewardCredits: 1100 + index * 100,
        recommendedPlanetId: target.id,
        evaluate: ({ flags }) => [
          { id: 'visit', label: `Arrive in orbit around ${target.name}`, done: flags.visitedTargetPlanet },
          { id: 'land', label: `Land on ${target.name}`, done: flags.landedOnTarget },
        ],
      };
    }

    if (cycle === 1) {
      const target = this.pickUnvisitedWorld(currentPlanet.id, ['gas_giant', 'oceanic', 'ice'], false);
      return {
        id: `contract-dock-${index}`,
        title: `Orbital Supply Run · ${target.name}`,
        subtitle: `Jump to ${target.name} and dock with its orbital hub`,
        rewardCredits: 1000 + index * 100,
        recommendedPlanetId: target.id,
        evaluate: ({ flags }) => [
          { id: 'visit', label: `Arrive at ${target.name}`, done: flags.visitedTargetPlanet },
          { id: 'dock', label: `Dock with ${target.name}'s orbital station`, done: flags.dockedStation },
        ],
      };
    }

    if (cycle === 2) {
      const target = this.pickUnvisitedWorld(currentPlanet.id, ['temperate', 'jungle', 'desert', 'oceanic'], true);
      return {
        id: `contract-mach-${index}`,
        title: `Hypersonic Glide Test · ${target.name}`,
        subtitle: `Break Mach 2.0 and perform a low-altitude pass on ${target.name}`,
        rewardCredits: 1200 + index * 100,
        recommendedPlanetId: target.id,
        evaluate: ({ ship, planet, flags }) => [
          { id: 'visit', label: `Arrive at ${target.name}`, done: flags.visitedTargetPlanet || planet.id === target.id },
          {
            id: 'mach2',
            label: 'Reach Mach 2.0 in atmosphere',
            done: flags.reachedMach2,
            progress: planet.id === target.id ? clamp01(ship.mach / 2.0) : 0,
          },
          {
            id: 'skim',
            label: 'High-speed pass below 1.5 km AGL',
            done: flags.skimmedLowAlt,
          },
        ],
      };
    }

    const target = this.pickUnvisitedWorld(currentPlanet.id, ['barren', 'ice', 'crystal', 'desert'], true);
    return {
      id: `contract-expedition-${index}`,
      title: `Deep Space Expedition · ${target.name}`,
      subtitle: `Explore ${target.name}, test reverse brake (B), and land safely`,
      rewardCredits: 1300 + index * 120,
      recommendedPlanetId: target.id,
      evaluate: ({ flags }) => [
        { id: 'visit', label: `Space Jump to ${target.name}`, done: flags.visitedTargetPlanet },
        { id: 'brake', label: 'Fire 360° reverse sub-engine brake (B / BRAKE)', done: flags.retroBraked },
        { id: 'land', label: `Touch down on ${target.name}`, done: flags.landedOnTarget },
      ],
    };
  }

  private loadProgress(): void {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<SavedProgress>;
      if (typeof parsed.credits === 'number') this.credits = parsed.credits;
      if (typeof parsed.missionsCompleted === 'number') this.missionsCompleted = parsed.missionsCompleted;
      if (Array.isArray(parsed.visitedPlanetIds)) {
        for (const id of parsed.visitedPlanetIds) if (typeof id === 'string') this.visited.add(id);
      }
      if (Array.isArray(parsed.landedPlanetIds)) {
        for (const id of parsed.landedPlanetIds) if (typeof id === 'string') this.landed.add(id);
      }
      if (typeof parsed.totalJumps === 'number') this.totalJumps = parsed.totalJumps;
      if (typeof parsed.totalDockings === 'number') this.totalDockings = parsed.totalDockings;
      if (typeof parsed.totalLandings === 'number') this.totalLandings = parsed.totalLandings;
      if (typeof parsed.supersonicAchieved === 'boolean') this.supersonicAchieved = parsed.supersonicAchieved;
    } catch {
      // Ignore storage errors (private browsing, SSR, etc.)
    }
  }

  private saveProgress(): void {
    try {
      const payload: SavedProgress = {
        credits: this.credits,
        missionsCompleted: this.missionsCompleted,
        visitedPlanetIds: Array.from(this.visited),
        landedPlanetIds: Array.from(this.landed),
        totalJumps: this.totalJumps,
        totalDockings: this.totalDockings,
        totalLandings: this.totalLandings,
        supersonicAchieved: this.supersonicAchieved,
      };
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota / private mode failures
    }
  }
}

export type SnapshotExtras = Pick<GameSnapshot, 'mission' | 'profile' | 'activeToast' | 'titleScreenOpen'>;
