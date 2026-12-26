import * as THREE from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import type { CameraMode, JumpState, OrbitPathSample, PlanetDef, ShipState, Vec3 } from '../core/types.ts';

const STAR_COUNT = 5000;
const HERO_STAR_COUNT = 60;
const ORBIT_MAX_POINTS = 1024;
const STREAK_COUNT = 650;
const DUST_COUNT = 260;
const DUST_BOX = 90;
const DUST_HALF = DUST_BOX * 0.5;
const PLUME_COUNT = 32;
const WARP_RING_COUNT = 5;
const SUN_DISTANCE = 45000;

const NEBULA_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const NEBULA_FRAG = /* glsl */ `
uniform float uTime;
varying vec3 vDir;

float hash(vec3 p) {
  p = fract(p * 0.3183099 + vec3(0.11, 0.17, 0.23));
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

float noise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x),
        mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
    mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x),
        mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y),
    f.z);
}

float fbm(vec3 p) {
  float s = 0.0;
  float a = 0.5;
  for (int i = 0; i < 6; i++) {
    s += a * noise(p);
    p *= 2.07;
    a *= 0.5;
  }
  return s;
}

void main() {
  vec3 d = normalize(vDir);
  vec3 galN = normalize(vec3(0.38, 0.78, 0.50));
  vec3 galC = normalize(vec3(0.72, -0.18, 0.67));
  float lat = dot(d, galN);
  float along = dot(d, galC);
  float band = exp(-lat * lat * 14.5);
  float coreBand = exp(-lat * lat * 28.0);

  float n = fbm(d * 2.6 + vec3(uTime * 0.003, 0.0, uTime * 0.0015));
  float n2 = fbm(d * 5.4 + 11.0);
  float n3 = fbm(d * 9.2 - 4.0);
  float dustLane = smoothstep(0.38, 0.72, fbm(d * 7.5 + galN * 3.0));
  float clouds = smoothstep(0.40, 0.80, n * 0.62 + n2 * 0.38);

  vec3 deep = vec3(0.012, 0.018, 0.045);
  vec3 sapphire = vec3(0.10, 0.28, 0.52);
  vec3 teal = vec3(0.08, 0.42, 0.46);
  vec3 magenta = vec3(0.46, 0.12, 0.42);
  vec3 violet = vec3(0.28, 0.10, 0.48);
  vec3 gold = vec3(1.15, 0.78, 0.38);

  vec3 outer = mix(sapphire, teal, n2);
  outer = mix(outer, mix(magenta, violet, n), smoothstep(-0.15, 0.55, n3));
  vec3 col = deep;
  col += outer * clouds * (0.22 + band * 0.55);
  col += mix(teal, magenta, n) * band * 0.28;
  col += gold * coreBand * (0.55 + 0.45 * max(along, 0.0)) * (0.65 + 0.35 * n);
  col *= 1.0 - dustLane * band * 0.62;
  col += vec3(0.04, 0.07, 0.12) * n2 * 0.35;

  gl_FragColor = vec4(col, 1.0);
}
`;

const STAR_VERT = /* glsl */ `
attribute float aSize;
attribute float aPhase;
attribute float aHero;
uniform float uTime;
uniform float uScale;
varying vec3 vColor;
varying float vTwinkle;
varying float vHero;
void main() {
  vColor = color;
  vHero = aHero;
  float tw = 0.74 + 0.26 * sin(uTime * (1.15 + aPhase * 2.6) + aPhase * 6.2831853);
  vTwinkle = tw;
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  float dist = max(1.0, -mvPosition.z);
  float px = aSize * uScale / dist;
  if (aHero > 0.5) px *= 4.2;
  gl_PointSize = clamp(px, 1.0, 48.0);
  gl_Position = projectionMatrix * mvPosition;
}
`;

const STAR_FRAG = /* glsl */ `
varying vec3 vColor;
varying float vTwinkle;
varying float vHero;
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r = length(p);
  if (r > 1.0) discard;
  float core = exp(-r * r * 10.5);
  float halo = exp(-r * r * 3.2) * 0.45;
  float spike = 0.0;
  if (vHero > 0.5) {
    float hx = exp(-abs(p.x) * 22.0) * exp(-p.y * p.y * 2.8);
    float hy = exp(-abs(p.y) * 22.0) * exp(-p.x * p.x * 2.8);
    spike = (hx + hy) * 0.85;
  }
  float lum = (core * 1.55 + halo + spike) * vTwinkle;
  vec3 col = vColor * lum;
  if (vHero > 0.5) col += vec3(1.15, 1.12, 1.05) * core * 0.55;
  float alpha = clamp(lum, 0.0, 1.0);
  if (alpha < 0.02) discard;
  gl_FragColor = vec4(col, alpha);
}
`;

const SUN_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const SUN_FRAG = /* glsl */ `
uniform vec3 uColor;
varying vec2 vUv;
void main() {
  vec2 p = vUv * 2.0 - 1.0;
  p.x *= 0.42;
  float r = length(p);
  float disc = smoothstep(0.20, 0.07, r);
  float corona = exp(-r * 3.2) * 0.95;
  float glow = exp(-r * 1.25) * 0.42;
  vec2 q = vUv * 2.0 - 1.0;
  float streak = exp(-abs(q.y) * 28.0) * exp(-abs(q.x) * 1.15);
  float streakCore = exp(-abs(q.y) * 70.0) * exp(-abs(q.x) * 0.85);
  vec3 streakCol = mix(vec3(0.35, 0.85, 1.15), vec3(1.25, 0.92, 0.55), 0.45 + 0.55 * (1.0 - abs(q.x)));
  vec3 col = uColor * (disc * 2.4 + corona * 1.15) + vec3(1.15, 1.02, 0.82) * glow;
  col += streakCol * (streak * 1.35 + streakCore * 1.8);
  float alpha = clamp(disc + corona + glow + streak * 0.85 + streakCore, 0.0, 1.0);
  if (alpha < 0.008) discard;
  gl_FragColor = vec4(col, alpha);
}
`;

const WARP_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const WARP_FRAG = /* glsl */ `
uniform float uIntensity;
uniform float uTime;
varying vec2 vUv;
void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  float pulse = 0.82 + 0.18 * sin(uTime * 9.0);
  float core = exp(-r * r * 7.2);
  float ring = exp(-pow((r - 0.26) * 7.0, 2.0));
  float flash = exp(-r * r * 2.4) * pulse;
  vec3 col = vec3(1.35, 1.45, 1.55) * core * 2.1
    + vec3(0.35, 0.95, 1.35) * ring * 1.4
    + vec3(0.55, 1.15, 1.45) * flash * 1.6;
  float alpha = (core * 0.95 + ring * 0.45 + flash * 0.55) * uIntensity;
  gl_FragColor = vec4(col, alpha);
}
`;

const PLUME_VERT = /* glsl */ `
attribute float aSize;
attribute float aAlpha;
uniform float uScale;
varying float vAlpha;
void main() {
  vAlpha = aAlpha;
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = clamp(aSize * uScale / max(0.4, -mvPosition.z), 2.0, 64.0);
  gl_Position = projectionMatrix * mvPosition;
}
`;

const PLUME_FRAG = /* glsl */ `
uniform vec3 uColor;
varying float vAlpha;
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r = length(p);
  if (r > 1.0) discard;
  float puff = exp(-r * r * 2.4) * (0.55 + 0.45 * (1.0 - r));
  float a = puff * vAlpha;
  if (a < 0.012) discard;
  gl_FragColor = vec4(uColor, a);
}
`;

const PULSE_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const PULSE_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uTime;
varying vec2 vUv;
void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  float core = exp(-r * r * 8.0);
  float ring = exp(-pow((r - 0.42) * 9.0, 2.0));
  float pulse = 0.75 + 0.25 * sin(uTime * 6.0);
  vec3 col = uColor * (core * 1.8 + ring * 1.1) * pulse + vec3(1.2) * core * 0.45;
  float alpha = clamp((core + ring * 0.7) * pulse, 0.0, 1.0);
  if (alpha < 0.02) discard;
  gl_FragColor = vec4(col, alpha);
}
`;

function makeBadgeTexture(label: string, fill: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, 256, 256);
    const glow = ctx.createRadialGradient(128, 128, 70, 128, 128, 124);
    glow.addColorStop(0, 'rgba(0,0,0,0)');
    glow.addColorStop(0.72, fill);
    glow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = glow;
    ctx.globalAlpha = 0.55;
    ctx.beginPath();
    ctx.arc(128, 128, 124, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.beginPath();
    ctx.arc(128, 128, 92, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(4, 10, 18, 0.88)';
    ctx.fill();
    ctx.lineWidth = 10;
    ctx.strokeStyle = fill;
    ctx.shadowColor = fill;
    ctx.shadowBlur = 18;
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.beginPath();
    ctx.arc(128, 128, 78, 0, Math.PI * 2);
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(230, 245, 255, 0.55)';
    ctx.stroke();
    ctx.fillStyle = fill;
    ctx.font = 'bold 86px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = fill;
    ctx.shadowBlur = 12;
    ctx.fillText(label, 128, 136);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function stellarColor(t: number): THREE.Color {
  if (t < 0.08) return new THREE.Color(0.55, 0.72, 1.15);
  if (t < 0.22) return new THREE.Color(0.68, 0.82, 1.08);
  if (t < 0.48) return new THREE.Color(0.95, 0.97, 1.05);
  if (t < 0.7) return new THREE.Color(1.08, 1.02, 0.86);
  if (t < 0.86) return new THREE.Color(1.12, 0.84, 0.48);
  if (t < 0.95) return new THREE.Color(1.15, 0.58, 0.38);
  return new THREE.Color(1.05, 0.42, 0.55);
}

function wrapAxis(v: number, half: number): number {
  const size = half * 2;
  let x = (v + half) % size;
  if (x < 0) x += size;
  return x - half;
}

function disposeTree(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    const mat = mesh.material;
    if (mat) {
      const mats = Array.isArray(mat) ? mat : [mat];
      for (const m of mats) {
        const anyMat = m as THREE.SpriteMaterial;
        if (anyMat.map) anyMat.map.dispose();
        m.dispose();
      }
    }
  });
}

export class SpaceVfxRenderer {
  readonly group: THREE.Group;

  private planet: PlanetDef | null = null;
  private stars: THREE.Points;
  private starUniforms: Record<string, THREE.IUniform>;
  private nebula: THREE.Mesh;
  private nebulaUniforms: Record<string, THREE.IUniform>;
  private sunSprite: THREE.Mesh;
  private sunUniforms: Record<string, THREE.IUniform>;
  private orbitLine: Line2;
  private orbitGeom: LineGeometry;
  private orbitMat: LineMaterial;
  private orbitPulse: THREE.Mesh;
  private orbitPulseUniforms: Record<string, THREE.IUniform>;
  private orbitScratch: Float32Array;
  private apSprite: THREE.Sprite;
  private peSprite: THREE.Sprite;
  private streaks: THREE.LineSegments;
  private streakPositions: Float32Array;
  private streakColors: Float32Array;
  private streakGeom: THREE.BufferGeometry;
  private streakDirs: Float32Array;
  private streakPhase: Float32Array;
  private warpCore: THREE.Mesh;
  private warpUniforms: Record<string, THREE.IUniform>;
  private warpRings: THREE.Mesh[];
  private dust: THREE.LineSegments;
  private dustGeom: THREE.BufferGeometry;
  private dustPositions: Float32Array;
  private dustWorld: Float32Array;
  private plume: THREE.Points;
  private plumeGeom: THREE.BufferGeometry;
  private plumePositions: Float32Array;
  private plumeSizes: Float32Array;
  private plumeAlphas: Float32Array;
  private plumeUniforms: Record<string, THREE.IUniform>;
  private lastElapsed = 0;
  private tmpForward = new THREE.Vector3();
  private tmpRight = new THREE.Vector3();
  private tmpUp = new THREE.Vector3();
  private tmpQuat = new THREE.Quaternion();
  private tmpNormal = new THREE.Vector3();
  private tmpTangent = new THREE.Vector3();
  private tmpBitangent = new THREE.Vector3();

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'SpaceVfx';

    this.starUniforms = {
      uTime: { value: 0 },
      uScale: { value: 56000 },
    };
    this.stars = this.buildStarfield();
    this.group.add(this.stars);

    this.nebulaUniforms = { uTime: { value: 0 } };
    const nebulaMat = new THREE.ShaderMaterial({
      uniforms: this.nebulaUniforms,
      vertexShader: NEBULA_VERT,
      fragmentShader: NEBULA_FRAG,
      side: THREE.BackSide,
      transparent: false,
      depthWrite: false,
      depthTest: true,
    });
    this.nebula = new THREE.Mesh(new THREE.SphereGeometry(120000, 48, 32), nebulaMat);
    this.nebula.frustumCulled = false;
    this.nebula.renderOrder = -10;
    this.group.add(this.nebula);

    this.sunUniforms = {
      uColor: { value: new THREE.Color(1, 0.96, 0.88) },
    };
    const sunMat = new THREE.ShaderMaterial({
      uniforms: this.sunUniforms,
      vertexShader: SUN_VERT,
      fragmentShader: SUN_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.sunSprite = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), sunMat);
    this.sunSprite.frustumCulled = false;
    this.group.add(this.sunSprite);

    this.orbitScratch = new Float32Array(ORBIT_MAX_POINTS * 3);
    this.orbitGeom = new LineGeometry();
    this.orbitMat = new LineMaterial({
      color: 0x38e8ff,
      linewidth: 2.4,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.orbitMat.resolution.set(window.innerWidth, window.innerHeight);
    this.orbitLine = new Line2(this.orbitGeom, this.orbitMat);
    this.orbitLine.frustumCulled = false;
    this.orbitLine.visible = false;
    this.group.add(this.orbitLine);

    this.orbitPulseUniforms = {
      uColor: { value: new THREE.Color(0.45, 1.15, 1.35) },
      uTime: { value: 0 },
    };
    this.orbitPulse = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.ShaderMaterial({
        uniforms: this.orbitPulseUniforms,
        vertexShader: PULSE_VERT,
        fragmentShader: PULSE_FRAG,
        transparent: true,
        depthWrite: false,
        depthTest: false,
        blending: THREE.AdditiveBlending,
      })
    );
    this.orbitPulse.frustumCulled = false;
    this.orbitPulse.visible = false;
    this.group.add(this.orbitPulse);

    const apTex = makeBadgeTexture('AP', '#5af0ff');
    const peTex = makeBadgeTexture('PE', '#ffc45a');
    this.apSprite = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: apTex,
        transparent: true,
        depthTest: false,
        blending: THREE.AdditiveBlending,
      })
    );
    this.peSprite = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: peTex,
        transparent: true,
        depthTest: false,
        blending: THREE.AdditiveBlending,
      })
    );
    this.apSprite.visible = false;
    this.peSprite.visible = false;
    this.group.add(this.apSprite);
    this.group.add(this.peSprite);

    this.streakPositions = new Float32Array(STREAK_COUNT * 2 * 3);
    this.streakColors = new Float32Array(STREAK_COUNT * 2 * 3);
    this.streakDirs = new Float32Array(STREAK_COUNT * 3);
    this.streakPhase = new Float32Array(STREAK_COUNT);
    for (let i = 0; i < STREAK_COUNT; i++) {
      const u = Math.random();
      const v = Math.random();
      const theta = u * Math.PI * 2;
      const phi = Math.acos(2 * v - 1);
      this.streakDirs[i * 3] = Math.sin(phi) * Math.cos(theta);
      this.streakDirs[i * 3 + 1] = Math.sin(phi) * Math.sin(theta);
      this.streakDirs[i * 3 + 2] = Math.cos(phi);
      this.streakPhase[i] = Math.random();
      const tone = Math.random();
      let r = 0.78;
      let g = 0.9;
      let b = 1.15;
      if (tone < 0.34) {
        r = 0.45;
        g = 0.95;
        b = 1.25;
      } else if (tone < 0.62) {
        r = 0.72;
        g = 0.62;
        b = 1.2;
      } else if (tone < 0.82) {
        r = 0.95;
        g = 0.98;
        b = 1.2;
      }
      const o = i * 6;
      this.streakColors[o] = r;
      this.streakColors[o + 1] = g;
      this.streakColors[o + 2] = b;
      this.streakColors[o + 3] = r;
      this.streakColors[o + 4] = g;
      this.streakColors[o + 5] = b;
    }
    this.streakGeom = new THREE.BufferGeometry();
    this.streakGeom.setAttribute('position', new THREE.BufferAttribute(this.streakPositions, 3));
    this.streakGeom.setAttribute('color', new THREE.BufferAttribute(this.streakColors, 3));
    const streakMat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.streaks = new THREE.LineSegments(this.streakGeom, streakMat);
    this.streaks.frustumCulled = false;
    this.streaks.visible = false;
    this.group.add(this.streaks);

    this.warpUniforms = { uIntensity: { value: 0 }, uTime: { value: 0 } };
    const warpMat = new THREE.ShaderMaterial({
      uniforms: this.warpUniforms,
      vertexShader: WARP_VERT,
      fragmentShader: WARP_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.warpCore = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), warpMat);
    this.warpCore.frustumCulled = false;
    this.warpCore.visible = false;
    this.group.add(this.warpCore);

    this.warpRings = [];
    for (let i = 0; i < WARP_RING_COUNT; i++) {
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(1, 0.035, 8, 48),
        new THREE.MeshBasicMaterial({
          color: i % 2 === 0 ? 0x7af0ff : 0xb8a8ff,
          transparent: true,
          opacity: 0,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        })
      );
      ring.frustumCulled = false;
      ring.visible = false;
      this.warpRings.push(ring);
      this.group.add(ring);
    }

    this.dustWorld = new Float32Array(DUST_COUNT * 3);
    this.dustPositions = new Float32Array(DUST_COUNT * 2 * 3);
    for (let i = 0; i < DUST_COUNT; i++) {
      this.dustWorld[i * 3] = (Math.random() * 2 - 1) * DUST_HALF;
      this.dustWorld[i * 3 + 1] = (Math.random() * 2 - 1) * DUST_HALF;
      this.dustWorld[i * 3 + 2] = (Math.random() * 2 - 1) * DUST_HALF;
    }
    this.dustGeom = new THREE.BufferGeometry();
    this.dustGeom.setAttribute('position', new THREE.BufferAttribute(this.dustPositions, 3));
    this.dust = new THREE.LineSegments(
      this.dustGeom,
      new THREE.LineBasicMaterial({
        color: 0xc8e4f4,
        transparent: true,
        opacity: 0.28,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    this.dust.frustumCulled = false;
    this.group.add(this.dust);

    this.plumePositions = new Float32Array(PLUME_COUNT * 3);
    this.plumeSizes = new Float32Array(PLUME_COUNT);
    this.plumeAlphas = new Float32Array(PLUME_COUNT);
    this.plumeGeom = new THREE.BufferGeometry();
    this.plumeGeom.setAttribute('position', new THREE.BufferAttribute(this.plumePositions, 3));
    this.plumeGeom.setAttribute('aSize', new THREE.BufferAttribute(this.plumeSizes, 1));
    this.plumeGeom.setAttribute('aAlpha', new THREE.BufferAttribute(this.plumeAlphas, 1));
    this.plumeUniforms = {
      uColor: { value: new THREE.Color(0.72, 0.62, 0.48) },
      uScale: { value: 420 },
    };
    this.plume = new THREE.Points(
      this.plumeGeom,
      new THREE.ShaderMaterial({
        uniforms: this.plumeUniforms,
        vertexShader: PLUME_VERT,
        fragmentShader: PLUME_FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.NormalBlending,
      })
    );
    this.plume.frustumCulled = false;
    this.plume.visible = false;
    this.group.add(this.plume);
  }

  setPlanet(planet: PlanetDef): void {
    this.planet = planet;
    const star = planet.palette.star;
    this.sunUniforms.uColor.value.setRGB(star[0], star[1], star[2]);
    const mid = planet.palette.mid;
    this.plumeUniforms.uColor.value.setRGB(
      mid[0] * 0.85 + 0.18,
      mid[1] * 0.85 + 0.16,
      mid[2] * 0.85 + 0.14
    );
  }

  update(
    planet: PlanetDef,
    ship: ShipState,
    orbitPath: OrbitPathSample,
    jump: JumpState,
    cameraWorldPos: Vec3,
    cameraMode: CameraMode,
    elapsedTime: number
  ): void {
    if (!this.planet || this.planet.id !== planet.id) {
      this.setPlanet(planet);
    }

    const dt = THREE.MathUtils.clamp(elapsedTime - this.lastElapsed, 0, 0.05);
    this.lastElapsed = elapsedTime;

    const scale = Math.max(240, window.innerHeight * 0.5);
    this.starUniforms.uTime.value = elapsedTime;
    this.starUniforms.uScale.value = scale * (110000 / 820);
    this.plumeUniforms.uScale.value = scale;
    this.nebulaUniforms.uTime.value = elapsedTime;
    this.stars.rotation.y = elapsedTime * 0.002;
    this.nebula.rotation.y = elapsedTime * 0.0012;
    this.orbitMat.resolution.set(window.innerWidth, window.innerHeight);

    const sun = planet.sunDir;
    this.sunSprite.position.set(
      sun.x * SUN_DISTANCE - cameraWorldPos.x,
      sun.y * SUN_DISTANCE - cameraWorldPos.y,
      sun.z * SUN_DISTANCE - cameraWorldPos.z
    );
    const sunDist = this.sunSprite.position.length();
    const sunScale = Math.max(1800, sunDist * 0.085);
    this.sunSprite.scale.set(sunScale * 2.35, sunScale, 1);
    this.sunSprite.lookAt(0, 0, 0);

    this.updateOrbit(orbitPath, ship, cameraWorldPos, cameraMode, elapsedTime);
    this.updateJump(ship, jump, cameraWorldPos, cameraMode, elapsedTime);
    this.updateDust(ship, cameraWorldPos, jump, dt);
    this.updatePlume(planet, ship, cameraWorldPos, jump, elapsedTime);
  }

  dispose(): void {
    disposeTree(this.group);
    this.group.clear();
  }

  private buildStarfield(): THREE.Points {
    const positions = new Float32Array(STAR_COUNT * 3);
    const colors = new Float32Array(STAR_COUNT * 3);
    const sizes = new Float32Array(STAR_COUNT);
    const phases = new Float32Array(STAR_COUNT);
    const heroes = new Float32Array(STAR_COUNT);
    const radius = 110000;
    for (let i = 0; i < STAR_COUNT; i++) {
      const u = Math.random();
      const v = Math.random();
      const theta = u * Math.PI * 2;
      const phi = Math.acos(2 * v - 1);
      const r = radius * (0.92 + Math.random() * 0.08);
      positions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      positions[i * 3 + 1] = r * Math.sin(phi) * Math.sin(theta);
      positions[i * 3 + 2] = r * Math.cos(phi);
      const col = stellarColor(Math.random());
      const mag = 0.62 + Math.random() * 0.5;
      colors[i * 3] = col.r * mag;
      colors[i * 3 + 1] = col.g * mag;
      colors[i * 3 + 2] = col.b * mag;
      const hero = i < HERO_STAR_COUNT;
      heroes[i] = hero ? 1 : 0;
      sizes[i] = hero ? 2.8 + Math.random() * 2.4 : 0.85 + Math.random() * 1.35;
      phases[i] = Math.random();
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    geo.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
    geo.setAttribute('aHero', new THREE.BufferAttribute(heroes, 1));
    const mat = new THREE.ShaderMaterial({
      uniforms: this.starUniforms,
      vertexShader: STAR_VERT,
      fragmentShader: STAR_FRAG,
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
    });
    const pts = new THREE.Points(geo, mat);
    pts.frustumCulled = false;
    pts.renderOrder = -9;
    return pts;
  }

  private updateOrbit(
    orbitPath: OrbitPathSample,
    ship: ShipState,
    cameraWorldPos: Vec3,
    cameraMode: CameraMode,
    elapsedTime: number
  ): void {
    const pts = orbitPath.points;
    const count = Math.min(pts.length, ORBIT_MAX_POINTS);
    if (count < 2 || ship.landed) {
      this.orbitLine.visible = false;
      this.orbitPulse.visible = false;
      this.apSprite.visible = false;
      this.peSprite.visible = false;
      return;
    }

    this.orbitLine.visible = true;
    for (let i = 0; i < count; i++) {
      const p = pts[i];
      this.orbitScratch[i * 3] = p.x - cameraWorldPos.x;
      this.orbitScratch[i * 3 + 1] = p.y - cameraWorldPos.y;
      this.orbitScratch[i * 3 + 2] = p.z - cameraWorldPos.z;
    }
    this.orbitGeom.setPositions(this.orbitScratch.subarray(0, count * 3));

    if (orbitPath.impactsSurface) {
      this.orbitMat.color.set(0xff5c72);
      this.orbitPulseUniforms.uColor.value.setRGB(1.25, 0.42, 0.52);
    } else if (orbitPath.isEscape) {
      this.orbitMat.color.set(0xffbb45);
      this.orbitPulseUniforms.uColor.value.setRGB(1.25, 0.92, 0.38);
    } else {
      this.orbitMat.color.set(0x38e8ff);
      this.orbitPulseUniforms.uColor.value.setRGB(0.42, 1.15, 1.35);
    }

    const travel = (elapsedTime * 0.085) % 1;
    const f = travel * (count - 1);
    const i0 = Math.min(count - 2, Math.floor(f));
    const t = f - i0;
    const ax = this.orbitScratch[i0 * 3];
    const ay = this.orbitScratch[i0 * 3 + 1];
    const az = this.orbitScratch[i0 * 3 + 2];
    const bx = this.orbitScratch[(i0 + 1) * 3];
    const by = this.orbitScratch[(i0 + 1) * 3 + 1];
    const bz = this.orbitScratch[(i0 + 1) * 3 + 2];
    const px = ax + (bx - ax) * t;
    const py = ay + (by - ay) * t;
    const pz = az + (bz - az) * t;
    this.orbitPulse.position.set(px, py, pz);
    const dist = Math.hypot(px, py, pz);
    const pulseScale = THREE.MathUtils.clamp(dist * 0.028, 8, 160);
    this.orbitPulse.scale.set(pulseScale, pulseScale, 1);
    this.orbitPulse.lookAt(0, 0, 0);
    this.orbitPulseUniforms.uTime.value = elapsedTime;
    this.orbitPulse.visible = true;

    void cameraMode;
    this.placeMarker(this.apSprite, orbitPath.apoapsisPoint, cameraWorldPos, !ship.landed);
    this.placeMarker(this.peSprite, orbitPath.periapsisPoint, cameraWorldPos, !ship.landed);
  }

  private placeMarker(sprite: THREE.Sprite, point: Vec3 | null, cameraWorldPos: Vec3, show: boolean): void {
    if (!show || !point) {
      sprite.visible = false;
      return;
    }
    const x = point.x - cameraWorldPos.x;
    const y = point.y - cameraWorldPos.y;
    const z = point.z - cameraWorldPos.z;
    sprite.position.set(x, y, z);
    const dist = Math.hypot(x, y, z);
    const scale = THREE.MathUtils.clamp(dist * 0.048, 12, 240);
    sprite.scale.set(scale, scale, 1);
    sprite.visible = true;
  }

  private updateJump(
    ship: ShipState,
    jump: JumpState,
    cameraWorldPos: Vec3,
    cameraMode: CameraMode,
    elapsedTime: number
  ): void {
    const intensity = THREE.MathUtils.clamp(jump.tunnelIntensity, 0, 1);
    const active = intensity > 0.01;
    this.streaks.visible = active;
    this.warpCore.visible = active;
    for (const ring of this.warpRings) ring.visible = active;
    const streakMat = this.streaks.material as THREE.LineBasicMaterial;
    streakMat.opacity = intensity * 0.95;
    this.warpUniforms.uIntensity.value = intensity;
    this.warpUniforms.uTime.value = elapsedTime;
    if (!active) return;

    this.tmpQuat.set(ship.orientation.x, ship.orientation.y, ship.orientation.z, ship.orientation.w);
    this.tmpForward.set(0, 0, -1).applyQuaternion(this.tmpQuat);
    this.tmpUp.set(0, 1, 0).applyQuaternion(this.tmpQuat);
    this.tmpRight.set(1, 0, 0).applyQuaternion(this.tmpQuat);

    const originX = cameraMode === 'COCKPIT' ? 0 : ship.position.x - cameraWorldPos.x;
    const originY = cameraMode === 'COCKPIT' ? 0 : ship.position.y - cameraWorldPos.y;
    const originZ = cameraMode === 'COCKPIT' ? 0 : ship.position.z - cameraWorldPos.z;

    const speed = 22 + intensity * 110;
    const length = 5 + intensity * 46;

    for (let i = 0; i < STREAK_COUNT; i++) {
      const dx = this.streakDirs[i * 3];
      const dy = this.streakDirs[i * 3 + 1];
      const dz = this.streakDirs[i * 3 + 2];
      const radial = 5 + (i % 19) * 1.22;
      const travel = ((this.streakPhase[i] + elapsedTime * speed * 0.08) % 1) * 78;
      const along = -24 + travel;
      const px = originX + this.tmpRight.x * dx * radial + this.tmpUp.x * dy * radial + this.tmpForward.x * (along + dz * 4);
      const py = originY + this.tmpRight.y * dx * radial + this.tmpUp.y * dy * radial + this.tmpForward.y * (along + dz * 4);
      const pz = originZ + this.tmpRight.z * dx * radial + this.tmpUp.z * dy * radial + this.tmpForward.z * (along + dz * 4);
      const qx = px + this.tmpForward.x * length;
      const qy = py + this.tmpForward.y * length;
      const qz = pz + this.tmpForward.z * length;
      const o = i * 6;
      this.streakPositions[o] = px;
      this.streakPositions[o + 1] = py;
      this.streakPositions[o + 2] = pz;
      this.streakPositions[o + 3] = qx;
      this.streakPositions[o + 4] = qy;
      this.streakPositions[o + 5] = qz;
    }
    const attr = this.streakGeom.getAttribute('position') as THREE.BufferAttribute;
    attr.needsUpdate = true;

    this.warpCore.position.set(
      originX + this.tmpForward.x * 18,
      originY + this.tmpForward.y * 18,
      originZ + this.tmpForward.z * 18
    );
    const coreScale = 12 + intensity * 28;
    this.warpCore.scale.set(coreScale, coreScale, 1);
    this.warpCore.lookAt(0, 0, 0);

    this.tmpQuat.setFromUnitVectors(new THREE.Vector3(0, 0, 1), this.tmpForward);
    for (let i = 0; i < WARP_RING_COUNT; i++) {
      const ring = this.warpRings[i];
      const travel = ((elapsedTime * (0.55 + intensity * 1.4) + i / WARP_RING_COUNT) % 1);
      const along = -8 + travel * 46;
      const pulse = 0.7 + 0.3 * Math.sin(elapsedTime * 7.0 + i);
      const radius = (3.2 + i * 0.55 + intensity * 4.5) * pulse;
      ring.position.set(
        originX + this.tmpForward.x * along,
        originY + this.tmpForward.y * along,
        originZ + this.tmpForward.z * along
      );
      ring.quaternion.copy(this.tmpQuat);
      ring.scale.set(radius, radius, radius);
      const mat = ring.material as THREE.MeshBasicMaterial;
      mat.opacity = intensity * (0.28 + 0.45 * (1.0 - Math.abs(travel - 0.5) * 1.4));
    }
  }

  private updateDust(ship: ShipState, cameraWorldPos: Vec3, jump: JumpState, dt: number): void {
    const jumping = jump.tunnelIntensity > 0.01;
    this.dust.visible = !jumping;
    if (jumping) return;

    const vx = ship.velocity.x;
    const vy = ship.velocity.y;
    const vz = ship.velocity.z;
    const speed = ship.speed;
    const stretch = speed > 25 ? Math.min(3.4, (speed - 25) * 0.035) : 0.045;
    const inv = speed > 0.001 ? 1 / speed : 0;
    const dx = -vx * inv * stretch;
    const dy = -vy * inv * stretch;
    const dz = -vz * inv * stretch;
    const atmo = THREE.MathUtils.clamp(ship.atmosphericDensity * 0.55, 0, 0.35);
    const mat = this.dust.material as THREE.LineBasicMaterial;
    mat.opacity = 0.16 + atmo + (speed > 25 ? 0.08 : 0);

    for (let i = 0; i < DUST_COUNT; i++) {
      let wx = this.dustWorld[i * 3] - vx * dt;
      let wy = this.dustWorld[i * 3 + 1] - vy * dt;
      let wz = this.dustWorld[i * 3 + 2] - vz * dt;
      wx = wrapAxis(wx - cameraWorldPos.x, DUST_HALF) + cameraWorldPos.x;
      wy = wrapAxis(wy - cameraWorldPos.y, DUST_HALF) + cameraWorldPos.y;
      wz = wrapAxis(wz - cameraWorldPos.z, DUST_HALF) + cameraWorldPos.z;
      this.dustWorld[i * 3] = wx;
      this.dustWorld[i * 3 + 1] = wy;
      this.dustWorld[i * 3 + 2] = wz;
      const sx = wx - cameraWorldPos.x;
      const sy = wy - cameraWorldPos.y;
      const sz = wz - cameraWorldPos.z;
      const o = i * 6;
      this.dustPositions[o] = sx - dx;
      this.dustPositions[o + 1] = sy - dy;
      this.dustPositions[o + 2] = sz - dz;
      this.dustPositions[o + 3] = sx + dx;
      this.dustPositions[o + 4] = sy + dy;
      this.dustPositions[o + 5] = sz + dz;
    }
    const attr = this.dustGeom.getAttribute('position') as THREE.BufferAttribute;
    attr.needsUpdate = true;
  }

  private updatePlume(
    planet: PlanetDef,
    ship: ShipState,
    cameraWorldPos: Vec3,
    jump: JumpState,
    elapsedTime: number
  ): void {
    const active =
      jump.tunnelIntensity <= 0.01 &&
      planet.landable &&
      ship.altitudeAGL < 48 &&
      (ship.vtolThrottle > 0.06 || ship.throttle > 0.15);
    this.plume.visible = active;
    if (!active) return;

    const sx = ship.position.x;
    const sy = ship.position.y;
    const sz = ship.position.z;
    const r = Math.hypot(sx, sy, sz) || 1;
    const groundR = r - ship.altitudeAGL;
    this.tmpNormal.set(sx / r, sy / r, sz / r);
    this.tmpTangent.set(this.tmpNormal.y, -this.tmpNormal.x, 0);
    if (this.tmpTangent.lengthSq() < 1e-6) this.tmpTangent.set(1, 0, 0);
    this.tmpTangent.normalize();
    this.tmpBitangent.crossVectors(this.tmpNormal, this.tmpTangent).normalize();

    const gx = this.tmpNormal.x * groundR - cameraWorldPos.x;
    const gy = this.tmpNormal.y * groundR - cameraWorldPos.y;
    const gz = this.tmpNormal.z * groundR - cameraWorldPos.z;
    const thrust = Math.max(ship.vtolThrottle, ship.throttle * 0.7);
    const fade = 1 - THREE.MathUtils.clamp(ship.altitudeAGL / 48, 0, 1);

    for (let i = 0; i < PLUME_COUNT; i++) {
      const life = (elapsedTime * (0.55 + thrust * 0.7) + i / PLUME_COUNT) % 1;
      const ang = (i / PLUME_COUNT) * Math.PI * 2 + elapsedTime * 0.35;
      const radius = 1.6 + life * (10 + thrust * 16);
      const height = life * (2.2 + thrust * 3.4);
      const tx = this.tmpTangent.x * Math.cos(ang) + this.tmpBitangent.x * Math.sin(ang);
      const ty = this.tmpTangent.y * Math.cos(ang) + this.tmpBitangent.y * Math.sin(ang);
      const tz = this.tmpTangent.z * Math.cos(ang) + this.tmpBitangent.z * Math.sin(ang);
      this.plumePositions[i * 3] = gx + tx * radius + this.tmpNormal.x * height;
      this.plumePositions[i * 3 + 1] = gy + ty * radius + this.tmpNormal.y * height;
      this.plumePositions[i * 3 + 2] = gz + tz * radius + this.tmpNormal.z * height;
      this.plumeSizes[i] = 1.4 + life * 4.8;
      this.plumeAlphas[i] = (1 - life) * fade * (0.22 + thrust * 0.38);
    }
    (this.plumeGeom.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (this.plumeGeom.getAttribute('aSize') as THREE.BufferAttribute).needsUpdate = true;
    (this.plumeGeom.getAttribute('aAlpha') as THREE.BufferAttribute).needsUpdate = true;
  }
}
