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
  onSetTimeWarpDelta: (delta: number) => void;
  onQuickOrbit: () => void;
  onResetSurface: () => void;
  onToggleMute: () => void;
}

type Tone = '' | 'good' | 'warn' | 'bad';

const SAS_OPTIONS: ReadonlyArray<{ mode: SASMode; label: string; title: string }> = [
  { mode: 'OFF', label: 'OFF', title: 'SAS off: free rotation [1]' },
  { mode: 'STAB', label: 'STAB', title: 'Hold current attitude [2]' },
  { mode: 'PROGRADE', label: 'PRO', title: 'Point along velocity [3]' },
  { mode: 'RETROGRADE', label: 'RETRO', title: 'Point against velocity [4]' },
  { mode: 'RADIAL_OUT', label: 'RAD+', title: 'Point away from the planet [5]' },
  { mode: 'SURFACE_LEVEL', label: 'LEVEL', title: 'Level with the horizon [6]' },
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
  ['T or 1–6', 'SAS mode'],
  [', / .', 'Time warp'],
  ['O', 'Quick orbit'],
  ['C / M', 'Camera / galaxy map'],
  ['Drag / wheel', 'Orbit / zoom camera'],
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
const NAVBALL_PX = 152;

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

class Gauge {
  private readonly fill: HTMLElement;
  private readonly value: HTMLElement | null;
  private last = -1;

  constructor(parent: Element, label: string, kind: string, private readonly vertical: boolean) {
    const root = el('div', `ah-gauge ah-gauge--${kind}${vertical ? ' ah-gauge--vertical' : ''}`, parent);
    el('span', 'ah-label', root, label);
    this.fill = el('i', '', el('div', 'ah-gauge-track', root));
    this.value = el('span', 'ah-value', root);
  }

  setLevel(level: number): void {
    const v = Math.round(clamp01(level) * 1000) / 1000;
    if (v === this.last) return;
    this.last = v;
    this.fill.style.transform = this.vertical ? `scaleY(${v})` : `scaleX(${v})`;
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

  // Assigned by the build* methods called from the constructor
  private planetName!: HTMLElement;
  private planetMeta!: HTMLElement;
  private biomeDot!: HTMLElement;
  private phaseBadge!: HTMLElement;
  private warpDown!: HTMLButtonElement;
  private warpUp!: HTMLButtonElement;
  private warpValue!: HTMLElement;
  private cameraButton!: HTMLElement;
  private orbitButton!: HTMLButtonElement;
  private resetButton!: HTMLButtonElement;
  private muteButton!: HTMLElement;

  private banner!: HTMLElement;
  private bannerText!: HTMLElement;
  private bannerCount!: HTMLElement;
  private bannerBar!: HTMLElement;
  private bannerFill!: HTMLElement;

  private agl!: Readout;
  private asl!: Readout;
  private speed!: Readout;
  private verticalSpeed!: Readout;
  private horizontalSpeed!: Readout;
  private density!: Readout;
  private heat!: Gauge;
  private apoapsis!: Readout;
  private periapsis!: Readout;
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

  private reticle!: HTMLElement;
  private reticleHorizon!: HTMLElement;
  private reticlePitch!: HTMLElement;

  constructor(container: HTMLElement, private readonly actions: HudActions) {
    this.root = el('div', 'ah-hud', container);
    this.buildReticle();
    this.buildTopBar();
    this.buildBanner();
    this.buildTelemetry();
    this.buildDeck();
    this.buildLegend();
    this.applyScale();
    window.addEventListener('resize', this.applyScale, { signal: this.listeners.signal });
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
    this.keyButton(nav, 'GALAXY MAP', 'M', 'Open the galaxy map', () => this.actions.onToggleGalaxyMap())
      .classList.add('ah-btn--primary');
    this.cameraButton = this.keyButton(nav, 'CAM: CHASE', 'C', 'Switch camera', () => this.actions.onCycleCamera());
    this.orbitButton = this.keyButton(nav, 'QUICK ORBIT', 'O', 'Place the ship in a safe orbit', () => this.actions.onQuickOrbit());
    this.resetButton = button('ah-btn', nav, 'LANDPAD RESET', 'Return the ship to the landing pad', () =>
      this.actions.onResetSurface()
    );
    this.muteButton = button('ah-btn', nav, 'AUDIO', 'Mute or unmute audio', () =>
      this.actions.onToggleMute()
    );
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

  private buildBanner(): void {
    this.banner = el('div', 'ah-panel ah-banner', this.root);
    const line = el('div', 'ah-banner-line', this.banner);
    this.bannerText = el('span', '', line);
    this.bannerText.setAttribute('role', 'status');
    this.bannerCount = el('span', 'ah-value', line);
    this.bannerBar = el('div', 'ah-banner-bar', this.banner);
    this.bannerFill = el('i', '', this.bannerBar);
    this.bannerBar.hidden = true;
  }

  private buildTelemetry(): void {
    const panel = el('section', 'ah-panel ah-telemetry', this.root);
    panel.setAttribute('aria-label', 'Flight telemetry');

    el('h2', 'ah-heading', panel, 'Flight');
    this.agl = new Readout(panel, 'ALT AGL', 'Height above the terrain below', true);
    this.speed = new Readout(panel, 'SPEED', 'Total speed', true);
    this.asl = new Readout(panel, 'ALT ASL', 'Height above mean surface radius');
    this.verticalSpeed = new Readout(panel, 'V/S', 'Vertical speed');
    this.horizontalSpeed = new Readout(panel, 'H/S', 'Horizontal speed');
    this.density = new Readout(panel, 'ATMO', 'Atmospheric density');
    this.heat = new Gauge(panel, 'HEAT', 'heat', false);

    const heading = el('h2', 'ah-heading', panel, 'Orbit');
    this.orbitStatus = el('span', 'ah-orbit-status', heading);
    this.apoapsis = new Readout(panel, 'AP', 'Apoapsis: highest point of the orbit');
    this.periapsis = new Readout(panel, 'PE', 'Periapsis: lowest point of the orbit');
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
  }

  private buildLegend(): void {
    const legend = el('aside', 'ah-legend', this.root);
    const panel = el('dl', 'ah-panel ah-legend-panel', legend);
    panel.id = 'ah-controls-legend';
    panel.hidden = true;
    for (const [keys, action] of CONTROLS) {
      el('dt', '', panel, keys);
      el('dd', '', panel, action);
    }
    const toggle = button('ah-btn ah-legend-toggle', legend, '? CONTROLS', 'Show or hide flight controls', () => {
      panel.hidden = !panel.hidden;
      toggle.setAttribute('aria-expanded', String(!panel.hidden));
    });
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

  private readonly applyScale = (): void => {
    const scale = uiScale();
    this.root.style.fontSize = `${BASE_FONT_PX * scale}px`;
    this.navball.setDisplaySize(Math.round(NAVBALL_PX * scale));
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
    setText(this.cameraButton.firstElementChild as HTMLElement, `CAM: ${camera}`);
    const jumping = jump.phase !== 'IDLE';
    this.orbitButton.disabled = jumping;
    this.resetButton.disabled = jumping || !planet.landable;
    setText(this.muteButton, audioMuted ? 'AUDIO OFF' : 'AUDIO ON');
    setPressed(this.muteButton, !audioMuted);
  }

  private updateTelemetry({ ship, orbit, planet }: GameSnapshot): void {
    const fastDescent =
      !ship.landed &&
      ship.altitudeAGL < 300 &&
      ship.verticalSpeed < -SHIP_CONSTANTS.SAFE_LANDING_SPEED;

    this.agl.set(formatDistance(ship.altitudeAGL), fastDescent ? 'bad' : '');
    this.asl.set(formatDistance(ship.altitudeASL));
    this.speed.set(formatSpeed(ship.speed));
    this.verticalSpeed.set(formatSpeed(ship.verticalSpeed), fastDescent ? 'bad' : '');
    this.horizontalSpeed.set(formatSpeed(ship.horizontalSpeed));
    this.density.set(
      ship.atmosphericDensity > 0.0005
        ? `${formatNumber(ship.atmosphericDensity, 3)} kg/m³`
        : 'VACUUM'
    );
    this.heat.setLabel(
      `${Math.round(clamp01(ship.reentryHeat) * 100)}%`,
      ship.reentryHeat > 0.65 ? 'bad' : ''
    );

    // On the ground the "orbit" is just the planet's radius; show nothing.
    const known = orbit.valid && !ship.landed;
    const clearance = planet.hasAtmosphere ? planet.atmosphereHeight : planet.terrainAmplitude;
    this.apoapsis.set(known ? formatDistance(orbit.apoapsisAltitude) : '—');
    this.periapsis.set(
      known ? formatDistance(orbit.periapsisAltitude) : '—',
      known ? (orbit.periapsisAltitude > clearance ? 'good' : 'warn') : ''
    );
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

  private updateDeck({ ship }: GameSnapshot): void {
    const percent = (v: number): string => `${Math.round(clamp01(v) * 100)}%`;
    this.main.setLabel(percent(ship.throttle));
    this.vtol.setLabel(percent(ship.vtolThrottle));
    this.fuel.setLabel(percent(ship.fuel), ship.fuel < 0.1 ? 'bad' : ship.fuel < 0.25 ? 'warn' : '');

    for (const [mode, node] of this.sasButtons) setPressed(node, mode === ship.sasMode);
    setPressed(this.gearButton, ship.gearDeployed);
    const moving = ship.gearProgress > 0.02 && ship.gearProgress < 0.98;
    setData(this.gearButton, 'busy', String(moving));
    setPressed(this.hoverButton, ship.hoverAssist);
  }

  private updateBanner(snapshot: GameSnapshot): void {
    const { jump, statusMessage } = snapshot;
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
      [text, tone] = flightPrompt(snapshot);
    }
    setText(this.bannerText, text);
    setData(this.banner, 'tone', tone);
    setHidden(this.banner, text === '');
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

/** Contextual guidance for the current flight state, most urgent first. */
function flightPrompt({ ship, orbit, planet, jump }: GameSnapshot): [text: string, tone: string] {
  if (ship.landed) {
    return [
      'Hold SPACE for vertical liftoff, then pitch horizontal & throttle SHIFT/Z to build orbit',
      'info',
    ];
  }
  if (ship.fuel <= 0) return ['Propellant exhausted. Press O for a quick orbit or use LANDPAD RESET', 'bad'];
  if (ship.reentryHeat > 0.65) return ['High reentry heat. Reduce speed or raise your periapsis', 'bad'];

  const clears = planet.hasAtmosphere ? 'atmosphere' : 'terrain';
  switch (ship.flightPhase) {
    case 'ORBIT':
      if (!orbit.isStableOrbit) return [`Burn PROGRADE at apoapsis until PE clears the ${clears}`, 'warn'];
      if (jump.blockedReason) return [`Stable orbit achieved! Jump Drive: ${jump.blockedReason}`, 'ready'];
      return [
        planet.landable
          ? 'Stable orbit achieved! Press M to open Galaxy Map & Space Jump, or burn RETROGRADE to de-orbit & land'
          : 'Stable orbit achieved! Press M to open Galaxy Map & Space Jump. This world has no surface to land on',
        'ready',
      ];
    case 'SUBORBITAL':
      return [`Pitch toward horizon & burn PROGRADE until PE > ${clears}`, 'warn'];
    case 'ESCAPE':
      return ['Escape trajectory. Burn RETROGRADE to be captured, or press M to jump', 'warn'];
    case 'ATMOSPHERIC': {
      if (!planet.landable && ship.verticalSpeed < -5) {
        return ['No surface below. Pitch up & throttle to climb back to orbit', 'bad'];
      }
      const descending = ship.verticalSpeed < -2 && ship.altitudeAGL < 400;
      if (descending) {
        const gear = ship.gearDeployed ? '' : 'Lower gear with G, then ';
        const hold = ship.gearDeployed ? 'Hold' : 'hold';
        return [
          `${gear}${hold} SPACE to slow your descent. Touch down below ${SHIP_CONSTANTS.SAFE_LANDING_SPEED} m/s`,
          -ship.verticalSpeed > SHIP_CONSTANTS.SAFE_LANDING_SPEED ? 'warn' : 'info',
        ];
      }
      return ['Climb, then pitch toward the horizon & throttle SHIFT/Z to build orbital speed', 'info'];
    }
    default:
      return ['', ''];
  }
}
