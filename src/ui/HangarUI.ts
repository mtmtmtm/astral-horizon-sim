import {
  computeShipSpec,
  DEFAULT_SHIP_CONFIG,
  encodeShipCode,
  FINISH_CATALOG,
  PART_CATALOG,
  SLOT_META,
  type FinishId,
  type MechanicalSlotId,
  type PartDefinition,
  type ShipConfig,
} from '../core/shipConfig.ts';
import { button, el, setData, setPressed, setText } from './dom.ts';

export type HangarCameraPreset = 'overview' | 'bow' | 'chase' | 'profile' | 'belly' | 'cockpit';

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
  onConfigPreview: (config: ShipConfig) => void;
  onApplyAndClose: (config: ShipConfig) => void;
  onCancel: () => void;
  onSelectCameraPreset: (preset: HangarCameraPreset) => void;
  onFocusSlot: (slot: MechanicalSlotId) => void;
  onTestbenchChange: (state: HangarTestbenchState) => void;
  onDropTest: () => void;
}

type ActiveTab = MechanicalSlotId | 'finish';

export function defaultTestbenchState(): HangarTestbenchState {
  return {
    wings: 1,
    airbrakes: 0.35,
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

/**
 * In-game 3D Shipworks Hangar UI.
 * Transparent center viewport allows free 3D orbiting & zooming; docked panels
 * provide modular slot selection, 4 live industrial finishes + wear, bounded flight
 * spec telemetry, share codes, and an interactive articulation testbench.
 */
export class HangarUI {
  readonly root: HTMLElement;
  private readonly callbacks: HangarCallbacks;

  private open = false;
  private activeTab: ActiveTab = 'spine';
  private draftConfig: ShipConfig = { ...DEFAULT_SHIP_CONFIG };
  private testbench: HangarTestbenchState = defaultTestbenchState();

  private readonly tabButtons = new Map<ActiveTab, HTMLButtonElement>();
  private readonly cameraButtons = new Map<HangarCameraPreset, HTMLButtonElement>();
  private cardsTitle!: HTMLElement;
  private cardsSubtitle!: HTMLElement;
  private cardsGrid!: HTMLElement;

  // Spec bars
  private specCertified!: HTMLElement;
  private specMass!: HTMLElement;
  private specCode!: HTMLElement;
  private copyBtn!: HTMLButtonElement;
  private readonly specBars: Record<
    string,
    { fill: HTMLElement; value: HTMLElement }
  > = {};

  // Testbench inputs (synced when Cycle All runs)
  private wingSlider!: HTMLInputElement;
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
    this.buildTopBar();
    this.buildLeftPanel();
    this.buildRightPanel();
    this.buildBottomTestbench();
    this.renderCards();
    this.renderSpecs();
  }

  isOpen(): boolean {
    return this.open;
  }

  setOpen(open: boolean, config?: ShipConfig): void {
    this.open = open;
    this.root.hidden = !open;
    if (open && config) {
      this.draftConfig = { ...config };
      this.testbench = defaultTestbenchState();
      this.syncTestbenchDom();
      this.renderCards();
      this.renderSpecs();
      this.callbacks.onTestbenchChange({ ...this.testbench });
    }
  }

  getTestbenchState(): HangarTestbenchState {
    return { ...this.testbench };
  }

  /** Syncs slider readouts while Cycle All animation is running. */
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
    el('span', 'ah-hangar-kicker', brand, 'MODULAR ASSEMBLY BAY · SLICE 1');
    el('strong', 'ah-hangar-title', brand, 'ASTRAL SHIPWORKS');

    const camGroup = el('div', 'ah-hangar-cams', bar);
    const cams: ReadonlyArray<[HangarCameraPreset, string]> = [
      ['overview', 'OVERVIEW'],
      ['bow', 'BOW'],
      ['chase', 'CHASE'],
      ['profile', 'PROFILE'],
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
    button('ah-btn ah-btn--sm', actions, 'CANCEL', 'Discard changes and return', () => this.callbacks.onCancel());
    button('ah-btn ah-btn--primary ah-btn--sm', actions, 'APPLY & RETURN', 'Apply build and return to pad', () =>
      this.callbacks.onApplyAndClose({ ...this.draftConfig })
    );
  }

  private buildLeftPanel(): void {
    const panel = el('aside', 'ah-hangar-left ah-hangar-panel ah-panel', this.root);
    const tabs = el('div', 'ah-hangar-tabs', panel);
    for (const slot of SLOT_META) {
      const b = button('ah-hangar-tab', tabs, slot.shortLabel, slot.label, () => this.selectTab(slot.id));
      this.tabButtons.set(slot.id, b);
    }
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
    this.specCertified = el('span', 'ah-badge', head, 'AUTOPILOT CERTIFIED');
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
    const massRow = el('div', 'ah-row', meta);
    el('span', 'ah-label', massRow, 'DRY MASS');
    this.specMass = el('span', 'ah-value', massRow, '—');

    const codeRow = el('div', 'ah-row', meta);
    el('span', 'ah-label', codeRow, 'BUILD CODE');
    this.specCode = el('span', 'ah-value ah-hangar-code', codeRow, 'AH1-0000-5');

    const footer = el('div', 'ah-hangar-spec-actions', panel);
    this.copyBtn = button('ah-btn ah-btn--sm', footer, 'COPY CODE', 'Copy build share code', () => {
      const code = encodeShipCode(this.draftConfig);
      navigator.clipboard?.writeText(code).catch(() => {});
      setText(this.copyBtn, 'COPIED');
      window.setTimeout(() => setText(this.copyBtn, 'COPY CODE'), 1400);
    });
    button('ah-btn ah-btn--sm', footer, 'RESET BUILD', 'Restore default factory build', () => {
      this.draftConfig = { ...DEFAULT_SHIP_CONFIG };
      this.renderCards();
      this.renderSpecs();
      this.callbacks.onConfigPreview({ ...this.draftConfig });
    });

    el(
      'p',
      'ah-hangar-note',
      panel,
      'Stats apply live to both manual flight and all autopilot modes within safe certified envelopes. Drag center viewport to inspect.'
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
      this.testbench.wings = n / 100;
      setText(this.wingVal, `${n}%`);
    });
    this.wingSlider = w.input;
    this.wingVal = w.readout;

    const b = makeSlider('BRAKES [I]', 0, 100, 35, (n) => {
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
    this.burnBtn = button('ah-btn ah-btn--sm', toggles, 'BURN TEST', 'Fire main fusion drive & sub-engines', () => {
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
    this.jumpBtn = button('ah-btn ah-btn--sm', toggles, 'JUMP RING', 'Charge concentric jump drive ring', () => {
      this.testbench.jumpPreview = !this.testbench.jumpPreview;
      this.syncTestbenchDom();
      this.callbacks.onTestbenchChange({ ...this.testbench });
    });
    this.lightBtn = button('ah-btn ah-btn--sm', toggles, 'LIGHTS', 'Toggle twin hull spotlights', () => {
      this.testbench.spotlightOn = !this.testbench.spotlightOn;
      this.syncTestbenchDom();
      this.callbacks.onTestbenchChange({ ...this.testbench });
    });
    this.cycleBtn = button('ah-btn ah-btn--sm', toggles, 'CYCLE ALL', 'Animate all hydraulic mechanisms', () => {
      this.testbench.cycleAll = !this.testbench.cycleAll;
      this.syncTestbenchDom();
      this.callbacks.onTestbenchChange({ ...this.testbench });
    });
    button('ah-btn ah-btn--sm', toggles, 'DROP TEST', 'Test live oleo suspension compression', () => {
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

  private selectTab(tab: ActiveTab): void {
    this.activeTab = tab;
    this.updateTabActiveState();
    this.renderCards();
    if (tab !== 'finish') {
      for (const btn of this.cameraButtons.values()) setPressed(btn, false);
      this.callbacks.onFocusSlot(tab);
    }
  }

  private updateTabActiveState(): void {
    for (const [id, btn] of this.tabButtons) {
      setPressed(btn, id === this.activeTab);
    }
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
    if (this.activeTab === 'finish') {
      setText(this.cardsTitle, 'Industrial Armor Finish & Weathering');
      setText(this.cardsSubtitle, '4 live PBR palettes + grime/soot wear slider');
      for (const fin of FINISH_CATALOG) {
        const selected = this.draftConfig.finish === fin.id;
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'ah-hangar-card';
        card.dataset.selected = String(selected);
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

      // Live weathering / grime slider
      const wearWrap = el('div', 'ah-hangar-wear', this.cardsGrid);
      const wearTop = el('div', 'ah-hangar-slider-top', wearWrap);
      el('span', 'ah-label', wearTop, 'WEATHERING & SOOT WEAR');
      const wearOut = el('span', 'ah-value', wearTop, `${Math.round(this.draftConfig.wear * 100)}%`);
      const wearInput = document.createElement('input');
      wearInput.type = 'range';
      wearInput.min = '0';
      wearInput.max = '100';
      wearInput.value = String(Math.round(this.draftConfig.wear * 100));
      wearInput.addEventListener('input', () => {
        const n = Number(wearInput.value);
        this.draftConfig.wear = n / 100;
        setText(wearOut, `${n}%`);
        this.renderSpecs();
        this.callbacks.onConfigPreview({ ...this.draftConfig });
      });
      wearWrap.append(wearInput);
      return;
    }

    const slot = this.activeTab;
    const meta = SLOT_META.find((s) => s.id === slot)!;
    setText(this.cardsTitle, meta.label);
    setText(this.cardsSubtitle, 'Slot A Gold Standard live · Slots B–D unlock in Phase 2');

    const parts = PART_CATALOG[slot];
    const currentId = this.draftConfig[slot];
    for (const part of parts) {
      const selected = part.available && currentId === part.id;
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'ah-hangar-card';
      card.dataset.selected = String(selected);
      card.dataset.locked = String(!part.available);
      card.disabled = !part.available;
      if (part.available) {
        card.addEventListener('click', () => this.selectPart(slot, part));
      }

      const top = el('div', 'ah-hangar-card-top', card);
      el('span', 'ah-hangar-card-code', top, part.code);
      const badge = el(
        'span',
        'ah-hangar-card-pill',
        top,
        selected ? 'INSTALLED' : part.available ? 'READY' : 'PHASE 2'
      );
      badge.dataset.state = selected ? 'installed' : part.available ? 'ready' : 'locked';

      el('strong', 'ah-hangar-card-name', card, part.name);
      el('span', 'ah-hangar-card-tag', card, part.tagline);
      el('span', 'ah-hangar-card-stats', card, formatPartStatSummary(part));
      this.cardsGrid.append(card);
    }
  }

  private selectPart(slot: MechanicalSlotId, part: PartDefinition): void {
    this.draftConfig = { ...this.draftConfig, [slot]: part.id };
    this.renderCards();
    this.renderSpecs();
    this.callbacks.onConfigPreview({ ...this.draftConfig });
  }

  private selectFinish(finish: FinishId): void {
    this.draftConfig = { ...this.draftConfig, finish };
    this.renderCards();
    this.renderSpecs();
    this.callbacks.onConfigPreview({ ...this.draftConfig });
  }

  private renderSpecs(): void {
    const spec = computeShipSpec(this.draftConfig);
    const c = spec.constants;

    const setBar = (key: string, ratio: number, text: string): void => {
      const entry = this.specBars[key];
      if (!entry) return;
      // Map ratio [0.7..1.35] smoothly into 20%..100% bar fill
      const pct = Math.max(12, Math.min(100, ((ratio - 0.65) / 0.7) * 100));
      entry.fill.style.width = `${pct.toFixed(1)}%`;
      setText(entry.value, text);
    };

    setBar('mainThrust', spec.ratios.mainThrust, `${c.MAIN_ENGINE_ACCEL.toFixed(1)} m/s²`);
    setBar('vtolThrust', spec.ratios.vtolThrust, `${c.VTOL_ACCEL.toFixed(1)} m/s²`);
    setBar('glideLift', spec.ratios.glideLift, `${Math.round(c.GLIDE_LIFT_MUL * 100)}%`);
    setBar('airbrakeDrag', spec.ratios.airbrakeDrag, `${Math.round(c.AIRBRAKE_DRAG_MUL * 100)}%`);
    setBar('agility', spec.ratios.agility, `${c.RCS_ANGULAR_ACCEL.toFixed(2)} rad/s²`);
    const dvKmS = (1 / c.FUEL_BURN_RATE) * c.MAIN_ENGINE_ACCEL / 1000;
    setBar('fuelEfficiency', spec.ratios.fuelEfficiency, `${dvKmS.toFixed(1)} km/s ΔV`);
    setBar(
      'gearTolerance',
      spec.ratios.gearTolerance,
      `${c.SAFE_LANDING_SPEED.toFixed(1)} m/s · ${c.SAFE_LANDING_SLOPE_DEG.toFixed(0)}°`
    );

    setText(this.specMass, `${spec.dryMassTons.toFixed(1)} t`);
    setText(this.specCode, encodeShipCode(this.draftConfig));
    setText(this.specCertified, spec.certified ? 'AUTOPILOT CERTIFIED' : 'CUSTOM ENVELOPE');
    setData(this.specCertified, 'tone', spec.certified ? 'ready' : 'warn');
  }
}

function formatPartStatSummary(part: PartDefinition): string {
  const s = part.stats;
  const tags: string[] = [`${s.massTons.toFixed(1)}t`];
  const pct = (v: number | undefined, name: string): void => {
    if (!v) return;
    const sign = v > 0 ? '+' : '';
    tags.push(`${sign}${Math.round(v * 100)}% ${name}`);
  };
  pct(s.mainAccelDelta, 'Main');
  pct(s.vtolAccelDelta, 'VTOL');
  pct(s.glideLiftDelta, 'Lift');
  pct(s.airbrakeDragDelta, 'Brake');
  pct(s.rcsAccelDelta, 'RCS');
  pct(s.fuelBurnDelta, 'Burn');
  if (s.safeLandingSpeedBonus) tags.push(`+${s.safeLandingSpeedBonus.toFixed(1)}m/s Gear`);
  if (s.safeLandingSlopeBonus) tags.push(`+${s.safeLandingSlopeBonus.toFixed(0)}° Slope`);
  return tags.join(' · ');
}
