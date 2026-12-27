import { samplePlanetTerrain } from '../core/terrainMath.ts';
import type { PlanetDef, ShipState, SpaceStationState, Vec3 } from '../core/types.ts';
import { computeAttitude, cross, normalize, toViewFrame, type Attitude } from './attitude.ts';

type MarkerKind =
  | 'prograde'
  | 'retrograde'
  | 'normal'
  | 'antiNormal'
  | 'radialOut'
  | 'radialIn'
  | 'pad'
  | 'station';

const MARKER_COLORS: Record<MarkerKind, string> = {
  prograde: '#4be89a',
  retrograde: '#ffba49',
  normal: '#e879f9',
  antiNormal: '#e879f9',
  radialOut: '#4de2ff',
  radialIn: '#4de2ff',
  pad: '#d6fbff',
  station: '#3dffc8',
};

const DEG = Math.PI / 180;
/** Pitch ladder: each rung's half width on the ball, and whether it has numbers */
const LADDER: ReadonlyArray<{ elevation: number; half: number; label: 'always' | 'large' | 'never' }> = [
  { elevation: 5, half: 0.05, label: 'never' },
  { elevation: 10, half: 0.05, label: 'never' },
  { elevation: 15, half: 0.13, label: 'large' },
  { elevation: 30, half: 0.21, label: 'always' },
  { elevation: 45, half: 0.13, label: 'large' },
  { elevation: 60, half: 0.21, label: 'always' },
  { elevation: 75, half: 0.08, label: 'never' },
];
/** On a smaller ball the numbers at 15 and 45 degrees would only be clutter. */
const ALL_LABELS_MIN_PX = 120;
/** Beyond this bank the roll pointer turns amber. */
const STEEP_BANK = 60 * DEG;
const CARDINALS = ['N', 'E', 'S', 'W'] as const;
/** Below this speed the velocity direction is noise, so its markers are hidden. */
const MIN_MARKER_SPEED = 0.5;
/** The pad target shows inside this range; closer in, the ship is over the pad. */
const PAD_TARGET_MIN_M = 15;
const PAD_TARGET_MAX_M = 35_000;

function negate(v: Vec3): Vec3 {
  return { x: -v.x, y: -v.y, z: -v.z };
}

/**
 * Attitude ball drawn with an orthographic projection: the viewer looks along
 * the ship's nose, so a world direction appears at (starboard, dorsal) and is
 * visible while its forward component is positive.
 */
export class NavballCanvas {
  readonly element: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private displaySize: number;
  private pixelSize = 0;
  private readonly center: number;
  private readonly radius: number;
  /** Launchpad position of the last planet drawn; terrain is slow to sample */
  private pad: { planetId: string; position: Vec3 } | null = null;

  constructor(private readonly size = 152) {
    this.element = document.createElement('canvas');
    this.element.className = 'ah-navball';
    this.element.setAttribute('role', 'img');
    this.element.setAttribute('aria-label', 'Navball attitude indicator');
    const ctx = this.element.getContext('2d');
    if (!ctx) throw new Error('2D canvas is not available');
    this.ctx = ctx;
    this.center = size / 2;
    this.radius = size / 2 - 11;
    this.displaySize = size;
    this.setDisplaySize(size);
  }

  /** On-screen size in CSS pixels; drawing stays sharp at any size. */
  setDisplaySize(px: number): void {
    this.displaySize = px;
    this.element.style.width = `${px}px`;
    this.element.style.height = `${px}px`;
  }

  render(ship: ShipState, planet: PlanetDef, station?: SpaceStationState): void {
    // Checked per frame because devicePixelRatio changes with zoom and monitor.
    const pixels = Math.round(this.displaySize * (window.devicePixelRatio || 1));
    if (pixels !== this.pixelSize) {
      this.pixelSize = pixels;
      this.element.width = pixels;
      this.element.height = pixels;
    }

    const ctx = this.ctx;
    const scale = pixels / this.size;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, this.size, this.size);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const attitude = computeAttitude(ship, planet);

    ctx.save();
    ctx.beginPath();
    ctx.arc(this.center, this.center, this.radius, 0, Math.PI * 2);
    ctx.clip();
    this.drawHemispheres(attitude);
    this.drawGrid(attitude);
    this.drawShading();
    this.drawMarkers(ship, planet, attitude, station);
    ctx.restore();

    this.drawBezel(attitude);
    this.drawBoresight();
  }

  private drawHemispheres({ up }: Attitude): void {
    const { ctx, center: c, radius: r } = this;
    const len = Math.hypot(up.x, up.y);
    // Screen direction (y down) in which the sky lies
    const sx = len > 1e-4 ? up.x / len : 0;
    const sy = len > 1e-4 ? -up.y / len : -1;

    const ground = ctx.createLinearGradient(c, c, c - sx * r, c - sy * r);
    ground.addColorStop(0, '#7d6546');
    ground.addColorStop(1, '#39332f');
    ctx.fillStyle = ground;
    ctx.fillRect(0, 0, this.size, this.size);

    const sky = ctx.createLinearGradient(c, c, c + sx * r, c + sy * r);
    sky.addColorStop(0, '#4a9edb');
    sky.addColorStop(1, '#123f7c');

    // The visible half of the horizon is a half-ellipse whose long axis is
    // perpendicular to the sky direction; its bulge depends on nose elevation.
    const tilt = Math.atan2(sy, sx) + Math.PI / 2;
    const bulge = up.z * r;
    ctx.beginPath();
    // Rim arc through the sky side
    ctx.arc(c, c, r + 1, tilt - Math.PI, tilt);
    // Back along the horizon; nose up pushes it away from the sky side
    ctx.ellipse(c, c, r + 1, Math.abs(bulge), tilt, 0, Math.PI, bulge < 0);
    ctx.closePath();
    ctx.fillStyle = sky;
    ctx.fill();

    ctx.beginPath();
    ctx.ellipse(c, c, r, Math.abs(bulge), tilt, 0, Math.PI, bulge < 0);
    ctx.strokeStyle = '#f2f9ff';
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }

  /** Unit direction at compass azimuth / elevation, in the ship view frame. */
  private direction(a: Attitude, azimuth: number, elevation: number): Vec3 {
    const ce = Math.cos(elevation);
    const n = Math.cos(azimuth) * ce;
    const e = Math.sin(azimuth) * ce;
    const u = Math.sin(elevation);
    return {
      x: a.north.x * n + a.east.x * e + a.up.x * u,
      y: a.north.y * n + a.east.y * e + a.up.y * u,
      z: a.north.z * n + a.east.z * e + a.up.z * u,
    };
  }

  /** Strokes a sampled curve on the sphere, skipping the hidden hemisphere. */
  private strokeCurve(sample: (t: number) => Vec3, steps: number): void {
    const { ctx, center: c, radius: r } = this;
    ctx.beginPath();
    let drawing = false;
    for (let i = 0; i <= steps; i++) {
      const p = sample(i / steps);
      if (p.z <= 0) {
        drawing = false;
        continue;
      }
      if (drawing) ctx.lineTo(c + p.x * r, c - p.y * r);
      else ctx.moveTo(c + p.x * r, c - p.y * r);
      drawing = true;
    }
    ctx.stroke();
  }

  private drawGrid(a: Attitude): void {
    const { ctx } = this;

    ctx.strokeStyle = 'rgba(235, 246, 255, 0.16)';
    ctx.lineWidth = 0.7;
    for (const elevation of [-60, -30, 30, 60]) {
      this.strokeCurve((t) => this.direction(a, t * Math.PI * 2, elevation * DEG), 60);
    }
    for (let azimuth = 0; azimuth < 360; azimuth += 45) {
      this.strokeCurve((t) => this.direction(a, azimuth * DEG, (t * 160 - 80) * DEG), 24);
    }

    this.drawHeadingMarks(a);
    this.drawPitchLadder(a);
  }

  /**
   * Rungs on the meridian through the nose, continued over the poles. As on a
   * head-up display they are dashed below the horizon, and their ends point to it.
   */
  private drawPitchLadder(a: Attitude): void {
    const { ctx, center: c, radius: r } = this;
    const allLabels = this.displaySize >= ALL_LABELS_MIN_PX;
    ctx.font = '700 8px ui-monospace, Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    for (const meridian of [a.heading, a.heading + Math.PI]) {
      for (const { elevation: angle, half, label } of LADDER) {
        const major = label !== 'never';
        for (const sign of [1, -1]) {
          const elevation = angle * sign * DEG;
          const halfArc = half / Math.cos(elevation);
          const rung = (t: number): Vec3 =>
            this.direction(a, meridian + (t * 2 - 1) * halfArc, elevation);
          const strokeRung = (): void => {
            this.strokeCurve(rung, 8);
            if (!major) return;
            for (const end of [-1, 1]) {
              this.strokeCurve(
                (t) => this.direction(a, meridian + end * halfArc, elevation - sign * t * 2.6 * DEG),
                1
              );
            }
          };
          ctx.lineCap = 'butt';
          if (sign < 0 && major) ctx.setLineDash([3.2, 2]);
          if (major) {
            // Dark edge, so that the rungs stand out against the pale horizon
            ctx.strokeStyle = 'rgba(2, 10, 22, 0.45)';
            ctx.lineWidth = 2.8;
            strokeRung();
          }
          ctx.strokeStyle = major ? '#f2f9ff' : 'rgba(242, 249, 255, 0.55)';
          ctx.lineWidth = major ? 1.25 : 0.8;
          strokeRung();
          ctx.setLineDash([]);
          ctx.lineCap = 'round';

          if (label === 'never' || (label === 'large' && !allLabels)) continue;
          for (const side of [-1, 1]) {
            const p = this.direction(a, meridian + (side * (half + 0.12)) / Math.cos(elevation), elevation);
            if (p.z < 0.3) continue;
            const x = c + p.x * r;
            const y = c - p.y * r;
            ctx.strokeStyle = 'rgba(2, 10, 22, 0.6)';
            ctx.lineWidth = 2.2;
            ctx.strokeText(String(angle), x, y);
            ctx.fillStyle = '#f2f9ff';
            ctx.fillText(String(angle), x, y);
          }
        }
      }
    }
  }

  private drawHeadingMarks(a: Attitude): void {
    const { ctx, center: c, radius: r } = this;
    // Ticks and cardinal letters along the horizon
    ctx.strokeStyle = '#f2f9ff';
    ctx.lineWidth = 0.9;
    for (let azimuth = 0; azimuth < 360; azimuth += 15) {
      this.strokeCurve((t) => this.direction(a, azimuth * DEG, t * 3.5 * DEG), 1);
    }
    ctx.font = '700 9.5px ui-monospace, Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    CARDINALS.forEach((letter, i) => {
      const p = this.direction(a, i * 90 * DEG, 8.5 * DEG);
      if (p.z < 0.2) return;
      ctx.fillStyle = letter === 'N' ? '#ff8a98' : '#ffffff';
      ctx.fillText(letter, c + p.x * r, c - p.y * r);
    });
  }

  private drawShading(): void {
    const { ctx, center: c, radius: r } = this;
    const shade = ctx.createRadialGradient(c - r * 0.3, c - r * 0.4, r * 0.1, c, c, r);
    shade.addColorStop(0, 'rgba(255, 255, 255, 0.14)');
    shade.addColorStop(0.5, 'rgba(255, 255, 255, 0)');
    shade.addColorStop(0.85, 'rgba(2, 8, 18, 0.28)');
    shade.addColorStop(1, 'rgba(2, 8, 18, 0.72)');
    ctx.fillStyle = shade;
    ctx.fillRect(0, 0, this.size, this.size);
  }

  /** Later markers cover earlier ones, so the velocity vector is drawn last. */
  private drawMarkers(
    ship: ShipState,
    planet: PlanetDef,
    a: Attitude,
    station: SpaceStationState | undefined
  ): void {
    this.drawMarker('radialIn', negate(a.up));
    this.drawMarker('radialOut', a.up);

    // Horizontal speed: without any, the orbit has no plane to be normal to
    const { position, velocity } = ship;
    const momentum = cross(normalize(position) ?? position, velocity);
    const normal = normalize(momentum);
    if (normal && Math.hypot(momentum.x, momentum.y, momentum.z) >= MIN_MARKER_SPEED) {
      const dir = toViewFrame(normal, ship.orientation);
      this.drawMarker('antiNormal', negate(dir));
      this.drawMarker('normal', dir);
    }

    if (
      planet.landable &&
      ship.distanceToPad < PAD_TARGET_MAX_M &&
      ship.distanceToPad > PAD_TARGET_MIN_M
    ) {
      const pad = this.padPosition(planet);
      const toPad = normalize({
        x: pad.x - position.x,
        y: pad.y - position.y,
        z: pad.z - position.z,
      });
      if (toPad) this.drawMarker('pad', toViewFrame(toPad, ship.orientation));
    }

    if (
      station &&
      !ship.landed &&
      (ship.altitudeASL > planet.atmosphereHeight * 0.6 || ship.dockingPhase !== 'FREE')
    ) {
      const port = station.dockPortPosition;
      const toPort = normalize({
        x: port.x - position.x,
        y: port.y - position.y,
        z: port.z - position.z,
      });
      if (toPort) this.drawMarker('station', toViewFrame(toPort, ship.orientation));
    }

    const heading = normalize(velocity);
    if (!heading || Math.hypot(velocity.x, velocity.y, velocity.z) < MIN_MARKER_SPEED) return;
    const prograde = toViewFrame(heading, ship.orientation);
    this.drawMarker('retrograde', negate(prograde));
    this.drawMarker('prograde', prograde);
  }

  private padPosition(planet: PlanetDef): Vec3 {
    if (this.pad?.planetId !== planet.id) {
      const d = planet.launchpadDir;
      const r = samplePlanetTerrain(planet, d).collisionRadius;
      this.pad = { planetId: planet.id, position: { x: d.x * r, y: d.y * r, z: d.z * r } };
    }
    return this.pad.position;
  }

  private drawMarker(kind: MarkerKind, dir: Vec3): void {
    if (dir.z <= 0) return;
    const { ctx } = this;
    const size = 5.2;
    ctx.save();
    ctx.translate(this.center + dir.x * this.radius, this.center - dir.y * this.radius);
    // Fade out at the rim rather than popping
    ctx.globalAlpha = Math.min(1, 0.25 + dir.z * 4);

    ctx.beginPath();
    const ray = (angle: number, from: number, to: number): void => {
      ctx.moveTo(Math.cos(angle) * from, Math.sin(angle) * from);
      ctx.lineTo(Math.cos(angle) * to, Math.sin(angle) * to);
    };
    const circle = (): void => ctx.arc(0, 0, size, 0, Math.PI * 2);
    /** Closed shape with a corner at each angle */
    const polygon = (radius: number, corners: readonly number[]): void => {
      for (const deg of corners) ctx.lineTo(Math.cos(deg * DEG) * radius, Math.sin(deg * DEG) * radius);
      ctx.closePath();
    };
    switch (kind) {
      case 'prograde':
        circle();
        for (const deg of [0, 180, 270]) ray(deg * DEG, size, size + 4.5);
        break;
      case 'retrograde':
        circle();
        for (const deg of [45, 135]) ray(deg * DEG, -size, size);
        for (const deg of [30, 150, 270]) ray(deg * DEG, size, size + 3.5);
        break;
      case 'normal':
        polygon(7, [270, 30, 150]);
        break;
      case 'antiNormal':
        polygon(7.4, [90, 210, 330]);
        for (const deg of [45, 135]) ray(deg * DEG, -2.1, 2.1);
        break;
      case 'radialOut':
        circle();
        for (const deg of [45, 135, 225, 315]) ray(deg * DEG, size, size + 3.5);
        break;
      case 'radialIn':
        circle();
        for (const deg of [45, 135, 225, 315]) ray(deg * DEG, size, size - 3.2);
        break;
      case 'pad':
        // Large enough to frame the prograde marker when flying at the pad
        polygon(9, [270, 0, 90, 180]);
        break;
      case 'station':
        polygon(9.4, [22.5, 67.5, 112.5, 157.5, 202.5, 247.5, 292.5, 337.5]);
        for (const deg of [0, 90, 180, 270]) ray(deg * DEG, 8.7, 5.2);
        break;
    }
    // Dark halo keeps markers readable on both hemispheres
    ctx.strokeStyle = 'rgba(2, 8, 18, 0.7)';
    ctx.lineWidth = 3.6;
    ctx.stroke();
    if (kind === 'pad' || kind === 'station') {
      ctx.fillStyle = kind === 'pad' ? 'rgba(77, 226, 255, 0.28)' : 'rgba(61, 255, 200, 0.2)';
      ctx.fill();
      ctx.shadowColor = kind === 'pad' ? '#4de2ff' : MARKER_COLORS.station;
      ctx.shadowBlur = 6;
    }
    ctx.strokeStyle = MARKER_COLORS[kind];
    ctx.lineWidth = 1.7;
    ctx.stroke();

    if (kind !== 'retrograde' && kind !== 'antiNormal' && kind !== 'radialIn') {
      ctx.beginPath();
      ctx.arc(0, 0, 1.3, 0, Math.PI * 2);
      ctx.fillStyle = MARKER_COLORS[kind];
      ctx.fill();
    }
    ctx.restore();
  }

  private drawBezel(a: Attitude): void {
    const { ctx, center: c, radius: r } = this;

    ctx.beginPath();
    ctx.arc(c, c, r + 4.5, 0, Math.PI * 2);
    ctx.strokeStyle = '#0b1626';
    ctx.lineWidth = 9;
    ctx.stroke();
    for (const [radius, color, width] of [
      [r, 'rgba(77, 226, 255, 0.55)', 1],
      [r + 9.2, 'rgba(130, 190, 225, 0.35)', 1],
    ] as const) {
      ctx.beginPath();
      ctx.arc(c, c, radius, 0, Math.PI * 2);
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.stroke();
    }

    // Fixed bank scale across the top
    ctx.strokeStyle = 'rgba(200, 230, 250, 0.75)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const deg of [-90, -60, -45, -30, -15, 0, 15, 30, 45, 60, 90]) {
      const angle = (deg - 90) * DEG;
      const outer = r + (deg % 30 === 0 ? 7.5 : 5.5);
      ctx.moveTo(c + Math.cos(angle) * (r + 2.5), c + Math.sin(angle) * (r + 2.5));
      ctx.lineTo(c + Math.cos(angle) * outer, c + Math.sin(angle) * outer);
    }
    ctx.stroke();

    // Fixed index at zero bank, just inside the ball
    ctx.beginPath();
    ctx.moveTo(c, c - r + 0.5);
    ctx.lineTo(c - 4, c - r + 7);
    ctx.lineTo(c + 4, c - r + 7);
    ctx.closePath();
    ctx.fillStyle = '#f2f9ff';
    ctx.strokeStyle = 'rgba(2, 8, 18, 0.75)';
    ctx.lineWidth = 2.4;
    ctx.stroke();
    ctx.fill();

    // Roll pointer toward local vertical: it meets the index when the wings are
    // level. It means nothing while the nose is vertical.
    if (Math.hypot(a.up.x, a.up.y) > 0.05) {
      const color = Math.abs(a.bank) > STEEP_BANK ? '#ffba49' : '#4de2ff';
      ctx.save();
      ctx.translate(c, c);
      ctx.rotate(-a.bank);
      ctx.beginPath();
      ctx.moveTo(0, -r - 0.5);
      ctx.lineTo(-4.8, -r - 8.8);
      ctx.lineTo(4.8, -r - 8.8);
      ctx.closePath();
      ctx.shadowColor = color;
      ctx.shadowBlur = 9 * (this.pixelSize / this.size);
      ctx.fillStyle = color;
      ctx.fill();
      // A second pass deepens the glow
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = 'rgba(235, 252, 255, 0.9)';
      ctx.lineWidth = 0.8;
      ctx.stroke();
      ctx.restore();
    }

    // Heading plate
    const w = 40;
    const h = 15;
    const y = this.size - h - 1;
    ctx.beginPath();
    ctx.roundRect(c - w / 2, y, w, h, 4);
    ctx.fillStyle = '#06101d';
    ctx.fill();
    ctx.strokeStyle = 'rgba(77, 226, 255, 0.6)';
    ctx.lineWidth = 1;
    ctx.stroke();
    const heading = Math.round(a.heading / DEG) % 360;
    ctx.font = '700 10px ui-monospace, "Cascadia Mono", Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#d9f7ff';
    ctx.fillText(`${String(heading).padStart(3, '0')}°`, c + 1, y + h / 2 + 0.5);
  }

  private drawBoresight(): void {
    const { ctx, center: c } = this;
    const path = (): void => {
      ctx.beginPath();
      ctx.moveTo(c - 25, c);
      ctx.lineTo(c - 10, c);
      ctx.lineTo(c, c + 8);
      ctx.lineTo(c + 10, c);
      ctx.lineTo(c + 25, c);
    };
    path();
    ctx.strokeStyle = 'rgba(2, 8, 18, 0.75)';
    ctx.lineWidth = 4.6;
    ctx.stroke();
    path();
    ctx.strokeStyle = '#ffd84a';
    ctx.lineWidth = 2.3;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(c, c, 1.7, 0, Math.PI * 2);
    ctx.fillStyle = '#4de2ff';
    ctx.fill();
  }
}
