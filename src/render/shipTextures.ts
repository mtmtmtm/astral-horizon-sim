import * as THREE from 'three';

/**
 * Procedural canvas textures for the starship: tileable PBR hull plating
 * (albedo / normal / packed AO-roughness-metalness), hull decals, a studio
 * reflection environment and the animated bridge displays.
 */

export type Rng = () => number;

export function createRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeCanvas(w: number, h: number): CanvasRenderingContext2D {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('2D canvas context unavailable');
  return ctx;
}

function grey(v: number): string {
  const c = Math.round(THREE.MathUtils.clamp(v, 0, 1) * 255);
  return `rgb(${c},${c},${c})`;
}

export interface SurfaceMaps {
  map: THREE.Texture;
  normalMap: THREE.Texture;
  /** R = ambient occlusion, G = roughness, B = metalness */
  ormMap: THREE.Texture;
}

export type SurfaceStyle = 'armor' | 'mech' | 'thermal';

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Recursively splits a tile into irregular rectangular plates; tile edges stay seams, so it repeats. */
function splitPanels(root: Rect, minSize: number, rng: Rng): Rect[] {
  const out: Rect[] = [];
  const visit = (r: Rect, depth: number): void => {
    const canX = r.w >= minSize * 2;
    const canY = r.h >= minSize * 2;
    if ((!canX && !canY) || (depth > 3 && rng() < 0.22)) {
      out.push(r);
      return;
    }
    const alongX = canX && (!canY || (r.w > r.h * 1.25 ? true : r.h > r.w * 1.25 ? false : rng() < 0.5));
    const f = 0.32 + rng() * 0.36;
    if (alongX) {
      const w = Math.round(THREE.MathUtils.clamp(r.w * f, minSize, r.w - minSize));
      visit({ x: r.x, y: r.y, w, h: r.h }, depth + 1);
      visit({ x: r.x + w, y: r.y, w: r.w - w, h: r.h }, depth + 1);
    } else {
      const h = Math.round(THREE.MathUtils.clamp(r.h * f, minSize, r.h - minSize));
      visit({ x: r.x, y: r.y, w: r.w, h }, depth + 1);
      visit({ x: r.x, y: r.y + h, w: r.w, h: r.h - h }, depth + 1);
    }
  };
  visit(root, 0);
  return out;
}

function finishTexture(ctx: CanvasRenderingContext2D, srgb: boolean): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(ctx.canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  return tex;
}

export function createSurfaceMaps(style: SurfaceStyle, size: number, seed: number): SurfaceMaps {
  const rng = createRng(seed);
  const albedo = makeCanvas(size, size);
  const height = makeCanvas(size, size);
  const rough = makeCanvas(size, size);
  const metal = makeCanvas(size, size);
  const u = size / 1024;

  const base = {
    armor: { height: 0.6, rough: 0.56, metal: 0.62 },
    mech: { height: 0.5, rough: 0.46, metal: 0.74 },
    thermal: { height: 0.6, rough: 0.66, metal: 0.22 },
  }[style];
  height.fillStyle = grey(base.height);
  rough.fillStyle = grey(base.rough);
  metal.fillStyle = grey(base.metal);
  for (const c of [height, rough, metal]) c.fillRect(0, 0, size, size);
  albedo.fillStyle = '#8a8f94';
  albedo.fillRect(0, 0, size, size);

  /** Draws a shape at every wrapped position it can touch so the tile stays seamless. */
  const wrapped = (x: number, y: number, r: number, draw: (x: number, y: number) => void): void => {
    for (const ox of [-size, 0, size]) {
      for (const oy of [-size, 0, size]) {
        const px = x + ox;
        const py = y + oy;
        if (px + r > 0 && px - r < size && py + r > 0 && py - r < size) draw(px, py);
      }
    }
  };

  let panels: Rect[];
  if (style === 'thermal') {
    panels = [];
    const rows = 10;
    const cols = 6;
    const ph = size / rows;
    const pw = size / cols;
    for (let j = 0; j < rows; j++) {
      for (let i = -1; i < cols; i++) {
        panels.push({ x: (i + (j % 2) * 0.5) * pw, y: j * ph, w: pw, h: ph });
      }
    }
  } else {
    panels = splitPanels({ x: 0, y: 0, w: size, h: size }, (style === 'mech' ? 62 : 104) * u, rng);
  }

  for (const p of panels) {
    // Thermal rows wrap horizontally: both halves of a split tile must share one tone.
    const tone =
      style === 'thermal'
        ? createRng(Math.round(((p.x + size) % size) * 7 + p.y * 131) + seed)()
        : rng();
    const gun = style === 'armor' && tone < .07;
    let r: number;
    let g: number;
    let b: number;
    if (style === 'armor') {
      const v = gun ? 201 + tone * 100 : 225 + tone * 22;
      [r, g, b] = [v - 1, v, Math.min(255, v + 4)];
    } else if (style === 'mech') {
      const v = 112 + tone * 52;
      [r, g, b] = [v - 2, v + 2, v + 10];
    } else {
      const v = 96 + tone * 36;
      [r, g, b] = [v, v + 2, v + 8];
    }
    albedo.fillStyle = `rgb(${r | 0},${g | 0},${b | 0})`;
    albedo.fillRect(p.x, p.y, p.w, p.h);
    rough.fillStyle = grey(base.rough + (tone - 0.5) * 0.1 + (gun ? -0.05 : 0));
    rough.fillRect(p.x, p.y, p.w, p.h);
    metal.fillStyle = grey(gun ? 0.83 : base.metal + (tone - 0.5) * 0.05);
    metal.fillRect(p.x, p.y, p.w, p.h);

    // Plate heights differ slightly, with a chamfered edge next to each seam.
    const level = base.height + (style === 'thermal' ? 0 : (rng() - 0.5) * 0.06);
    for (let k = 0; k < 4; k++) {
      const inset = (1.5 + k * 1.4) * u;
      height.fillStyle = grey(level - 0.14 + k * 0.045);
      height.fillRect(p.x + inset, p.y + inset, p.w - inset * 2, p.h - inset * 2);
    }

    // Crisp mecha panel seams: sharp dark engraved line with clean bright edge.
    albedo.lineWidth = (style === 'armor' ? 2.0 : 2.8) * u;
    albedo.strokeStyle = style === 'armor' ? 'rgba(34,46,66,0.52)' : 'rgba(14,18,24,0.82)';
    albedo.strokeRect(p.x, p.y, p.w, p.h);
    albedo.lineWidth = 1.0 * u;
    albedo.strokeStyle = style === 'thermal' ? 'rgba(150,156,168,0.18)' : 'rgba(255,255,255,0.45)';
    albedo.strokeRect(p.x + 2.4 * u, p.y + 2.4 * u, p.w - 4.8 * u, p.h - 4.8 * u);
    height.lineWidth = 3.4 * u;
    height.strokeStyle = grey(0.08);
    height.strokeRect(p.x, p.y, p.w, p.h);
    rough.lineWidth = 4 * u;
    rough.strokeStyle = grey(0.92);
    rough.strokeRect(p.x, p.y, p.w, p.h);

    if (style === 'thermal') continue;

    // Rivet line around the plate perimeter.
    if (rng() < 0.62) {
      const m = 10 * u;
      const step = (style === 'mech' ? 19 : 24) * u;
      const dot = (x: number, y: number): void => {
        height.fillStyle = grey(level + (style === 'armor' ? 0.12 : 0.24));
        height.beginPath();
        height.arc(x, y, (style === 'armor' ? 1.2 : 2.1) * u, 0, Math.PI * 2);
        height.fill();
        albedo.fillStyle = style === 'armor' ? 'rgba(36,46,64,0.2)' : 'rgba(20,24,30,0.55)';
        albedo.beginPath();
        albedo.arc(x, y, (style === 'armor' ? 1.1 : 1.8) * u, 0, Math.PI * 2);
        albedo.fill();
      };
      const nx = Math.max(1, Math.round((p.w - m * 2) / step));
      const ny = Math.max(1, Math.round((p.h - m * 2) / step));
      for (let i = 0; i <= nx; i++) {
        const x = p.x + m + ((p.w - m * 2) * i) / nx;
        dot(x, p.y + m);
        dot(x, p.y + p.h - m);
      }
      for (let i = 1; i < ny; i++) {
        const y = p.y + m + ((p.h - m * 2) * i) / ny;
        dot(p.x + m, y);
        dot(p.x + p.w - m, y);
      }
    }

    // Occasional louvred vents, access hatches and engraved service lines.
    const pick = rng();
    if (p.w > 80 * u && p.h > 80 * u) {
      if (pick < (style === 'mech' ? 0.34 : 0.14)) {
        const vw = p.w * 0.56;
        const vh = p.h * 0.46;
        const vx = p.x + (p.w - vw) / 2;
        const vy = p.y + (p.h - vh) / 2;
        const slats = Math.max(3, Math.floor(vh / (9 * u)));
        for (let s = 0; s < slats; s++) {
          const y = vy + (vh * s) / slats;
          albedo.fillStyle = 'rgba(12,15,19,0.85)';
          albedo.fillRect(vx, y, vw, (vh / slats) * 0.55);
          height.fillStyle = grey(level - 0.32);
          height.fillRect(vx, y, vw, (vh / slats) * 0.55);
        }
      } else if (pick < 0.42) {
        const hw = p.w * (0.3 + rng() * 0.25);
        const hh = p.h * (0.3 + rng() * 0.25);
        const hx = p.x + p.w * 0.2;
        const hy = p.y + p.h * 0.22;
        height.lineWidth = 2.2 * u;
        height.strokeStyle = grey(level - 0.28);
        height.beginPath();
        height.roundRect(hx, hy, hw, hh, 7 * u);
        height.stroke();
        albedo.lineWidth = 1.8 * u;
        albedo.strokeStyle = 'rgba(24,28,34,0.7)';
        albedo.beginPath();
        albedo.roundRect(hx, hy, hw, hh, 7 * u);
        albedo.stroke();
      } else if (pick < 0.6) {
        const y = p.y + p.h * (0.3 + rng() * 0.4);
        height.fillStyle = grey(level - 0.24);
        height.fillRect(p.x + 14 * u, y, p.w - 28 * u, 2.4 * u);
        albedo.fillStyle = 'rgba(24,28,34,0.6)';
        albedo.fillRect(p.x + 14 * u, y, p.w - 28 * u, 2 * u);
      }
    }
  }

  // Subtle surface tone variation without muddying clean ceramic armor.
  const blooms = style === 'armor' ? 10 : style === 'thermal' ? 14 : 20;
  for (let i = 0; i < blooms; i++) {
    const rad = (50 + rng() * 170) * u;
    const dark = rng() < 0.62;
    const a = style === 'armor' ? 0.018 + rng() * 0.032 : 0.04 + rng() * 0.08;
    wrapped(rng() * size, rng() * size, rad, (x, y) => {
      const grad = albedo.createRadialGradient(x, y, 0, x, y, rad);
      grad.addColorStop(0, dark ? `rgba(44,38,32,${a})` : `rgba(255,252,244,${a})`);
      grad.addColorStop(1, dark ? 'rgba(44,38,32,0)' : 'rgba(255,252,244,0)');
      albedo.fillStyle = grad;
      albedo.fillRect(x - rad, y - rad, rad * 2, rad * 2);
      const rg = rough.createRadialGradient(x, y, 0, x, y, rad);
      const rc = dark ? '225,225,225' : '70,70,70';
      rg.addColorStop(0, `rgba(${rc},${a * 1.6})`);
      rg.addColorStop(1, `rgba(${rc},0)`);
      rough.fillStyle = rg;
      rough.fillRect(x - rad, y - rad, rad * 2, rad * 2);
    });
  }
  for (let i = 0; i < (style === 'thermal' ? 30 : 90); i++) {
    const p = panels[Math.floor(rng() * panels.length)];
    const x = p.x + rng() * p.w;
    const len = (24 + rng() * 90) * u;
    const w = (2 + rng() * 9) * u;
    const grad = albedo.createLinearGradient(0, p.y, 0, p.y + len);
    grad.addColorStop(0, `rgba(38,33,29,${0.1 + rng() * 0.16})`);
    grad.addColorStop(1, 'rgba(38,33,29,0)');
    albedo.fillStyle = grad;
    albedo.fillRect(x, p.y, w, Math.min(len, size - p.y));
  }
  // Fine scratches and chipped paint.
  for (let i = 0; i < 110; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const ang = rng() * Math.PI;
    const len = (5 + rng() * 26) * u;
    albedo.strokeStyle = rng() < 0.5 ? 'rgba(255,255,255,0.16)' : 'rgba(20,22,26,0.18)';
    albedo.lineWidth = Math.max(0.6, u);
    albedo.beginPath();
    albedo.moveTo(x, y);
    albedo.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
    albedo.stroke();
  }

  const h = height.getImageData(0, 0, size, size).data;
  const ro = rough.getImageData(0, 0, size, size).data;
  const me = metal.getImageData(0, 0, size, size).data;
  const normalCtx = makeCanvas(size, size);
  const ormCtx = makeCanvas(size, size);
  const normalImg = normalCtx.createImageData(size, size);
  const ormImg = ormCtx.createImageData(size, size);
  const strength = (style === 'thermal' ? 2.4 : 3.0) / 255;
  for (let y = 0; y < size; y++) {
    const up = ((y + size - 1) % size) * size;
    const down = ((y + 1) % size) * size;
    const row = y * size;
    for (let x = 0; x < size; x++) {
      const l = (x + size - 1) % size;
      const r = (x + 1) % size;
      const nx = (h[(row + l) * 4] - h[(row + r) * 4]) * strength;
      // Canvas rows run downward while V runs upward (flipY), so the Y slope is inverted.
      const ny = (h[(down + x) * 4] - h[(up + x) * 4]) * strength;
      const inv = 1 / Math.hypot(nx, ny, 1);
      const i = (row + x) * 4;
      normalImg.data[i] = (nx * inv * 0.5 + 0.5) * 255;
      normalImg.data[i + 1] = (ny * inv * 0.5 + 0.5) * 255;
      normalImg.data[i + 2] = (inv * 0.5 + 0.5) * 255;
      normalImg.data[i + 3] = 255;
      ormImg.data[i] = Math.min(255, 110 + h[i] * 1.3);
      ormImg.data[i + 1] = ro[i];
      ormImg.data[i + 2] = me[i];
      ormImg.data[i + 3] = 255;
    }
  }
  normalCtx.putImageData(normalImg, 0, 0);
  ormCtx.putImageData(ormImg, 0, 0);

  return {
    map: finishTexture(albedo, true),
    normalMap: finishTexture(normalCtx, false),
    ormMap: finishTexture(ormCtx, false),
  };
}

/** Low-key equirectangular reflection map so metals read as metal without a scene environment. */
export function createReflectionEnvironment(): THREE.Texture {
  const w = 512;
  const h = 256;
  const ctx = makeCanvas(w, h);
  const sky = ctx.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, '#535e6c');
  sky.addColorStop(0.36, '#697787');
  sky.addColorStop(0.49, '#a8b4bd');
  sky.addColorStop(0.53, '#8a8986');
  sky.addColorStop(0.7, '#4c4a48');
  sky.addColorStop(1, '#302e30');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);
  const blob = (x: number, y: number, rx: number, ry: number, color: string, a: number): void => {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(rx, ry);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    g.addColorStop(0, `rgba(${color},${a})`);
    g.addColorStop(1, `rgba(${color},0)`);
    ctx.fillStyle = g;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
  };
  blob(120, 66, 78, 24, '235,244,255', 0.95);
  blob(330, 48, 96, 18, '170,205,240', 0.75);
  blob(430, 100, 44, 30, '255,226,190', 0.6);
  blob(230, 176, 90, 22, '120,96,78', 0.5);
  // Narrow overhead work lights read as distinct bands on steel and polished rods.
  ctx.fillStyle = '#e4effa';
  for (const x of [21, 125, 267, 381]) ctx.fillRect(x, 85, 67, 7);
  ctx.fillStyle = '#202738';
  ctx.fillRect(0, 138, w, 13);
  const tex = new THREE.CanvasTexture(ctx.canvas);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Ambient occlusion beneath the keel, booms and four wheel or pad contacts. */
export function createContactShadowTexture(size: number, rearAxle: number): THREE.Texture {
  const ctx = makeCanvas(512, 512);
  ctx.translate(256, 256);
  ctx.scale(512 / size, 512 / size);
  const patch = (x: number, z: number, width: number, length: number, opacity: number) => {
    ctx.save();
    ctx.translate(x, z);
    ctx.scale(width, length);
    const gradient = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    gradient.addColorStop(0, 'white');
    gradient.addColorStop(0.5, 'rgba(255,255,255,0.65)');
    gradient.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.globalAlpha = opacity;
    ctx.fillStyle = gradient;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
  };
  patch(0, -0.3, 6, 10, 0.66);
  for (const side of [-1, 1]) {
    patch(side * 3.22, -1.2, 3.6, 9.4, 0.58);
    for (const z of [-4.57, rearAxle]) patch(side * 3.42, z, 0.97, 0.73, 0.98);
  }
  return new THREE.CanvasTexture(ctx.canvas);
}

export function createGlowTexture(): THREE.Texture {
  const ctx = makeCanvas(128, 128);
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  // Sampled inverse-square-style falloff; sparse stops would show as visible discs under bloom.
  for (let i = 1; i <= 16; i++) {
    const d = i / 16;
    g.addColorStop(d, `rgba(255,255,255,${((1 - d) ** 2 / (1 + 28 * d * d)).toFixed(4)})`);
  }
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(ctx.canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Decal atlas regions as [x, y, w, h] in canvas pixels of a 1024x512 sheet. */
export const DECAL_REGIONS = {
  registry: [0, 0, 1024, 176],
  name: [0, 176, 1024, 96],
  hazard: [0, 280, 512, 56],
  caution: [520, 280, 504, 56],
  roundel: [0, 344, 160, 160],
  chevrons: [176, 344, 336, 160],
} as const satisfies Record<string, readonly [number, number, number, number]>;

export type DecalRegion = keyof typeof DECAL_REGIONS;

export function createDecalTexture(): THREE.Texture {
  const ctx = makeCanvas(1024, 512);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = 'rgba(22,28,36,0.94)';
  ctx.font = '900 168px "Arial Narrow", "Segoe UI", Arial, sans-serif';
  ctx.fillText('AX-2001', 512, 96, 980);
  ctx.font = '700 66px "Segoe UI", Arial, sans-serif';
  ctx.letterSpacing = '14px';
  ctx.fillText('ASTRAL HORIZON', 512, 226, 1000);
  ctx.letterSpacing = '0px';

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 280, 512, 56);
  ctx.clip();
  ctx.fillStyle = '#e39a22';
  ctx.fillRect(0, 280, 512, 56);
  ctx.fillStyle = '#15181c';
  for (let x = -60; x < 560; x += 56) {
    ctx.beginPath();
    ctx.moveTo(x, 336);
    ctx.lineTo(x + 28, 336);
    ctx.lineTo(x + 84, 280);
    ctx.lineTo(x + 56, 280);
    ctx.fill();
  }
  ctx.restore();

  ctx.fillStyle = 'rgba(190,60,30,0.95)';
  ctx.font = '700 32px "Segoe UI", Arial, sans-serif';
  ctx.fillText('CAUTION  ·  PLASMA VENT', 772, 308, 490);

  ctx.strokeStyle = '#d9652a';
  ctx.lineWidth = 12;
  ctx.beginPath();
  ctx.arc(80, 424, 64, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = '#1c2733';
  ctx.beginPath();
  ctx.moveTo(80, 372);
  ctx.lineTo(118, 460);
  ctx.lineTo(80, 438);
  ctx.lineTo(42, 460);
  ctx.fill();

  ctx.fillStyle = '#d9652a';
  for (let i = 0; i < 3; i++) {
    const x = 186 + i * 104;
    ctx.beginPath();
    ctx.moveTo(x, 354);
    ctx.lineTo(x + 46, 354);
    ctx.lineTo(x + 100, 424);
    ctx.lineTo(x + 46, 494);
    ctx.lineTo(x, 494);
    ctx.lineTo(x + 54, 424);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(ctx.canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** Warm cabin seen through the bridge glass: lit ceiling, crew silhouettes and console glints. */
export function createCabinTexture(): THREE.Texture {
  const w = 1024;
  const h = 128;
  const ctx = makeCanvas(w, h);
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, '#ffdca0');
  g.addColorStop(0.22, '#e8913c');
  g.addColorStop(0.6, '#6e3413');
  g.addColorStop(1, '#1a0b05');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  const rng = createRng(77);
  ctx.fillStyle = '#fff3d8';
  for (let i = 0; i < 11; i++) ctx.fillRect(40 + i * 88, 6, 46, 7);
  ctx.fillStyle = '#120805';
  for (const x of [250, 420, 604, 774]) {
    ctx.beginPath();
    ctx.arc(x, 62, 13, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.roundRect(x - 25, 76, 50, 60, 14);
    ctx.fill();
  }
  ctx.fillRect(0, 104, w, 24);
  for (let i = 0; i < 90; i++) {
    ctx.fillStyle = ['#7ef2ff', '#ffc061', '#ff7a4a', '#c8ffde'][Math.floor(rng() * 4)];
    ctx.fillRect(rng() * w, 104 + rng() * 14, 3 + rng() * 9, 2.5);
  }
  const tex = new THREE.CanvasTexture(ctx.canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Soft diagonal reflections that fade to nothing over the centre of the canopy. */
export function createCanopyGlareTexture(): THREE.Texture {
  const w = 512;
  const h = 256;
  const ctx = makeCanvas(w, h);
  ctx.save();
  ctx.transform(1, 0, -0.55, 1, 70, 0);
  for (const [x, bw, a] of [[8, 58, 0.5], [84, 14, 0.36], [396, 30, 0.42], [448, 70, 0.5]] as const) {
    const g = ctx.createLinearGradient(x, 0, x + bw, 0);
    g.addColorStop(0, 'rgba(150,205,240,0)');
    g.addColorStop(0.5, `rgba(170,215,245,${a})`);
    g.addColorStop(1, 'rgba(150,205,240,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x, 0, bw, h);
  }
  ctx.restore();
  ctx.globalCompositeOperation = 'destination-out';
  const mask = ctx.createLinearGradient(0, 0, w, 0);
  mask.addColorStop(0, 'rgba(0,0,0,0)');
  mask.addColorStop(0.3, 'rgba(0,0,0,1)');
  mask.addColorStop(0.7, 'rgba(0,0,0,1)');
  mask.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = mask;
  ctx.fillRect(0, 0, w, h);
  const tex = new THREE.CanvasTexture(ctx.canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export interface BridgeTelemetry {
  time: number;
  throttle: number;
  vtol: number;
  fuel: number;
  heat: number;
  gear: number;
  gearMode: 'WHEELS' | 'PADS';
  wings: number;
  brake: number;
  jump: number;
  gForce: number;
  speed: number;
  altitude: number;
}

export type BridgeDisplayKind = 'radar' | 'reactor' | 'hull';

const CYAN = '#5cecff';
const DIM = 'rgba(92,236,255,0.28)';
const AMBER = '#ffb347';
const RED = '#ff5a3c';

/** A small animated multi-function display drawn to a canvas texture. */
export class BridgeDisplay {
  readonly texture: THREE.CanvasTexture;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly contacts: Array<{ a: number; r: number }>;

  constructor(private readonly kind: BridgeDisplayKind) {
    const canvas = document.createElement('canvas');
    canvas.width = 384;
    canvas.height = 256;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas context unavailable');
    this.ctx = ctx;
    this.texture = new THREE.CanvasTexture(canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 4;
    const rng = createRng(4242);
    this.contacts = Array.from({ length: 7 }, () => ({ a: rng() * Math.PI * 2, r: 0.25 + rng() * 0.68 }));
  }

  draw(s: BridgeTelemetry): void {
    const { ctx } = this;
    ctx.fillStyle = '#03121a';
    ctx.fillRect(0, 0, 384, 256);
    ctx.strokeStyle = 'rgba(92,236,255,0.07)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x < 384; x += 24) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, 256);
    }
    for (let y = 0; y < 256; y += 24) {
      ctx.moveTo(0, y);
      ctx.lineTo(384, y);
    }
    ctx.stroke();
    if (this.kind === 'radar') this.drawRadar(s);
    else if (this.kind === 'reactor') this.drawReactor(s);
    else this.drawHull(s);
    ctx.strokeStyle = DIM;
    ctx.lineWidth = 3;
    ctx.strokeRect(5, 5, 374, 246);
    this.texture.needsUpdate = true;
  }

  private label(text: string, x: number, y: number, color = CYAN, size = 17, align: CanvasTextAlign = 'left'): void {
    this.ctx.fillStyle = color;
    this.ctx.font = `700 ${size}px Consolas, "Courier New", monospace`;
    this.ctx.textAlign = align;
    this.ctx.fillText(text, x, y);
  }

  private bar(name: string, value: number, y: number, color: string): void {
    const { ctx } = this;
    this.label(name, 206, y);
    ctx.fillStyle = 'rgba(92,236,255,0.12)';
    ctx.fillRect(206, y + 7, 156, 13);
    const lit = Math.round(THREE.MathUtils.clamp(value, 0, 1) * 20);
    ctx.fillStyle = color;
    for (let i = 0; i < lit; i++) ctx.fillRect(206 + i * 7.8, y + 7, 5.8, 13);
  }

  private drawRadar(s: BridgeTelemetry): void {
    const { ctx } = this;
    const cx = 132;
    const cy = 138;
    const sweep = (s.time * 1.5) % (Math.PI * 2);
    ctx.strokeStyle = DIM;
    ctx.lineWidth = 1.5;
    for (const r of [32, 64, 96]) {
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(cx - 100, cy);
    ctx.lineTo(cx + 100, cy);
    ctx.moveTo(cx, cy - 100);
    ctx.lineTo(cx, cy + 100);
    ctx.stroke();
    for (let i = 0; i < 16; i++) {
      ctx.fillStyle = `rgba(92,236,255,${0.24 * (1 - i / 16)})`;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, 96, sweep - (i + 1) * 0.055, sweep - i * 0.055);
      ctx.fill();
    }
    for (const c of this.contacts) {
      const age = ((sweep - c.a) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2);
      ctx.fillStyle = `rgba(255,190,90,${Math.max(0.12, 1 - age / 5)})`;
      ctx.fillRect(cx + Math.cos(c.a) * c.r * 92 - 3, cy + Math.sin(c.a) * c.r * 92 - 3, 6, 6);
    }
    this.label('LIDAR', 18, 30);
    this.label('VEL', 250, 62, DIM);
    this.label(`${s.speed.toFixed(0)}`, 250, 90, CYAN, 27);
    this.label('ALT', 250, 126, DIM);
    this.label(s.altitude > 9999 ? `${(s.altitude / 1000).toFixed(1)}k` : `${s.altitude.toFixed(0)}`, 250, 154, CYAN, 27);
    this.label('G', 250, 190, DIM);
    this.label(s.gForce.toFixed(1), 250, 218, s.gForce > 5 ? RED : AMBER, 27);
  }

  private drawReactor(s: BridgeTelemetry): void {
    const { ctx } = this;
    const cx = 104;
    const cy = 140;
    const load = Math.max(s.throttle, s.vtol * 0.7, s.jump);
    this.label('REACTOR', 18, 30);
    for (let ring = 0; ring < 4; ring++) {
      const r = 26 + ring * 17;
      const spin = s.time * (0.5 + load * 3) * (ring % 2 ? -1 : 1);
      ctx.strokeStyle = ring / 4 < load ? (s.jump > 0.05 ? '#d9f8ff' : CYAN) : DIM;
      ctx.lineWidth = 7;
      for (let k = 0; k < 3; k++) {
        ctx.beginPath();
        ctx.arc(cx, cy, r, spin + (k * Math.PI * 2) / 3, spin + (k * Math.PI * 2) / 3 + 1.55);
        ctx.stroke();
      }
    }
    ctx.fillStyle = `rgba(190,248,255,${0.45 + 0.35 * Math.sin(s.time * 4) * (0.4 + load)})`;
    ctx.beginPath();
    ctx.arc(cx, cy, 12 + load * 5, 0, Math.PI * 2);
    ctx.fill();
    this.bar('MAIN', s.throttle, 64, CYAN);
    this.bar('LIFT', s.vtol, 110, CYAN);
    this.bar('PROP', s.fuel, 156, s.fuel < 0.2 ? RED : AMBER);
    this.bar('JUMP', s.jump, 202, '#d9f8ff');
  }

  private drawHull(s: BridgeTelemetry): void {
    const { ctx } = this;
    this.label('HULL', 18, 30);
    const hot = s.heat > 0.05;
    ctx.save();
    ctx.translate(112, 146);
    ctx.scale(8.7, 8.7);
    ctx.lineWidth = 0.2;
    ctx.strokeStyle = hot ? AMBER : CYAN;
    ctx.fillStyle = hot ? `rgba(255,90,50,${0.12 + s.heat * 0.45})` : 'rgba(92,236,255,0.12)';
    const poly = (pts: ReadonlyArray<readonly [number, number]>): void => {
      ctx.beginPath();
      pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    };
    poly([[0,-7.4],[4,-1],[4,2],[2.2,5.8],[-2.2,5.8],[-4,2],[-4,-1]]);
    for (const side of [1,-1]) {
      ctx.save();
      ctx.scale(side,1);
      ctx.translate(4.12,-1.38);
      ctx.rotate((1 - s.wings*s.wings*(3-2*s.wings))*55*Math.PI/180);
      poly([[0,-0.7],[7.36,1.98],[7.36,3.06],[3.3,2.12],[0,0.57]]);
      ctx.fillStyle = s.brake > 0.1 ? AMBER : DIM;
      ctx.fillRect(2.1,0.96,2.5,0.55);
      ctx.restore();
    }
    ctx.fillStyle = s.gear > 0.98 ? '#8dffb0' : s.gear < 0.02 ? DIM : AMBER;
    for (const [x, y] of [[1.9, -1.9], [-1.9, -1.9], [1.9, 2.6], [-1.9, 2.6]]) ctx.fillRect(x - 0.4, y - 0.4, 0.8, 0.8);
    ctx.restore();
    this.label(s.gearMode, 232, 74, DIM);
    this.label(s.gear > 0.98 ? 'LOCKED' : s.gear < 0.02 ? 'STOWED' : 'MOVING', 232, 98, s.gear > 0.98 ? '#8dffb0' : AMBER, 22);
    this.label('SKIN', 232, 138, DIM);
    this.label(`${Math.round(240 + s.heat * 1650)}K`, 232, 162, hot ? RED : CYAN, 22);
    this.label('WING / BRAKE', 232, 202, DIM);
    this.label(String(Math.round(s.wings*100)) + ' / ' + Math.round(s.brake*100) + '%', 232, 226, s.brake > 0 ? AMBER : CYAN, 21);
  }

  dispose(): void {
    this.texture.dispose();
  }
}
