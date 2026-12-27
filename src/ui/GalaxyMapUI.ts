import './ui.css';
import { PHYSICS_CONSTANTS } from '../core/constants.ts';
import type { BiomeType, GameSnapshot, PlanetDef } from '../core/types.ts';
import { BIOME_INFO } from './biomes.ts';
import {
  button,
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
import { drawPlanetPreview } from './planetPreview.ts';

export interface GalaxyMapCallbacks {
  onClose: () => void;
  onJumpToPlanet: (planetId: string) => void;
  onQuickOrbitAndJump: (planetId: string) => void;
}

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
  private map!: GalaxyCanvas;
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
      // Keyboard focus left in the search box would swallow the flight keys
      const active = document.activeElement;
      if (active instanceof HTMLElement && this.root.contains(active)) active.blur();
      return;
    }

    this.layout();
    this.select(this.selected ?? this.current ?? this.worlds[0]);
    this.map.start();
    this.scrollToSelected();
    this.placeTargetRing();
    this.root.focus({ preventScroll: true });
  }

  /** Selects a world and flies the map to it. Works before and after opening. */
  focusPlanet(planetId: string): void {
    const planet = this.worlds.find((w) => w.id === planetId);
    if (!planet) return;
    if (!this.results.includes(planet)) {
      // The search or filter from last time would hide the world in the list
      this.search.value = '';
      this.filter = 'all';
      this.applyFilter();
    }
    this.setTab('map');
    this.select(planet);
    this.scrollToSelected();
    this.map.focus(planet);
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
    this.root.remove();
  }

  // ---------------------------------------------------------------- build

  private buildHeader(): void {
    const header = el('header', 'ah-atlas-header', this.root);
    const titles = el('div', '', header);
    el('span', 'ah-label ah-eyebrow', titles, `ASTRAL HORIZON · ${formatNumber(this.worlds.length)} WORLDS`);
    el('h1', '', titles, 'Galaxy Map');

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

    // Over the canvas but below the controls
    const overlay = el('div', 'ah-map-overlay', stage);
    this.targetRing = el('div', 'ah-target-ring', overlay);
    this.targetRing.hidden = true;
    this.targetRingLabel = el('span', '', this.targetRing, 'MISSION TARGET');

    const zoom = el('div', 'ah-zoom', stage);
    button('ah-btn ah-btn--square', zoom, '+', 'Zoom in', () => this.map.zoomBy(1.8));
    button('ah-btn ah-btn--square', zoom, '−', 'Zoom out', () => this.map.zoomBy(1 / 1.8));
    button('ah-btn', zoom, 'Fit', 'Show the whole galaxy', () => this.map.fit());

    this.buildDossier(stage);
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
    this.map.focus(planet);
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
      this.map.focus(planet);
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
      setText(row.meta, `${planet.designation} · ${planet.sector}`);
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
    setHidden(this.targetRing, !target);
    if (!target) return;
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

    const biome = BIOME_INFO[planet.biome];
    setText(this.name, planet.name);
    setText(this.meta, `${planet.designation} · ${planet.sector}`);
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
      this.renderRows();
    }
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
    // Narrow screens end the world list where the dossier begins
    this.root.style.setProperty('--dossier-inset', `${inset}px`);
    this.renderRows();
  }
}
