import type { FlightInput, SASMode } from '../core/types.ts';

export interface InputCallbacks {
  /**
   * Fired on every key press and on pointer / touch start and end, so the handler
   * should be idempotent. Not every one of these can unlock audio: touch browsers
   * only accept the finger lifting.
   */
  onUserGesture?: () => void;
  /** N: open, close or switch to the solar system map. Also fires while a modal is open. */
  onToggleSystemMap?: () => void;
  /** P: toggle the Shipworks Hangar when landed or docked. */
  onToggleHangar?: () => void;
  /** Escape: close active modal (Hangar or Galaxy Atlas). */
  onEscapeModal?: () => void;
}

const SAS_KEYS: Record<string, SASMode> = {
  Digit1: 'OFF',
  Digit2: 'STAB',
  Digit3: 'PROGRADE',
  Digit4: 'RETROGRADE',
  Digit5: 'NORMAL',
  Digit6: 'ANTI_NORMAL',
  Digit7: 'RADIAL_OUT',
  Digit8: 'RADIAL_IN',
  Digit9: 'SURFACE_LEVEL',
};

/** Continuous controls, sampled every frame while held. */
const HELD_KEYS = new Set([
  'KeyW', 'KeyS', 'KeyA', 'KeyD', 'KeyQ', 'KeyE',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight',
  'Space', 'AltLeft', 'KeyV', 'KeyB',
]);

/** One-shot controls, reported on exactly one frame per press. */
const EDGE_KEYS = new Set([
  'KeyZ', 'KeyX', 'KeyG', 'KeyU', 'KeyJ', 'KeyI', 'KeyF', 'KeyH', 'KeyL', 'KeyK', 'KeyT', 'KeyC', 'KeyM', 'KeyN', 'KeyO', 'KeyP',
  'Period', 'Comma', 'Escape',
  ...Object.keys(SAS_KEYS),
]);

const PIXELS_PER_NOTCH = 100;
/** Pinch ratio worth one wheel notch; matches the camera's zoom step per notch. */
const PINCH_RATIO_PER_NOTCH = 1.15;
/** Below this finger distance, tiny movements would be huge zoom ratios. */
const MIN_PINCH_PX = 30;
/** A finger resting this long, within this distance, stands in for a right-click. */
const LONG_PRESS_MS = 550;
const LONG_PRESS_SLOP_PX = 10;

function isTextEntry(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}

/** True when a pointer event starts on an interactive UI control that owns its own clicks/drags. */
function isInteractiveUiTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return (
    target.closest(
      'button, a, input, textarea, select, [role="button"], .ah-touch-btn, .ah-stick, .ah-throttle, .ah-atlas, .ah-legend-panel, .ah-hangar-panel'
    ) !== null
  );
}

/** True when a wheel event is over a scrollable UI overlay (Galaxy Atlas, Hangar panels, or open controls legend). */
function isScrollableUiTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return target.closest('.ah-atlas, .ah-legend-panel, .ah-hangar-panel') !== null;
}

export class InputManager {
  private readonly listeners = new AbortController();
  private readonly held = new Set<string>();
  /** Keys pressed since the last frame; keeps sub-frame taps from being lost. */
  private readonly tapped = new Set<string>();
  /** Edge-triggered keys in press order. */
  private edges: string[] = [];
  private modalOpen = false;

  /** Active pointers currently dragging/pinching the camera view. */
  private readonly pointers = new Map<
    number,
    { x: number; y: number; startX: number; startY: number; type: string; rightBtn: boolean; dragging: boolean }
  >();
  private orbitDx = 0;
  private orbitDy = 0;
  private zoomDelta = 0;
  private longPress: { timer: number; x: number; y: number } | null = null;

  private closeGuardArmed = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly callbacks: InputCallbacks = {}
  ) {
    const signal = this.listeners.signal;
    window.addEventListener('keydown', this.onKeyDown, { signal });
    window.addEventListener('keyup', this.onKeyUp, { signal });
    window.addEventListener('blur', this.releaseAll, { signal });
    for (const type of ['pointerdown', 'pointerup', 'touchstart', 'touchend']) {
      window.addEventListener(type, () => this.callbacks.onUserGesture?.(), {
        signal,
        capture: true,
        passive: true,
      });
    }
    // iOS Safari zooms the whole page on pinch even when the viewport forbids it
    window.addEventListener('gesturestart', (e) => e.preventDefault(), { signal, passive: false });
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.hidden) this.releaseAll();
      },
      { signal }
    );

    canvas.style.touchAction = 'none';
    // Listen on window for drag/wheel so dragging over non-interactive HUD overlays or
    // releasing outside the canvas never drops events or leaves stale pointers behind.
    window.addEventListener('pointerdown', this.onPointerDown, { signal });
    window.addEventListener('pointermove', this.onPointerMove, { signal });
    window.addEventListener('pointerup', this.onPointerEnd, { signal });
    window.addEventListener('pointercancel', this.onPointerEnd, { signal });
    window.addEventListener('wheel', this.onWheel, { signal, passive: false });
    canvas.addEventListener(
      'contextmenu',
      (e) => {
        e.preventDefault();
        // Android sends its own on a long press
        this.cancelLongPress();
      },
      { signal }
    );
  }

  consumeFrameInput(isModalOpen: boolean, allowCameraOrbit = false): FlightInput {
    this.modalOpen = isModalOpen && !allowCameraOrbit;
    if (isModalOpen) {
      // A key held while a modal opens must not stay stuck when it closes.
      this.held.clear();
      this.tapped.clear();
      if (!allowCameraOrbit) {
        this.pointers.clear();
        this.cancelLongPress();
      }
    }

    const down = (...codes: string[]): boolean =>
      codes.some((c) => this.held.has(c) || this.tapped.has(c));
    const axis = (positive: boolean, negative: boolean): number =>
      Number(positive) - Number(negative);

    const input: FlightInput = {
      pitch: axis(down('KeyS', 'ArrowDown'), down('KeyW', 'ArrowUp')),
      yaw: axis(down('KeyA', 'ArrowLeft'), down('KeyD', 'ArrowRight')),
      roll: axis(down('KeyQ'), down('KeyE')),
      throttleDelta: axis(
        down('ShiftLeft', 'ShiftRight'),
        down('ControlLeft', 'ControlRight')
      ),
      setThrottle: null,
      vtolBoost: down('Space'),
      vtolDescend: down('AltLeft', 'KeyV'),
      retroBrake: down('KeyB'),
      toggleWings: false,
      toggleAirbrake: false,
      toggleGear: false,
      toggleSpotlight: false,
      toggleHoverAssist: false,
      toggleAutoLand: false,
      toggleDocking: false,
      cycleSAS: false,
      setSAS: null,
      timeWarpDelta: 0,
      cycleCamera: false,
      toggleGalaxyMap: false,
      quickOrbitAssist: false,
    };

    for (const code of this.edges) {
      if (code === 'KeyM') input.toggleGalaxyMap = true;
      else if (code === 'KeyN') this.callbacks.onToggleSystemMap?.();
      else if (code === 'KeyP') this.callbacks.onToggleHangar?.();
      else if (code === 'Escape') {
        if (isModalOpen) {
          this.callbacks.onEscapeModal?.();
          input.toggleGalaxyMap = true;
        }
      }
      else if (!isModalOpen) this.applyEdge(code, input);
    }

    this.edges = [];
    this.tapped.clear();
    return input;
  }

  /**
   * Accumulated camera motion since the last call. `dx`/`dy` are CSS pixels of
   * one-finger drag; `zoomDelta` is in mouse-wheel notches (~1 per click) from the
   * wheel or a two-finger pinch, positive = zoom out.
   */
  consumeCameraOrbitDelta(): { dx: number; dy: number; zoomDelta: number } {
    const delta = { dx: this.orbitDx, dy: this.orbitDy, zoomDelta: this.zoomDelta };
    this.orbitDx = 0;
    this.orbitDy = 0;
    this.zoomDelta = 0;
    return delta;
  }

  dispose(): void {
    this.releaseAll();
    this.listeners.abort();
  }

  private applyEdge(code: string, input: FlightInput): void {
    switch (code) {
      case 'KeyZ':
        input.setThrottle = 1;
        break;
      case 'KeyX':
        input.setThrottle = 0;
        break;
      case 'KeyJ':
        input.toggleWings = true;
        break;
      case 'KeyI':
        input.toggleAirbrake = true;
        break;
      case 'KeyU':
        input.toggleGearMode = true;
        break;
      case 'KeyG':
        input.toggleGear = true;
        break;
      case 'KeyF':
        input.toggleSpotlight = true;
        break;
      case 'KeyH':
        input.toggleHoverAssist = true;
        break;
      case 'KeyL':
        input.toggleAutoLand = true;
        break;
      case 'KeyK':
        input.toggleDocking = true;
        break;
      case 'KeyT':
        input.cycleSAS = true;
        break;
      case 'KeyC':
        input.cycleCamera = true;
        break;
      case 'KeyO':
        input.quickOrbitAssist = true;
        break;
      case 'Period':
        input.timeWarpDelta = 1;
        break;
      case 'Comma':
        input.timeWarpDelta = -1;
        break;
      default:
        input.setSAS = SAS_KEYS[code] ?? input.setSAS;
    }
  }

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (!e.repeat) this.callbacks.onUserGesture?.();
    if (e.metaKey || e.isComposing) return;

    if (isTextEntry(e.target)) {
      // Letters belong to the text field (including "m"); only Escape gets out.
      if (e.code === 'Escape' && !e.repeat) this.edges.push('Escape');
      return;
    }

    const allowedInModal = e.code === 'KeyM' || e.code === 'KeyN' || e.code === 'Escape';
    if (this.modalOpen && !allowedInModal) return;

    // Ctrl is a throttle key, so a pilot holding W + Ctrl is pressing the
    // browser's close-tab shortcut. Pages cannot block it, only ask to confirm.
    if (e.code === 'ControlLeft' || e.code === 'ControlRight') this.setCloseGuard(true);
    else if (e.ctrlKey && e.code === 'KeyR') this.setCloseGuard(false);

    if (HELD_KEYS.has(e.code)) {
      e.preventDefault();
      this.held.add(e.code);
      if (!e.repeat) this.tapped.add(e.code);
    } else if (EDGE_KEYS.has(e.code)) {
      if (e.code !== 'Escape') e.preventDefault();
      if (!e.repeat) this.edges.push(e.code);
    }
  };

  private readonly onKeyUp = (e: KeyboardEvent): void => {
    // Stops Alt from focusing the browser menu and Space from clicking a button.
    if (this.held.delete(e.code)) e.preventDefault();
    if (e.code === 'ControlLeft' || e.code === 'ControlRight') {
      this.setCloseGuard(this.held.has('ControlLeft') || this.held.has('ControlRight'));
    }
  };

  private readonly releaseAll = (): void => {
    this.held.clear();
    this.tapped.clear();
    this.edges = [];
    this.pointers.clear();
    this.cancelLongPress();
    this.setCloseGuard(false);
  };

  private setCloseGuard(armed: boolean): void {
    if (armed === this.closeGuardArmed) return;
    this.closeGuardArmed = armed;
    if (armed) window.addEventListener('beforeunload', this.onBeforeUnload);
    else window.removeEventListener('beforeunload', this.onBeforeUnload);
  }

  private readonly onBeforeUnload = (e: BeforeUnloadEvent): void => {
    e.preventDefault();
  };

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (this.modalOpen || isInteractiveUiTarget(e.target)) return;
    const rightBtn = e.button === 2;
    // Clear any stale mouse pointer so a missed mouseup can never lock out orbiting
    if (e.pointerType === 'mouse') {
      for (const [id, p] of this.pointers) {
        if (p.type === 'mouse') this.pointers.delete(id);
      }
    }
    // Right button waits until dragged past 6px before moving camera so orbital right-click picks stay rock-steady
    this.pointers.set(e.pointerId, {
      x: e.clientX,
      y: e.clientY,
      startX: e.clientX,
      startY: e.clientY,
      type: e.pointerType,
      rightBtn,
      dragging: !rightBtn,
    });
    this.cancelLongPress();
    if (e.pointerType === 'touch' && this.pointers.size === 1) this.armLongPress(e);
  };

  /** Touchscreens have no right-click, and iOS sends no contextmenu either. */
  private armLongPress({ clientX, clientY }: PointerEvent): void {
    const timer = window.setTimeout(() => {
      this.longPress = null;
      this.canvas.dispatchEvent(
        new MouseEvent('contextmenu', { clientX, clientY, button: 2, bubbles: true, cancelable: true })
      );
    }, LONG_PRESS_MS);
    this.longPress = { timer, x: clientX, y: clientY };
  }

  private cancelLongPress(): void {
    if (this.longPress) window.clearTimeout(this.longPress.timer);
    this.longPress = null;
  }

  /** One pointer/finger orbits, two fingers pinch; more fingers are ignored. */
  private readonly onPointerMove = (e: PointerEvent): void => {
    const pointer = this.pointers.get(e.pointerId);
    if (!pointer) return;
    const press = this.longPress;
    if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > LONG_PRESS_SLOP_PX) {
      this.cancelLongPress();
    }
    if (e.pointerType === 'mouse' && e.buttons === 0) {
      this.pointers.delete(e.pointerId);
      return;
    }
    const { x, y } = pointer;
    const before = this.pinchDistance();
    // Always tracked, so adding or lifting a finger never makes the camera jump
    pointer.x = e.clientX;
    pointer.y = e.clientY;

    if (this.pointers.size === 1) {
      if (!pointer.dragging) {
        if (Math.hypot(e.clientX - pointer.startX, e.clientY - pointer.startY) >= 6) {
          pointer.dragging = true;
        } else {
          return;
        }
      }
      this.orbitDx += e.clientX - x;
      this.orbitDy += e.clientY - y;
    } else if (this.pointers.size === 2) {
      this.zoomDelta += Math.log(before / this.pinchDistance()) / Math.log(PINCH_RATIO_PER_NOTCH);
    }
  };

  private readonly onPointerEnd = (e: PointerEvent): void => {
    this.pointers.delete(e.pointerId);
    this.cancelLongPress();
  };

  private pinchDistance(): number {
    const [a, b] = this.pointers.values();
    return a && b ? Math.max(MIN_PINCH_PX, Math.hypot(a.x - b.x, a.y - b.y)) : MIN_PINCH_PX;
  }

  private readonly onWheel = (e: WheelEvent): void => {
    if (this.modalOpen || isScrollableUiTarget(e.target)) return;
    e.preventDefault();
    const unit =
      e.deltaMode === WheelEvent.DOM_DELTA_LINE
        ? PIXELS_PER_NOTCH / 3
        : e.deltaMode === WheelEvent.DOM_DELTA_PAGE
          ? PIXELS_PER_NOTCH
          : 1;
    // Laptop trackpad pinch-zoom emits wheel events with ctrlKey=true and small pixel deltas
    const pinchBoost = e.ctrlKey ? 4.0 : 1.0;
    this.zoomDelta += (e.deltaY * unit * pinchBoost) / PIXELS_PER_NOTCH;
  };
}
