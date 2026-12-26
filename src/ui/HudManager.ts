import './ui.css';
import { PHYSICS_CONSTANTS, SHIP_CONSTANTS } from '../core/constants.ts';
import type {
  CameraMode,
  FlightPhase,
  GameSnapshot,
  JumpPhase,
  SASMode,
} from '../core/types.ts';
import { getPlanetById } from '../data/galaxy.ts';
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
  onToggleHover: () => void;
  onToggleAutoLand?: () => void;
  onSetTimeWarpDelta: (delta: number) => void;
  onQuickOrbit: () => void;
  onResetSurface: () => void;
  onToggleMute: () => void;
  /** Adds a TOUCH button that shows or hides the on-screen flight controls. */
  onToggleTouchControls?: () => void;
}

type Tone = '' | 'good' | 'warn' | 'bad' | 'pad';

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
  ['G / H', 'Gear / hover assist'],
  ['L', 'Auto-Land Assist'],
  ['1–9', 'SAS modes (incl. Normal/Radial)'],
  ['T', 'Next SAS mode'],
  [', / .', 'Time warp'],
  ['O', 'Quick orbit'],
  ['C / M', 'Camera / galaxy map'],
  ['Drag / wheel', 'Orbit / zoom camera'],
];

const TOUCH_CONTROLS: ReadonlyArray<[control: string, action: string]> = [
  ['Stick ↑ / ↓', 'Nose down / up'],
  ['Stick ← / →', 'Yaw left / right'],
  ['ROLL', 'Hold to roll'],
  ['THROTTLE', 'Drag, or tap MAX / 0%'],
  ['VTOL LIFT', 'Hold for vertical thrust'],
  ['DESC', 'Hold for vertical descent'],
  ['LAND', 'Auto-Land Assist'],
  ['NRM / RAD', 'SAS: orbit normal / radial'],
  ['Drag view', 'Orbit camera'],
  ['Pinch view', 'Zoom camera'],
];

const JUMP_TIMELINE: ReadonlyArray<{ phase: JumpPhase; duration: number; label: string }> = [
  { phase: 'CHARGING', duration: PHYSICS_CONSTANTS.JUMP_CHARGE_DURATION, label: 'Charging jump drive' },
  { phase: 'JUMPING', duration: PHYSICS_CONSTANTS.JUMP_TUNNEL_DURATION, label: 'In transit' },
  { phase: 'ARRIVING', duration: PHYSICS_CONSTANTS.JUMP_ARRIVE_DURATION, label: 'Arriving' },
];
const JUMP_TOTAL = JUMP_TIMELINE.reduce((sum, step) => sum + step.duration, 0);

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

const PHASE_TONES: Record<FlightPhase, string> = {
  LANDED: 'ready',
  ATMOSPHERIC: 'info',
  SUBORBITAL: 'warn',
  ORBIT: 'ready',
  ESCAPE: 'bad',
  JUMPING: 'info',
};

class Readout {
  private readonly value: HTMLElement;

  constructor(parent: Element, label: string, title: string, large = false) {
    const row = el('div', large ? 'ah-row ah-row--large' : 'ah-row', parent);
    row.title = title;
    el('span', 'ah-label', row, label);
    this.value = el('span', 'ah-value', row, '—');
  }

  set(text: string, tone: Tone = ''): void {
    setText(this.value, text);
    setData(this.value, 'tone', tone);
  }
}

/** One safety reading of the landing approach bar. */
class Pill {
  private readonly root: HTMLElement;
  private readonly value: HTMLElement;

  constructor(parent: Element, label: string, title: string, unit = '') {
    this.root = el('div', 'ah-approach-pill', parent);
    this.root.title = title;
    el('span', 'ah-label', this.root, label);
    const line = el('span', 'ah-value', this.root);
    this.value = el('span', '', line);
    if (unit) el('small', '', line, unit);
  }

  set(text: string, tone: Tone = ''): void {
    setText(this.value, text);
    setData(this.root, 'tone', tone);
  }

  show(visible: boolean): void {
    setHidden(this.root, !visible);
  }
}

class Gauge {
  private readonly fill: HTMLElement;
  private readonly value: HTMLElement | null;
  private last = -1;

  constructor(parent: Element, label: string, kind: string, vertical: boolean) {
    const root = el('div', `ah-gauge ah-gauge--${kind}${vertical ? ' ah-gauge--vertical' : ''}`, parent);
    el('span', 'ah-label', root, label);
    this.fill = el('i', '', el('div', 'ah-gauge-track', root));
    this.value = el('span', 'ah-value', root);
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

export class HudManager {
  private readonly root: HTMLElement;
  private readonly listeners = new AbortController();
  private readonly navball = new NavballCanvas(NAVBALL_PX);
  private lastTextUpdate = -Infinity;
  private lastPlanetId = '';
  private layout: Layout = 'wide';
  private touch = false;
  private telemetryOpen = false;

  // Assigned by the build* methods called from the constructor
  private planetName!: HTMLElement;
  private planetMeta!: HTMLElement;
  private biomeDot!: HTMLElement;
  private phaseBadge!: HTMLElement;
  private warpDown!: HTMLButtonElement;
  private warpUp!: HTMLButtonElement;
  private warpValue!: HTMLElement;
  private mapButton!: HTMLButtonElement;
  private cameraButton!: HTMLButtonElement;
  private orbitButton!: HTMLButtonElement;
  private resetButton!: HTMLButtonElement;
  private muteButton!: HTMLElement;
  private telemetryButton!: HTMLButtonElement;
  private touchButton: HTMLButtonElement | null = null;

  private banner!: HTMLElement;
  private bannerScore!: HTMLElement;
  private bannerText!: HTMLElement;
  private bannerCount!: HTMLElement;
  private bannerBar!: HTMLElement;
  private bannerFill!: HTMLElement;

  private approach!: HTMLElement;
  private approachAgl!: Pill;
  private approachSink!: Pill;
  private approachDrift!: Pill;
  private approachSlope!: Pill;
  private approachBurn!: Pill;
  private approachPad!: Pill;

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
  private vtol!: Gauge;
  private fuel!: Gauge;
  private readonly sasButtons = new Map<SASMode, HTMLButtonElement>();
  private gearButton!: HTMLElement;
  private hoverButton!: HTMLElement;
  private landButton!: HTMLButtonElement;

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
    this.buildDeck();
    this.buildLegend();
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
    if (this.touchButton) setPressed(this.touchButton, touch);
    this.applyLayout();
  }

  update(snapshot: GameSnapshot): void {
    setData(this.root, 'covered', String(snapshot.galaxyMapOpen));
    if (snapshot.galaxyMapOpen) return;

    const { ship, planet } = snapshot;
    this.navball.render(ship, planet);
    this.main.setLevel(ship.throttle);
    this.vtol.setLevel(ship.vtolThrottle);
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
  }

  dispose(): void {
    this.listeners.abort();
    this.root.remove();
  }

  // ---------------------------------------------------------------- build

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
    this.cameraButton = this.keyButton(nav, 'CAM: CHASE', 'C', 'Switch camera', () => this.actions.onCycleCamera());
    this.orbitButton = this.keyButton(nav, 'QUICK ORBIT', 'O', 'Place the ship in a safe orbit', () => this.actions.onQuickOrbit());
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

  /** Top centre column: the message banner, then the landing approach bar. */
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
    this.bannerFill = el('i', '', this.bannerBar);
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
    this.deltaV = new Readout(panel, 'ΔV', 'Speed change left in the propellant');
    this.atmosphere = new Readout(panel, 'ATMO / Q', 'Air density in kg/m³ (full panel only) and dynamic pressure');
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
    deck.setAttribute('aria-label', 'Flight deck');

    const gauges = el('div', 'ah-gauges', deck);
    this.main = new Gauge(gauges, 'MAIN', 'main', true);
    this.vtol = new Gauge(gauges, 'VTOL', 'vtol', true);
    this.fuel = new Gauge(gauges, 'FUEL', 'fuel', true);

    deck.appendChild(this.navball.element);

    const controls = el('div', 'ah-deck-controls', deck);
    el('span', 'ah-label', controls, 'SAS MODE');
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
    this.landButton = this.keyButton(toggles, 'LAND', 'L', 'Auto-Land Assist', () => this.actions.onToggleAutoLand?.());
    this.landButton.classList.add('ah-btn--land');
  }

  private buildLegend(): void {
    const legend = el('aside', 'ah-legend', this.root);
    const panel = el('dl', 'ah-panel ah-legend-panel', legend);
    panel.id = 'ah-controls-legend';
    panel.hidden = true;
    for (const [rows, kind] of [
      [CONTROLS, 'ah-keys-help'],
      [TOUCH_CONTROLS, 'ah-touch-help'],
    ] as const) {
      for (const [control, action] of rows) {
        el('dt', kind, panel, control);
        el('dd', kind, panel, action);
      }
    }
    const toggle = button('ah-btn ah-legend-toggle', legend, '?', 'Show or hide flight controls', () => {
      panel.hidden = !panel.hidden;
      toggle.setAttribute('aria-expanded', String(!panel.hidden));
    });
    el('span', 'ah-legend-word', toggle, 'CONTROLS');
    toggle.setAttribute('aria-label', 'Flight controls help');
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-controls', panel.id);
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
  }

  private readonly applyLayout = (): void => {
    this.layout = currentLayout(this.touch);
    setData(this.root, 'layout', this.layout);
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

    setText(this.mapButton.firstElementChild as HTMLElement, compact ? 'MAP' : 'GALAXY MAP');
    setText(this.orbitButton.firstElementChild as HTMLElement, compact ? 'ORBIT' : 'QUICK ORBIT');
    setText(this.resetButton, compact ? 'RESET' : 'LANDPAD RESET');
    this.lastTextUpdate = -Infinity;
  };

  // --------------------------------------------------------------- update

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
    this.orbitButton.disabled = jumping;
    this.resetButton.disabled = jumping || !planet.landable;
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
      `${formatNumber(ship.orbitalDeltaV)} m/s`,
      ship.fuel < 0.1 ? 'bad' : ship.fuel < 0.25 ? 'warn' : ''
    );
    const pressure = formatPressure(ship.dynamicPressure);
    this.atmosphere.set(
      ship.atmosphericDensity <= 0.0005
        ? 'VACUUM'
        : this.layout === 'wide'
          ? `${formatNumber(ship.atmosphericDensity, 3)} · ${pressure}`
          : pressure
    );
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
    this.vtol.setLabel(percent(ship.vtolThrottle));
    this.fuel.setLabel(percent(ship.fuel), ship.fuel < 0.1 ? 'bad' : ship.fuel < 0.25 ? 'warn' : '');

    for (const [mode, node] of this.sasButtons) setPressed(node, mode === ship.sasMode);
    setPressed(this.gearButton, ship.gearDeployed);
    const moving = ship.gearProgress > 0.02 && ship.gearProgress < 0.98;
    setData(this.gearButton, 'busy', String(moving));
    setPressed(this.hoverButton, ship.hoverAssist);
    setPressed(this.landButton, ship.autoLandAssist);
    // An engaged computer can always be switched off
    this.landButton.disabled =
      !ship.autoLandAssist && (!planet.landable || ship.landed || jump.phase !== 'IDLE');
  }

  private updateBanner(snapshot: GameSnapshot): void {
    const { jump, ship, statusMessage } = snapshot;
    const step = JUMP_TIMELINE.find((s) => s.phase === jump.phase);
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
      !ship.landed &&
      jump.phase === 'IDLE' &&
      (ship.altitudeAGL < APPROACH_AGL_M || ship.autoLandAssist);
    setHidden(this.approach, !visible);
    if (!visible) return;

    const agl = ship.altitudeAGL;
    const sink = -ship.verticalSpeed;
    const drift = ship.horizontalSpeed;
    const slope = ship.terrainSlopeDeg;
    const burnAt = ship.suicideBurnAltitude;
    const pad = ship.distanceToPad;

    this.approachAgl.set(formatDistance(agl));
    this.approachSink.set(formatNumber(ship.verticalSpeed, 1), limitTone(sink, 6, 14));
    this.approachDrift.set(formatNumber(drift, 1), limitTone(drift, 4, 12));
    this.approachSlope.set(
      `${formatNumber(slope)}°`,
      slope > 24 ? 'bad' : slope > 18 ? 'warn' : 'good'
    );

    const burn = sink >= 6 && agl < burnAt * 1.4;
    this.approachBurn.show(burn);
    if (burn) this.approachBurn.set(formatDistance(burnAt), agl <= burnAt * 1.1 ? 'bad' : 'warn');

    this.approachPad.show(pad < 2500);
    if (pad < 35) this.approachPad.set('ON PAD', 'pad');
    else this.approachPad.set(formatDistance(pad));
  }

  private updateJumpBar({ jump }: GameSnapshot): void {
    const index = JUMP_TIMELINE.findIndex((s) => s.phase === jump.phase);
    setHidden(this.bannerBar, index < 0);
    setHidden(this.bannerCount, index < 0);
    if (index < 0) return;
    const elapsed =
      JUMP_TIMELINE.slice(0, index).reduce((sum, s) => sum + s.duration, 0) +
      JUMP_TIMELINE[index].duration * clamp01(jump.phaseProgress);
    this.bannerFill.style.transform = `scaleX(${(elapsed / JUMP_TOTAL).toFixed(3)})`;
    setText(this.bannerCount, `${(JUMP_TOTAL - elapsed).toFixed(1)}s`);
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

/** Below this height the landing approach bar shows even without auto-land. */
const APPROACH_AGL_M = 340;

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

interface ControlWords {
  /** Name of the vertical thrust control */
  lift: string;
  throttle: string;
  map: string;
  gear: string;
  autoLand: string;
  outOfFuel: string;
}

const KEY_WORDS: ControlWords = {
  lift: 'SPACE',
  throttle: 'throttle SHIFT/Z',
  map: 'Press M',
  gear: 'Lower gear with G',
  autoLand: 'press L',
  outOfFuel: 'Press O for a quick orbit or use LANDPAD RESET',
};

const TOUCH_WORDS: ControlWords = {
  lift: 'VTOL LIFT',
  throttle: 'drag THROTTLE',
  map: 'Tap MAP',
  gear: 'Tap GEAR',
  autoLand: 'tap LAND',
  outOfFuel: 'Tap ORBIT for a quick orbit or RESET to return to the pad',
};

/** Contextual guidance for the current flight state, most urgent first. */
function flightPrompt(
  { ship, orbit, planet, jump }: GameSnapshot,
  touch: boolean
): [text: string, tone: string] {
  const { lift, throttle, map, gear, autoLand, outOfFuel } = touch ? TOUCH_WORDS : KEY_WORDS;
  if (ship.landed) {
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

  if (ship.autoLandAssist) {
    return [
      'Auto-Land Computer active — killing drift & descending to surface (throttle/lift to override)',
      'ready',
    ];
  }

  // Airless worlds are landed on straight from the suborbital phase
  const lowFlight = ship.flightPhase === 'ATMOSPHERIC' || ship.flightPhase === 'SUBORBITAL';
  if (lowFlight && planet.landable && ship.verticalSpeed < -2 && ship.altitudeAGL < 400) {
    if (ship.altitudeAGL < 150 && ship.terrainSlopeDeg > SHIP_CONSTANTS.SAFE_LANDING_SLOPE_DEG) {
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
