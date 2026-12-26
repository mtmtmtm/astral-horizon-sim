/** Small DOM + formatting helpers shared by the HUD and Galaxy Atlas. */

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  parent?: Element,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  parent?.appendChild(node);
  return node;
}

/**
 * A button that never takes keyboard focus from a mouse click. Otherwise a
 * clicked button would stay focused and be re-triggered by the Space thruster key.
 */
export function button(
  className: string,
  parent: Element,
  text: string,
  title: string,
  onClick: () => void
): HTMLButtonElement {
  const node = el('button', className, parent, text);
  node.type = 'button';
  if (title) node.title = title;
  node.addEventListener('mousedown', (e) => e.preventDefault());
  node.addEventListener('click', onClick);
  return node;
}

/** Writes text only when it changed. */
export function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

/** Sets or clears a data attribute only when it changed. */
export function setData(node: HTMLElement, key: string, value: string): void {
  if (node.dataset[key] !== value) node.dataset[key] = value;
}

export function setHidden(node: HTMLElement, hidden: boolean): void {
  if (node.hidden !== hidden) node.hidden = hidden;
}

export function setPressed(node: HTMLElement, pressed: boolean): void {
  const value = String(pressed);
  if (node.getAttribute('aria-pressed') !== value) node.setAttribute('aria-pressed', value);
}

/** UI scale factor: 1 at 1600x900, larger on high-resolution displays. */
export function uiScale(): number {
  const raw = Math.min(window.innerWidth / 1600, window.innerHeight / 900);
  return Math.max(0.85, Math.min(2.2, raw));
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function clamp01(v: number): number {
  return Number.isFinite(v) ? clamp(v, 0, 1) : 0;
}

const DASH = '—';
const MINUS = '\u2212';

function grouped(v: number, digits: number): string {
  const text = Math.abs(v).toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  // Avoid "-0.0"
  return v < 0 && Number(text.replace(/,/g, '')) !== 0 ? MINUS + text : text;
}

export function formatNumber(v: number, digits = 0): string {
  if (Number.isNaN(v)) return DASH;
  if (!Number.isFinite(v)) return v > 0 ? '∞' : `${MINUS}∞`;
  return grouped(v, digits);
}

/** Metres below 10 km, kilometres above. */
export function formatDistance(m: number): string {
  if (!Number.isFinite(m)) return formatNumber(m);
  const abs = Math.abs(m);
  if (abs < 100) return `${grouped(m, 1)} m`;
  if (abs < 10_000) return `${grouped(m, 0)} m`;
  return `${grouped(m / 1000, abs < 1_000_000 ? 2 : 0)} km`;
}

export function formatSpeed(v: number): string {
  return Number.isFinite(v) ? `${grouped(v, 1)} m/s` : DASH;
}

export function formatDuration(s: number): string {
  if (Number.isNaN(s)) return DASH;
  if (!Number.isFinite(s)) return '∞';
  const total = Math.max(0, Math.round(s));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}h ${String(m).padStart(2, '0')}m ${sec}s` : `${m}m ${sec}s`;
}
