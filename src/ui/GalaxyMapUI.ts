import './ui.css';
import { PHYSICS_CONSTANTS } from '../core/constants.ts';
import type { BiomeType, GameSnapshot, PlanetDef, StarSystemDef } from '../core/types.ts';
import { getSystemById } from '../data/galaxy.ts';
import { BIOME_INFO } from './biomes.ts';
import {
  button,
  clamp,
  el,
  formatDistance,
  formatNumber,
  formatSpeed,
  setData,
  setHidden,
  setPressed,
  setText,
  uiScale,
} from './dom.ts';
import { GalaxyCanvas } from './GalaxyCanvas.ts';
import { drawPlanetPreview, seededRandom } from './planetPreview.ts';

export interface GalaxyMapCallbacks {
  onClose: () => void;
  onJumpToPlanet: (planetId: string) => void;
  onQuickOrbitAndJump: (planetId: string) => void;
}

/** The solar system around the ship, or the whole galaxy */
export type AtlasMode = 'system' | 'galaxy';

/** On narrow screens the star map and the world list share the space above the dossier. */
type Tab = 'map' | 'worlds';

type Filter = 'all' | 'featured' | 'visited' | BiomeType;

const FILTERS: ReadonlyArray<{ id: Filter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'featured', label: 'Featured' },
  { id: 'visited', label: 'Visited' },
  ...(
    ['temperate', 'oceanic', 'volcanic', 'ice', 'desert', 'jungle', 'crystal', 'toxic', 'barren', 'gas_giant'] as const
  ).map((id) => ({ id, label: BIOME_INFO[id].label })),
];

const BASE_FONT_PX = 14;
const ROW_PX = 46;
/** Smallest comfortable row for a fingertip */
const TOUCH_ROW_PX = 44;
const OVERSCAN = 4;

/** Down arrow onto a surface / a body with an orbit around it */
const LANDABLE_ICON = 'M8 2v7M5 6.5 8 9.5l3-3M3 13h10';
const ORBITAL_ICON = 'M5.5 8a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0M1.5 8a6.5 2.6 0 1 0 13 0 6.5 2.6 0 1 0-13 0';

function createIcon(parent: Element): { svg: SVGSVGElement; path: SVGPathElement } {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('role', 'img');
  const path = document.createElementNS(ns, 'path');
  svg.appendChild(path);
  parent.appendChild(svg);
  return { svg, path };
}

/** How far the pilot has got with a world */
type Discovery = 'landed' | 'visited' | '';

interface Row {
  root: HTMLButtonElement;
  dot: HTMLElement;
  name: HTMLElement;
  meta: HTMLElement;
  target: HTMLElement;
  tag: HTMLElement;
  discovery: HTMLElement;
  discoveryText: HTMLElement;
  landing: HTMLElement;
  icon: ReturnType<typeof createIcon>;
}

export class GalaxyMapUI {
  private readonly root: HTMLElement;
  private readonly listeners = new AbortController();
  private readonly searchIndex: ReadonlyMap<PlanetDef, string>;
  private open = false;
  private scale = 1;
  private readonly touch = window.matchMedia('(pointer: coarse)').matches;
  private readonly tabButtons = new Map<Tab, HTMLButtonElement>();

  private mode: AtlasMode = 'galaxy';
  private readonly modeButtons = new Map<AtlasMode, HTMLButtonElement>();
  private system: StarSystemDef | null = null;

  private filter: Filter = 'all';
  private results: readonly PlanetDef[];
  private selected: PlanetDef | null = null;
  private current: PlanetDef | null = null;
  private snapshot: GameSnapshot | null = null;
  private visited: ReadonlySet<string> = new Set();
  private landed: ReadonlySet<string> = new Set();
  /** World of the active mission */
  private target: PlanetDef | null = null;

  // Assigned by the build* methods called from the constructor
  private discovered!: HTMLElement;
  private landedCount!: HTMLElement;
  private discoveryBar!: HTMLElement;
  private targetRing!: HTMLElement;
  private targetRingLabel!: HTMLElement;
  private search!: HTMLInputElement;
  private readonly filterButtons = new Map<Filter, HTMLButtonElement>();
  private resultCount!: HTMLElement;
  private list!: HTMLElement;
  private listSpacer!: HTMLElement;
  private readonly rows: Row[] = [];
  private heading!: HTMLElement;
  private eyebrow!: HTMLElement;
  private map!: GalaxyCanvas;
  private orrery!: SystemOrrery;
  private dossier!: HTMLElement;
  private preview!: HTMLCanvasElement;
  private name!: HTMLElement;
  private meta!: HTMLElement;
  private biomeBadge!: HTMLElement;
  private landingBadge!: HTMLElement;
  private visitedBadge!: HTMLElement;
  private landedBadge!: HTMLElement;
  private targetBadge!: HTMLElement;
  private description!: HTMLElement;
  private radius!: HTMLElement;
  private gravity!: HTMLElement;
  private atmosphere!: HTMLElement;
  private orbitSpeed!: HTMLElement;
  private rule!: HTMLElement;
  private jumpButton!: HTMLButtonElement;
  private autoButton!: HTMLButtonElement;
  private readonly dossierObserver: ResizeObserver;

  constructor(
    container: HTMLElement,
    private readonly worlds: readonly PlanetDef[],
    private readonly callbacks: GalaxyMapCallbacks
  ) {
    this.results = worlds;
    this.searchIndex = new Map(
      worlds.map((w) => [w, `${w.name}\n${w.designation}\n${w.sector}`.toLowerCase()])
    );

    this.root = el('div', 'ah-atlas', container);
    this.root.hidden = true;
    this.root.tabIndex = -1;
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-modal', 'true');
    this.root.setAttribute('aria-label', 'Galaxy Map');

    this.buildHeader();
    const body = el('div', 'ah-atlas-body', this.root);
    this.buildSidebar(body);
    this.buildMap(body);
    this.setTab('map');
    this.applyMode();

    this.dossierObserver = new ResizeObserver(() => this.updateInset());
    this.dossierObserver.observe(this.dossier);
    window.addEventListener('resize', this.layout, { signal: this.listeners.signal });
  }

  setOpen(open: boolean, snapshot?: GameSnapshot): void {
    if (snapshot) this.applySnapshot(snapshot);
    if (open === this.open) return;
    this.open = open;
    this.root.hidden = !open;

    if (!open) {
      this.map.stop();
      this.orrery.stop();
      // Keyboard focus left in the search box would swallow the flight keys
      const active = document.activeElement;
      if (active instanceof HTMLElement && this.root.contains(active)) active.blur();
      return;
    }

    this.layout();
    this.select(this.selected ?? this.current ?? this.worlds[0]);
    this.applyMode();
    this.scrollToSelected();
    this.placeTargetRing();
    this.root.focus({ preventScroll: true });
  }

  /** Switches between the solar system and the galaxy. Works before and after opening. */
  setMode(mode: AtlasMode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    this.applyMode();
    this.list.scrollTop = 0;
    this.scrollToSelected();
  }

  getMode(): AtlasMode {
    return this.mode;
  }

  /** Selects a world and flies the map to it. Works before and after opening. */
  focusPlanet(planetId: string): void {
    const planet = this.worlds.find((w) => w.id === planetId);
    if (!planet) return;
    // The solar system map only shows its own worlds
    if (this.mode === 'system' && this.system?.id !== planet.systemId) this.setMode('galaxy');
    if (this.mode === 'galaxy' && !this.results.includes(planet)) {
      // The search or filter from last time would hide the world in the list
      this.search.value = '';
      this.filter = 'all';
      this.applyFilter();
    }
    this.setTab('map');
    this.select(planet);
    this.scrollToSelected();
    this.focusView(planet);
  }

  isOpen(): boolean {
    return this.open;
  }

  update(snapshot: GameSnapshot): void {
    if (this.open) this.applySnapshot(snapshot);
  }

  dispose(): void {
    this.listeners.abort();
    this.dossierObserver.disconnect();
    this.map.dispose();
    this.orrery.dispose();
    this.root.remove();
  }

  // ---------------------------------------------------------------- build

  private buildHeader(): void {
    const header = el('header', 'ah-atlas-header', this.root);
    const titles = el('div', 'ah-atlas-titles', header);
    this.eyebrow = el('span', 'ah-label ah-eyebrow', titles);
    this.heading = el('h1', '', titles);

    const modes = el('div', 'ah-modes', header);
    modes.setAttribute('role', 'group');
    modes.setAttribute('aria-label', 'Map scale');
    for (const [mode, label] of [
      ['system', 'SOLAR SYSTEM'],
      ['galaxy', `GALAXY (${formatNumber(this.worlds.length)})`],
    ] as const) {
      this.modeButtons.set(mode, button('ah-btn', modes, label, '', () => this.setMode(mode)));
    }

    const progress = el('div', 'ah-discovery', header);
    const counts = el('div', 'ah-discovery-counts', progress);
    this.discovered = el('span', 'ah-value', counts);
    this.landedCount = el('span', 'ah-value', counts);
    this.landedCount.dataset.tone = 'good';
    this.discoveryBar = el('div', 'ah-progress', progress);
    el('i', '', this.discoveryBar);

    const tabs = el('div', 'ah-tabs', header);
    for (const [tab, label] of [['map', 'Map'], ['worlds', 'Worlds']] as const) {
      this.tabButtons.set(tab, button('ah-btn', tabs, label, '', () => this.setTab(tab)));
    }
    const close = button('ah-btn ah-atlas-close', header, 'CLOSE', 'Close the galaxy map [Esc]', () =>
      this.callbacks.onClose()
    );
    el('kbd', '', close, 'ESC');
  }

  /** Shows the canvas, list and wording that belong to the mode. */
  private applyMode(): void {
    const { mode, system } = this;
    const local = mode === 'system';
    this.root.dataset.mode = mode;
    for (const [id, node] of this.modeButtons) setPressed(node, id === mode);
    setText(
      this.eyebrow,
      local && system
        ? `${system.starName} · ${system.sector}`.toUpperCase()
        : `ASTRAL HORIZON · ${formatNumber(this.worlds.length)} WORLDS`
    );
    this.root.setAttribute('aria-label', local ? 'Solar System Map' : 'Galaxy Map');
    setText(this.heading, local ? (system?.name ?? 'Solar System') : 'Galaxy Map');
    setHidden(this.map.element, local);
    setHidden(this.orrery.element, !local);
    this.map.stop();
    this.orrery.stop();

    if (local && system) {
      this.results = systemBodies(system);
      this.updateResultCount();
      if (this.selected?.systemId !== system.id) this.select(this.current ?? this.results[0]);
    } else {
      this.applyFilter();
    }
    if (this.open) {
      if (local) this.orrery.start();
      else this.map.start();
    }
    if (this.selected) this.select(this.selected);
    this.placeTargetRing();
  }

  private focusView(planet: PlanetDef): void {
    if (this.mode === 'system') this.orrery.focus(planet);
    else this.map.focus(planet);
  }

  /** Only affects narrow screens; elsewhere the map and the list are both visible. */
  private setTab(tab: Tab): void {
    this.root.dataset.tab = tab;
    for (const [id, node] of this.tabButtons) setPressed(node, id === tab);
    // The list has no size or scroll position while it is hidden
    this.scrollToSelected();
    this.renderRows();
  }

  private buildSidebar(parent: Element): void {
    const side = el('aside', 'ah-atlas-side', parent);

    this.search = el('input', 'ah-search', side);
    this.search.type = 'text';
    this.search.placeholder = 'Search name, designation or sector';
    this.search.setAttribute('aria-label', 'Search worlds');
    this.search.autocomplete = 'off';
    this.search.spellcheck = false;
    this.search.addEventListener('input', () => this.applyFilter());
    this.search.addEventListener('keydown', this.onSearchKey);

    const filters = el('div', 'ah-filters', side);
    for (const { id, label } of FILTERS) {
      const pill = button('ah-pill', filters, '', '', () => {
        this.filter = id;
        this.applyFilter();
      });
      if (id !== 'all' && id !== 'featured') {
        const color = id === 'visited' ? 'var(--ice)' : BIOME_INFO[id].color;
        el('i', 'ah-dot', pill).style.setProperty('--dot', color);
      }
      pill.append(label);
      setPressed(pill, id === this.filter);
      this.filterButtons.set(id, pill);
    }

    this.resultCount = el('div', 'ah-label ah-result-count', side);
    this.resultCount.setAttribute('role', 'status');
    this.list = el('div', 'ah-world-list', side);
    this.listSpacer = el('div', 'ah-world-list-spacer', this.list);
    this.list.addEventListener('scroll', () => this.renderRows(), { passive: true });
    this.updateResultCount();
  }

  private buildMap(parent: Element): void {
    const stage = el('main', 'ah-atlas-stage', parent);
    this.map = new GalaxyCanvas(stage, this.worlds, {
      onSelect: (planet) => {
        this.select(planet);
        this.scrollToSelected();
      },
    });

    this.orrery = new SystemOrrery(stage, {
      onSelect: (planet) => {
        this.select(planet);
        this.scrollToSelected();
      },
    });

    // Over the canvas but below the controls
    const overlay = el('div', 'ah-map-overlay', stage);
    this.targetRing = el('div', 'ah-target-ring', overlay);
    this.targetRing.hidden = true;
    this.targetRingLabel = el('span', '', this.targetRing, 'MISSION TARGET');

    const zoom = el('div', 'ah-zoom', stage);
    button('ah-btn ah-btn--square', zoom, '+', 'Zoom in', () => this.view.zoomBy(1.8));
    button('ah-btn ah-btn--square', zoom, '−', 'Zoom out', () => this.view.zoomBy(1 / 1.8));
    button('ah-btn', zoom, 'Fit', 'Show the whole map', () => this.view.fit());

    this.buildDossier(stage);
  }

  /** The canvas on show */
  private get view(): GalaxyCanvas | SystemOrrery {
    return this.mode === 'system' ? this.orrery : this.map;
  }

  private buildDossier(parent: Element): void {
    this.dossier = el('section', 'ah-panel ah-dossier', parent);
    this.dossier.setAttribute('aria-label', 'Selected world');
    this.preview = el('canvas', 'ah-preview', this.dossier);

    const info = el('div', 'ah-dossier-info', this.dossier);
    const title = el('div', 'ah-dossier-title', info);
    this.name = el('h2', '', title);
    this.biomeBadge = el('span', 'ah-badge ah-badge--biome', title);
    this.landingBadge = el('span', 'ah-badge', title);
    this.visitedBadge = el('span', 'ah-badge ah-badge--visited', title, 'VISITED');
    this.landedBadge = el('span', 'ah-badge ah-badge--landed', title, 'LANDED');
    this.landedBadge.dataset.tone = 'ready';
    this.targetBadge = el('span', 'ah-badge ah-badge--target', title, 'MISSION TARGET');
    this.targetBadge.dataset.tone = 'warn';
    this.meta = el('div', 'ah-dossier-meta', info);
    this.description = el('p', '', info);

    const stats = el('dl', 'ah-stats', info);
    const stat = (label: string, title: string): HTMLElement => {
      const item = el('div', '', stats);
      item.title = title;
      el('dt', 'ah-label', item, label);
      return el('dd', 'ah-value', item);
    };
    this.radius = stat('Radius', 'Mean surface radius');
    this.gravity = stat('Gravity', 'Surface gravity relative to Earth');
    this.atmosphere = stat('Atmosphere', 'Height of the top of the atmosphere');
    this.orbitSpeed = stat('Low orbit Vc', 'Circular orbit speed at the standard low orbit altitude');

    const actions = el('div', 'ah-dossier-actions', this.dossier);
    this.jumpButton = button('ah-cta', actions, 'JUMP →', 'Space jump to this world', () => {
      if (this.selected) this.callbacks.onJumpToPlanet(this.selected.id);
    });
    this.autoButton = button(
      'ah-btn ah-btn--auto',
      actions,
      'Auto-Orbit & Jump',
      'Place the ship in a safe orbit, then jump',
      () => {
        if (this.selected) this.callbacks.onQuickOrbitAndJump(this.selected.id);
      }
    );
    this.rule = el('p', 'ah-rule', actions);
    this.rule.setAttribute('role', 'status');
  }

  // ------------------------------------------------------- filter and list

  private passesFilter(w: PlanetDef): boolean {
    switch (this.filter) {
      case 'all':
        return true;
      case 'featured':
        return w.featured;
      case 'visited':
        return this.visited.has(w.id);
      default:
        return w.biome === this.filter;
    }
  }

  private applyFilter(): void {
    // The few worlds of a solar system are always all listed
    if (this.mode === 'system') return;
    const query = this.search.value.trim().toLowerCase();
    const { filter } = this;
    const unfiltered = query === '' && filter === 'all';
    this.results = unfiltered
      ? this.worlds
      : this.worlds.filter(
          (w) => this.passesFilter(w) && this.searchIndex.get(w)!.includes(query)
        );
    for (const [id, pill] of this.filterButtons) setPressed(pill, id === filter);
    this.map.setMatches(unfiltered ? null : new Set(this.results));
    this.updateResultCount();
    this.list.scrollTop = 0;
    this.renderRows();
  }

  private updateResultCount(): void {
    if (this.mode === 'system' && this.system) {
      const planets = this.system.planets.length;
      setText(this.resultCount, `${count(planets, 'planet')} · ${count(this.results.length - planets, 'moon')}`);
      return;
    }
    const n = this.results.length;
    setText(
      this.resultCount,
      n === 0 ? 'No worlds match' : `${formatNumber(n)} ${n === 1 ? 'world' : 'worlds'}`
    );
  }

  /** Enter picks the top hit; arrows step through results without leaving the box. */
  private readonly onSearchKey = (e: KeyboardEvent): void => {
    if (!['Enter', 'ArrowDown', 'ArrowUp'].includes(e.key) || this.results.length === 0) return;
    e.preventDefault();
    const at = this.selected ? this.results.indexOf(this.selected) : -1;
    const next =
      e.key === 'ArrowDown' ? at + 1 : e.key === 'ArrowUp' ? at - 1 : Math.max(0, at);
    const planet = this.results[Math.max(0, Math.min(this.results.length - 1, next))];
    this.select(planet);
    this.scrollToSelected();
    this.focusView(planet);
  };

  private get rowHeight(): number {
    const row = Math.round(ROW_PX * this.scale);
    return this.touch ? Math.max(TOUCH_ROW_PX, row) : row;
  }

  private createRow(): Row {
    const root = button('ah-world-row', this.listSpacer, '', '', () => {
      const planet = this.results[Number(root.dataset.index)];
      if (!planet) return;
      this.select(planet);
      this.focusView(planet);
    });
    const dot = el('i', 'ah-dot', root);
    const text = el('span', 'ah-world-row-text', root);
    const name = el('strong', '', text);
    const line = el('span', 'ah-world-row-meta', text);
    const target = el('b', 'ah-target-tag', line, 'MISSION TARGET');
    const meta = el('span', '', line);
    const tag = el('span', 'ah-you', root, 'YOU');
    const discovery = el('span', 'ah-discovered', root);
    const discoveryText = el('span', '', discovery);
    const landing = el('span', 'ah-landing', root);
    const icon = createIcon(landing);
    return { root, dot, name, meta, target, tag, discovery, discoveryText, landing, icon };
  }

  /** Virtualized: only the visible rows exist, recycled while scrolling. */
  private renderRows(): void {
    if (!this.open) return;
    const h = this.rowHeight;
    this.listSpacer.style.height = `${this.results.length * h}px`;
    const first = Math.max(0, Math.floor(this.list.scrollTop / h) - OVERSCAN);
    const needed = Math.ceil(this.list.clientHeight / h) + OVERSCAN * 2;
    while (this.rows.length < needed) this.rows.push(this.createRow());

    this.rows.forEach((row, i) => {
      const index = first + i;
      const planet = i < needed ? this.results[index] : undefined;
      setHidden(row.root, !planet);
      if (!planet) return;
      row.root.dataset.index = String(index);
      row.root.style.height = `${h}px`;
      row.root.style.transform = `translateY(${index * h}px)`;
      setPressed(row.root, planet === this.selected);
      row.dot.style.setProperty('--dot', BIOME_INFO[planet.biome].color);
      setText(row.name, planet.name);
      const local = this.mode === 'system';
      setData(row.root, 'moon', String(local && planet.isMoon));
      setText(
        row.meta,
        local
          ? `${BIOME_INFO[planet.biome].label} · ${formatOrbit(planet)}`
          : `${planet.designation} · ${planet.sector}`
      );
      const here = planet === this.current;
      setHidden(row.tag, !here);
      const targeted = planet === this.target;
      setHidden(row.target, !targeted);
      setData(row.root, 'target', String(targeted));
      const state = this.discovery(planet);
      setHidden(row.discovery, state === '');
      setData(row.discovery, 'state', state);
      // Next to YOU the symbol alone has to do
      setText(row.discoveryText, here ? '' : state.toUpperCase());
      row.discovery.title = state === 'landed' ? 'Landed here' : 'Visited';
      const landing = planet.landable ? 'Landable' : 'Orbital only';
      if (row.landing.title !== landing) {
        row.landing.title = landing;
        row.icon.svg.setAttribute('aria-label', landing);
        row.icon.path.setAttribute('d', planet.landable ? LANDABLE_ICON : ORBITAL_ICON);
      }
    });
  }

  private scrollToSelected(): void {
    const index = this.selected ? this.results.indexOf(this.selected) : -1;
    if (index < 0) return;
    const h = this.rowHeight;
    const top = index * h;
    const { scrollTop, clientHeight } = this.list;
    if (top < scrollTop || top + h > scrollTop + clientHeight) {
      this.list.scrollTop = top - (clientHeight - h) / 2;
    }
    this.renderRows();
  }

  // ------------------------------------------------- discoveries and mission

  private discovery({ id }: PlanetDef): Discovery {
    return this.landed.has(id) ? 'landed' : this.visited.has(id) ? 'visited' : '';
  }

  /** The profile only ever gains worlds, so its lengths tell when it changed. */
  private applyProfile({ visitedPlanetIds, landedPlanetIds }: GameSnapshot['profile']): void {
    const same =
      visitedPlanetIds.length === this.visited.size && landedPlanetIds.length === this.landed.size;
    if (same) return;
    this.visited = new Set(visitedPlanetIds);
    this.landed = new Set(landedPlanetIds);
    this.orrery.setDiscoveries(this.visited, this.landed);
    const total = this.worlds.length;
    setText(
      this.discovered,
      `${formatNumber(this.visited.size)} / ${formatNumber(total)} DISCOVERED`
    );
    setText(this.landedCount, `${formatNumber(this.landed.size)} LANDED`);
    this.discoveryBar.style.setProperty('--level', (this.visited.size / total).toFixed(4));
    if (this.filter === 'visited') this.applyFilter();
    else this.renderRows();
    this.updateDossierBadges();
  }

  private applyMission(targetId: string | null): void {
    if (targetId === (this.target?.id ?? null)) return;
    this.target = this.worlds.find((w) => w.id === targetId) ?? null;
    this.orrery.setTarget(this.target);
    this.renderRows();
    this.updateDossierBadges();
  }

  private updateDossierBadges(): void {
    const { selected } = this;
    if (!selected) return;
    const state = this.discovery(selected);
    setHidden(this.visitedBadge, state === '');
    setHidden(this.landedBadge, state !== 'landed');
    setHidden(this.targetBadge, selected !== this.target);
  }

  /**
   * Keeps the pulsing ring on the mission's world; call every frame, as the map
   * pans and zooms by itself. It reads the map's own projection.
   */
  private placeTargetRing(): void {
    const { target, map } = this;
    // The solar system view draws its own
    const visible = target !== null && this.mode === 'galaxy';
    setHidden(this.targetRing, !visible);
    if (!visible) return;
    const x = map['screenX'](target.galaxyPos.x);
    const y = map['screenY'](target.galaxyPos.y);
    this.targetRing.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
    // The map puts its own label for the current world in the same place
    setHidden(this.targetRingLabel, target === this.current);
  }

  // --------------------------------------------------- selection and state

  private select(planet: PlanetDef): void {
    this.selected = planet;
    this.map.setSelected(planet);
    this.orrery.setSelected(planet);

    const biome = BIOME_INFO[planet.biome];
    setText(this.name, planet.name);
    setText(
      this.meta,
      this.mode === 'system'
        ? describePlace(planet)
        : `${planet.designation} · ${planet.sector} · ${describePlace(planet)}`
    );
    setText(this.biomeBadge, biome.label);
    this.biomeBadge.style.setProperty('--dot', biome.color);
    setText(this.landingBadge, planet.landable ? 'LANDABLE' : 'ORBITAL ONLY');
    this.landingBadge.dataset.tone = planet.landable ? 'ready' : 'warn';
    setText(this.description, planet.description);
    setText(this.radius, formatDistance(planet.radius, 0));
    setText(this.gravity, `${formatNumber(planet.surfaceGravity / 9.80665, 2)} g`);
    setText(this.atmosphere, planet.hasAtmosphere ? formatDistance(planet.atmosphereHeight, 0) : 'None');
    const lowOrbit = planet.radius * (1 + PHYSICS_CONSTANTS.CAPTURE_ORBIT_ALT_FACTOR);
    setText(this.orbitSpeed, formatSpeed(Math.sqrt(planet.mu / lowOrbit)));
    this.updateDossierBadges();
    this.paintPreview();

    this.renderRows();
    this.updateActions();
  }

  private applySnapshot(snapshot: GameSnapshot): void {
    this.snapshot = snapshot;
    if (snapshot.planet.id !== this.current?.id) {
      // The highlight and list compare by reference, so use our own instance
      this.current = this.worlds.find((w) => w.id === snapshot.planet.id) ?? snapshot.planet;
      this.map.setCurrent(this.current);
      this.orrery.setCurrent(this.current);
      this.renderRows();
    }
    if (snapshot.system.id !== this.system?.id) {
      this.system = snapshot.system;
      this.orrery.setSystem(snapshot.system);
      if (this.mode === 'system') this.applyMode();
    }
    this.orrery.setTime(snapshot.elapsedTime);
    this.applyProfile(snapshot.profile);
    this.applyMission(snapshot.mission.recommendedPlanetId);
    this.placeTargetRing();
    this.updateActions();
  }

  private updateActions(): void {
    const { selected, snapshot } = this;
    if (!selected || !snapshot) return;
    const here = selected === this.current;
    const jumping = snapshot.jump.phase !== 'IDLE';
    const blocked = snapshot.jump.blockedReason;

    this.jumpButton.disabled = here || jumping || blocked !== null;
    setText(this.jumpButton, this.mode === 'system' ? 'VISIT / JUMP →' : 'JUMP →');
    setHidden(this.autoButton, here || jumping || blocked === null);
    const rule = here
      ? 'You are here. Select another world to jump.'
      : jumping
        ? 'Jump in progress'
        : (blocked ?? 'Jump Drive ready');
    setText(this.rule, rule);
    this.rule.dataset.tone = here || jumping ? '' : blocked ? 'warn' : 'good';
  }

  private readonly layout = (): void => {
    // The desktop scale would be too small to read on a phone
    const phone = window.innerWidth <= 768 || window.innerHeight <= 500;
    this.scale = phone ? (window.innerHeight <= 500 ? 0.86 : 1) : uiScale();
    this.root.style.fontSize = `${BASE_FONT_PX * this.scale}px`;
    if (!this.open) return;
    this.map.setUiScale(this.scale);
    this.orrery.setUiScale(this.scale);
    this.paintPreview();
    this.updateInset();
    this.renderRows();
  };

  /** The stylesheet decides the preview's size, which differs per layout. */
  private paintPreview(): void {
    const size = this.preview.clientWidth;
    if (this.selected && size > 0) drawPlanetPreview(this.preview, this.selected, size);
  }

  private updateInset(): void {
    const stage = this.dossier.parentElement;
    if (!this.open || !stage) return;
    const inset = stage.clientHeight - this.dossier.offsetTop;
    this.map.setBottomInset(inset);
    this.orrery.setBottomInset(inset);
    // Narrow screens end the world list where the dossier begins
    this.root.style.setProperty('--dossier-inset', `${inset}px`);
    this.renderRows();
  }
}

function count(n: number, noun: string): string {
  return `${formatNumber(n)} ${noun}${n === 1 ? '' : 's'}`;
}

/** Every planet from the star outward, each followed by its moons. */
function systemBodies({ planets, moonsByPlanetId }: StarSystemDef): PlanetDef[] {
  return planets.flatMap((planet) => [planet, ...(moonsByPlanetId[planet.id] ?? [])]);
}

function formatOrbit({ isMoon, orbitDistance }: PlanetDef): string {
  return isMoon ? `${formatNumber(orbitDistance)} km` : `${formatNumber(orbitDistance, 2)} AU`;
}

/** "Planet 2 of 5 · 2 Moons · Aurelia System" or "Moon of Aurelia Prime · Aurelia System" */
function describePlace(body: PlanetDef): string {
  const { planets, moonsByPlanetId } = getSystemById(body.systemId);
  if (body.isMoon) {
    const parent = planets.find((p) => p.id === body.parentBodyId);
    return `Moon${parent ? ` of ${parent.name}` : ''} · ${body.systemName}`;
  }
  const at = planets.findIndex((p) => p.id === body.id);
  const moons = moonsByPlanetId[body.id]?.length ?? 0;
  return [
    `Planet ${at + 1} of ${planets.length}`,
    ...(moons > 0 ? [count(moons, 'Moon')] : []),
    body.systemName,
  ].join(' · ');
}

const ORRERY_MIN_ZOOM = 0.8;
const ORRERY_MAX_ZOOM = 6;
const ORRERY_FLIGHT_MS = 420;
/** Moon names clutter the whole-system view; from here on there is room for them. */
const MOON_LABEL_ZOOM = 1.5;

function rgb(color: readonly [number, number, number], alpha = 1): string {
  return `rgba(${color.map((v) => Math.round(v * 255)).join(', ')}, ${alpha})`;
}

/** Where a body is on the canvas this frame, in CSS pixels. */
interface Placed {
  body: PlanetDef;
  x: number;
  y: number;
  r: number;
}

/**
 * Solar system seen at a slant: the star, planets on their orbits and moons around
 * those. Angles are true to the simulation; distances and sizes are compressed to fit.
 */
class SystemOrrery {
  readonly element: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly listeners = new AbortController();
  private readonly resizeObserver: ResizeObserver;
  private readonly backdrop: ReadonlyArray<{ x: number; y: number; a: number; s: number }>;

  private width = 0;
  private height = 0;
  private dpr = 1;
  private uiScale = 1;
  private bottomInset = 0;
  private frame = 0;

  private zoom = 1;
  private panX = 0;
  private panY = 0;
  private flight: { zoom: number; panX: number; panY: number; from: [number, number, number]; start: number } | null = null;

  private system: StarSystemDef | null = null;
  private time = 0;
  private selected: PlanetDef | null = null;
  private current: PlanetDef | null = null;
  private target: PlanetDef | null = null;
  private hovered: PlanetDef | null = null;
  private visited: ReadonlySet<string> = new Set();
  private landed: ReadonlySet<string> = new Set();
  /** Rebuilt every frame, for drawing and for hit tests */
  private placed: Placed[] = [];

  /** Worlds and moon orbits grow with the room the whole system gets */
  private roominess = 1;

  private readonly pointers = new Map<number, { x: number; y: number }>();
  private gesture: { startX: number; startY: number; moved: boolean } | null = null;

  constructor(
    parent: Element,
    private readonly callbacks: { onSelect: (planet: PlanetDef) => void }
  ) {
    this.element = el('canvas', 'ah-galaxy-canvas', parent);
    this.element.setAttribute('role', 'img');
    this.element.setAttribute('aria-label', 'Solar system map. Use the world list to select by keyboard.');
    this.ctx = this.element.getContext('2d')!;

    const rng = seededRandom(4242);
    this.backdrop = Array.from({ length: 220 }, () => ({
      x: rng(),
      y: rng(),
      a: 0.08 + rng() * 0.4,
      s: rng() < 0.9 ? 1 : 1.7,
    }));

    const signal = this.listeners.signal;
    this.element.addEventListener('pointerdown', this.onPointerDown, { signal });
    this.element.addEventListener('pointermove', this.onPointerMove, { signal });
    this.element.addEventListener('pointerup', this.onPointerUp, { signal });
    this.element.addEventListener('pointercancel', this.onPointerLost, { signal });
    this.element.addEventListener('lostpointercapture', this.onPointerLost, { signal });
    this.element.addEventListener('pointerleave', () => this.setHovered(null), { signal });
    this.element.addEventListener('wheel', this.onWheel, { signal, passive: false });
    this.resizeObserver = new ResizeObserver(this.resize);
    this.resizeObserver.observe(this.element);
  }

  start(): void {
    this.resize();
    if (!this.frame) this.frame = requestAnimationFrame(this.tick);
  }

  stop(): void {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.pointers.clear();
    this.gesture = null;
    this.hovered = null;
  }

  dispose(): void {
    this.stop();
    this.listeners.abort();
    this.resizeObserver.disconnect();
    this.element.remove();
  }

  setSystem(system: StarSystemDef): void {
    this.system = system;
    this.flight = null;
    this.zoom = 1;
    this.panX = this.panY = 0;
  }

  /** Simulation time, which places every world where the flight view has it. */
  setTime(seconds: number): void {
    this.time = seconds;
  }

  setSelected(planet: PlanetDef | null): void {
    this.selected = planet;
  }

  setCurrent(planet: PlanetDef | null): void {
    this.current = planet;
  }

  setTarget(planet: PlanetDef | null): void {
    this.target = planet;
  }

  setDiscoveries(visited: ReadonlySet<string>, landed: ReadonlySet<string>): void {
    this.visited = visited;
    this.landed = landed;
  }

  setUiScale(scale: number): void {
    this.uiScale = scale;
  }

  setBottomInset(px: number): void {
    this.bottomInset = px;
  }

  zoomBy(factor: number): void {
    const from = this.flight ?? { zoom: this.zoom, panX: this.panX, panY: this.panY };
    const zoom = clamp(from.zoom * factor, ORRERY_MIN_ZOOM, ORRERY_MAX_ZOOM);
    const k = zoom / from.zoom;
    this.flyTo(zoom, from.panX * k, from.panY * k);
  }

  fit(): void {
    this.flyTo(1, 0, 0);
  }

  /** Brings a world to the centre; at full view everything is on screen anyway. */
  focus(planet: PlanetDef): void {
    const spot = this.placed.find((p) => p.body.id === planet.id);
    if (!spot || this.zoom <= 1.05) return;
    this.flyTo(this.zoom, this.panX + this.width / 2 - spot.x, this.panY + this.viewHeight / 2 - spot.y);
  }

  // ------------------------------------------------------------- geometry

  private get viewHeight(): number {
    return Math.max(140, this.height - this.bottomInset);
  }

  private flyTo(zoom: number, panX: number, panY: number): void {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      this.flight = null;
      this.setView(zoom, panX, panY);
      return;
    }
    this.flight = { zoom, panX, panY, from: [this.zoom, this.panX, this.panY], start: performance.now() };
  }

  /** Keeps at least part of the system in view. */
  private setView(zoom: number, panX: number, panY: number): void {
    this.zoom = zoom;
    this.panX = clamp(panX, (-this.width / 2) * zoom, (this.width / 2) * zoom);
    this.panY = clamp(panY, (-this.viewHeight / 2) * zoom, (this.viewHeight / 2) * zoom);
  }

  private advanceFlight(now: number): void {
    const f = this.flight;
    if (!f) return;
    const t = clamp((now - f.start) / ORRERY_FLIGHT_MS, 0, 1);
    const k = 1 - Math.pow(1 - t, 3);
    const [zoom, panX, panY] = f.from;
    this.setView(zoom + (f.zoom - zoom) * k, panX + (f.panX - panX) * k, panY + (f.panY - panY) * k);
    if (t >= 1) this.flight = null;
  }

  private bodyRadius({ radius, isMoon }: PlanetDef): number {
    const s = this.roominess * Math.pow(this.zoom, 0.55);
    // From 150 km moons to 2,200 km giants
    const size = isMoon ? 2.6 + radius / 110_000 : 5.5 + Math.pow(radius / 1_000_000, 0.7) * 8;
    return size * s;
  }

  // ------------------------------------------------------------- painting

  private readonly resize = (): void => {
    const width = this.element.clientWidth;
    const height = this.element.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    if (!width || !height) return;
    if (width === this.width && height === this.height && dpr === this.dpr) return;
    this.width = width;
    this.height = height;
    this.dpr = dpr;
    this.element.width = Math.round(width * dpr);
    this.element.height = Math.round(height * dpr);
  };

  private readonly tick = (now: number): void => {
    this.frame = requestAnimationFrame(this.tick);
    if (!this.width || !this.system) return;
    this.advanceFlight(now);
    this.paint(this.system, now);
  };

  private paint(system: StarSystemDef, now: number): void {
    const { ctx, width, height, zoom, uiScale: s } = this;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = '#03070f';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#cfe2ff';
    for (const star of this.backdrop) {
      ctx.globalAlpha = star.a;
      ctx.fillRect(star.x * width, star.y * height, star.s, star.s);
    }
    ctx.globalAlpha = 1;

    const cx = width / 2 + this.panX;
    const cy = this.viewHeight / 2 + this.panY;
    const reachX = Math.max(90, width / 2 - 46 * s);
    const reachY = Math.max(56, this.viewHeight / 2 - 40 * s);
    // Slanted where the screen is wide, seen more from above where it is tall
    const slant = clamp(reachY / reachX, 0.42, 0.92);
    const outer = Math.min(reachX, reachY / slant) * zoom;
    this.roominess = clamp(outer / zoom / 330, 0.8, 1.7);
    const starRadius = 17 * this.roominess * Math.pow(zoom, 0.55);

    this.paintStar(system, cx, cy, starRadius, outer, now);

    // Real distances bunch up the inner worlds: go half by distance, half by rank
    const { planets } = system;
    const far = Math.sqrt(planets[planets.length - 1]?.orbitDistance ?? 1);
    const inner = Math.max(outer * 0.17, starRadius * 2.2);
    this.placed = [];
    planets.forEach((planet, i) => {
      const share = 0.55 * ((i + 1) / planets.length) + 0.45 * (Math.sqrt(planet.orbitDistance) / far);
      const orbit = inner + (outer - inner) * clamp((share - 0.12) / 0.88, 0, 1);
      const angle = planet.orbitAngle + planet.orbitSpeed * this.time;
      this.paintOrbit(planet, cx, cy, orbit, slant, angle);
      const x = cx + Math.cos(angle) * orbit;
      const y = cy - Math.sin(angle) * orbit * slant;
      const r = this.bodyRadius(planet);

      const moons = system.moonsByPlanetId[planet.id] ?? [];
      const rings = planet.hasRings ? r * planet.ringOuterRatio * 0.86 : r;
      moons.forEach((moon, j) => {
        const distance = rings + (8 + j * 8.5) * this.roominess * Math.pow(zoom, 0.75);
        const at = moon.orbitAngle + moon.orbitSpeed * this.time;
        ctx.beginPath();
        ctx.ellipse(x, y, distance, distance * slant, 0, 0, Math.PI * 2);
        ctx.strokeStyle = this.isMarked(moon) ? 'rgba(120, 225, 255, 0.6)' : 'rgba(160, 205, 235, 0.24)';
        ctx.lineWidth = 0.8;
        ctx.stroke();
        this.placed.push({
          body: moon,
          x: x + Math.cos(at) * distance,
          y: y - Math.sin(at) * distance * slant,
          r: this.bodyRadius(moon),
        });
      });
      this.placed.push({ body: planet, x, y, r });
    });

    // Nearer worlds, lower on the screen, cover the ones behind them
    this.placed.sort((a, b) => a.y - b.y);
    this.paintRoute(now);
    for (const spot of this.placed) this.paintBody(spot, cx, cy);
    this.paintMarks(now);
    this.paintNames(system, cx, cy + starRadius + 13 * s);
  }

  private isMarked(body: PlanetDef): boolean {
    return body.id === this.selected?.id || body.id === this.hovered?.id;
  }

  private paintStar(system: StarSystemDef, x: number, y: number, r: number, reach: number, now: number): void {
    const { ctx } = this;
    const { starColor } = system;
    const glow = (radius: number, alpha: number): void => {
      const g = ctx.createRadialGradient(x, y, 0, x, y, radius);
      g.addColorStop(0, rgb(starColor, alpha));
      g.addColorStop(0.35, rgb(starColor, alpha * 0.3));
      g.addColorStop(1, rgb(starColor, 0));
      ctx.fillStyle = g;
      ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
    };
    const breathe = 1 + 0.05 * Math.sin(now / 900);
    ctx.globalCompositeOperation = 'lighter';
    glow(reach * 1.05, 0.15);
    glow(r * 5 * breathe, 0.6);
    glow(r * 2.1 * breathe, 0.9);
    ctx.globalCompositeOperation = 'source-over';
    const body = ctx.createRadialGradient(x, y, 0, x, y, r);
    body.addColorStop(0, '#ffffff');
    body.addColorStop(0.55, rgb([1, 1, 1].map((v, i) => (v + starColor[i]) / 2) as [number, number, number]));
    body.addColorStop(1, rgb(starColor));
    ctx.fillStyle = body;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  /** The track, and a brighter wake trailing the planet around it. */
  private paintOrbit(planet: PlanetDef, cx: number, cy: number, orbit: number, slant: number, angle: number): void {
    const { ctx } = this;
    const marked = this.isMarked(planet);
    ctx.beginPath();
    ctx.ellipse(cx, cy, orbit, orbit * slant, 0, 0, Math.PI * 2);
    ctx.strokeStyle = marked ? 'rgba(77, 226, 255, 0.5)' : 'rgba(125, 185, 225, 0.2)';
    ctx.lineWidth = 1;
    ctx.stroke();

    const color = BIOME_INFO[planet.biome].color;
    const steps = 14;
    ctx.lineWidth = 1.8 * this.uiScale;
    ctx.strokeStyle = color;
    for (let i = 0; i < steps; i++) {
      // Canvas angles run clockwise, the worlds counter-clockwise
      const from = -angle + (i * 0.75) / steps;
      ctx.globalAlpha = 0.6 * Math.pow(1 - i / steps, 1.6);
      ctx.beginPath();
      ctx.ellipse(cx, cy, orbit, orbit * slant, 0, from, from + 0.75 / steps);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  private paintBody({ body, x, y, r }: Placed, starX: number, starY: number): void {
    const { ctx } = this;
    const color = BIOME_INFO[body.biome].color;
    const ring = (front: boolean): void => {
      if (!body.hasRings) return;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(-0.3);
      ctx.scale(1, 0.34);
      const inner = r * body.ringInnerRatio;
      const bands = body.isMoon ? 1 : 3;
      const step = (r * body.ringOuterRatio - inner) / bands;
      for (let i = 0; i < bands; i++) {
        ctx.beginPath();
        ctx.arc(0, 0, inner + step * (i + 0.5), front ? 0 : Math.PI, front ? Math.PI : Math.PI * 2);
        ctx.strokeStyle = rgb(body.ringColor, i === 1 ? 0.5 : 0.85);
        ctx.lineWidth = step * 0.8;
        ctx.stroke();
      }
      ctx.restore();
    };

    ring(false);
    if (body.hasAtmosphere) {
      const haze = ctx.createRadialGradient(x, y, r * 0.8, x, y, r * 1.5);
      haze.addColorStop(0, rgb(body.atmosphereColor, 0.5));
      haze.addColorStop(1, rgb(body.atmosphereColor, 0));
      ctx.fillStyle = haze;
      ctx.fillRect(x - r * 1.5, y - r * 1.5, r * 3, r * 3);
    }
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    // Lit from the star
    const away = Math.hypot(starX - x, starY - y) || 1;
    const [lx, ly] = [(starX - x) / away, (starY - y) / away];
    const shade = ctx.createRadialGradient(x + lx * r * 0.7, y + ly * r * 0.7, r * 0.1, x + lx * r * 0.3, y + ly * r * 0.3, r * 1.45);
    shade.addColorStop(0, 'rgba(255, 255, 255, 0.55)');
    shade.addColorStop(0.35, 'rgba(255, 255, 255, 0)');
    shade.addColorStop(0.65, 'rgba(2, 5, 12, 0.35)');
    shade.addColorStop(1, 'rgba(2, 5, 12, 0.88)');
    ctx.fillStyle = shade;
    ctx.fill();
    ring(true);
  }

  private find(body: PlanetDef | null): Placed | undefined {
    return body ? this.placed.find((p) => p.body.id === body.id) : undefined;
  }

  /** Dashed course from the ship's world to the selected one. */
  private paintRoute(now: number): void {
    const from = this.find(this.current);
    const to = this.find(this.selected);
    if (!from || !to || from === to) return;
    const { ctx, uiScale: s } = this;
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.setLineDash([5 * s, 6 * s]);
    ctx.lineDashOffset = -(now / 45) % (11 * s);
    ctx.strokeStyle = 'rgba(77, 226, 255, 0.55)';
    ctx.lineWidth = 1.3 * s;
    ctx.stroke();
    ctx.setLineDash([]);
  }

  private paintMarks(now: number): void {
    const { ctx, uiScale: s } = this;
    const pulse = (now % 1900) / 1900;
    const mark = (spot: Placed | undefined, color: string, gap: number, pulsing: boolean): void => {
      if (!spot) return;
      const { x, y } = spot;
      const r = spot.r + gap * s;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.7 * s;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.stroke();
      if (!pulsing) return;
      ctx.globalAlpha = 1 - pulse;
      ctx.beginPath();
      ctx.arc(x, y, r + pulse * 14 * s, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1;
    };
    mark(this.find(this.selected), '#4de2ff', 4, false);
    mark(this.find(this.target), '#ffba49', 7, true);
    mark(this.find(this.current), '#4be89a', 4, true);
  }

  /** Names below the worlds, the important ones first; those that would overlap give way. */
  private paintNames(system: StarSystemDef, starX: number, starY: number): void {
    const { ctx, uiScale: s, current, selected, hovered, target } = this;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const rank = ({ body }: Placed): number =>
      body.id === current?.id ? 0
      : body.id === selected?.id ? 1
      : body.id === hovered?.id ? 2
      : body.id === target?.id ? 3
      : body.isMoon ? 5
      : 4;
    const family = new Set([selected, hovered, current].map((b) => (b?.isMoon ? b.parentBodyId : b?.id)));
    // Worlds themselves are obstacles too, so that no name hides one
    const taken = this.placed.map(({ body, x, y, r }) => ({ id: body.id, x: x - r, y: y - r, w: r * 2, h: r * 2 }));

    for (const spot of [...this.placed].sort((a, b) => rank(a) - rank(b))) {
      const { body, x, y, r } = spot;
      const place = rank(spot);
      if (place === 5 && this.zoom < MOON_LABEL_ZOOM && !family.has(body.parentBodyId ?? '')) continue;
      const tag = place === 0 ? 'YOU ARE HERE' : body.id === target?.id ? 'MISSION TARGET' : '';
      const state = this.landed.has(body.id) ? 'landed' : this.visited.has(body.id) ? 'visited' : '';

      ctx.font = `${place === 5 ? 500 : 600} ${(body.isMoon ? 10.5 : 12) * s}px Inter, "Segoe UI", system-ui, sans-serif`;
      const nameWidth = ctx.measureText(body.name).width;
      const dot = state ? 11 * s : 0;
      ctx.font = `700 ${9 * s}px Inter, "Segoe UI", system-ui, sans-serif`;
      const w = Math.max(nameWidth + dot, tag ? ctx.measureText(tag).width : 0) + 12 * s;
      const h = (tag ? 30 : 17) * s;
      const left = clamp(x - w / 2, 4, Math.max(4, this.width - w - 4));
      const gap = r * (body.hasRings ? 1.25 : 1) + (place < 4 ? 11 : 5) * s;
      // Below the world, or on another side when something is in the way
      const beside = clamp(y - h / 2, 4, Math.max(4, this.viewHeight - h));
      const spots = [
        { x: left, y: y + gap },
        { x: left, y: y - gap - h },
        { x: x + gap, y: beside },
        { x: x - gap - w, y: beside },
      ]
        .filter((at) => at.x >= 0 && at.x + w <= this.width)
        .map((at) => ({ ...at, id: body.id, w, h }));
      const free = spots.find((b) =>
        !taken.some((t) => t.id !== b.id && b.x < t.x + t.w && t.x < b.x + b.w && b.y < t.y + t.h && t.y < b.y + b.h)
      );
      if (!free && place > 1) continue;
      const box = free ?? spots[0];
      if (!box) continue;
      if (box.y > this.viewHeight + 8 * s || box.y + h < 0 || x < -20 || x > this.width + 20) continue;
      taken.push(box);

      if (place < 4) {
        ctx.beginPath();
        ctx.roundRect(box.x, box.y, w, h, 5 * s);
        ctx.fillStyle = 'rgba(4, 12, 24, 0.84)';
        ctx.fill();
      }
      const middle = box.x + w / 2;
      const line = box.y + 9 * s;
      if (tag) {
        ctx.fillStyle = place === 0 ? '#4be89a' : '#ffba49';
        ctx.fillText(tag, middle, box.y + 21.5 * s);
      }
      if (state) {
        ctx.beginPath();
        ctx.arc(middle - nameWidth / 2 - 1.5 * s, line, 3 * s, 0, Math.PI * 2);
        ctx.fillStyle = state === 'landed' ? '#4be89a' : '#4de2ff';
        ctx.fill();
      }
      ctx.font = `${place === 5 ? 500 : 600} ${(body.isMoon ? 10.5 : 12) * s}px Inter, "Segoe UI", system-ui, sans-serif`;
      ctx.fillStyle = place === 5 ? 'rgba(205, 224, 242, 0.82)' : '#eaf6ff';
      ctx.fillText(body.name, middle + dot / 2, line);
    }

    ctx.font = `600 ${10.5 * s}px Inter, "Segoe UI", system-ui, sans-serif`;
    const w = ctx.measureText(system.starName).width;
    const covered = taken.some(
      (t) => starX - w / 2 < t.x + t.w && t.x < starX + w / 2 && starY - 7 * s < t.y + t.h && t.y < starY + 7 * s
    );
    if (covered) return;
    ctx.fillStyle = rgb(system.starColor, 0.9);
    ctx.fillText(system.starName, starX, starY);
  }

  // ---------------------------------------------------------- interaction

  private localPoint(e: PointerEvent): { x: number; y: number } {
    const rect = this.element.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  private pick(e: PointerEvent): PlanetDef | null {
    const { x, y } = this.localPoint(e);
    let best: PlanetDef | null = null;
    let nearest = e.pointerType === 'touch' ? 20 : 9 * this.uiScale;
    for (const spot of this.placed) {
      // To the edge of the disc; a moon passing in front of its planet goes first
      const gap = Math.hypot(spot.x - x, spot.y - y) - spot.r;
      const d = gap > 0 ? gap : spot.body.isMoon ? -2 : -1;
      if (d < nearest) {
        nearest = d;
        best = spot.body;
      }
    }
    return best;
  }

  private setHovered(planet: PlanetDef | null): void {
    this.hovered = planet;
    this.element.style.cursor = this.gesture?.moved ? 'grabbing' : planet ? 'pointer' : 'grab';
  }

  private zoomAt(px: number, py: number, factor: number): void {
    const zoom = clamp(this.zoom * factor, ORRERY_MIN_ZOOM, ORRERY_MAX_ZOOM);
    const k = zoom / this.zoom;
    const mx = px - this.width / 2;
    const my = py - this.viewHeight / 2;
    this.flight = null;
    this.setView(zoom, mx - (mx - this.panX) * k, my - (my - this.panY) * k);
  }

  private pinch(): { x: number; y: number; distance: number } | null {
    const [a, b] = this.pointers.values();
    if (!a || !b) return null;
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, distance: Math.max(30, Math.hypot(a.x - b.x, a.y - b.y)) };
  }

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    const point = this.localPoint(e);
    this.pointers.set(e.pointerId, point);
    this.element.setPointerCapture(e.pointerId);
    if (this.gesture) this.gesture.moved = true;
    else this.gesture = { startX: point.x, startY: point.y, moved: false };
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    const pointer = this.pointers.get(e.pointerId);
    const { gesture } = this;
    if (!pointer || !gesture) {
      if (e.pointerType !== 'touch') this.setHovered(this.pick(e));
      return;
    }
    const { x, y } = pointer;
    const before = this.pinch();
    Object.assign(pointer, this.localPoint(e));
    if (this.pointers.size === 1) {
      const slop = e.pointerType === 'touch' ? 9 : 4;
      if (!gesture.moved && Math.hypot(pointer.x - gesture.startX, pointer.y - gesture.startY) < slop) return;
      gesture.moved = true;
      this.flight = null;
      this.setView(this.zoom, this.panX + pointer.x - x, this.panY + pointer.y - y);
    } else if (this.pointers.size === 2 && before) {
      const after = this.pinch()!;
      this.setView(this.zoom, this.panX + after.x - before.x, this.panY + after.y - before.y);
      this.zoomAt(after.x, after.y, after.distance / before.distance);
    }
    this.setHovered(null);
  };

  private readonly onPointerUp = (e: PointerEvent): void => {
    const tapped = this.gesture?.moved === false;
    if (!this.releasePointer(e)) return;
    const planet = this.pick(e);
    if (tapped && planet) this.callbacks.onSelect(planet);
    if (e.pointerType !== 'touch') this.setHovered(planet);
  };

  private readonly onPointerLost = (e: PointerEvent): void => {
    this.releasePointer(e);
  };

  /** True when this ended the gesture, i.e. it was the last pressed pointer. */
  private releasePointer(e: PointerEvent): boolean {
    if (!this.pointers.delete(e.pointerId) || this.pointers.size > 0) return false;
    this.gesture = null;
    return true;
  }

  private readonly onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    const pixels = e.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? e.deltaY : e.deltaY * 33;
    this.zoomAt(e.offsetX, e.offsetY, Math.exp(-pixels * 0.0016));
  };
}
