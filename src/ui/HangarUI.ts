import {
  BLOCK_CATALOG,
  BLOCK_CATEGORIES,
  BLOCK_SHIP_PRESETS,
  BUILD_BOUNDS,
  cloneBlueprint,
  computeBlockShipSpec,
  createDefaultBlueprint,
  encodeBlueprintCode,
  type BlockCategory,
  type BlockShipBlueprint,
  type BlockTypeId,
} from '../core/blockShip.ts';
import { FINISH_CATALOG, type FinishId } from '../core/shipConfig.ts';
import { button, el, setData, setPressed, setText } from './dom.ts';
import { HangarBalance } from './HangarBalance.ts';

export type HangarCameraPreset = 'overview' | 'bow' | 'chase' | 'profile' | 'belly' | 'cockpit';
export type HangarToolMode = 'place' | 'delete';

export interface HangarBuildToolState {
  tool: HangarToolMode;
  selectedBlock: BlockTypeId;
  rotY: 0 | 1 | 2 | 3;
  mirrorX: boolean;
}

export interface HangarTestbenchState {
  wings: number;
  airbrakes: number;
  gear: number;
  gearMode: 'PADS' | 'WHEELS';
  gimbalDeg: number;
  burnPreview: boolean;
  retroPreview: boolean;
  jumpPreview: boolean;
  spotlightOn: boolean;
  cycleAll: boolean;
}

export interface HangarCallbacks {
  onBlueprintPreview: (blueprint: BlockShipBlueprint) => void;
  onApplyAndClose: (blueprint: BlockShipBlueprint) => void;
  onCancel: () => void;
  onSelectCameraPreset: (preset: HangarCameraPreset) => void;
  onToolStateChange: (state: HangarBuildToolState) => void;
  onTestbenchChange: (state: HangarTestbenchState) => void;
  onUndo: () => void;
  onDropTest: () => void;
}

type ActivePaletteTab = BlockCategory | 'presets' | 'finish';

function previewWingPosition(blueprint?: BlockShipBlueprint): number {
  return blueprint?.blocks.some((b) => b.type === 'wing-shield' || b.type === 'wing-carrier') ? 0 : 1;
}

export function defaultTestbenchState(blueprint?: BlockShipBlueprint): HangarTestbenchState {
  return {
    wings: previewWingPosition(blueprint),
    airbrakes: 0.25,
    gear: 1,
    gearMode: 'PADS',
    gimbalDeg: 90,
    burnPreview: false,
    retroPreview: false,
    jumpPreview: false,
    spotlightOn: true,
    cycleAll: false,
  };
}

export function defaultBuildToolState(): HangarBuildToolState {
  return {
    tool: 'place',
    selectedBlock: 'hull-cube',
    rotY: 0,
    mirrorX: true,
  };
}

/**
 * Freeform 3D Box-Snapping Shipworks Hangar UI.
 * Left panel: block catalog + curated presets + 4 industrial finishes & wear.
 * Top bar: Place / Delete tools, Rotate 90°, X-Mirror toggle, Undo, camera presets, Apply & Fly.
 * Right panel: live Bounded Flight Specs, block counts, warnings, and share code.
 * Bottom bar: live articulation testbench driving the real ShipRenderer.
 */
export class HangarUI {
  readonly root: HTMLElement;
  readonly viewport: HTMLElement;
  readonly balance: HangarBalance;
  private readonly callbacks: HangarCallbacks;

  private open = false;
  private activeTab: ActivePaletteTab = 'presets';
  private draftBlueprint: BlockShipBlueprint = createDefaultBlueprint();
  private toolState: HangarBuildToolState = defaultBuildToolState();
  private testbench: HangarTestbenchState = defaultTestbenchState();

  private readonly tabButtons = new Map<ActivePaletteTab, HTMLButtonElement>();
  private readonly cameraButtons = new Map<HangarCameraPreset, HTMLButtonElement>();
  private placeBtn!: HTMLButtonElement;
  private deleteBtn!: HTMLButtonElement;
  private rotateBtn!: HTMLButtonElement;
  private mirrorBtn!: HTMLButtonElement;
  private undoBtn!: HTMLButtonElement;

  private cardsTitle!: HTMLElement;
  private cardsSubtitle!: HTMLElement;
  private cardsGrid!: HTMLElement;

  // Right spec telemetry
  private specCertified!: HTMLElement;
  private specBlocks!: HTMLElement;
  private specMass!: HTMLElement;
  private specManifest!: HTMLElement;
  private specWarnings!: HTMLElement;
  private copyBtn!: HTMLButtonElement;
  private readonly specBars: Record<string, { fill: HTMLElement; value: HTMLElement }> = {};

  // Bottom testbench controls
  private wingSlider!: HTMLInputElement;
  private wingTarget: number | null = null;
  private brakeSlider!: HTMLInputElement;
  private gearSlider!: HTMLInputElement;
  private gimbalSlider!: HTMLInputElement;
  private wingVal!: HTMLElement;
  private brakeVal!: HTMLElement;
  private gearVal!: HTMLElement;
  private gimbalVal!: HTMLElement;
  private gearModeBtn!: HTMLButtonElement;
  private burnBtn!: HTMLButtonElement;
  private retroBtn!: HTMLButtonElement;
  private jumpBtn!: HTMLButtonElement;
  private lightBtn!: HTMLButtonElement;
  private cycleBtn!: HTMLButtonElement;

  constructor(container: HTMLElement, callbacks: HangarCallbacks) {
    this.callbacks = callbacks;
    this.root = el('div', 'ah-hangar', container);
    this.root.hidden = true;
    this.viewport = el('div', 'ah-hangar-viewport', this.root);
    this.balance = new HangarBalance(this.viewport);
    this.buildTopBar();
    this.buildLeftPanel();
    this.buildRightPanel();
    this.buildBottomTestbench();
    this.syncToolButtons();
    this.renderCards();
    this.renderSpecs();
  }

  isOpen(): boolean {
    return this.open;
  }

  setOpen(open: boolean, blueprint?: BlockShipBlueprint): void {
    this.open = open;
    this.root.hidden = !open;
    if (open && blueprint) {
      this.draftBlueprint = cloneBlueprint(blueprint);
      this.testbench = defaultTestbenchState(blueprint);
      this.wingTarget = null;
      this.toolState = { ...this.toolState, tool: 'place' };
      this.syncToolButtons();
      this.syncTestbenchDom();
      this.renderCards();
      this.renderSpecs();
      this.callbacks.onToolStateChange({ ...this.toolState });
      this.callbacks.onTestbenchChange({ ...this.testbench });
    }
  }

  /** Called by GameEngine after a 3D click-to-snap placement, deletion, or undo. */
  syncBlueprint(blueprint: BlockShipBlueprint, canUndo: boolean): void {
    this.draftBlueprint = cloneBlueprint(blueprint);
    this.undoBtn.disabled = !canUndo;
    this.renderSpecs();
    if (this.activeTab === 'finish' || this.activeTab === 'presets') {
      this.renderCards();
    }
  }

  getToolState(): HangarBuildToolState {
    return { ...this.toolState };
  }

  rotateSelectedBlock(): void {
    this.toolState.rotY = (((this.toolState.rotY + 1) % 4) as 0 | 1 | 2 | 3);
    this.syncToolButtons();
    this.callbacks.onToolStateChange({ ...this.toolState });
  }

  toggleMirrorX(): void {
    this.toolState.mirrorX = !this.toolState.mirrorX;
    this.syncToolButtons();
    this.callbacks.onToolStateChange({ ...this.toolState });
  }

  toggleWingPreview(): void {
    if (this.testbench.cycleAll) {
      this.testbench.cycleAll = false;
      this.testbench.wings = Number(this.wingSlider.value) / 100;
      this.syncTestbenchDom();
    }
    this.wingTarget = (this.wingTarget ?? this.testbench.wings) < 0.5 ? 1 : 0;
  }

  advanceWingPreview(dt: number): void {
    if (this.wingTarget === null) return;
    const remaining = this.wingTarget - this.testbench.wings;
    this.testbench.wings += Math.sign(remaining) * Math.min(Math.abs(remaining), dt / 1.5);
    if (this.testbench.wings === this.wingTarget) this.wingTarget = null;
    const value = Math.round(this.testbench.wings * 100);
    this.wingSlider.value = String(value);
    setText(this.wingVal, value + '%');
    this.callbacks.onTestbenchChange({ ...this.testbench });
  }

  syncAnimatedTestbench(wings: number, airbrakes: number, gear: number, gimbalDeg: number): void {
    if (!this.open || !this.testbench.cycleAll) return;
    this.wingSlider.value = String(Math.round(wings * 100));
    this.brakeSlider.value = String(Math.round(airbrakes * 100));
    this.gearSlider.value = String(Math.round(gear * 100));
    this.gimbalSlider.value = String(Math.round(gimbalDeg));
    setText(this.wingVal, `${Math.round(wings * 100)}%`);
    setText(this.brakeVal, `${Math.round(airbrakes * 100)}%`);
    setText(this.gearVal, `${Math.round(gear * 100)}%`);
    setText(this.gimbalVal, `${Math.round(gimbalDeg)}°`);
  }

  dispose(): void {
    this.root.remove();
  }

  // -------------------------------------------------------------------------
  // Layout builders
  // -------------------------------------------------------------------------

  private buildTopBar(): void {
    const bar = el('header', 'ah-hangar-top ah-hangar-panel ah-panel', this.root);
    const brand = el('div', 'ah-hangar-brand', bar);
    el('span', 'ah-hangar-kicker', brand, 'MODULAR ASSEMBLY BAY');
    el('strong', 'ah-hangar-title', brand, 'ASTRAL SHIPWORKS');

    // Freeform build tools right in the top bar
    const tools = el('div', 'ah-hangar-cams', bar);
    this.placeBtn = button('ah-btn ah-btn--sm', tools, 'FIT PART', 'Left-click any face to connect a block', () => {
      this.toolState.tool = 'place';
      this.syncToolButtons();
      this.callbacks.onToolStateChange({ ...this.toolState });
    });
    this.deleteBtn = button('ah-btn ah-btn--sm', tools, 'DELETE', 'Click a block to remove it (or right-click anytime)', () => {
      this.toolState.tool = 'delete';
      this.syncToolButtons();
      this.callbacks.onToolStateChange({ ...this.toolState });
    });
    this.rotateBtn = button('ah-btn ah-btn--sm', tools, 'ROT 0° [R]', 'Rotate block 90 degrees [R]', () => {
      this.rotateSelectedBlock();
    });
    this.mirrorBtn = button('ah-btn ah-btn--sm', tools, 'MIRROR X [X]', 'Mirror left/right symmetry [X]', () => {
      this.toggleMirrorX();
    });
    this.undoBtn = button('ah-btn ah-btn--sm', tools, 'UNDO', 'Undo last placement or removal [Ctrl+Z]', () => {
      this.callbacks.onUndo();
    });
    this.undoBtn.disabled = true;

    const camGroup = el('div', 'ah-hangar-cams', bar);
    const cams: ReadonlyArray<[HangarCameraPreset, string]> = [
      ['overview', 'OVERVIEW'],
      ['bow', 'BOW'],
      ['chase', 'CHASE'],
      ['profile', 'SIDE'],
      ['belly', 'BELLY'],
      ['cockpit', 'COCKPIT'],
    ];
    for (const [id, label] of cams) {
      const b = button('ah-btn ah-btn--sm', camGroup, label, `Camera: ${label}`, () => {
        for (const [cid, btn] of this.cameraButtons) setPressed(btn, cid === id);
        this.callbacks.onSelectCameraPreset(id);
      });
      setPressed(b, id === 'overview');
      this.cameraButtons.set(id, b);
    }

    const actions = el('div', 'ah-hangar-actions', bar);
    button('ah-btn ah-btn--sm', actions, 'CANCEL', 'Discard edits and return', () => this.callbacks.onCancel());
    button('ah-btn ah-btn--primary ah-btn--sm', actions, 'APPLY & FLY', 'Save custom block ship and fly it now', () =>
      this.callbacks.onApplyAndClose(cloneBlueprint(this.draftBlueprint))
    );
  }

  private buildLeftPanel(): void {
    const panel = el('aside', 'ah-hangar-left ah-hangar-panel ah-panel', this.root);
    const tabs = el('div', 'ah-hangar-tabs', panel);
    for (const cat of BLOCK_CATEGORIES) {
      const b = button('ah-hangar-tab', tabs, cat.label, `${cat.label} blocks`, () => this.selectTab(cat.id));
      this.tabButtons.set(cat.id, b);
    }
    const presetBtn = button('ah-hangar-tab ah-hangar-tab--accent', tabs, 'PRESETS', 'Starter block ships', () =>
      this.selectTab('presets')
    );
    this.tabButtons.set('presets', presetBtn);

    const finishBtn = button('ah-hangar-tab ah-hangar-tab--accent', tabs, 'FINISH', 'Armor finish & weathering', () =>
      this.selectTab('finish')
    );
    this.tabButtons.set('finish', finishBtn);

    const head = el('div', 'ah-hangar-slot-head', panel);
    this.cardsTitle = el('div', 'ah-hangar-slot-title', head);
    this.cardsSubtitle = el('div', 'ah-hangar-slot-sub', head);

    this.cardsGrid = el('div', 'ah-hangar-cards', panel);
    this.updateTabActiveState();
  }

  private buildRightPanel(): void {
    const panel = el('aside', 'ah-hangar-right ah-hangar-panel ah-panel', this.root);
    const head = el('div', 'ah-hangar-spec-head', panel);
    el('span', 'ah-label', head, 'BOUNDED FLIGHT SPECS');
    this.specCertified = el('span', 'ah-badge', head, 'CERTIFIED');
    setData(this.specCertified, 'tone', 'ready');

    const rows: ReadonlyArray<[string, string]> = [
      ['mainThrust', 'MAIN THRUST'],
      ['vtolThrust', 'VTOL / RETRO'],
      ['glideLift', 'WING GLIDE LIFT'],
      ['airbrakeDrag', 'AIRBRAKE DRAG'],
      ['agility', 'RCS AGILITY'],
      ['fuelEfficiency', 'DELTA-V ECONOMY'],
      ['gearTolerance', 'GEAR TOLERANCE'],
    ];
    const list = el('div', 'ah-hangar-specs', panel);
    for (const [key, label] of rows) {
      const row = el('div', 'ah-hangar-spec-row', list);
      const top = el('div', 'ah-hangar-spec-top', row);
      el('span', 'ah-label', top, label);
      const val = el('span', 'ah-value ah-hangar-spec-val', top, '—');
      const track = el('div', 'ah-progress', row);
      const fill = el('div', 'ah-progress__fill', track);
      this.specBars[key] = { fill, value: val };
    }

    const meta = el('div', 'ah-hangar-meta', panel);
    const blkRow = el('div', 'ah-row', meta);
    el('span', 'ah-label', blkRow, 'BLOCKS');
    this.specBlocks = el('span', 'ah-value', blkRow, '—');

    const massRow = el('div', 'ah-row', meta);
    el('span', 'ah-label', massRow, 'DRY MASS');
    this.specMass = el('span', 'ah-value', massRow, '—');

    this.specManifest = el('div', 'ah-hangar-manifest', panel);
    this.specWarnings = el('div', 'ah-hangar-warnings', panel);

    const footer = el('div', 'ah-hangar-spec-actions', panel);
    this.copyBtn = button('ah-btn ah-btn--sm', footer, 'COPY CODE', 'Copy blueprint share code', () => {
      const code = encodeBlueprintCode(this.draftBlueprint);
      navigator.clipboard?.writeText(code).catch(() => {});
      setText(this.copyBtn, 'COPIED');
      window.setTimeout(() => setText(this.copyBtn, 'COPY CODE'), 1400);
    });
    button('ah-btn ah-btn--sm', footer, 'SCRATCH CORE', 'Clear to minimal core frame to build from zero', () => {
      const core = BLOCK_SHIP_PRESETS.find((p) => p.id === 'starter-core')!.create();
      this.draftBlueprint = core;
      this.renderSpecs();
      this.callbacks.onBlueprintPreview(cloneBlueprint(this.draftBlueprint));
    });

    el(
      'p',
      'ah-hangar-note',
      panel,
      'Click a face to fit a part. Right-click to remove it. Drag to orbit and scroll to zoom.'
    );
  }

  private buildBottomTestbench(): void {
    const bar = el('footer', 'ah-hangar-bottom ah-hangar-panel ah-panel', this.root);

    const makeSlider = (
      label: string,
      min: number,
      max: number,
      value: number,
      onInput: (n: number) => void
    ): { input: HTMLInputElement; readout: HTMLElement } => {
      const wrap = el('label', 'ah-hangar-slider', bar);
      const top = el('span', 'ah-hangar-slider-top', wrap);
      el('span', 'ah-label', top, label);
      const readout = el('span', 'ah-value', top, '');
      const input = document.createElement('input');
      input.type = 'range';
      input.min = String(min);
      input.max = String(max);
      input.value = String(value);
      input.addEventListener('input', () => {
        this.testbench.cycleAll = false;
        setPressed(this.cycleBtn, false);
        onInput(Number(input.value));
        this.callbacks.onTestbenchChange({ ...this.testbench });
      });
      wrap.append(input);
      return { input, readout };
    };

    const w = makeSlider('WINGS [J]', 0, 100, 100, (n) => {
      this.wingTarget = null;
      this.testbench.wings = n / 100;
      setText(this.wingVal, `${n}%`);
    });
    this.wingSlider = w.input;
    this.wingVal = w.readout;

    const b = makeSlider('BRAKES [I]', 0, 100, 25, (n) => {
      this.testbench.airbrakes = n / 100;
      setText(this.brakeVal, `${n}%`);
    });
    this.brakeSlider = b.input;
    this.brakeVal = b.readout;

    const g = makeSlider('GEAR [G]', 0, 100, 100, (n) => {
      this.testbench.gear = n / 100;
      setText(this.gearVal, `${n}%`);
    });
    this.gearSlider = g.input;
    this.gearVal = g.readout;

    const t = makeSlider('GIMBAL 360°', -180, 180, 90, (n) => {
      this.testbench.gimbalDeg = n;
      setText(this.gimbalVal, `${n}°`);
    });
    this.gimbalSlider = t.input;
    this.gimbalVal = t.readout;

    const toggles = el('div', 'ah-hangar-toggles', bar);
    this.gearModeBtn = button('ah-btn ah-btn--sm', toggles, 'MODE: PADS', 'Toggle runway wheels vs VTOL pads', () => {
      this.testbench.gearMode = this.testbench.gearMode === 'PADS' ? 'WHEELS' : 'PADS';
      this.syncTestbenchDom();
      this.callbacks.onTestbenchChange({ ...this.testbench });
    });
    this.burnBtn = button('ah-btn ah-btn--sm', toggles, 'BURN', 'Fire all placed Furnace Main Drives & Vector Pods', () => {
      this.testbench.burnPreview = !this.testbench.burnPreview;
      if (this.testbench.burnPreview) this.testbench.retroPreview = false;
      this.syncTestbenchDom();
      this.callbacks.onTestbenchChange({ ...this.testbench });
    });
    this.retroBtn = button('ah-btn ah-btn--sm', toggles, 'RETRO', 'Preview reverse braking thrust', () => {
      this.testbench.retroPreview = !this.testbench.retroPreview;
      if (this.testbench.retroPreview) {
        this.testbench.burnPreview = false;
        this.testbench.gimbalDeg = 180;
      }
      this.syncTestbenchDom();
      this.callbacks.onTestbenchChange({ ...this.testbench });
    });
    this.jumpBtn = button('ah-btn ah-btn--sm', toggles, 'JUMP', 'Charge placed Jump Stator Rings', () => {
      this.testbench.jumpPreview = !this.testbench.jumpPreview;
      this.syncTestbenchDom();
      this.callbacks.onTestbenchChange({ ...this.testbench });
    });
    this.lightBtn = button('ah-btn ah-btn--sm', toggles, 'LIGHTS', 'Toggle bridge spotlights', () => {
      this.testbench.spotlightOn = !this.testbench.spotlightOn;
      this.syncTestbenchDom();
      this.callbacks.onTestbenchChange({ ...this.testbench });
    });
    this.cycleBtn = button('ah-btn ah-btn--sm', toggles, 'CYCLE', 'Animate all moving parts', () => {
      this.wingTarget = null;
      this.testbench.cycleAll = !this.testbench.cycleAll;
      this.syncTestbenchDom();
      this.callbacks.onTestbenchChange({ ...this.testbench });
    });
    button('ah-btn ah-btn--sm', toggles, 'DROP', 'Test live oleo suspension compression', () => {
      this.testbench.gear = 1;
      this.syncTestbenchDom();
      this.callbacks.onTestbenchChange({ ...this.testbench });
      this.callbacks.onDropTest();
    });

    this.syncTestbenchDom();
  }

  // -------------------------------------------------------------------------
  // State & rendering
  // -------------------------------------------------------------------------

  private selectTab(tab: ActivePaletteTab): void {
    this.cardsGrid.scrollTop = 0;
    this.cardsGrid.scrollLeft = 0;
    this.activeTab = tab;
    this.updateTabActiveState();
    this.renderCards();
  }

  private updateTabActiveState(): void {
    for (const [id, btn] of this.tabButtons) {
      setPressed(btn, id === this.activeTab);
    }
  }

  private syncToolButtons(): void {
    setPressed(this.placeBtn, this.toolState.tool === 'place');
    setPressed(this.deleteBtn, this.toolState.tool === 'delete');
    setText(this.rotateBtn, `ROT ${this.toolState.rotY * 90}° [R]`);
    setPressed(this.mirrorBtn, this.toolState.mirrorX);
    setText(this.mirrorBtn, this.toolState.mirrorX ? 'MIRROR: ON [X]' : 'MIRROR: OFF [X]');
  }

  private syncTestbenchDom(): void {
    const tb = this.testbench;
    this.wingSlider.value = String(Math.round(tb.wings * 100));
    this.brakeSlider.value = String(Math.round(tb.airbrakes * 100));
    this.gearSlider.value = String(Math.round(tb.gear * 100));
    this.gimbalSlider.value = String(Math.round(tb.gimbalDeg));
    setText(this.wingVal, `${Math.round(tb.wings * 100)}%`);
    setText(this.brakeVal, `${Math.round(tb.airbrakes * 100)}%`);
    setText(this.gearVal, `${Math.round(tb.gear * 100)}%`);
    setText(this.gimbalVal, `${Math.round(tb.gimbalDeg)}°`);
    setText(this.gearModeBtn, `MODE: ${tb.gearMode}`);
    setPressed(this.gearModeBtn, tb.gearMode === 'WHEELS');
    setPressed(this.burnBtn, tb.burnPreview);
    setPressed(this.retroBtn, tb.retroPreview);
    setPressed(this.jumpBtn, tb.jumpPreview);
    setPressed(this.lightBtn, tb.spotlightOn);
    setPressed(this.cycleBtn, tb.cycleAll);
  }

  private renderCards(): void {
    this.cardsGrid.replaceChildren();

    if (this.activeTab === 'presets') {
      setText(this.cardsTitle, 'Fleet blueprints');
      setText(this.cardsSubtitle, 'Choose a ship to preview and customize');
      for (const preset of BLOCK_SHIP_PRESETS) {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'ah-hangar-card';
        const model = preset.create();
        card.dataset.selected = String(this.draftBlueprint.name === model.name);
        const preview = el('img', 'ah-fleet-preview', card);
        preview.src = '/fleet/' + preset.id + '.png';
        preview.alt = '';
        preview.loading = 'lazy';
        card.addEventListener('click', () => {
          this.draftBlueprint = cloneBlueprint(model);
          this.wingTarget = null;
          if (!this.testbench.cycleAll) {
            this.testbench.wings = previewWingPosition(model);
            this.syncTestbenchDom();
            this.callbacks.onTestbenchChange({ ...this.testbench });
          }
          this.renderCards();
          this.renderSpecs();
          this.callbacks.onBlueprintPreview(cloneBlueprint(this.draftBlueprint));
        });
        const top = el('div', 'ah-hangar-card-top', card);
        el('span', 'ah-hangar-card-code', top, computeBlockShipSpec(model).dryMassTons.toFixed(1) + ' t');
        el('span', 'ah-hangar-card-pill', top, `${model.blocks.length} PARTS`);
        el('strong', 'ah-hangar-card-name', card, preset.name);
        el('span', 'ah-hangar-card-tag', card, preset.tagline);
        this.cardsGrid.append(card);
      }
      return;
    }

    if (this.activeTab === 'finish') {
      setText(this.cardsTitle, 'Industrial Armor Finish');
      setText(this.cardsSubtitle, 'Applies live across every placed block');
      for (const fin of FINISH_CATALOG) {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'ah-hangar-card';
        card.dataset.selected = String(this.draftBlueprint.finish === fin.id);
        card.addEventListener('click', () => this.selectFinish(fin.id));
        const top = el('div', 'ah-hangar-card-top', card);
        el('span', 'ah-hangar-card-code', top, fin.code);
        const sw = el('span', 'ah-hangar-swatches', top);
        for (const hex of fin.swatches) {
          const chip = el('span', 'ah-hangar-swatch', sw);
          chip.style.background = hex;
        }
        el('strong', 'ah-hangar-card-name', card, fin.name);
        el('span', 'ah-hangar-card-tag', card, fin.tagline);
        this.cardsGrid.append(card);
      }

      const wearWrap = el('div', 'ah-hangar-wear', this.cardsGrid);
      const wearTop = el('div', 'ah-hangar-slider-top', wearWrap);
      el('span', 'ah-label', wearTop, 'WEATHERING & SOOT WEAR');
      const wearOut = el('span', 'ah-value', wearTop, `${Math.round(this.draftBlueprint.wear * 100)}%`);
      const wearInput = document.createElement('input');
      wearInput.type = 'range';
      wearInput.min = '0';
      wearInput.max = '100';
      wearInput.value = String(Math.round(this.draftBlueprint.wear * 100));
      wearInput.addEventListener('input', () => {
        const n = Number(wearInput.value);
        this.draftBlueprint.wear = n / 100;
        setText(wearOut, `${n}%`);
        this.callbacks.onBlueprintPreview(cloneBlueprint(this.draftBlueprint));
      });
      wearWrap.append(wearInput);
      return;
    }

    const cat = this.activeTab;
    const catMeta = BLOCK_CATEGORIES.find((c) => c.id === cat)!;
    setText(this.cardsTitle, `${catMeta.label} Modules`);
    setText(this.cardsSubtitle, 'Select a block, then click any face on your ship to connect');

    const blocks = BLOCK_CATALOG.filter((b) => b.category === cat);
    for (const def of blocks) {
      const selected = this.toolState.tool === 'place' && this.toolState.selectedBlock === def.id;
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'ah-hangar-card';
      card.dataset.selected = String(selected);
      card.addEventListener('click', () => {
        this.toolState.tool = 'place';
        this.toolState.selectedBlock = def.id;
        this.syncToolButtons();
        this.renderCards();
        this.callbacks.onToolStateChange({ ...this.toolState });
      });

      const top = el('div', 'ah-hangar-card-top', card);
      el('span', 'ah-hangar-card-code', top, def.code);
      const chip = el('span', 'ah-hangar-swatch', top);
      chip.style.background = def.swatch;
      el('strong', 'ah-hangar-card-name', card, def.name);
      el('span', 'ah-hangar-card-tag', card, def.tagline);
      el('span', 'ah-hangar-card-stats', card, `${def.massTons.toFixed(1)} t`);
      this.cardsGrid.append(card);
    }
  }

  private selectFinish(finish: FinishId): void {
    this.draftBlueprint.finish = finish;
    this.renderCards();
    this.callbacks.onBlueprintPreview(cloneBlueprint(this.draftBlueprint));
  }

  private renderSpecs(): void {
    const spec = computeBlockShipSpec(this.draftBlueprint);
    this.balance.setBlueprint(spec.blueprint);
    const c = spec.constants;

    const setBar = (key: string, ratio: number, text: string): void => {
      const entry = this.specBars[key];
      if (!entry) return;
      const pct = Math.max(12, Math.min(100, ((ratio - 0.65) / 0.7) * 100));
      entry.fill.style.width = `${pct.toFixed(1)}%`;
      setText(entry.value, text);
    };

    setBar('mainThrust', spec.ratios.mainThrust, `${c.MAIN_ENGINE_ACCEL.toFixed(1)} m/s²`);
    setBar('vtolThrust', spec.ratios.vtolThrust, `${c.VTOL_ACCEL.toFixed(1)} m/s²`);
    setBar('glideLift', spec.ratios.glideLift, `${Math.round(c.GLIDE_LIFT_MUL * 100)}%`);
    setBar('airbrakeDrag', spec.ratios.airbrakeDrag, `${Math.round(c.AIRBRAKE_DRAG_MUL * 100)}%`);
    setBar('agility', spec.ratios.agility, `${c.RCS_ANGULAR_ACCEL.toFixed(2)} rad/s²`);
    const dvKmS = ((1 / c.FUEL_BURN_RATE) * c.MAIN_ENGINE_ACCEL) / 1000;
    setBar('fuelEfficiency', spec.ratios.fuelEfficiency, `${dvKmS.toFixed(1)} km/s ΔV`);
    setBar(
      'gearTolerance',
      spec.ratios.gearTolerance,
      `${c.SAFE_LANDING_SPEED.toFixed(1)} m/s · ${c.SAFE_LANDING_SLOPE_DEG.toFixed(0)}°`
    );

    setText(this.specBlocks, `${spec.blockCount} / ${BUILD_BOUNDS.maxBlocks}`);
    setText(this.specMass, `${spec.dryMassTons.toFixed(1)} t`);
    setText(this.specCertified, spec.certified ? 'CERTIFIED' : 'ADVISORY');
    setData(this.specCertified, 'tone', spec.certified ? 'ready' : 'warn');

    setText(
      this.specManifest,
      `Drives ${spec.counts.mainEngines} · Pods ${spec.counts.vtolPods} · Wings ${spec.counts.wings} · Brakes ${spec.counts.airbrakes} · Gear ${spec.counts.gearPods}`
    );

    this.specWarnings.replaceChildren();
    for (const w of spec.warnings) {
      el('div', 'ah-hangar-warn-item', this.specWarnings, `▲ ${w}`);
    }
  }
}
