import type { FlightInput, SASMode } from '../core/types.ts';

export interface InputCallbacks {
  /**
   * Fired on every key press and on pointer / touch start and end, so the handler
   * should be idempotent. Not every one of these can unlock audio: touch browsers
   * only accept the finger lifting.
   */
  onUserGesture?: () => void;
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
  'KeyZ', 'KeyX', 'KeyG', 'KeyH', 'KeyL', 'KeyK', 'KeyT', 'KeyC', 'KeyM', 'KeyO',
  'Period', 'Comma', 'Escape',
  ...Object.keys(SAS_KEYS),
]);

const PIXELS_PER_NOTCH = 100;
/** Pinch ratio worth one wheel notch; matches the camera's zoom step per notch. */
const PINCH_RATIO_PER_NOTCH = 1.15;
/** Below this finger distance, tiny movements would be huge zoom ratios. */
const MIN_PINCH_PX = 30;

function isTextEntry(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}

export class InputManager {
  private readonly listeners = new AbortController();
  private readonly held = new Set<string>();
  /** Keys pressed since the last frame; keeps sub-frame taps from being lost. */
  private readonly tapped = new Set<string>();
  /** Edge-triggered keys in press order. */
  private edges: string[] = [];
  private modalOpen = false;

  /** Last position of every finger / button press on the canvas */
  private readonly pointers = new Map<number, { x: number; y: number }>();
  private orbitDx = 0;
  private orbitDy = 0;
  private zoomDelta = 0;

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
    canvas.addEventListener('pointerdown', this.onPointerDown, { signal });
    canvas.addEventListener('pointermove', this.onPointerMove, { signal });
    canvas.addEventListener('pointerup', this.onPointerEnd, { signal });
    canvas.addEventListener('pointercancel', this.onPointerEnd, { signal });
    canvas.addEventListener('lostpointercapture', this.onPointerEnd, { signal });
    canvas.addEventListener('wheel', this.onWheel, { signal, passive: false });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault(), { signal });
  }

  consumeFrameInput(isModalOpen: boolean): FlightInput {
    this.modalOpen = isModalOpen;
    if (isModalOpen) {
      // A key held while the map opens must not resume thrust when it closes.
      this.held.clear();
      this.tapped.clear();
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
      toggleGear: false,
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
      else if (code === 'Escape') input.toggleGalaxyMap ||= isModalOpen;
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
      case 'KeyG':
        input.toggleGear = true;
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

    const allowedInModal = e.code === 'KeyM' || e.code === 'Escape';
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
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    this.canvas.setPointerCapture(e.pointerId);
  };

  /** One finger orbits, two pinch; more fingers are ignored. */
  private readonly onPointerMove = (e: PointerEvent): void => {
    const pointer = this.pointers.get(e.pointerId);
    if (!pointer) return;
    const { x, y } = pointer;
    const before = this.pinchDistance();
    // Always tracked, so adding or lifting a finger never makes the camera jump
    pointer.x = e.clientX;
    pointer.y = e.clientY;

    if (this.pointers.size === 1) {
      this.orbitDx += e.clientX - x;
      this.orbitDy += e.clientY - y;
    } else if (this.pointers.size === 2) {
      this.zoomDelta += Math.log(before / this.pinchDistance()) / Math.log(PINCH_RATIO_PER_NOTCH);
    }
  };

  private readonly onPointerEnd = (e: PointerEvent): void => {
    this.pointers.delete(e.pointerId);
  };

  private pinchDistance(): number {
    const [a, b] = this.pointers.values();
    return a && b ? Math.max(MIN_PINCH_PX, Math.hypot(a.x - b.x, a.y - b.y)) : MIN_PINCH_PX;
  }

  private readonly onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    const unit =
      e.deltaMode === WheelEvent.DOM_DELTA_LINE
        ? PIXELS_PER_NOTCH / 3
        : e.deltaMode === WheelEvent.DOM_DELTA_PAGE
          ? PIXELS_PER_NOTCH
          : 1;
    this.zoomDelta += (e.deltaY * unit) / PIXELS_PER_NOTCH;
  };
}
