import './ui.css';
import { WING_LIMIT, WING_WARNING } from '../physics/atmosphere.ts';
import { PHYSICS_CONSTANTS, SHIP_CONSTANTS } from '../core/constants.ts';
import type {
  CameraMode,
  DockingPhase,
  FlightPhase,
  GameSnapshot,
  JumpPhase,
  LandingTargetState,
  ManeuverNodeState,
  MissionObjective,
  SASMode,
  ShipState,
  ToastEvent,
} from '../core/types.ts';
import { GALAXY_WORLDS, getPlanetById } from '../data/galaxy.ts';
import { computeAttitude } from './attitude.ts';
import { BIOME_INFO } from './biomes.ts';
import {
  button,
  clamp,
  clamp01,
  el,
  formatDistance,
  formatDuration,
  formatNumber,
  formatSpeed,
  setData,
  setHidden,
  setPressed,
  setText,
  uiScale,
} from './dom.ts';
import { NavballCanvas } from './NavballCanvas.ts';

export interface HudActions {
  onToggleGalaxyMap: () => void;
  onCycleCamera: () => void;
  onSetSAS: (mode: SASMode) => void;
  onToggleGear: () => void;
  onToggleGearMode: () => void;
  onToggleWings: () => void;
  onToggleAirbrake: () => void;
  onToggleHover: () => void;
  onToggleSpotlight?: () => void;
  onToggleAutoLand?: () => void;
  onToggleDocking?: () => void;
  onSetTimeWarpDelta: (delta: number) => void;
  onQuickOrbit: () => void;
  onResetSurface: () => void;
  onToggleMute: () => void;
  /** Adds a TOUCH button that shows or hides the on-screen flight controls. */
  onToggleTouchControls?: () => void;
  /** Leaves the title screen, for a first launch as well as for a resumed flight. */
  onStartGame?: () => void;
  /** Opens the galaxy map on the world the active mission is about. */
  onOpenMissionTarget?: (planetId: string) => void;
  onSkipMission?: () => void;
  /** Opens the map on the solar system around the ship. */
  onOpenSystemMap?: () => void;
  /** The planned burn as a whole, in m/s along each axis (not the change to it). */
  onUpdateManeuver?: (progradeDv: number, normalDv: number, radialDv: number) => void;
  onExecuteManeuver?: () => void;
  /** Deletes the node; while it is being flown this also aborts the burn. */
  onClearManeuver?: () => void;
  onAutoLandAtTarget?: () => void;
  onClearLandingTarget?: () => void;
  /** Opens the modular 3D Shipworks Hangar (title screen or while landed/docked). */
  onOpenHangar?: () => void;
}

type Tone = '' | 'good' | 'warn' | 'bad' | 'pad' | 'muted';

const SAS_OPTIONS: ReadonlyArray<{ mode: SASMode; label: string; title: string }> = [
  { mode: 'OFF', label: 'OFF', title: 'SAS off: free rotation [1]' },
  { mode: 'STAB', label: 'STAB', title: 'Hold current attitude [2]' },
  { mode: 'PROGRADE', label: 'PRO', title: 'Point along velocity [3]' },
  { mode: 'RETROGRADE', label: 'RETRO', title: 'Point against velocity [4]' },
  { mode: 'NORMAL', label: 'NRM+', title: 'Point along the orbit normal, to change inclination [5]' },
  { mode: 'ANTI_NORMAL', label: 'NRM−', title: 'Point against the orbit normal, to change inclination [6]' },
  { mode: 'RADIAL_OUT', label: 'RAD+', title: 'Point away from the planet [7]' },
  { mode: 'RADIAL_IN', label: 'RAD−', title: 'Point toward the planet [8]' },
  { mode: 'SURFACE_LEVEL', label: 'LEVEL', title: 'Level with the horizon [9]' },
];

const CONTROLS: ReadonlyArray<[keys: string, action: string]> = [
  ['W / S', 'Pitch down / up'],
  ['A / D', 'Yaw left / right'],
  ['Q / E', 'Roll left / right'],
  ['Shift / Ctrl', 'Throttle up / down'],
  ['Z / X', 'Full / cut throttle'],
  ['Space', 'Vertical thrust'],
  ['V or Alt', 'Vertical descent'],
  ['B', 'Reverse thrust / wheel brakes'],
  ['J', 'Deploy / fold wings'],
  ['I', 'Toggle airbrakes (no fuel)'],
  ['U', 'Select wheels or landing pads'],
  ['G / H', 'Gear / hover assist'],
  ['F', 'Ship spotlight on/off'],
  ['L', 'Auto-land / runway takeoff or abort'],
  ['K', 'Station Docking / Undock'],
  ['1–9', 'SAS modes (incl. Normal/Radial)'],
  ['T', 'Next SAS mode'],
  [', / .', 'Time warp'],
  ['O', 'Orbit maneuver burn'],
  ['C', 'Camera'],
  ['M / N', 'Galaxy / solar system map'],
  ['P', 'Shipworks Hangar (when landed)'],
  ['Drag / wheel', 'Look / orbit / zoom camera'],
  ['Right-click', 'Orbital view: plan burn / set LZ'],
];

const TOUCH_CONTROLS: ReadonlyArray<[control: string, action: string]> = [
  ['Stick ↑ / ↓', 'Nose down / up'],
  ['Stick ← / →', 'Yaw left / right'],
  ['ROLL', 'Hold to roll'],
  ['THROTTLE', 'Drag, or tap MAX / 0%'],
  ['VTOL LIFT', 'Hold for vertical thrust'],
  ['DESC', 'Hold for vertical descent'],
  ['BRAKE', 'Reverse thrust / wheel brakes'],
  ['PADS / TIRES', 'Choose gear type, tap GEAR to deploy'],
  ['WINGS', 'Deploy / fold for extra lift'],
  ['AIRBRAKE', 'Toggle aerodynamic braking'],
  ['LIGHT', 'Ship spotlight on/off'],
  ['LAND / TAKEOFF', 'Auto-land or depart on wheels'],
  ['DOCK', 'Station Docking / Undock'],
  ['NRM / RAD', 'SAS: orbit normal / radial'],
  ['Drag view', 'Orbit camera'],
  ['Pinch view', 'Zoom camera'],
  ['Hold view', 'Orbital: plan burn / set LZ'],
];

const { JUMP_CHARGE_DURATION, JUMP_TUNNEL_DURATION, JUMP_ARRIVE_DURATION } = PHYSICS_CONSTANTS;
const JUMP_TRIP = JUMP_TUNNEL_DURATION + JUMP_ARRIVE_DURATION;

/**
 * The charge counts down on its own, so the pilot sees when the jump starts;
 * transit and arrival then share a second countdown to the destination.
 */
const JUMP_STEPS: Record<
  Exclude<JumpPhase, 'IDLE'>,
  { label: string; start: number; duration: number; total: number }
> = {
  CHARGING: { label: 'CHARGING WARP DRIVE', start: 0, duration: JUMP_CHARGE_DURATION, total: JUMP_CHARGE_DURATION },
  JUMPING: { label: 'In transit', start: 0, duration: JUMP_TUNNEL_DURATION, total: JUMP_TRIP },
  ARRIVING: { label: 'Arriving', start: JUMP_TUNNEL_DURATION, duration: JUMP_ARRIVE_DURATION, total: JUMP_TRIP },
};

const DOCKING_BADGES: Record<DockingPhase, [text: string, tone: string]> = {
  FREE: ['IN RANGE', 'info'],
  RENDEZVOUS: ['RENDEZVOUS', 'info'],
  APPROACH: ['APPROACH', 'warn'],
  DOCKED: ['DOCKED', 'ready'],
};

/** Text refreshes at 15 Hz: digits changing every frame are unreadable. */
const TEXT_INTERVAL_MS = 66;
const BASE_FONT_PX = 14;
const COMPACT_FONT_PX = 12;
const NAVBALL_PX = 152;

/**
 * 'wide' is the desktop layout. The compact ones keep the bottom corners free
 * for the touch controls and fold the telemetry into a summary strip.
 */
type Layout = 'wide' | 'landscape' | 'portrait';

function currentLayout(touch: boolean): Layout {
  const { innerWidth: w, innerHeight: h } = window;
  // With touch controls, the stick needs the space below the telemetry panel
  if (w > 920 && h > (touch ? 680 : 540)) return 'wide';
  return w > h && w >= 560 ? 'landscape' : 'portrait';
}

function compactNavballSize(layout: Layout): number {
  const { innerWidth: w, innerHeight: h } = window;
  if (layout === 'landscape') return Math.round(clamp(h * 0.26, 92, 108));
  // Below 375 px the touch clusters stop shrinking, so the ball has to
  return Math.round(clamp(Math.min(w * 0.25, w * 0.8 - 206), 80, 108));
}

const TOAST_ICONS: Record<ToastEvent['kind'], string> = {
  // U+FE0E keeps iOS from drawing these as emoji
  mission: '✓\uFE0E',
  discovery: '✦\uFE0E',
  milestone: '▲\uFE0E',
};

/** The controls named on the title screen; touch devices show them without the key. */
const TITLE_CONTROLS: ReadonlyArray<[key: string, action: string]> = [
  ['SPACE', 'LIFT'],
  ['O', 'ORBIT BURN'],
  ['K', 'DOCK'],
  ['M', 'GALAXY'],
];

/** The axes of a planned burn, in the order onUpdateManeuver takes them. */
const MANEUVER_AXES = [
  { key: 'progradeDv', label: 'PRO / RETRO', plus: 'prograde', minus: 'retrograde', kind: 'pro' },
  { key: 'normalDv', label: 'NRM+ / NRM−', plus: 'normal', minus: 'anti-normal', kind: 'nrm' },
  { key: 'radialDv', label: 'RAD+ / RAD−', plus: 'radial out', minus: 'radial in', kind: 'rad' },
] as const;
type ManeuverAxis = (typeof MANEUVER_AXES)[number]['key'];
const MANEUVER_STEPS = [-50, -10, 10, 50] as const;

const MANEUVER_TONES: Record<ManeuverNodeState['phase'], string> = {
  PLANNED: 'info',
  WARPING: 'warp',
  ALIGNING: 'warn',
  BURNING: 'burn',
};
/** The VTOL column of the touch controls, with its margin to the screen edge */
const TOUCH_CLUSTER_HEIGHT = 196;
/** Burns smaller than this are not worth lighting the engine for. */
const MIN_BURN_MPS = 0.05;

const PHASE_TONES: Record<FlightPhase, string> = {
  LANDED: 'ready',
  ATMOSPHERIC: 'info',
  SUBORBITAL: 'warn',
  ORBIT: 'ready',
  ESCAPE: 'bad',
  JUMPING: 'info',
};

class Readout {
  readonly root: HTMLElement;
  private readonly value: HTMLElement;

  constructor(parent: Element, label: string, title: string, large = false) {
    const row = el('div', large ? 'ah-row ah-row--large' : 'ah-row', parent);
    this.root = row;
    row.title = title;
    el('span', 'ah-label', row, label);
    this.value = el('span', 'ah-value', row, '—');
  }

  set(text: string, tone: Tone = ''): void {
    setText(this.value, text);
    setData(this.value, 'tone', tone);
  }
}

/** One reading of the landing approach or station docking bar. */
class Pill {
  readonly root: HTMLElement;
  private readonly value: HTMLElement;
  private readonly unit: HTMLElement | null;

  constructor(parent: Element, label: string, title: string, unit = '') {
    this.root = el('div', 'ah-approach-pill', parent);
    this.root.title = title;
    el('span', 'ah-label', this.root, label);
    const line = el('span', 'ah-value', this.root);
    this.value = el('span', '', line);
    this.unit = unit ? el('small', '', line, unit) : null;
  }

  set(text: string, tone: Tone = ''): void {
    setText(this.value, text);
    setData(this.root, 'tone', tone);
  }

  /** For a pill with a unit, which switches between m/s and km/s. */
  setSpeed(mps: number, tone: Tone = ''): void {
    const [value, unit = ''] = formatSpeed(mps).split(' ');
    this.set(value, tone);
    if (!this.unit) return;
    setText(this.unit, unit);
    setData(this.unit, 'unit', unit);
  }

  show(visible: boolean): void {
    setHidden(this.root, !visible);
  }
}

class Gauge {
  readonly root: HTMLElement;
  private readonly fill: HTMLElement;
  private readonly value: HTMLElement | null;
  private last = -1;

  constructor(parent: Element, label: string, kind: string, vertical: boolean) {
    this.root = el('div', `ah-gauge ah-gauge--${kind}${vertical ? ' ah-gauge--vertical' : ''}`, parent);
    el('span', 'ah-label', this.root, label);
    this.fill = el('i', '', el('div', 'ah-gauge-track', this.root));
    this.value = el('span', 'ah-value', this.root);
  }

  setLevel(level: number): void {
    const v = Math.round(clamp01(level) * 1000) / 1000;
    if (v === this.last) return;
    this.last = v;
    this.fill.style.setProperty('--level', String(v));
  }

  setLabel(text: string, tone: Tone = ''): void {
    if (this.value) setText(this.value, text);
    setData(this.fill, 'tone', tone);
  }
}

/** One line of the mission checklist. */
class ObjectiveRow {
  readonly root: HTMLElement;
  private readonly check: HTMLElement;
  private readonly label: HTMLElement;
  private readonly bar: HTMLElement;

  constructor(parent: Element) {
    this.root = el('li', 'ah-objective', parent);
    this.check = el('i', 'ah-check', this.root);
    this.check.setAttribute('role', 'img');
    this.label = el('span', '', this.root);
    this.bar = el('div', 'ah-progress ah-progress--micro', this.root);
    el('i', '', this.bar);
  }

  set({ label, done, progress }: MissionObjective): void {
    setText(this.label, label);
    if (this.root.dataset.done !== String(done)) {
      setData(this.root, 'done', String(done));
      this.check.setAttribute('aria-label', done ? 'Done' : 'To do');
    }
    const partial = !done && progress !== undefined && progress > 0;
    setHidden(this.bar, !partial);
    if (partial) setLevel(this.bar, progress);
  }
}

export class HudManager {
  private readonly root: HTMLElement;
  private readonly listeners = new AbortController();
  private readonly navball = new NavballCanvas(NAVBALL_PX);
  private lastTextUpdate = -Infinity;
  private lastPlanetId = '';
  private layout: Layout = 'wide';
  private touch = false;
  private telemetryOpen = false;
  /** The card starts open where there is room for it, folded elsewhere. */
  private readonly missionOpen = { wide: true, compact: false };
  private toastId: number | null = null;

  // Assigned by the build* methods called from the constructor
  private planetName!: HTMLElement;
  private planetMeta!: HTMLElement;
  private biomeDot!: HTMLElement;
  private phaseBadge!: HTMLElement;
  private warpDown!: HTMLButtonElement;
  private warpUp!: HTMLButtonElement;
  private warpValue!: HTMLElement;
  private mapButton!: HTMLButtonElement;
  private systemButton!: HTMLButtonElement;
  private hangarButton!: HTMLButtonElement;
  private cameraButton!: HTMLButtonElement;
  private orbitButton!: HTMLButtonElement;
  private resetButton!: HTMLButtonElement;
  private muteButton!: HTMLElement;
  private telemetryButton!: HTMLButtonElement;
  private touchButton: HTMLButtonElement | null = null;

  private title!: HTMLElement;
  private titlePilot!: HTMLElement;
  private titleRank!: HTMLElement;
  private titleCredits!: HTMLElement;
  private titleWorlds!: HTMLElement;
  private launchButton!: HTMLButtonElement;

  private missionHead!: HTMLButtonElement;
  private missionHeadTitle!: HTMLElement;
  private missionPercent!: HTMLElement;
  private missionBody!: HTMLElement;
  private missionRank!: HTMLElement;
  private missionCredits!: HTMLElement;
  private missionWorlds!: HTMLElement;
  private missionTitle!: HTMLElement;
  private missionReward!: HTMLElement;
  private missionSubtitle!: HTMLElement;
  private missionBar!: HTMLElement;
  private missionObjectives!: HTMLElement;
  private readonly objectiveRows: ObjectiveRow[] = [];
  private missionFooter!: HTMLElement;
  private missionTarget!: HTMLButtonElement;
  private missionTargetId: string | null = null;

  private hint!: HTMLElement;

  private ops!: HTMLElement;
  private planner!: HTMLElement;
  private plannerHead!: HTMLButtonElement;
  private plannerPhase!: HTMLElement;
  private plannerTime!: HTMLElement;
  private plannerTotal!: HTMLElement;
  private plannerRemaining!: HTMLElement;
  private plannerBar!: HTMLElement;
  private readonly plannerValues = new Map<ManeuverAxis, HTMLElement>();
  private readonly plannerSteps: HTMLButtonElement[] = [];
  private executeButton!: HTMLButtonElement;
  private clearButton!: HTMLButtonElement;
  private maneuver: ManeuverNodeState | null = null;

  private zone!: HTMLElement;
  private zoneCoordinates!: HTMLElement;
  private zoneDistance!: HTMLElement;
  private zoneLandButton!: HTMLButtonElement;

  private toast!: HTMLElement;
  private toastIcon!: HTMLElement;
  private toastTitle!: HTMLElement;
  private toastDetail!: HTMLElement;

  private banner!: HTMLElement;
  private bannerScore!: HTMLElement;
  private bannerText!: HTMLElement;
  private bannerCount!: HTMLElement;
  private bannerBar!: HTMLElement;

  private approach!: HTMLElement;
  private approachAgl!: Pill;
  private approachSink!: Pill;
  private approachDrift!: Pill;
  private approachSlope!: Pill;
  private approachBurn!: Pill;
  private approachPad!: Pill;

  private docking!: HTMLElement;
  private dockingName!: HTMLElement;
  private dockingBadge!: HTMLElement;
  private dockingDistance!: Pill;
  private dockingSpeed!: Pill;
  private dockingAlign!: Pill;
  private dockingTraffic!: Pill;

  private summaryAlt!: Readout;
  private summarySpeed!: Readout;
  private summaryAp!: Readout;
  private summaryPe!: Readout;

  private agl!: Readout;
  private asl!: Readout;
  private speed!: Readout;
  private verticalSpeed!: Readout;
  private horizontalSpeed!: Readout;
  private twr!: Readout;
  private deltaV!: Readout;
  private atmosphere!: Readout;
  private gas!: Readout;
  private peakQ!: Readout;
  private thrustOffset!: Readout;
  private aero!: Readout;
  private liftOffset!: Readout;
  private heat!: Gauge;
  private apoapsis!: Readout;
  private timeToApoapsis!: Readout;
  private periapsis!: Readout;
  private timeToPeriapsis!: Readout;
  private inclination!: Readout;
  private eccentricity!: Readout;
  private period!: Readout;
  private circularSpeed!: Readout;
  private orbitStatus!: HTMLElement;

  private main!: Gauge;
  private sub!: Gauge;
  private fuel!: Gauge;
  private readonly sasButtons = new Map<SASMode, HTMLButtonElement>();
  private gearButton!: HTMLElement;
  private gearModeButton!: HTMLButtonElement;
  private hoverButton!: HTMLElement;
  private lightButton!: HTMLElement;
  private landButton!: HTMLButtonElement;
  private dockButton!: HTMLButtonElement;
  private deck!: HTMLElement;
  private legendPanel!: HTMLElement;
  private legendToggle!: HTMLButtonElement;
  private wingButton!: HTMLButtonElement;
  private airbrakeButton!: HTMLButtonElement;

  private reticle!: HTMLElement;
  private reticleHorizon!: HTMLElement;
  private reticlePitch!: HTMLElement;

  constructor(container: HTMLElement, private readonly actions: HudActions) {
    this.root = el('div', 'ah-hud', container);
    this.buildReticle();
    this.buildTopBar();
    this.buildNotices();
    this.buildSummary();
    this.buildTelemetry();
    this.buildMission();
    this.buildOps();
    this.buildDeck();
    this.buildLegend();
    this.buildTitle(container);
    this.setTelemetryOpen(false);
    this.setTouchMode(window.matchMedia('(pointer: coarse)').matches);
    window.addEventListener('resize', this.applyLayout, { signal: this.listeners.signal });
  }

  /**
   * Call with the visibility of the on-screen flight controls: it makes room for
   * them and words the guidance for them. Defaults to on for touch-first devices.
   */
  setTouchMode(touch: boolean): void {
    this.touch = touch;
    setData(this.root, 'touch', String(touch));
    setData(this.title, 'touch', String(touch));
    if (this.touchButton) setPressed(this.touchButton, touch);
    this.applyLayout();
  }

  update(snapshot: GameSnapshot): void {
    this.updateTitle(snapshot);
    const covered = snapshot.galaxyMapOpen || snapshot.hangarOpen || snapshot.titleScreenOpen;
    setData(this.root, 'covered', String(covered));
    if (covered) return;

    // Read every frame, so that quick taps on the planner always build on the latest plan
    this.maneuver = snapshot.maneuverNode;
    const { ship, planet, station } = snapshot;
    this.navball.render(ship, planet, station);
    this.main.setLevel(ship.throttle);
    this.sub.setLevel(subEngineLevel(ship));
    setData(this.sub.root, 'retro', String(ship.retroBrake));
    this.fuel.setLevel(ship.fuel);
    this.heat.setLevel(ship.reentryHeat);
    this.updateReticle(snapshot);
    this.updateJumpBar(snapshot);

    const now = performance.now();
    if (now - this.lastTextUpdate < TEXT_INTERVAL_MS) return;
    this.lastTextUpdate = now;
    this.updateTopBar(snapshot);
    this.updateTelemetry(snapshot);
    this.updateDeck(snapshot);
    this.updateBanner(snapshot);
    this.updateApproach(snapshot);
    this.updateDocking(snapshot);
    this.updateHint(snapshot);
    this.updateOps(snapshot);
    this.updateToast(snapshot);
    this.updateMission(snapshot);
  }

  dispose(): void {
    this.listeners.abort();
    this.root.remove();
    this.title.remove();
  }

  // ---------------------------------------------------------------- build

  /** Beside the HUD, not in it, because the HUD is hidden while the title shows. */
  private buildTitle(container: HTMLElement): void {
    this.title = el('section', 'ah-title', container);
    this.title.hidden = true;
    this.title.setAttribute('aria-label', 'Title screen');
    const card = el('div', 'ah-panel ah-title-card', this.title);
    keepPointer(card);

    const intro = el('div', 'ah-title-intro', card);
    el('span', 'ah-label ah-eyebrow', intro, 'ORBITAL FLIGHT & DEEP-SPACE EXPLORATION');
    el('h1', '', intro, 'ASTRAL HORIZON');
    el(
      'p',
      '',
      intro,
      // Hard spaces keep each dot at the end of a line, never at the start
      `${TOTAL_WORLDS} Worlds\u00a0· Real Orbital Mechanics\u00a0· Atmospheric Gliding\u00a0· Space Jump`
    );

    const launch = el('div', 'ah-title-launch', card);
    this.titlePilot = el('div', 'ah-pilot', launch);
    this.titleRank = el('span', 'ah-badge', this.titlePilot);
    this.titleCredits = el('span', 'ah-value', this.titlePilot);
    this.titleWorlds = el('span', 'ah-value', this.titlePilot);
    const titleActions = el('div', 'ah-title-cta-row', launch);
    this.launchButton = button('ah-cta ah-launch', titleActions, 'LAUNCH MISSION', '', () =>
      this.actions.onStartGame?.()
    );
    if (this.actions.onOpenHangar) {
      button('ah-btn ah-title-hangar', titleActions, 'SHIPWORKS HANGAR', 'Customize modular spacecraft & inspect mechanisms', () =>
        this.actions.onOpenHangar?.()
      );
    }
    const controls = el('ul', 'ah-title-controls', launch);
    controls.setAttribute('aria-label', 'Main controls');
    for (const [key, action] of TITLE_CONTROLS) {
      const chip = el('li', '', controls);
      el('kbd', '', chip, key);
      el('span', '', chip, action);
    }
  }

  private buildTopBar(): void {
    const bar = el('header', 'ah-panel ah-topbar', this.root);

    const world = el('div', 'ah-world', bar);
    this.biomeDot = el('i', 'ah-dot', world);
    const names = el('div', 'ah-world-names', world);
    this.planetName = el('strong', '', names);
    this.planetMeta = el('span', 'ah-world-meta', names);
    this.phaseBadge = el('span', 'ah-badge', bar);

    const warp = el('div', 'ah-warp', bar);
    el('span', 'ah-label', warp, 'WARP');
    this.warpDown = button('ah-btn ah-btn--square', warp, '−', 'Slower time [,]', () =>
      this.actions.onSetTimeWarpDelta(-1)
    );
    this.warpDown.setAttribute('aria-label', 'Decrease time warp');
    this.warpValue = el('span', 'ah-value', warp, '1×');
    this.warpUp = button('ah-btn ah-btn--square', warp, '+', 'Faster time [.]', () =>
      this.actions.onSetTimeWarpDelta(1)
    );
    this.warpUp.setAttribute('aria-label', 'Increase time warp');

    const nav = el('nav', 'ah-actions', bar);
    this.mapButton = this.keyButton(nav, 'GALAXY MAP', 'M', 'Open the galaxy map', () => this.actions.onToggleGalaxyMap());
    this.mapButton.classList.add('ah-btn--primary');
    this.systemButton = this.keyButton(nav, 'SYSTEM', 'N', 'Open the map of this solar system', () => this.actions.onOpenSystemMap?.());
    this.systemButton.classList.add('ah-btn--primary');
    this.hangarButton = this.keyButton(nav, 'HANGAR', 'P', 'Open Shipworks Hangar (landed or docked)', () => this.actions.onOpenHangar?.());
    this.hangarButton.classList.add('ah-btn--hangar');
    this.cameraButton = this.keyButton(nav, 'CAM: CHASE', 'C', 'Switch camera', () => this.actions.onCycleCamera());
    this.orbitButton = this.keyButton(nav, 'ORBIT BURN', 'O', 'Fly an automated orbital insertion burn', () => this.actions.onQuickOrbit());
    this.resetButton = button('ah-btn', nav, 'LANDPAD RESET', 'Return the ship to the landing pad', () =>
      this.actions.onResetSurface()
    );
    this.muteButton = button('ah-btn', nav, 'AUDIO', 'Mute or unmute audio', () =>
      this.actions.onToggleMute()
    );
    this.telemetryButton = button('ah-btn ah-telemetry-toggle', nav, 'TELEM', 'Show or hide full telemetry', () =>
      this.setTelemetryOpen(!this.telemetryOpen)
    );
    const { onToggleTouchControls } = this.actions;
    if (onToggleTouchControls) {
      this.touchButton = button('ah-btn', nav, 'TOUCH', 'Show or hide the touch controls', () =>
        onToggleTouchControls()
      );
    }
  }

  /** Button with its keyboard shortcut; the label is in the first child span. */
  private keyButton(
    parent: Element,
    label: string,
    key: string,
    title: string,
    onClick: () => void
  ): HTMLButtonElement {
    const node = button('ah-btn', parent, '', `${title} [${key}]`, onClick);
    el('span', '', node, label);
    el('kbd', '', node, key);
    return node;
  }

  /**
   * Top centre column: the message banner, the landing or the docking bar, then
   * the toast. The toast comes last so that it never moves the bars above it.
   */
  private buildNotices(): void {
    const notices = el('div', 'ah-notices', this.root);
    this.banner = el('div', 'ah-panel ah-banner', notices);
    const line = el('div', 'ah-banner-line', this.banner);
    this.bannerScore = el('strong', 'ah-score', line);
    this.bannerScore.hidden = true;
    this.bannerText = el('span', '', line);
    this.bannerText.setAttribute('role', 'status');
    this.bannerCount = el('span', 'ah-value', line);
    this.bannerBar = el('div', 'ah-banner-bar', this.banner);
    el('i', '', this.bannerBar);
    this.bannerBar.hidden = true;

    this.approach = el('section', 'ah-panel ah-approach', notices);
    this.approach.setAttribute('aria-label', 'Landing approach');
    this.approach.hidden = true;
    this.approachAgl = new Pill(this.approach, 'AGL', 'Radar altitude above the terrain below');
    this.approachSink = new Pill(this.approach, 'SINK', 'Vertical speed: keep the descent below 6 m/s', 'm/s');
    this.approachDrift = new Pill(this.approach, 'DRIFT', 'Horizontal speed: keep below 4 m/s', 'm/s');
    this.approachSlope = new Pill(this.approach, 'SLOPE', 'Slope of the ground below: land on 18° or less');
    this.approachBurn = new Pill(this.approach, 'BURN', 'Height at which full lift must start to stop in time');
    this.approachPad = new Pill(this.approach, 'PAD', 'Distance to Launchpad Alpha');

    this.docking = el('section', 'ah-panel ah-approach ah-docking', notices);
    this.docking.setAttribute('aria-label', 'Station docking');
    this.docking.hidden = true;
    const head = el('div', 'ah-docking-head', this.docking);
    this.dockingName = el('strong', '', head);
    this.dockingBadge = el('span', 'ah-badge', head);
    this.dockingDistance = new Pill(this.docking, 'DIST', 'Distance to the space station');
    this.dockingSpeed = new Pill(
      this.docking,
      'REL V',
      `Speed relative to the station: dock below ${SHIP_CONSTANTS.DOCK_CAPTURE_SPEED} m/s`,
      'm/s'
    );
    this.dockingAlign = new Pill(this.docking, 'ALIGN', 'Alignment with the docking port');
    this.dockingTraffic = new Pill(this.docking, 'TRAFFIC', 'Other ships flying around this world');
    this.dockingTraffic.root.classList.add('ah-docking-traffic');

    this.hint = el('div', 'ah-hint', notices);
    this.hint.hidden = true;

    this.toast = el('div', 'ah-panel ah-toast', notices);
    this.toast.setAttribute('role', 'status');
    this.toast.hidden = true;
    this.toastIcon = el('i', 'ah-toast-icon', this.toast);
    this.toastIcon.setAttribute('aria-hidden', 'true');
    const text = el('div', 'ah-toast-text', this.toast);
    this.toastTitle = el('strong', '', text);
    this.toastDetail = el('span', '', text);
  }

  /**
   * On wide screens one panel that folds down to its header. The compact layouts
   * dissolve the panel: its header becomes a pill and its body a separate card.
   */
  private buildMission(): void {
    const root = el('section', 'ah-panel ah-mission', this.root);
    root.setAttribute('aria-label', 'Mission');

    this.missionHead = button('ah-mission-head', root, '', 'Show or hide the mission', () =>
      this.setMissionOpen(!this.isMissionOpen())
    );
    el('span', 'ah-label', this.missionHead, 'MISSION');
    this.missionHeadTitle = el('span', 'ah-mission-head-title', this.missionHead);
    this.missionPercent = el('span', 'ah-value', this.missionHead);
    el('i', 'ah-chevron', this.missionHead);

    const body = el('div', 'ah-mission-body', root);
    this.missionBody = body;
    body.id = 'ah-mission-body';
    this.missionHead.setAttribute('aria-controls', body.id);
    keepPointer(body);
    // The camera zoom would otherwise claim the wheel before the card can scroll
    body.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });

    const pilot = el('div', 'ah-pilot', body);
    this.missionRank = el('span', 'ah-badge', pilot);
    this.missionRank.title = 'Pilot rank';
    this.missionCredits = el('span', 'ah-value', pilot);
    this.missionCredits.title = 'Credits earned';
    this.missionWorlds = el('span', 'ah-value', pilot);
    this.missionWorlds.title = 'Worlds visited';

    const title = el('div', 'ah-mission-title', body);
    this.missionTitle = el('strong', '', title);
    this.missionReward = el('span', 'ah-badge', title);
    this.missionReward.dataset.tone = 'warn';
    this.missionReward.title = 'Reward';
    this.missionSubtitle = el('p', 'ah-mission-subtitle', body);
    this.missionBar = el('div', 'ah-progress', body);
    el('i', '', this.missionBar);
    this.missionObjectives = el('ul', 'ah-objectives', body);

    this.missionFooter = el('div', 'ah-mission-footer', body);
    this.missionTarget = button(
      'ah-btn ah-btn--primary',
      this.missionFooter,
      'TARGET IN MAP',
      'Show the mission target in the galaxy map',
      () => {
        if (this.missionTargetId) this.actions.onOpenMissionTarget?.(this.missionTargetId);
      }
    );
    if (this.actions.onSkipMission) {
      button('ah-btn ah-btn--quiet', this.missionFooter, 'SKIP', 'Swap this mission for another one', () =>
        this.actions.onSkipMission?.()
      );
    }
  }

  /** The maneuver planner and the landing target: each shows while there is one. */
  private buildOps(): void {
    this.ops = el('div', 'ah-ops', this.root);
    this.ops.hidden = true;
    // The camera zoom would otherwise claim the wheel before the cards can scroll
    this.ops.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });
    this.buildPlanner(this.ops);
    this.buildLandingZone(this.ops);
  }

  private buildPlanner(parent: Element): void {
    const card = el('section', 'ah-panel ah-planner', parent);
    this.planner = card;
    card.hidden = true;
    card.setAttribute('aria-label', 'Maneuver planner');
    keepPointer(card);

    this.plannerHead = button('ah-planner-head', card, '', 'Show or hide the burn controls', () =>
      this.setPlannerOpen(card.dataset.open !== 'true')
    );
    el('strong', '', this.plannerHead, 'MANEUVER NODE');
    this.plannerPhase = el('span', 'ah-badge', this.plannerHead);
    el('i', 'ah-chevron', this.plannerHead);

    const stats = el('dl', 'ah-ops-stats', card);
    const stat = (label: string, title: string): HTMLElement => {
      const item = el('div', '', stats);
      item.title = title;
      el('dt', 'ah-label', item, label);
      return el('dd', 'ah-value', item);
    };
    this.plannerTime = stat('T−', 'Time until the ship reaches the node');
    this.plannerTotal = stat('ΔV', 'Total speed change of the planned burn');
    this.plannerRemaining = stat('LEFT', 'Speed change still to be flown');
    this.plannerBar = el('div', 'ah-progress', card);
    el('i', '', this.plannerBar);

    const axes = el('div', 'ah-axes', card);
    for (const { key, label, plus, minus, kind } of MANEUVER_AXES) {
      const row = el('div', 'ah-axis', axes);
      row.dataset.axis = kind;
      row.setAttribute('role', 'group');
      row.setAttribute('aria-label', label);
      el('span', 'ah-label', row, label);
      for (const step of MANEUVER_STEPS) {
        if (step === 10) this.plannerValues.set(key, el('output', 'ah-value', row));
        const size = Math.abs(step);
        const node = button(
          'ah-btn',
          row,
          `${step < 0 ? '−' : '+'}${size}`,
          `${size} m/s more ${step < 0 ? minus : plus}`,
          () => this.adjustManeuver(key, step)
        );
        node.setAttribute('aria-label', node.title);
        this.plannerSteps.push(node);
      }
    }

    const footer = el('div', 'ah-ops-footer', card);
    this.executeButton = button('ah-cta ah-execute', footer, 'EXECUTE BURN', 'Warp to the node, align and fly the burn', () =>
      this.actions.onExecuteManeuver?.()
    );
    this.clearButton = button('ah-btn', footer, 'CLEAR', 'Delete this maneuver', () => this.actions.onClearManeuver?.());
    this.setPlannerOpen(true);
  }

  private buildLandingZone(parent: Element): void {
    const card = el('section', 'ah-panel ah-zone', parent);
    this.zone = card;
    card.hidden = true;
    card.setAttribute('aria-label', 'Landing target');
    keepPointer(card);
    const head = el('div', 'ah-zone-head', card);
    el('i', 'ah-zone-mark', head);
    el('strong', '', head, 'TARGET LZ');
    this.zoneDistance = el('span', 'ah-value', head);
    this.zoneDistance.title = 'Straight-line distance from the ship';
    this.zoneCoordinates = el('div', 'ah-value ah-zone-coordinates', card);
    const footer = el('div', 'ah-ops-footer', card);
    this.zoneLandButton = button('ah-cta ah-zone-land', footer, 'AUTO-LAND HERE', 'Let the landing computer fly to this spot', () =>
      this.actions.onAutoLandAtTarget?.()
    );
    button('ah-btn', footer, 'CLEAR LZ', 'Remove the landing target', () => this.actions.onClearLandingTarget?.());
  }

  private setPlannerOpen(open: boolean): void {
    setData(this.planner, 'open', String(open));
    this.plannerHead.setAttribute('aria-expanded', String(open));
  }

  private adjustManeuver(axis: ManeuverAxis, step: number): void {
    if (!this.maneuver || this.maneuver.executing) return;
    // A copy, as the snapshot only catches up on the next frame
    const next = { ...this.maneuver, [axis]: this.maneuver[axis] + step };
    this.maneuver = next;
    this.lastTextUpdate = -Infinity;
    this.actions.onUpdateManeuver?.(next.progradeDv, next.normalDv, next.radialDv);
  }

  /** Stands in for the telemetry panel on small screens while it is folded. */
  private buildSummary(): void {
    const strip = el('section', 'ah-panel ah-summary', this.root);
    strip.setAttribute('aria-label', 'Flight summary');
    this.summaryAlt = new Readout(strip, 'ALT', 'Height above the terrain below');
    this.summarySpeed = new Readout(strip, 'SPD', 'Total speed');
    this.summaryAp = new Readout(strip, 'AP', 'Apoapsis: highest point of the orbit');
    this.summaryPe = new Readout(strip, 'PE', 'Periapsis: lowest point of the orbit');
  }

  private buildTelemetry(): void {
    const root = el('section', 'ah-panel ah-telemetry', this.root);
    root.setAttribute('aria-label', 'Flight telemetry');

    let panel = el('div', 'ah-telemetry-group', root);
    el('h2', 'ah-heading', panel, 'Flight');
    this.agl = new Readout(panel, 'ALT AGL', 'Height above the terrain below', true);
    this.speed = new Readout(panel, 'SPEED', 'Total speed', true);
    this.asl = new Readout(panel, 'ALT ASL', 'Height above mean surface radius');
    this.verticalSpeed = new Readout(panel, 'V/S', 'Vertical speed');
    this.horizontalSpeed = new Readout(panel, 'H/S', 'Horizontal speed');
    this.twr = new Readout(panel, 'TWR', 'Thrust-to-weight ratio: above 1 the main engine can lift the ship');
    this.deltaV = new Readout(panel, 'ΔV', 'Estimated speed change remaining in vacuum');
    this.atmosphere = new Readout(panel, 'P / Q', 'Ambient static pressure / dynamic pressure in kPa');
    this.gas = new Readout(panel, 'AIR', 'Gas mixture, temperature and engine efficiency relative to vacuum');
    this.peakQ = new Readout(panel, 'MAX Q', 'Peak dynamic pressure. Fold wings above 135 kPa to avoid damage.');
    this.aero = new Readout(
      panel,
      'AERO',
      'Mach number and angle of attack, then lift (full panel only): GLIDE means the hull carries the ship'
    );
    this.liftOffset = new Readout(panel, 'CL / CG', 'Center of lift relative to the center of gravity');
    this.thrustOffset = new Readout(panel, 'CT / CG', 'Distance from the center of gravity to the active thrust line after engine trim');
    for (const { root: row } of [this.atmosphere, this.gas, this.peakQ, this.aero, this.liftOffset, this.thrustOffset]) row.classList.add('ah-row--dense');
    this.heat = new Gauge(panel, 'HEAT', 'heat', false);

    panel = el('div', 'ah-telemetry-group', root);
    const heading = el('h2', 'ah-heading', panel, 'Orbit');
    this.orbitStatus = el('span', 'ah-orbit-status', heading);
    this.apoapsis = new Readout(panel, 'AP', 'Apoapsis: highest point of the orbit');
    this.timeToApoapsis = new Readout(panel, 'T-AP', 'Time to apoapsis');
    this.periapsis = new Readout(panel, 'PE', 'Periapsis: lowest point of the orbit');
    this.timeToPeriapsis = new Readout(panel, 'T-PE', 'Time to periapsis');
    this.inclination = new Readout(panel, 'INC', 'Inclination: tilt of the orbit against the equator');
    this.eccentricity = new Readout(panel, 'ECC', 'Eccentricity: 0 is circular, 1 or more escapes');
    this.period = new Readout(panel, 'T', 'Orbital period');
    this.circularSpeed = new Readout(panel, 'Vc', 'Speed of a circular orbit at this altitude');
  }

  private buildDeck(): void {
    const deck = el('section', 'ah-panel ah-deck', this.root);
    this.deck = deck;
    deck.setAttribute('aria-label', 'Flight deck');

    const gauges = el('div', 'ah-gauges', deck);
    this.main = new Gauge(gauges, 'MAIN', 'main', true);
    this.sub = new Gauge(gauges, 'SUB', 'sub', true);
    this.sub.root.title = 'Sub-engines (360° VTOL / Reverse Brake)';
    this.fuel = new Gauge(gauges, 'FUEL', 'fuel', true);

    deck.appendChild(this.navball.element);

    const controls = el('div', 'ah-deck-controls', deck);
    const sas = el('div', 'ah-sas', controls);
    for (const { mode, label, title } of SAS_OPTIONS) {
      this.sasButtons.set(
        mode,
        button('ah-btn', sas, label, title, () => this.actions.onSetSAS(mode))
      );
    }
    const toggles = el('div', 'ah-toggles', controls);
    this.gearButton = this.keyButton(toggles, 'GEAR', 'G', 'Landing gear', () => this.actions.onToggleGear());
    this.hoverButton = this.keyButton(toggles, 'HOVER', 'H', 'Hover assist', () => this.actions.onToggleHover());
    this.lightButton = this.keyButton(toggles, 'LIGHT', 'F', 'Ship spotlight', () => this.actions.onToggleSpotlight?.());
    this.lightButton.classList.add('ah-btn--light');
    this.wingButton = this.keyButton(toggles, 'WINGS', 'J', 'Deploy or fold wings for atmospheric lift', this.actions.onToggleWings);
    this.airbrakeButton = this.keyButton(toggles, 'AIRBRAKE', 'I', 'Toggle atmospheric brakes without using fuel', this.actions.onToggleAirbrake);
    this.wingButton.classList.add('ah-btn--wings');
    this.airbrakeButton.classList.add('ah-btn--airbrake');
    this.gearModeButton = this.keyButton(toggles, 'PADS', 'U', 'Choose landing pads or wheels', this.actions.onToggleGearMode);
    this.gearModeButton.classList.add('ah-btn--gear-mode');
    this.landButton = this.keyButton(toggles, 'LAND', 'L', 'Auto-land on pads or runway', () => this.actions.onToggleAutoLand?.());
    this.landButton.classList.add('ah-btn--land');
    this.dockButton = this.keyButton(toggles, 'DOCK', 'K', 'Station docking or undock', () => this.actions.onToggleDocking?.());
    this.dockButton.classList.add('ah-btn--dock');
  }

  private buildLegend(): void {
    const legend = el('aside', 'ah-legend', this.root);
    const panel = el('dl', 'ah-panel ah-legend-panel', legend);
    this.legendPanel = panel;
    panel.id = 'ah-controls-legend';
    for (const [rows, kind] of [
      [CONTROLS, 'ah-keys-help'],
      [TOUCH_CONTROLS, 'ah-touch-help'],
    ] as const) {
      for (const [control, action] of rows) {
        el('dt', kind, panel, control);
        el('dd', kind, panel, action);
      }
    }
    const toggle = button('ah-btn ah-legend-toggle', legend, '?', 'Show or hide flight controls', () =>
      this.setLegendOpen(panel.hidden)
    );
    this.legendToggle = toggle;
    el('span', 'ah-legend-word', toggle, 'CONTROLS');
    toggle.setAttribute('aria-label', 'Flight controls help');
    toggle.setAttribute('aria-controls', panel.id);
    this.setLegendOpen(false);
  }

  private buildReticle(): void {
    this.reticle = el('div', 'ah-reticle', this.root);
    this.reticle.hidden = true;
    this.reticle.setAttribute('aria-hidden', 'true');
    this.reticleHorizon = el('div', 'ah-reticle-horizon', this.reticle);
    this.reticlePitch = el('span', 'ah-value ah-reticle-pitch', this.reticle);
    el('div', 'ah-reticle-cross', this.reticle);
  }

  private setTelemetryOpen(open: boolean): void {
    this.telemetryOpen = open;
    setData(this.root, 'telemetry', open ? 'open' : 'folded');
    this.telemetryButton.setAttribute('aria-expanded', String(open));
    setPressed(this.telemetryButton, open);
    if (open) this.foldCompactMission();
  }

  private setLegendOpen(open: boolean): void {
    setHidden(this.legendPanel, !open);
    setData(this.root, 'legend', open ? 'open' : 'folded');
    this.legendToggle.setAttribute('aria-expanded', String(open));
    if (open) this.foldCompactMission();
  }

  private isMissionOpen(): boolean {
    return this.missionOpen[this.layout === 'wide' ? 'wide' : 'compact'];
  }

  /** The compact layouts have room for one open panel at a time. */
  private setMissionOpen(open: boolean): void {
    const compact = this.layout !== 'wide';
    this.missionOpen[compact ? 'compact' : 'wide'] = open;
    this.applyMissionOpen();
    if (!open || !compact) return;
    this.setTelemetryOpen(false);
    this.setLegendOpen(false);
    this.fitMissionCard();
  }

  private applyMissionOpen(): void {
    const open = this.isMissionOpen();
    setData(this.root, 'mission', open ? 'open' : 'folded');
    this.missionHead.setAttribute('aria-expanded', String(open));
  }

  /** Makes way for a panel or a notice that needs the space of the open card. */
  private foldCompactMission(): void {
    if (this.layout !== 'wide' && this.missionOpen.compact) this.setMissionOpen(false);
  }

  /** On compact screens the card scrolls rather than reach down to the deck. */
  private fitMissionCard(): void {
    const compact = this.layout !== 'wide' && this.missionOpen.compact;
    const room = this.deck.offsetTop - this.missionBody.offsetTop - 6;
    this.missionBody.style.maxHeight = compact ? `${Math.max(0, room)}px` : '';
  }

  private readonly applyLayout = (): void => {
    this.layout = currentLayout(this.touch);
    setData(this.root, 'layout', this.layout);
    setData(this.title, 'layout', this.layout);
    const compact = this.layout !== 'wide';

    if (compact) {
      const roomy = Math.min(window.innerWidth, window.innerHeight) >= 700;
      this.root.style.fontSize = `${roomy ? BASE_FONT_PX : COMPACT_FONT_PX}px`;
      this.navball.setDisplaySize(compactNavballSize(this.layout));
    } else {
      const scale = uiScale();
      this.root.style.fontSize = `${BASE_FONT_PX * scale}px`;
      this.navball.setDisplaySize(Math.round(NAVBALL_PX * scale));
    }

    this.title.style.fontSize = this.root.style.fontSize;

    setText(this.mapButton.firstElementChild as HTMLElement, compact ? 'MAP' : 'GALAXY MAP');
    setText(this.systemButton.firstElementChild as HTMLElement, compact ? 'SYS' : 'SYSTEM');
    setText(this.hangarButton.firstElementChild as HTMLElement, compact ? 'BAY' : 'HANGAR');
    setText(this.orbitButton.firstElementChild as HTMLElement, compact ? 'ORBIT' : 'ORBIT BURN');
    setText(this.resetButton, compact ? 'RESET' : 'LANDPAD RESET');
    this.applyMissionOpen();
    this.fitMissionCard();
    this.lastTextUpdate = -Infinity;
  };

  // --------------------------------------------------------------- update

  private updateTitle({ titleScreenOpen, galaxyMapOpen, hangarOpen, profile }: GameSnapshot): void {
    const visible = titleScreenOpen && !galaxyMapOpen && !hangarOpen;
    const opened = visible && this.title.hidden;
    setHidden(this.title, !visible);
    if (!visible) return;

    const visited = profile.visitedPlanetIds.length;
    const returning = profile.missionsCompleted > 0 || visited > 1;
    setHidden(this.titlePilot, !returning);
    setText(this.titleRank, profile.rank);
    setText(this.titleCredits, `${formatNumber(profile.credits)} CR`);
    setText(this.titleWorlds, `${formatNumber(visited)} / ${TOTAL_WORLDS} worlds`);
    setText(this.launchButton, returning ? 'RESUME FLIGHT' : 'LAUNCH MISSION');
    // Lets Enter start the game
    if (opened) this.launchButton.focus({ preventScroll: true });
  }

  private updateMission({ mission, profile }: GameSnapshot): void {
    setText(this.missionHeadTitle, mission.title);
    // Rounded down, so that 100% always means complete
    setText(this.missionPercent, `${Math.floor(clamp01(mission.progress) * 100)}%`);
    if (!this.isMissionOpen()) return;

    setText(this.missionRank, profile.rank);
    setText(this.missionCredits, `${formatNumber(profile.credits)} CR`);
    setText(
      this.missionWorlds,
      `${formatNumber(profile.visitedPlanetIds.length)} / ${TOTAL_WORLDS} worlds`
    );
    setText(this.missionTitle, mission.title);
    setText(this.missionReward, `+${formatNumber(mission.rewardCredits)} CR`);
    setText(this.missionSubtitle, mission.subtitle);
    setLevel(this.missionBar, mission.progress);

    const { objectives, recommendedPlanetId } = mission;
    while (this.objectiveRows.length < objectives.length) {
      this.objectiveRows.push(new ObjectiveRow(this.missionObjectives));
    }
    this.objectiveRows.forEach((row, i) => {
      setHidden(row.root, i >= objectives.length);
      if (i < objectives.length) row.set(objectives[i]);
    });

    this.missionTargetId = recommendedPlanetId;
    const targetable = recommendedPlanetId !== null && this.actions.onOpenMissionTarget !== undefined;
    setHidden(this.missionTarget, !targetable);
    setHidden(this.missionFooter, !targetable && !this.actions.onSkipMission);
  }

  private updateHint({ cameraMode, jump, maneuverNode, landingTarget }: GameSnapshot): void {
    if (cameraMode === 'COCKPIT' && jump.phase === 'IDLE') {
      setHidden(this.hint, false);
      setText(
        this.hint,
        this.touch
          ? 'Drag view to look around cockpit · Pinch to zoom'
          : 'Drag to look around cockpit · Double-click to center · Scroll to zoom'
      );
      return;
    }
    // Once both are set, the pilot knows how
    const visible = cameraMode === 'ORBITAL' && jump.phase === 'IDLE' && !(maneuverNode && landingTarget);
    setHidden(this.hint, !visible);
    const press = this.touch ? 'Hold' : 'Right-click';
    if (visible) setText(this.hint, `${press} orbit to plan maneuver · ${press} planet to set landing target`);
  }

  private updateOps({ maneuverNode, landingTarget, ship, planet, jump }: GameSnapshot): void {
    const appeared =
      (maneuverNode !== null && this.planner.hidden) || (landingTarget !== null && this.zone.hidden);
    setHidden(this.planner, !maneuverNode);
    setHidden(this.zone, !landingTarget);
    const visible = maneuverNode !== null || landingTarget !== null;
    setHidden(this.ops, !visible);
    setData(this.root, 'ops', visible ? 'open' : 'none');
    if (appeared) this.foldCompactMission();
    if (maneuverNode) this.updatePlanner(maneuverNode, jump.phase !== 'IDLE');
    if (landingTarget) {
      this.updateLandingZone(landingTarget, ship, planet.landable && jump.phase === 'IDLE');
    }
    if (visible) this.fitOps();
  }

  private updatePlanner(node: ManeuverNodeState, jumping: boolean): void {
    const { executing, phase, totalDv, remainingDv } = node;
    setText(this.plannerPhase, phase);
    setData(this.plannerPhase, 'tone', MANEUVER_TONES[phase]);
    setText(this.plannerTime, phase === 'BURNING' ? 'NOW' : formatCountdown(node.timeToNode));
    setText(this.plannerTotal, formatSpeed(totalDv));
    setText(this.plannerRemaining, formatSpeed(executing ? remainingDv : totalDv));
    setHidden(this.plannerBar, !executing);
    setLevel(this.plannerBar, totalDv > 0 ? 1 - remainingDv / totalDv : 0);

    for (const { key } of MANEUVER_AXES) {
      const value = node[key];
      const output = this.plannerValues.get(key)!;
      setText(output, `${value > 0.05 ? '+' : ''}${formatNumber(value, Math.abs(value) < 999.95 ? 1 : 0)}`);
      setData(output, 'zero', String(Math.abs(value) < MIN_BURN_MPS));
    }
    for (const step of this.plannerSteps) step.disabled = executing;
    this.executeButton.disabled = executing || jumping || totalDv < MIN_BURN_MPS;
    setText(this.executeButton, executing ? 'EXECUTING…' : 'EXECUTE BURN');
    setText(this.clearButton, executing ? 'ABORT' : 'CLEAR');
  }

  private updateLandingZone(target: LandingTargetState, ship: ShipState, available: boolean): void {
    setText(
      this.zoneCoordinates,
      `${formatDegrees(target.latDeg, 'N', 'S')}, ${formatDegrees(target.lonDeg, 'E', 'W')}`
    );
    this.zoneCoordinates.title = target.label;
    setText(this.zoneDistance, formatDistance(target.distanceToShip));
    this.zoneLandButton.disabled = !available;
    setPressed(this.zoneLandButton, ship.autoLandAssist);
    const wheels = ship.gearMode === 'WHEELS';
    this.zoneLandButton.title = wheels ? 'Use pads to land at this site' : 'Let the landing computer fly to this spot';
    setText(this.zoneLandButton, ship.autoLandAssist ? 'AUTO-LANDING…' : wheels ? 'LAND ON RWY 09' : 'AUTO-LAND HERE');
  }

  /** On compact screens the cards scroll rather than reach down to the controls. */
  private fitOps(): void {
    const compact = this.layout !== 'wide';
    let bottom = this.deck.offsetTop;
    if (this.touch && this.layout === 'landscape' && this.root.clientWidth > 640) {
      bottom = Math.min(bottom, this.root.clientHeight - TOUCH_CLUSTER_HEIGHT);
    }
    const room = bottom - this.ops.offsetTop - 6;
    const value = compact ? `${Math.max(0, room)}px` : '';
    if (this.ops.style.maxHeight !== value) this.ops.style.maxHeight = value;
  }

  private updateToast({ activeToast }: GameSnapshot): void {
    const id = activeToast?.id ?? null;
    if (id === this.toastId) return;
    this.toastId = id;
    setHidden(this.toast, !activeToast);
    if (!activeToast) return;
    this.foldCompactMission();
    setData(this.toast, 'accent', activeToast.accent ?? 'ice');
    setText(this.toastIcon, TOAST_ICONS[activeToast.kind]);
    setText(this.toastTitle, activeToast.title);
    setText(this.toastDetail, activeToast.detail);
    // Toasts can follow each other without a gap: slide each one in
    for (const animation of this.toast.getAnimations()) {
      animation.cancel();
      animation.play();
    }
  }

  private updateTopBar({ planet, ship, timeWarp, cameraMode, audioMuted, jump }: GameSnapshot): void {
    if (planet.id !== this.lastPlanetId) {
      this.lastPlanetId = planet.id;
      const biome = BIOME_INFO[planet.biome];
      setText(this.planetName, planet.name);
      setText(this.planetMeta, `${planet.designation} · ${biome.label} · ${planet.sector}`);
      this.biomeDot.style.setProperty('--dot', biome.color);
    }
    setText(this.phaseBadge, ship.flightPhase);
    setData(this.phaseBadge, 'tone', PHASE_TONES[ship.flightPhase]);

    const levels = PHYSICS_CONSTANTS.TIME_WARP_LEVELS;
    setText(this.warpValue, `${timeWarp}×`);
    setData(this.warpValue, 'tone', timeWarp > 1 ? 'warn' : '');
    this.warpDown.disabled = timeWarp <= levels[0];
    this.warpUp.disabled = timeWarp >= levels[levels.length - 1];

    const camera: CameraMode = cameraMode;
    const compact = this.layout !== 'wide';
    setText(this.cameraButton.firstElementChild as HTMLElement, compact ? 'CAM' : `CAM: ${camera}`);
    const jumping = jump.phase !== 'IDLE';
    setPressed(this.orbitButton, ship.orbitAssist);
    setText(
      this.orbitButton.firstElementChild as HTMLElement,
      ship.orbitAssist ? (compact ? 'BURN…' : 'ORBITING…') : compact ? 'ORBIT' : 'ORBIT BURN'
    );
    const runway = ship.gearMode === 'WHEELS';
    setText(this.resetButton, compact ? 'RESET' : runway ? 'RUNWAY RESET' : 'LANDPAD RESET');
    this.resetButton.title = runway ? 'Line up at the start of runway 09' : 'Return to Launchpad Alpha';
    this.resetButton.disabled = jumping || !planet.landable;
    this.orbitButton.disabled = jumping || ship.takeoffStage === 'ABORT';
    const canHangar = !jumping && (ship.landed || ship.dockingPhase === 'DOCKED');
    this.hangarButton.disabled = !canHangar;
    this.hangarButton.title = canHangar
      ? 'Open Shipworks Hangar [P]'
      : 'Land on a planet or dock at a station to enter Shipworks Hangar';
    setText(this.muteButton, compact ? (audioMuted ? 'MUTED' : 'AUDIO') : audioMuted ? 'AUDIO OFF' : 'AUDIO ON');
    setPressed(this.muteButton, !audioMuted);
  }

  private updateTelemetry({ ship, orbit, planet }: GameSnapshot): void {
    const fastDescent =
      !ship.landed &&
      ship.altitudeAGL < 300 &&
      ship.verticalSpeed < -SHIP_CONSTANTS.SAFE_LANDING_SPEED;

    const altitude = formatDistance(ship.altitudeAGL);
    const speed = formatSpeed(ship.speed);
    this.agl.set(altitude, fastDescent ? 'bad' : '');
    this.summaryAlt.set(altitude, fastDescent ? 'bad' : '');
    this.summarySpeed.set(speed, fastDescent ? 'bad' : '');
    this.asl.set(formatDistance(ship.altitudeASL));
    this.speed.set(speed);
    this.verticalSpeed.set(formatSpeed(ship.verticalSpeed), fastDescent ? 'bad' : '');
    this.horizontalSpeed.set(formatSpeed(ship.horizontalSpeed));
    this.twr.set(formatNumber(ship.twr, 2), ship.twr < 1 ? 'warn' : '');
    this.deltaV.set(
      formatSpeed(ship.orbitalDeltaV),
      ship.fuel < 0.1 ? 'bad' : ship.fuel < 0.25 ? 'warn' : ''
    );
    const loaded = ship.wingsDeployed && ship.dynamicPressure > WING_WARNING;
    const danger = loaded && ship.dynamicPressure > WING_LIMIT;
    const pressure = (pa: number) => pa > 0 && pa < 50 ? '<0.1' : formatNumber(pa / 1000, 1);
    this.atmosphere.set(ship.atmosphericDensity
      ? `${pressure(ship.staticPressure)} / ${pressure(ship.dynamicPressure)} kPa` : 'VACUUM',
      danger ? 'bad' : loaded ? 'warn' : '');
    this.gas.root.hidden = !ship.atmosphericDensity || this.layout !== 'wide';
    if (!this.gas.root.hidden) {
      this.gas.set(`${ship.atmosphereGas} · ${Math.round(ship.airTemperature)} K · ${Math.round(ship.nozzleEfficiency * 100)}%`);
      this.gas.root.title = `Density ${formatNumber(ship.atmosphericDensity, 3)} kg/m³ · Gas, temperature and engine efficiency relative to vacuum`;
    }
    this.peakQ.root.hidden = !ship.peakDynamicPressure && !ship.wingDamage;
    const damage = ship.wingDamage ? ` · WING −${Math.ceil(ship.wingDamage * 100)}%` : '';
    this.peakQ.set(danger ? 'FOLD WINGS' : formatPressure(ship.peakDynamicPressure) + damage,
      danger ? 'bad' : ship.wingDamage ? 'warn' : '');
    this.thrustOffset.root.hidden = ship.thrustOffset == null;
    if (ship.thrustOffset != null) {
      const arm = ship.thrustOffset;
      this.thrustOffset.set(arm < 0.05 ? 'ALIGNED' : arm.toFixed(2) + ' m', arm > 0.25 ? 'warn' : '');
    }
    this.aero.set(...aeroReading(ship, this.layout === 'wide'));
    const offset = ship.liftOffset;
    this.liftOffset.root.hidden = offset == null;
    if (offset != null) {
      const label = Math.abs(offset) < 0.05 ? 'ALIGNED' : Math.abs(offset).toFixed(2) + (offset > 0 ? ' m AFT' : ' m FWD');
      this.liftOffset.set(label, offset < -0.05 ? 'warn' : '');
    }
    this.heat.setLabel(
      `${Math.round(clamp01(ship.reentryHeat) * 100)}%`,
      ship.reentryHeat > 0.65 ? 'bad' : ''
    );

    // On the ground the "orbit" is just the planet's radius; show nothing.
    const known = orbit.valid && !ship.landed;
    const clearance = planet.hasAtmosphere ? planet.atmosphereHeight : planet.terrainAmplitude;
    const ap = known ? formatDistance(orbit.apoapsisAltitude) : '—';
    const pe = known ? formatDistance(orbit.periapsisAltitude) : '—';
    const peTone = known ? (orbit.periapsisAltitude > clearance ? 'good' : 'warn') : '';
    this.apoapsis.set(ap);
    this.timeToApoapsis.set(known ? formatCountdown(orbit.timeToApoapsis) : '—');
    this.periapsis.set(pe, peTone);
    this.timeToPeriapsis.set(known ? formatCountdown(orbit.timeToPeriapsis) : '—');
    this.inclination.set(known ? `${formatNumber((orbit.inclination * 180) / Math.PI, 1)}°` : '—');
    this.summaryAp.set(ap);
    this.summaryPe.set(pe, peTone);
    this.eccentricity.set(known ? formatNumber(orbit.eccentricity, 3) : '—');
    this.period.set(known ? formatDuration(orbit.period) : '—');
    this.circularSpeed.set(formatSpeed(orbit.circularSpeed));

    const [status, tone] = !known
      ? ['NO ORBIT', '']
      : orbit.isStableOrbit
        ? ['STABLE', 'good']
        : orbit.isBound
          ? ['SUBORBITAL', 'warn']
          : ['ESCAPE', 'bad'];
    setText(this.orbitStatus, status);
    setData(this.orbitStatus, 'tone', tone);
  }

  private updateDeck({ ship, planet, jump }: GameSnapshot): void {
    const percent = (v: number): string => `${Math.round(clamp01(v) * 100)}%`;
    this.main.setLabel(percent(ship.throttle));
    this.sub.setLabel(percent(subEngineLevel(ship)));
    this.fuel.setLabel(percent(ship.fuel), ship.fuel < 0.1 ? 'bad' : ship.fuel < 0.25 ? 'warn' : '');

    for (const [mode, node] of this.sasButtons) setPressed(node, mode === ship.sasMode);
    const wheels = ship.gearMode === 'WHEELS';
    const wheelLabel = this.layout === 'wide' ? 'WHEELS' : 'TIRES';
    setText(this.gearModeButton.firstElementChild as HTMLElement, wheels ? wheelLabel : 'PADS');
    setPressed(this.gearModeButton, wheels);
    this.gearModeButton.disabled = jump.phase !== 'IDLE' || (ship.landed && ship.speed > 0);
    setPressed(this.gearButton, ship.gearDeployed);
    const moving = ship.gearProgress > 0.02 && ship.gearProgress < 0.98;
    setData(this.gearButton, 'busy', String(moving));
    setPressed(this.hoverButton, ship.hoverAssist);
    setPressed(this.lightButton, ship.spotlightOn);
    const runway = wheels && ship.landed;
    const rolling = runway && !!ship.takeoffStage;
    const action = rolling ? 'ABORT' : runway ? 'TAKEOFF' : 'LAND';
    setText(this.landButton.firstElementChild as HTMLElement, action);
    this.landButton.title = rolling ? 'Abort takeoff and brake [L]' : runway ? 'Take off on runway 09 [L]' : 'Auto-land [L]';
    setPressed(this.landButton, ship.autoLandAssist || rolling);
    this.landButton.disabled = !ship.autoLandAssist && (!planet.landable || (ship.landed && !wheels)
      || ship.takeoffStage === 'ABORT' || jump.phase !== 'IDLE');

    const { dockingPhase } = ship;
    const free = dockingPhase === 'FREE';
    const docked = dockingPhase === 'DOCKED';
    const inAtmosphere = planet.hasAtmosphere && ship.altitudeASL < planet.atmosphereHeight;
    setText(
      this.dockButton.firstElementChild as HTMLElement,
      free ? 'DOCK' : docked ? 'UNDOCK' : 'DOCKING'
    );
    setData(this.dockButton, 'phase', free ? 'free' : docked ? 'docked' : 'docking');
    setPressed(this.dockButton, !free);
    // As with landing, a manoeuvre under way can always be cancelled
    this.dockButton.disabled = jump.phase !== 'IDLE' || (free && (ship.landed || inAtmosphere));

    const unavailable = !ship.atmosphericDensity || ship.orbitAssist || jump.phase !== 'IDLE';
    this.wingButton.disabled = this.airbrakeButton.disabled = unavailable;
    setPressed(this.wingButton, ship.wingsDeployed);
    setPressed(this.airbrakeButton, ship.airbrakeDeployed);
    setData(this.wingButton, 'busy', String(ship.wingProgress > 0 && ship.wingProgress < 1));
    setData(this.airbrakeButton, 'busy', String(ship.airbrakeProgress > 0 && ship.airbrakeProgress < 1));
  }

  private updateBanner(snapshot: GameSnapshot): void {
    const { jump, ship, statusMessage } = snapshot;
    const step = jump.phase === 'IDLE' ? null : JUMP_STEPS[jump.phase];
    let text: string;
    let tone: string;
    if (step) {
      const target = jump.targetPlanetId ? getPlanetById(jump.targetPlanetId).name : '';
      text = target ? `${step.label} · ${target}` : step.label;
      tone = 'jump';
    } else if (statusMessage) {
      text = statusMessage;
      tone = 'status';
    } else {
      [text, tone] = flightPrompt(snapshot, this.touch);
    }
    // The touchdown message may already name the rating
    const score = ship.landed && !step ? ship.landingScore : null;
    const showScore = score !== null && !text.toUpperCase().includes(score.toUpperCase());
    setHidden(this.bannerScore, !showScore);
    if (showScore) {
      setText(this.bannerScore, score);
      setData(this.bannerScore, 'tone', touchdownTone(ship.lastTouchdownSpeed));
    }
    setText(this.bannerText, text);
    setData(this.banner, 'tone', tone);
    setHidden(this.banner, text === '');
  }

  private updateApproach({ ship, planet, jump }: GameSnapshot): void {
    const visible =
      planet.landable &&
      !ship.landed && !ship.takeoffStage &&
      jump.phase === 'IDLE' &&
      (ship.altitudeAGL < APPROACH_AGL_M || ship.autoLandAssist);
    if (visible && this.approach.hidden) this.foldCompactMission();
    setHidden(this.approach, !visible);
    if (!visible) return;

    const agl = ship.altitudeAGL;
    const sink = -ship.verticalSpeed;
    const drift = ship.horizontalSpeed;
    const slope = ship.terrainSlopeDeg;
    const burnAt = ship.suicideBurnAltitude;
    const pad = ship.distanceToPad;

    this.approachAgl.set(formatDistance(agl));
    // Higher up, speeds far above the touchdown limits are how it should be
    const near = agl < TOUCHDOWN_LIMITS_AGL_M;
    this.approachSink.setSpeed(ship.verticalSpeed, near ? limitTone(sink, 6, 14) : '');
    const wheels = ship.gearMode === 'WHEELS';
    const driftLabel = this.approachDrift.root.firstElementChild as HTMLElement;
    const label = wheels ? 'GND SPD' : 'DRIFT';
    if (driftLabel.textContent !== label) {
      setText(driftLabel, label);
      this.approachDrift.root.title = wheels ? 'Ground speed' : 'Horizontal speed: keep below 4 m/s';
    }
    this.approachDrift.setSpeed(drift, near && !wheels ? limitTone(drift, 4, 12) : '');
    this.approachSlope.set(
      `${formatNumber(slope)}°`,
      slope > 24 ? 'bad' : slope > 18 ? 'warn' : 'good'
    );

    const burn = sink >= 6 && agl < burnAt * 1.4;
    this.approachBurn.show(burn);
    if (burn) this.approachBurn.set(formatDistance(burnAt), agl <= burnAt * 1.1 ? 'bad' : 'warn');

    this.approachPad.show(!wheels && pad < PAD_RANGE_M);
    if (pad < ON_PAD_M) this.approachPad.set('ON PAD', 'pad');
    else this.approachPad.set(formatDistance(pad));
  }

  /** Takes the place of the landing bar, never joins it. */
  private updateDocking({ ship, station, npcShips, jump }: GameSnapshot): void {
    const visible =
      jump.phase === 'IDLE' &&
      this.approach.hidden &&
      (ship.dockingPhase !== 'FREE' || (!ship.landed && station.distanceToShip < DOCKING_RANGE_M));
    if (visible && this.docking.hidden) this.foldCompactMission();
    setHidden(this.docking, !visible);
    if (!visible) return;

    const [badge, tone] = DOCKING_BADGES[ship.dockingPhase];
    setText(this.dockingName, station.name.toUpperCase());
    setText(this.dockingBadge, badge);
    setData(this.dockingBadge, 'tone', tone);

    const docked = ship.dockingPhase === 'DOCKED';
    const speed = station.relativeSpeed;
    const limit = SHIP_CONSTANTS.DOCK_CAPTURE_SPEED;
    this.dockingDistance.set(formatDistance(station.distanceToShip));
    // Far out, closing fast is how it should be
    const near = station.distanceToShip < 150;
    this.dockingSpeed.setSpeed(speed, speed <= limit ? 'good' : near ? 'warn' : '');
    const align = docked ? 1 : clamp01(station.alignment);
    this.dockingAlign.set(`${Math.round(align * 100)}%`, align >= 0.9 ? 'good' : near ? 'warn' : '');
    this.dockingTraffic.show(npcShips.length > 0);
    this.dockingTraffic.set(String(npcShips.length));
  }

  private updateJumpBar({ jump }: GameSnapshot): void {
    const step = jump.phase === 'IDLE' ? null : JUMP_STEPS[jump.phase];
    setHidden(this.bannerBar, !step);
    setHidden(this.bannerCount, !step);
    setData(this.banner, 'charging', String(jump.phase === 'CHARGING'));
    if (!step) return;
    const elapsed = step.start + step.duration * clamp01(jump.phaseProgress);
    this.banner.style.setProperty('--level', (elapsed / step.total).toFixed(3));
    setText(this.bannerCount, `${(step.total - elapsed).toFixed(1)}s`);
  }

  private updateReticle({ cameraMode, ship, planet }: GameSnapshot): void {
    const visible = cameraMode === 'COCKPIT';
    setHidden(this.reticle, !visible);
    if (!visible) return;
    const { pitch, bank } = computeAttitude(ship, planet);
    this.reticleHorizon.style.transform = `rotate(${(-bank).toFixed(4)}rad)`;
    const degrees = Math.round((pitch * 180) / Math.PI);
    setText(this.reticlePitch, `${degrees > 0 ? '+' : ''}${formatNumber(degrees)}°`);
  }
}

const TOTAL_WORLDS = formatNumber(GALAXY_WORLDS.length);

/** Air thinner than this neither lifts the ship nor gives a useful Mach number. */
const AERO_MIN_DENSITY = 0.002;
/** Lift (g) from which the ship glides, and from which there is any to speak of. */
const GLIDE_LIFT_G = 0.25;
const SLIGHT_LIFT_G = 0.05;

/** Below this height the landing approach bar shows even without auto-land. */
const APPROACH_AGL_M = 1_800;
/** Below this height sink and drift are judged against the touchdown limits. */
const TOUCHDOWN_LIMITS_AGL_M = 340;
/** The approach bar shows the distance to Launchpad Alpha inside this range. */
const PAD_RANGE_M = 25_000;
const ON_PAD_M = 40;
/** Below these heights a descending pilot gets landing and steep-ground guidance. */
const DESCENT_PROMPT_AGL_M = 1_200;
const STEEP_GROUND_AGL_M = 250;
/** Within this distance the docking bar shows even without the docking computer. */
const DOCKING_RANGE_M = 4_500;

/** Output of the rotating sub-engines, whichever way they point. */
function subEngineLevel(ship: ShipState): number {
  return Math.max(ship.vtolThrottle, ship.subEngineThrottle);
}

/** Sets the fill of an .ah-progress bar, 0..1. */
function setLevel(bar: HTMLElement, level: number): void {
  const value = clamp01(level).toFixed(3);
  if (bar.style.getPropertyValue('--level') !== value) bar.style.setProperty('--level', value);
}

/** Drags that start on this panel do not turn the camera. */
function keepPointer(panel: HTMLElement): void {
  panel.addEventListener('pointerdown', (e) => e.stopPropagation());
}

/** Live aerodynamics; the narrow panels leave the lift state to the colour. */
function aeroReading(ship: ShipState, full: boolean): [text: string, tone: Tone] {
  if (ship.landed) return ['—', 'muted'];
  if (ship.atmosphericDensity <= AERO_MIN_DENSITY) return ['VACUUM', 'muted'];
  const aoa = Math.round(ship.aoaDeg);
  const gliding = ship.liftG >= GLIDE_LIFT_G;
  const parts = [
    `M ${formatNumber(ship.mach, ship.mach < 9.995 ? 2 : 1)}`,
    `${aoa > 0 ? '+' : ''}${formatNumber(aoa)}°`,
  ];
  if (full) parts.push(gliding ? 'GLIDE' : ship.liftG >= SLIGHT_LIFT_G ? 'LIFT' : 'NO LIFT');
  return [parts.join(' · '), ship.mach >= 1 ? 'warn' : gliding ? 'pad' : ''];
}

function limitTone(value: number, caution: number, danger: number): Tone {
  return value > danger ? 'bad' : value >= caution ? 'warn' : 'good';
}

function touchdownTone(speed: number): Tone {
  if (speed > SHIP_CONSTANTS.SAFE_LANDING_SPEED) return 'warn';
  return speed <= SHIP_CONSTANTS.PRECISION_LANDING_SPEED ? 'good' : 'pad';
}

function formatPressure(pa: number): string {
  return pa < 1000 ? `${formatNumber(pa)} Pa` : `${formatNumber(pa / 1000, 1)} kPa`;
}

/** Time to an orbit point; an escaping ship never returns to a passed one. */
function formatCountdown(s: number): string {
  return s < 0 ? '—' : formatDuration(s);
}

/** 12.4°N; the hemisphere is dropped on the line between two. */
function formatDegrees(deg: number, positive: string, negative: string): string {
  const text = formatNumber(Math.abs(deg), 1);
  return `${text}°${text === '0.0' ? '' : deg > 0 ? positive : negative}`;
}

interface ControlWords {
  /** Name of the vertical thrust control */
  lift: string;
  throttle: string;
  map: string;
  gear: string;
  autoLand: string;
  outOfFuel: string;
  /** What to do next while docked */
  docked: string;
  cancelDocking: string;
}

const KEY_WORDS: ControlWords = {
  lift: 'SPACE',
  throttle: 'throttle SHIFT/Z',
  map: 'Press M',
  gear: 'Lower gear with G',
  autoLand: 'press L',
  outOfFuel: 'Press O for a quick orbit or use LANDPAD RESET',
  docked: 'Tap UNDOCK [K] to depart, or MAP [M] to Space Jump',
  cancelDocking: 'press K',
};

const TOUCH_WORDS: ControlWords = {
  lift: 'VTOL LIFT',
  throttle: 'drag THROTTLE',
  map: 'Tap MAP',
  gear: 'Tap GEAR',
  autoLand: 'tap LAND',
  outOfFuel: 'Tap ORBIT for a quick orbit or RESET to return to the pad',
  docked: 'Tap UNDOCK to depart, or MAP to Space Jump',
  cancelDocking: 'tap DOCKING',
};

/** Contextual guidance for the current flight state, most urgent first. */
function flightPrompt(
  { ship, orbit, planet, jump, station }: GameSnapshot,
  touch: boolean
): [text: string, tone: string] {
  const { lift, throttle, map, gear, autoLand, outOfFuel, docked, cancelDocking } = touch
    ? TOUCH_WORDS
    : KEY_WORDS;
  if (ship.dockingPhase === 'DOCKED') {
    return [`Docked at ${station.name} — Propellant ${Math.round(clamp01(ship.fuel) * 100)}%. ${docked}`, 'ready'];
  }
  if (ship.takeoffStage) {
    const speed = formatSpeed(ship.horizontalSpeed);
    if (ship.takeoffStage === 'ABORT') return [`Takeoff cancelled · Braking · ${speed}`, 'warn'];
    if (ship.takeoffStage === 'CLIMB') return ['Climbing out · Gear retracts at 60 m', 'ready'];
    const phase = ship.takeoffStage === 'ROTATE' ? 'Nose up' : 'Takeoff roll';
    return [`Runway 09 · ${phase} · ${speed} · ${touch ? 'Tap ABORT' : 'B or X to abort'}`, 'ready'];
  }
  if (ship.landed) {
    if (ship.gearMode === 'WHEELS') {
      const brake = touch ? 'BRAKE' : 'B';
      if (ship.landingStage === 'ROLLOUT') {
        return [`Runway 09 · Braking automatically · Hold ${brake} for stronger braking`, 'ready'];
      }
      return [ship.speed > 0.1 ? `Taxi · Hold ${brake} to stop · Full throttle to take off`
        : touch ? 'Tap TAKEOFF for flight or ORBIT for ascent · Low throttle to taxi'
        : 'L or Z to take off · O for orbit · Low throttle to taxi', 'ready'];
    }
    if (ship.landingScore) {
      return [
        `Touchdown at ${formatSpeed(ship.lastTouchdownSpeed)}. Hold ${lift} to lift off again`,
        ship.lastTouchdownSpeed > SHIP_CONSTANTS.SAFE_LANDING_SPEED ? 'warn' : 'ready',
      ];
    }
    return [
      `Hold ${lift} for vertical liftoff, then pitch horizontal & ${throttle} to build orbit`,
      'info',
    ];
  }
  if (ship.fuel <= 0) return [`Propellant exhausted. ${outOfFuel}`, 'bad'];
  if (ship.reentryHeat > 0.65) return ['High reentry heat. Reduce speed or raise your periapsis', 'bad'];

  if (ship.orbitAssist) {
    const cancel = touch ? 'tap ORBIT' : 'press O';
    const stageText =
      ship.orbitStage === 'LAUNCH'
        ? 'Orbit Maneuver 1/4 · Ascent burn — climbing off the pad'
        : ship.orbitStage === 'GRAVITY_TURN'
          ? 'Orbit Maneuver 2/4 · Gravity turn — accelerating toward horizon'
          : ship.orbitStage === 'COAST_AP'
            ? 'Orbit Maneuver 3/4 · Coasting to apoapsis for circularization'
            : 'Orbit Maneuver 4/4 · Circularization burn — locking stable orbit';
    return [`${stageText} (${cancel} or throttle to override)`, 'ready'];
  }

  if (ship.autoLandAssist) {
    if (ship.gearMode === 'WHEELS') {
      const phase = ship.landingStage === 'FLARE' ? 'Flare'
        : ship.landingStage === 'RUNWAY' ? (ship.gearDeployed ? 'Final · Wheels down' : 'Lining up')
        : ship.landingStage === 'DEORBIT' ? 'De-orbit burn' : 'Inbound to starport';
      return [`Auto-land · Runway 09 · ${phase} (throttle/lift to override)`, 'ready'];
    }
    const stageText =
      ship.landingStage === 'DEORBIT'
        ? 'Auto-Land 1/4 · De-orbit burn — shaping descent trajectory'
        : ship.landingStage === 'TRAJECTORY'
          ? 'Auto-Land 2/4 · Trajectory descent — following curved entry path'
          : ship.landingStage === 'BRAKING'
            ? ship.airbrakeDeployed ? 'Auto-Land 3/4 · Airbrakes extended'
              : ship.wingsDeployed ? 'Auto-Land 3/4 · Wings out · Forward approach'
              : 'Auto-Land 3/4 · Forward approach and flare'
            : 'Auto-Land 4/4 · Vertical descent · Pads down';
    return [`${stageText} (throttle/lift to override)`, 'ready'];
  }

  if (ship.dockingAssist && ship.dockingPhase !== 'FREE') {
    return [
      ship.dockingPhase === 'APPROACH'
        ? `Docking Computer on final approach to ${station.name} — ${cancelDocking} to cancel`
        : `Docking Computer flying to ${station.name} — ${cancelDocking} to cancel`,
      'ready',
    ];
  }

  // Airless worlds are landed on straight from the suborbital phase
  const lowFlight = ship.flightPhase === 'ATMOSPHERIC' || ship.flightPhase === 'SUBORBITAL';
  if (lowFlight && planet.landable && ship.verticalSpeed < -2 && ship.altitudeAGL < DESCENT_PROMPT_AGL_M) {
    if (ship.altitudeAGL < STEEP_GROUND_AGL_M && ship.terrainSlopeDeg > SHIP_CONSTANTS.SAFE_LANDING_SLOPE_DEG) {
      return [
        `Ground too steep (${Math.round(ship.terrainSlopeDeg)}°). Hold ${lift} and drift to flatter terrain`,
        'warn',
      ];
    }
    const lowerGear = ship.gearDeployed ? '' : `${gear}, then `;
    const hold = ship.gearDeployed ? 'Hold' : 'hold';
    return [
      `${lowerGear}${hold} ${lift} to slow your descent, or ${autoLand} to auto-land. Touch down below ${SHIP_CONSTANTS.SAFE_LANDING_SPEED} m/s`,
      -ship.verticalSpeed > SHIP_CONSTANTS.SAFE_LANDING_SPEED ? 'warn' : 'info',
    ];
  }

  const clears = planet.hasAtmosphere ? 'atmosphere' : 'terrain';
  switch (ship.flightPhase) {
    case 'ORBIT':
      if (!orbit.isStableOrbit) return [`Burn PROGRADE at apoapsis until PE clears the ${clears}`, 'warn'];
      if (jump.blockedReason) return [`Stable orbit achieved! Jump Drive: ${jump.blockedReason}`, 'ready'];
      return [
        planet.landable
          ? `Stable orbit! Steer & ${throttle} to reshape orbit, burn RETRO to land, or ${map} to Space Jump`
          : `Stable orbit! Steer & ${throttle} to reshape orbit, or ${map} to Space Jump. No landable surface`,
        'ready',
      ];
    case 'SUBORBITAL':
      return [`Pitch toward horizon & burn PROGRADE until PE > ${clears}`, 'warn'];
    case 'ESCAPE':
      return [`Escape trajectory. Burn RETROGRADE to be captured, or ${touch ? 'tap MAP' : 'press M'} to jump`, 'warn'];
    case 'ATMOSPHERIC': {
      if (!planet.landable && ship.verticalSpeed < -5) {
        return ['No surface below. Pitch up & throttle to climb back to orbit', 'bad'];
      }
      return [`Climb, then pitch toward the horizon & ${throttle} to build orbital speed`, 'info'];
    }
    default:
      return ['', ''];
  }
}
