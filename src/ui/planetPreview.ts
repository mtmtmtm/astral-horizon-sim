import type { PlanetDef } from '../core/types.ts';

type RGB = readonly [number, number, number];

function rgba(c: RGB, alpha = 1): string {
  return `rgba(${c.map((v) => Math.round(v * 255)).join(',')},${alpha})`;
}

/** Deterministic PRNG so a world always looks the same. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Draws a stylised world portrait filling a square canvas. */
export function drawPlanetPreview(canvas: HTMLCanvasElement, planet: PlanetDef, cssSize: number): void {
  const dpr = window.devicePixelRatio || 1;
  canvas.width = canvas.height = Math.round(cssSize * dpr);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  // Draw in a 100x100 space centred on the planet
  const k = canvas.width / 100;
  ctx.setTransform(k, 0, 0, k, canvas.width / 2, canvas.height / 2);

  const { palette } = planet;
  const rng = seededRandom(planet.seed);
  const r = planet.hasRings ? Math.min(29, 47 / planet.ringOuterRatio) : 36;

  if (planet.hasAtmosphere) {
    const halo = ctx.createRadialGradient(0, 0, r * 0.92, 0, 0, r * 1.32);
    halo.addColorStop(0, rgba(planet.atmosphereColor, 0.75));
    halo.addColorStop(0.3, rgba(planet.atmosphereColor, 0.28));
    halo.addColorStop(1, rgba(planet.atmosphereColor, 0));
    ctx.fillStyle = halo;
    ctx.fillRect(-50, -50, 100, 100);
  }

  const ringTilt = -0.32;
  const drawRing = (front: boolean): void => {
    if (!planet.hasRings) return;
    ctx.save();
    ctx.rotate(ringTilt);
    ctx.scale(1, 0.28);
    const bands = 9;
    const inner = r * planet.ringInnerRatio;
    const step = (r * planet.ringOuterRatio - inner) / bands;
    const ringRng = seededRandom(planet.seed + 1);
    for (let i = 0; i < bands; i++) {
      ctx.beginPath();
      ctx.arc(0, 0, inner + step * (i + 0.5), front ? 0 : Math.PI, front ? Math.PI : Math.PI * 2);
      ctx.strokeStyle = rgba(planet.ringColor, 0.25 + ringRng() * 0.6);
      ctx.lineWidth = step * 0.92;
      ctx.stroke();
    }
    ctx.restore();
  };

  drawRing(false);

  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.clip();
  ctx.fillStyle = rgba(planet.hasOcean ? palette.ocean : palette.mid);
  ctx.fillRect(-r, -r, r * 2, r * 2);

  if (planet.biome === 'gas_giant') {
    ctx.rotate(ringTilt);
    const tones = [palette.low, palette.mid, palette.high, palette.peak, palette.deep];
    for (let y = -r; y < r; ) {
      const h = r * (0.06 + rng() * 0.17);
      ctx.fillStyle = rgba(tones[Math.floor(rng() * tones.length)], 0.7);
      ctx.fillRect(-r, y, r * 2, h + 0.3);
      y += h;
    }
    ctx.rotate(-ringTilt);
  } else {
    // Clusters of overlapping ellipses read as continents / highlands
    const blob = (color: RGB, alpha: number, count: number, size: number): void => {
      ctx.fillStyle = rgba(color, alpha);
      for (let i = 0; i < count; i++) {
        const cx = (rng() * 2 - 1) * r;
        const cy = (rng() * 2 - 1) * r;
        for (let j = 0; j < 6; j++) {
          const spread = size * r;
          ctx.beginPath();
          ctx.ellipse(
            cx + (rng() - 0.5) * spread * 2,
            cy + (rng() - 0.5) * spread * 1.3,
            spread * (0.3 + rng() * 0.6),
            spread * (0.2 + rng() * 0.4),
            rng() * Math.PI,
            0,
            Math.PI * 2
          );
          ctx.fill();
        }
      }
    };
    blob(palette.low, 0.9, 5, 0.3);
    blob(palette.mid, 0.75, 5, 0.22);
    blob(palette.high, 0.6, 5, 0.14);
    if (planet.biome === 'volcanic') blob(palette.deep, 0.75, 6, 0.06);
    blob(palette.peak, 0.6, 4, 0.06);
    if (planet.cloudCoverage > 0) {
      ctx.strokeStyle = rgba(palette.clouds, 0.4);
      ctx.lineCap = 'round';
      for (let i = 0; i < planet.cloudCoverage * 22; i++) {
        const y = (rng() * 2 - 1) * r;
        const x = (rng() * 2 - 1) * r;
        const w = r * (0.15 + rng() * 0.5);
        ctx.lineWidth = r * (0.03 + rng() * 0.07);
        ctx.beginPath();
        ctx.moveTo(x - w, y);
        ctx.quadraticCurveTo(x, y - r * 0.12, x + w, y + r * 0.04);
        ctx.stroke();
      }
    }
  }

  // Terminator: lit from the upper left
  const shade = ctx.createRadialGradient(-r * 0.45, -r * 0.5, r * 0.15, -r * 0.2, -r * 0.22, r * 1.4);
  shade.addColorStop(0, 'rgba(255,255,255,0.22)');
  shade.addColorStop(0.35, 'rgba(255,255,255,0)');
  shade.addColorStop(0.7, 'rgba(2,5,12,0.5)');
  shade.addColorStop(1, 'rgba(2,5,12,0.94)');
  ctx.fillStyle = shade;
  ctx.fillRect(-r, -r, r * 2, r * 2);
  ctx.restore();

  drawRing(true);
}
