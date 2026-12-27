import './ui.css';
import { clamp, clamp01, el, setData, setHidden, setText } from './dom.ts';

export interface TouchFlightState {
  pitch: number; // -1..1 (+1 nose up, like S)
  yaw: number; // -1..1 (+1 left, like A)
  roll: number; // -1..1 (+1 left, like Q)
  /** 0..1 on the frame after the pilot moved the throttle, otherwise null */
  setThrottle: number | null;
  vtolBoost: boolean;
  vtolDescend: boolean;
  /** Swivels the sub-engines forward to decelerate */
  retroBrake: boolean;
}

export interface TouchControlsCallbacks {
  /** Fired on every press and release; the handler should be idempotent. */
  onUserGesture?: () => void;
}

const DEADZONE = 0.08;
/** A press this close to the throttle thumb grabs it instead of moving it. */
const THUMB_GRAB_PX = 22;

interface PressHandlers {
  start(e: PointerEvent): void;
  move?(e: PointerEvent): void;
  end(): void;
}

/** Removes the deadzone without a jump at its edge. */
function shapeAxis(v: number): number {
  const magnitude = Math.abs(v);
  if (magnitude <= DEADZONE) return 0;
  return Math.sign(v) * Math.min(1, (magnitude - DEADZONE) / (1 - DEADZONE));
}

/** On-screen flight controls: attitude stick and roll left, throttle, VTOL and reverse brake right. */
export class TouchControls {
  readonly element: HTMLElement;
  private readonly listeners = new AbortController();
  /** Lets go of each control, as if its finger had been lifted */
  private readonly releases: Array<() => void> = [];

  private pitch = 0;
  private yaw = 0;
  private throttle = 0;
  private throttleHeld = false;
  private pendingThrottle: number | null = null;

  // Assigned by the build* methods called from the constructor
  private rollLeft!: () => boolean;
  private rollRight!: () => boolean;
  private boost!: () => boolean;
  private descend!: () => boolean;
  private brake!: () => boolean;
  private slider!: HTMLElement;
  private track!: HTMLElement;
  private readout!: HTMLElement;

  constructor(private readonly callbacks: TouchControlsCallbacks = {}) {
    this.element = el('div', 'ah-touch');
    this.element.setAttribute('role', 'group');
    this.element.setAttribute('aria-label', 'Touch flight controls');
    this.buildLeftCluster();
    this.buildRightCluster();
    this.paintThrottle();

    const signal = this.listeners.signal;
    this.element.addEventListener('contextmenu', (e) => e.preventDefault(), { signal });
    window.addEventListener('blur', this.releaseAll, { signal });
    // Rotating the device moves the controls out from under the fingers
    window.addEventListener('resize', this.releaseAll, { signal });
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.hidden) this.releaseAll();
      },
      { signal }
    );
  }

  setVisible(visible: boolean): void {
    if (!visible) {
      this.releaseAll();
      // Taps from before hiding must not fire when the controls come back
      this.consumeState();
    }
    setHidden(this.element, !visible);
  }

  isVisible(): boolean {
    return !this.element.hidden;
  }

  /** Follows the ship's throttle, unless the pilot is currently setting it. */
  syncThrottle(currentThrottle: number): void {
    if (this.throttleHeld || this.pendingThrottle !== null) return;
    const next = clamp01(currentThrottle);
    if (next === this.throttle) return;
    this.throttle = next;
    this.paintThrottle();
  }

  /** Call once per frame: the throttle change and sub-frame taps are reported once. */
  consumeState(): TouchFlightState {
    const state: TouchFlightState = {
      pitch: this.pitch,
      yaw: this.yaw,
      roll: Number(this.rollLeft()) - Number(this.rollRight()),
      setThrottle: this.pendingThrottle,
      vtolBoost: this.boost(),
      vtolDescend: this.descend(),
      retroBrake: this.brake(),
    };
    this.pendingThrottle = null;
    return state;
  }

  dispose(): void {
    this.releaseAll();
    this.listeners.abort();
    this.element.remove();
  }

  // ---------------------------------------------------------------- build

  private buildLeftCluster(): void {
    const cluster = el('div', 'ah-touch-cluster ah-touch-cluster--left', this.element);

    const rolls = el('div', 'ah-touch-rolls', cluster);
    this.rollLeft = this.holdButton(rolls, 'ah-touch-roll', '↶ ROLL', 'Roll left');
    this.rollRight = this.holdButton(rolls, 'ah-touch-roll', 'ROLL ↷', 'Roll right');

    const stick = el('div', 'ah-stick', cluster);
    stick.setAttribute('role', 'img');
    stick.setAttribute('aria-label', 'Attitude stick: drag to pitch and yaw');
    const puck = el('i', 'ah-stick-puck', stick);

    const steer = (e: PointerEvent): void => {
      const rect = stick.getBoundingClientRect();
      const travel = (rect.width - puck.offsetWidth) / 2;
      if (travel <= 0) return;
      let x = (e.clientX - rect.left - rect.width / 2) / travel;
      let y = (e.clientY - rect.top - rect.height / 2) / travel;
      const reach = Math.hypot(x, y);
      if (reach > 1) {
        x /= reach;
        y /= reach;
      }
      puck.style.transform = `translate(${(x * travel).toFixed(1)}px, ${(y * travel).toFixed(1)}px)`;
      this.yaw = 0 - shapeAxis(x);
      this.pitch = shapeAxis(y);
    };
    this.trackPress(stick, {
      start: steer,
      move: steer,
      end: () => {
        puck.style.transform = '';
        this.yaw = 0;
        this.pitch = 0;
      },
    });
  }

  private buildRightCluster(): void {
    const cluster = el('div', 'ah-touch-cluster ah-touch-cluster--right', this.element);

    const vtol = el('div', 'ah-touch-vtol', cluster);
    // U+FE0E keeps iOS from drawing the arrow as an emoji
    this.brake = this.holdButton(vtol, 'ah-touch-brake', '◀\uFE0E BRAKE', 'Reverse brake: hold to decelerate');
    this.boost = this.holdButton(vtol, 'ah-touch-lift', '▲', 'Vertical lift: hold to rise');
    const lift = vtol.lastElementChild as HTMLElement;
    el('span', '', lift, 'VTOL');
    el('span', '', lift, 'LIFT');
    this.descend = this.holdButton(vtol, 'ah-touch-desc', '▼ DESC', 'Vertical descent: hold to sink');

    const column = el('div', 'ah-touch-throttle', cluster);
    this.tapButton(column, 'MAX', 'Full throttle', () => this.commandThrottle(1));

    this.slider = el('div', 'ah-throttle', column);
    this.slider.setAttribute('role', 'slider');
    this.slider.setAttribute('aria-label', 'Main engine throttle');
    this.slider.setAttribute('aria-orientation', 'vertical');
    this.slider.setAttribute('aria-valuemin', '0');
    this.slider.setAttribute('aria-valuemax', '100');
    this.track = el('div', 'ah-throttle-track', this.slider);
    el('i', 'ah-throttle-fill', this.track);
    this.readout = el('span', 'ah-throttle-thumb ah-value', this.track);

    this.tapButton(column, '0%', 'Cut throttle', () => this.commandThrottle(0));

    let grabOffset = 0;
    const levelAt = (e: PointerEvent): number => {
      const rect = this.track.getBoundingClientRect();
      return rect.height > 0 ? (rect.bottom - e.clientY) / rect.height : this.throttle;
    };
    this.trackPress(this.slider, {
      start: (e) => {
        this.throttleHeld = true;
        const level = levelAt(e);
        const distance = Math.abs(level - this.throttle) * this.track.clientHeight;
        grabOffset = distance <= THUMB_GRAB_PX ? this.throttle - level : 0;
        this.commandThrottle(level + grabOffset);
      },
      move: (e) => this.commandThrottle(levelAt(e) + grabOffset),
      end: () => {
        this.throttleHeld = false;
      },
    });
  }

  private createButton(parent: Element, className: string, text: string, label: string): HTMLButtonElement {
    const node = el('button', `ah-touch-btn ${className}`, parent);
    node.type = 'button';
    // Focus here would let the keyboard's Space key trigger the button too
    node.tabIndex = -1;
    node.setAttribute('aria-label', label);
    el('span', '', node, text);
    return node;
  }

  /** Returns a reader: true while held, or once after a tap shorter than a frame. */
  private holdButton(parent: Element, className: string, text: string, label: string): () => boolean {
    const node = this.createButton(parent, className, text, label);
    let held = false;
    let tapped = false;
    this.trackPress(node, {
      start: () => {
        held = tapped = true;
      },
      end: () => {
        held = false;
      },
    });
    return () => {
      const active = held || tapped;
      tapped = false;
      return active;
    };
  }

  private tapButton(parent: Element, text: string, label: string, onPress: () => void): void {
    this.trackPress(this.createButton(parent, 'ah-touch-quick', text, label), {
      start: onPress,
      end: () => {},
    });
  }

  // ---------------------------------------------------------------- input

  /**
   * Binds one control to the first finger that presses it. Capture keeps that
   * finger's events here even when it slides off, and other fingers are ignored.
   */
  private trackPress(node: HTMLElement, handlers: PressHandlers): void {
    const signal = this.listeners.signal;
    let pointer: number | null = null;

    const release = (): void => {
      if (pointer === null) return;
      const id = pointer;
      pointer = null;
      if (node.hasPointerCapture(id)) node.releasePointerCapture(id);
      setData(node, 'held', 'false');
      handlers.end();
    };
    this.releases.push(release);

    node.addEventListener(
      'pointerdown',
      (e) => {
        if (pointer !== null || e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        pointer = e.pointerId;
        node.setPointerCapture(e.pointerId);
        setData(node, 'held', 'true');
        this.callbacks.onUserGesture?.();
        handlers.start(e);
      },
      { signal }
    );
    node.addEventListener(
      'pointermove',
      (e) => {
        if (e.pointerId === pointer) handlers.move?.(e);
      },
      { signal }
    );
    const onEnd = (e: PointerEvent): void => {
      if (e.pointerId !== pointer) return;
      // Touch browsers only unlock audio when the finger lifts
      if (e.type === 'pointerup') this.callbacks.onUserGesture?.();
      release();
    };
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
      node.addEventListener(type, onEnd, { signal });
    }
  }

  private readonly releaseAll = (): void => {
    for (const release of this.releases) release();
  };

  private commandThrottle(level: number): void {
    const next = clamp(level, 0, 1);
    this.throttle = next;
    this.pendingThrottle = next;
    this.paintThrottle();
  }

  private paintThrottle(): void {
    const percent = Math.round(this.throttle * 100);
    this.track.style.setProperty('--level', this.throttle.toFixed(3));
    setText(this.readout, String(percent));
    if (this.slider.getAttribute('aria-valuenow') !== String(percent)) {
      this.slider.setAttribute('aria-valuenow', String(percent));
    }
  }
}
