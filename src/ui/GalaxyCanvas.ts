import type { PlanetDef } from '../core/types.ts';
import { BIOME_INFO } from './biomes.ts';
import { clamp } from './dom.ts';
import { seededRandom } from './planetPreview.ts';

const MIN_ZOOM = 0.7;
const MAX_ZOOM = 40;
const HIT_RADIUS_PX = 12;
const TOUCH_HIT_RADIUS_PX = 24;
/** Movement allowed within a click or tap before it becomes a pan */
const CLICK_SLOP_PX = 4;
const TOUCH_SLOP_PX = 9;
const MIN_PINCH_PX = 30;
const NEBULA_PX = 1024;
/** Half-width of the area covered by the nebula image, in galaxy units */
const NEBULA_EXTENT = 1.25;
const FEATURED_LABEL_ZOOM = 1.6;
const ALL_LABEL_ZOOM = 9;
const MAX_LABELS = 70;
const FLIGHT_MS = 520;

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Position along spiral arm `arm` (0-3); matches the galaxy generator's twist. */
function armPoint(arm: number, radius: number, offset = 0): { x: number; y: number } {
  const angle = (arm * Math.PI) / 2 + radius * 4.3 + offset;
  return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius };
}

const SECTOR_LABELS = [
  { text: 'CORE NEXUS', x: 0, y: -0.17 },
  { text: 'CYGNUS ARM', ...armPoint(0, 0.58) },
  { text: 'VELA EXPANSE', ...armPoint(1, 0.58) },
  { text: 'PERSEUS RIM', ...armPoint(2, 0.58) },
  { text: 'OUTER HALO', ...armPoint(3, 0.7) },
];

/** Soft luminous spiral, painted once in galaxy space. */
function paintNebula(): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = NEBULA_PX;
  const ctx = canvas.getContext('2d')!;
  const rng = seededRandom(7741);
  const half = NEBULA_PX / 2;
  const unit = half / NEBULA_EXTENT;

  const glow = (x: number, y: number, radius: number, rgb: string, alpha: number): void => {
    const cx = half + x * unit;
    const cy = half - y * unit;
    const r = radius * unit;
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    g.addColorStop(0, `rgba(${rgb},${alpha})`);
    g.addColorStop(0.5, `rgba(${rgb},${alpha * 0.35})`);
    g.addColorStop(1, `rgba(${rgb},0)`);
    ctx.fillStyle = g;
    ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
  };

  ctx.globalCompositeOperation = 'lighter';
  const tints = ['70,130,220', '96,110,225', '60,165,210', '125,95,205'];
  for (let i = 0; i < 1100; i++) {
    const t = Math.pow(rng(), 0.75);
    const radius = 0.06 + t * 0.95;
    const spread = (rng() + rng() - 1) * (0.26 + radius * 0.16);
    const p = armPoint(i % 4, radius, spread);
    const size = 0.05 + rng() * 0.11;
    glow(p.x, p.y, size, tints[Math.floor(rng() * tints.length)], 0.075 * (1.15 - t * 0.75));
  }
  // Stacking many faint gradients leaves a visible 8-bit grid; blur it away
  const soft = document.createElement('canvas');
  soft.width = soft.height = NEBULA_PX;
  const softCtx = soft.getContext('2d')!;
  softCtx.filter = 'blur(5px)';
  softCtx.drawImage(canvas, 0, 0);
  ctx.clearRect(0, 0, NEBULA_PX, NEBULA_PX);
  ctx.drawImage(soft, 0, 0);

  // Star-forming knots
  for (let i = 0; i < 90; i++) {
    const radius = 0.18 + rng() * 0.72;
    const p = armPoint(i % 4, radius, (rng() - 0.5) * 0.18);
    glow(p.x, p.y, 0.012 + rng() * 0.028, rng() < 0.4 ? '255,140,190' : '170,215,255', 0.22);
  }
  // Unresolved star dust
  for (let i = 0; i < 6500; i++) {
    const radius = Math.pow(rng(), 0.7) * 1.08;
    const p = armPoint(i % 4, radius, (rng() + rng() - 1) * 0.55);
    ctx.fillStyle = `rgba(200,222,255,${0.06 + rng() * 0.24})`;
    ctx.fillRect(half + p.x * unit, half - p.y * unit, 1, 1);
  }
  glow(0, 0, 0.42, '255,205,150', 0.34);
  glow(0, 0, 0.17, '255,228,190', 0.55);
  glow(0, 0, 0.06, '255,250,238', 0.8);
  return canvas;
}

export interface GalaxyCanvasCallbacks {
  onSelect: (planet: PlanetDef) => void;
}

/** Interactive star map: pan, zoom, hover and select. */
export class GalaxyCanvas {
  readonly element: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  /** View without pulsing overlays; repainted only when something changed. */
  private readonly base = document.createElement('canvas');
  private readonly baseCtx: CanvasRenderingContext2D;
  private readonly nebula = paintNebula();
  private readonly sprites = new Map<string, HTMLCanvasElement>();
  private readonly backdrop: ReadonlyArray<{ x: number; y: number; a: number; s: number }>;
  private readonly listeners = new AbortController();
  private readonly resizeObserver: ResizeObserver;

  private width = 0;
  private height = 0;
  private dpr = 1;
  private uiScale = 1;
  /** Height covered by the dossier card, excluded when framing the galaxy */
  private bottomInset = 0;

  private zoom = 1;
  private centerX = 0;
  private centerY = 0;
  private flight: { x: number; y: number; zoom: number; fromX: number; fromY: number; fromZoom: number; start: number } | null = null;

  private frame = 0;
  private dirty = true;
  private matches: ReadonlySet<PlanetDef> | null = null;
  private selected: PlanetDef | null = null;
  private current: PlanetDef | null = null;
  private hovered: PlanetDef | null = null;
  /** Last position of every pressed pointer, relative to the canvas */
  private readonly pointers = new Map<number, { x: number; y: number }>();
  /** From the first press to the last release; `moved` rules out a tap */
  private gesture: { startX: number; startY: number; moved: boolean } | null = null;

  constructor(
    parent: Element,
    private readonly worlds: readonly PlanetDef[],
    private readonly callbacks: GalaxyCanvasCallbacks
  ) {
    this.element = document.createElement('canvas');
    this.element.className = 'ah-galaxy-canvas';
    this.element.setAttribute('role', 'img');
    this.element.setAttribute('aria-label', 'Galaxy map. Use the world list to select by keyboard.');
    parent.appendChild(this.element);
    this.ctx = this.element.getContext('2d')!;
    this.baseCtx = this.base.getContext('2d')!;

    const rng = seededRandom(99);
    this.backdrop = Array.from({ length: 260 }, () => ({
      x: rng(),
      y: rng(),
      a: 0.08 + rng() * 0.35,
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

  setUiScale(scale: number): void {
    this.uiScale = scale;
    this.dirty = true;
  }

  setBottomInset(px: number): void {
    if (px === this.bottomInset) return;
    this.bottomInset = px;
    this.dirty = true;
  }

  /** Worlds outside the set are dimmed; null shows everything. */
  setMatches(matches: ReadonlySet<PlanetDef> | null): void {
    this.matches = matches;
    this.dirty = true;
  }

  setSelected(planet: PlanetDef | null): void {
    if (planet === this.selected) return;
    this.selected = planet;
    this.dirty = true;
  }

  setCurrent(planet: PlanetDef | null): void {
    if (planet === this.current) return;
    this.current = planet;
    this.dirty = true;
  }

  zoomBy(factor: number): void {
    const target = this.flight ?? { x: this.centerX, y: this.centerY, zoom: this.zoom };
    this.flyTo(target.x, target.y, target.zoom * factor);
  }

  fit(): void {
    this.flyTo(0, 0, 1);
  }

  /** Centres a world, zooming in if the view is still at galaxy scale. */
  focus(planet: PlanetDef): void {
    this.flyTo(planet.galaxyPos.x, planet.galaxyPos.y, Math.max(this.zoom, 3));
  }

  // ----------------------------------------------------------- transforms

  private get viewHeight(): number {
    return Math.max(120, this.height - this.bottomInset);
  }

  /** CSS pixels per galaxy unit */
  private get pixelsPerUnit(): number {
    return (Math.min(this.width, this.viewHeight) / 2.12) * this.zoom;
  }

  private screenX(x: number): number {
    return this.width / 2 + (x - this.centerX) * this.pixelsPerUnit;
  }

  private screenY(y: number): number {
    return this.viewHeight / 2 - (y - this.centerY) * this.pixelsPerUnit;
  }

  private flyTo(x: number, y: number, zoom: number): void {
    const target = { x: clamp(x, -1, 1), y: clamp(y, -1, 1), zoom: clamp(zoom, MIN_ZOOM, MAX_ZOOM) };
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      this.flight = null;
      this.centerX = target.x;
      this.centerY = target.y;
      this.zoom = target.zoom;
    } else {
      this.flight = {
        ...target,
        fromX: this.centerX,
        fromY: this.centerY,
        fromZoom: this.zoom,
        start: performance.now(),
      };
    }
    this.dirty = true;
  }

  private advanceFlight(now: number): void {
    const f = this.flight;
    if (!f) return;
    const t = clamp((now - f.start) / FLIGHT_MS, 0, 1);
    const k = 1 - Math.pow(1 - t, 3);
    this.zoom = f.fromZoom * Math.pow(f.zoom / f.fromZoom, k);
    this.centerX = f.fromX + (f.x - f.fromX) * k;
    this.centerY = f.fromY + (f.y - f.fromY) * k;
    if (t >= 1) this.flight = null;
    this.dirty = true;
  }

  // -------------------------------------------------------------- painting

  private readonly resize = (): void => {
    const width = this.element.clientWidth;
    const height = this.element.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    if (!width || !height) return;
    if (width === this.width && height === this.height && dpr === this.dpr) return;
    this.width = width;
    this.height = height;
    this.dpr = dpr;
    for (const canvas of [this.element, this.base]) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }
    this.dirty = true;
  };

  private readonly tick = (now: number): void => {
    this.frame = requestAnimationFrame(this.tick);
    if (!this.width) return;
    this.advanceFlight(now);
    if (this.dirty) {
      this.dirty = false;
      this.paintBase();
    }
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.drawImage(this.base, 0, 0);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.paintOverlay(now);
  };

  private sprite(color: string): HTMLCanvasElement {
    let canvas = this.sprites.get(color);
    if (!canvas) {
      canvas = document.createElement('canvas');
      canvas.width = canvas.height = 64;
      const ctx = canvas.getContext('2d')!;
      const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
      g.addColorStop(0, '#ffffff');
      g.addColorStop(0.07, '#ffffff');
      g.addColorStop(0.2, color);
      g.addColorStop(0.32, color);
      g.addColorStop(0.5, `${color}44`);
      g.addColorStop(1, `${color}00`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 64, 64);
      this.sprites.set(color, canvas);
    }
    return canvas;
  }

  private paintBase(): void {
    const ctx = this.baseCtx;
    const { width, height } = this;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#03070f';
    ctx.fillRect(0, 0, width, height);

    ctx.fillStyle = '#cfe2ff';
    for (const star of this.backdrop) {
      ctx.globalAlpha = star.a;
      ctx.fillRect(star.x * width, star.y * height, star.s, star.s);
    }

    const ppu = this.pixelsPerUnit;
    const ox = this.screenX(0);
    const oy = this.screenY(0);
    const extent = NEBULA_EXTENT * ppu;
    // The painted nebula is soft when enlarged, so it recedes at close zoom
    ctx.globalAlpha = clamp(1.05 - Math.log2(Math.max(1, this.zoom)) * 0.16, 0.3, 1);
    ctx.drawImage(this.nebula, ox - extent, oy - extent, extent * 2, extent * 2);

    // Sector boundaries (galactic radii used by the galaxy generator)
    ctx.globalAlpha = 1;
    ctx.strokeStyle = 'rgba(120, 185, 225, 0.13)';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 6]);
    for (const radius of [0.24, 0.78, 1]) {
      ctx.beginPath();
      ctx.arc(ox, oy, radius * ppu, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    this.paintWorlds(ctx);
    this.paintLabels(ctx);
  }

  private spriteSize(planet: PlanetDef): number {
    const growth = Math.pow(Math.max(1, this.zoom), 0.38);
    return (planet.featured ? 15 : 7) * growth * this.uiScale;
  }

  private isDimmed(planet: PlanetDef): boolean {
    return this.matches !== null && !this.matches.has(planet);
  }

  private paintWorlds(ctx: CanvasRenderingContext2D): void {
    for (const planet of this.worlds) {
      const x = this.screenX(planet.galaxyPos.x);
      const y = this.screenY(planet.galaxyPos.y);
      if (x < -30 || y < -30 || x > this.width + 30 || y > this.height + 30) continue;
      const size = this.spriteSize(planet);
      ctx.globalAlpha = this.isDimmed(planet) ? 0.13 : 0.95;
      ctx.drawImage(this.sprite(BIOME_INFO[planet.biome].color), x - size / 2, y - size / 2, size, size);
    }
    ctx.globalAlpha = 1;
  }

  private paintLabels(ctx: CanvasRenderingContext2D): void {
    const s = this.uiScale;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    // Sector names fade out once individual worlds are labelled
    ctx.globalAlpha = clamp(1.3 - this.zoom / 6, 0, 1) * 0.9;
    ctx.font = `600 ${11 * s}px Inter, "Segoe UI", system-ui, sans-serif`;
    ctx.letterSpacing = `${3 * s}px`;
    ctx.fillStyle = '#d6ebfb';
    ctx.strokeStyle = 'rgba(3, 7, 15, 0.85)';
    ctx.lineWidth = 4 * s;
    ctx.lineJoin = 'round';
    for (const label of SECTOR_LABELS) {
      const x = this.screenX(label.x);
      const y = this.screenY(label.y);
      ctx.strokeText(label.text, x, y);
      ctx.fillText(label.text, x, y);
    }
    ctx.letterSpacing = '0px';
    ctx.globalAlpha = 1;

    if (this.zoom < FEATURED_LABEL_ZOOM) return;
    ctx.textAlign = 'left';
    ctx.font = `500 ${11.5 * s}px Inter, "Segoe UI", system-ui, sans-serif`;
    const placed: Box[] = [];
    // `worlds` lists featured worlds first, so they win label collisions
    for (const planet of this.worlds) {
      if (placed.length >= MAX_LABELS) break;
      if (!planet.featured && this.zoom < ALL_LABEL_ZOOM) continue;
      // These carry their own overlay label
      if (planet === this.current || planet === this.selected || this.isDimmed(planet)) continue;
      const x = this.screenX(planet.galaxyPos.x) + this.spriteSize(planet) / 2 + 3 * s;
      const y = this.screenY(planet.galaxyPos.y);
      if (x < 0 || y < 0 || x > this.width || y > this.height) continue;
      const box = { x, y: y - 8 * s, w: ctx.measureText(planet.name).width, h: 16 * s };
      if (placed.some((b) => box.x < b.x + b.w && b.x < box.x + box.w && box.y < b.y + b.h && b.y < box.y + box.h)) {
        continue;
      }
      placed.push(box);
      ctx.fillStyle = planet.featured ? '#eaf6ff' : 'rgba(200, 220, 240, 0.72)';
      ctx.fillText(planet.name, x, y);
    }
  }

  private paintOverlay(now: number): void {
    const { ctx, current, selected, hovered } = this;
    const s = this.uiScale;
    const pulse = (now % 1900) / 1900;

    if (current && selected && current !== selected) {
      ctx.beginPath();
      ctx.moveTo(this.screenX(current.galaxyPos.x), this.screenY(current.galaxyPos.y));
      ctx.lineTo(this.screenX(selected.galaxyPos.x), this.screenY(selected.galaxyPos.y));
      ctx.setLineDash([5 * s, 6 * s]);
      ctx.lineDashOffset = -(now / 45) % (11 * s);
      ctx.strokeStyle = 'rgba(77, 226, 255, 0.55)';
      ctx.lineWidth = 1.3 * s;
      ctx.stroke();
      ctx.setLineDash([]);
    }

    const ring = (planet: PlanetDef, color: string): void => {
      const x = this.screenX(planet.galaxyPos.x);
      const y = this.screenY(planet.galaxyPos.y);
      const r = Math.max(8 * s, this.spriteSize(planet) * 0.5);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.7 * s;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1 - pulse;
      ctx.beginPath();
      ctx.arc(x, y, r + pulse * 15 * s, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1;
    };

    if (current) {
      ring(current, '#4be89a');
      this.paintTag(current, 'CURRENT — YOU', '#4be89a', 'below');
    }
    if (selected && selected !== current) {
      ring(selected, '#4de2ff');
      this.paintTag(selected, selected.name, '#e9faff', 'above');
    }
    if (hovered && hovered !== selected) {
      this.paintTag(
        hovered,
        `${hovered.name} · ${BIOME_INFO[hovered.biome].label}`,
        '#ffffff',
        'above'
      );
    }
  }

  private paintTag(planet: PlanetDef, text: string, color: string, side: 'above' | 'below'): void {
    const { ctx } = this;
    const s = this.uiScale;
    ctx.font = `600 ${11.5 * s}px Inter, "Segoe UI", system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const w = ctx.measureText(text).width + 14 * s;
    const h = 20 * s;
    const px = this.screenX(planet.galaxyPos.x);
    const py = this.screenY(planet.galaxyPos.y);
    if (px < 0 || py < 0 || px > this.width || py > this.height) return;
    const x = clamp(px, w / 2 + 4, this.width - w / 2 - 4);
    const offset = 25 * s;
    let y = side === 'above' ? py - offset : py + offset;
    if (y < h) y = py + offset;
    ctx.beginPath();
    ctx.roundRect(x - w / 2, y - h / 2, w, h, 5 * s);
    ctx.fillStyle = 'rgba(4, 12, 24, 0.88)';
    ctx.fill();
    ctx.fillStyle = color;
    ctx.fillText(text, x, y + 0.5);
  }

  // ----------------------------------------------------------- interaction

  private pick(e: PointerEvent): PlanetDef | null {
    const { x: px, y: py } = this.localPoint(e);
    let best: PlanetDef | null = null;
    let bestScore =
      e.pointerType === 'touch' ? TOUCH_HIT_RADIUS_PX : HIT_RADIUS_PX * this.uiScale;
    for (const planet of this.worlds) {
      if (this.isDimmed(planet)) continue;
      const d = Math.hypot(this.screenX(planet.galaxyPos.x) - px, this.screenY(planet.galaxyPos.y) - py);
      // Featured worlds draw larger, so give them a slightly larger target
      const score = planet.featured ? d - 4 : d;
      if (score < bestScore) {
        best = planet;
        bestScore = score;
      }
    }
    return best;
  }

  private setHovered(planet: PlanetDef | null): void {
    this.hovered = planet;
    this.element.style.cursor = this.gesture?.moved ? 'grabbing' : planet ? 'pointer' : 'grab';
  }

  private localPoint(e: PointerEvent): { x: number; y: number } {
    const rect = this.element.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  private panBy(dx: number, dy: number): void {
    this.flight = null;
    this.centerX = clamp(this.centerX - dx / this.pixelsPerUnit, -1.1, 1.1);
    this.centerY = clamp(this.centerY + dy / this.pixelsPerUnit, -1.1, 1.1);
    this.dirty = true;
  }

  /** Zooms while keeping the galaxy point under (px, py) fixed. */
  private zoomAt(px: number, py: number, factor: number): void {
    const before = this.pixelsPerUnit;
    this.flight = null;
    this.zoom = clamp(this.zoom * factor, MIN_ZOOM, MAX_ZOOM);
    const after = this.pixelsPerUnit;
    const mx = px - this.width / 2;
    const my = this.viewHeight / 2 - py;
    this.centerX = clamp(this.centerX + mx / before - mx / after, -1.1, 1.1);
    this.centerY = clamp(this.centerY + my / before - my / after, -1.1, 1.1);
    this.dirty = true;
  }

  private pinch(): { x: number; y: number; distance: number } | null {
    const [a, b] = this.pointers.values();
    if (!a || !b) return null;
    return {
      x: (a.x + b.x) / 2,
      y: (a.y + b.y) / 2,
      distance: Math.max(MIN_PINCH_PX, Math.hypot(a.x - b.x, a.y - b.y)),
    };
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
      // Small jitter during a click should not turn it into a pan
      const slop = e.pointerType === 'touch' ? TOUCH_SLOP_PX : CLICK_SLOP_PX;
      if (!gesture.moved && Math.hypot(pointer.x - gesture.startX, pointer.y - gesture.startY) < slop) {
        return;
      }
      gesture.moved = true;
      this.panBy(pointer.x - x, pointer.y - y);
    } else if (this.pointers.size === 2 && before) {
      const after = this.pinch()!;
      this.panBy(after.x - before.x, after.y - before.y);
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
