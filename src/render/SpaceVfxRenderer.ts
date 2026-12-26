import * as THREE from 'three';
import type { CameraMode, JumpState, OrbitPathSample, PlanetDef, ShipState, Vec3 } from '../core/types.ts';

const STAR_COUNT = 3500;
const ORBIT_MAX_POINTS = 1024;
const STREAK_COUNT = 420;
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
  for (int i = 0; i < 5; i++) {
    s += a * noise(p);
    p *= 2.11;
    a *= 0.5;
  }
  return s;
}

void main() {
  vec3 d = normalize(vDir);
  float n = fbm(d * 2.4 + vec3(uTime * 0.004, 0.0, 0.0));
  float n2 = fbm(d * 5.1 + 8.0);
  float cloud = smoothstep(0.42, 0.78, n * 0.7 + n2 * 0.4);
  vec3 c1 = vec3(0.12, 0.18, 0.42);
  vec3 c2 = vec3(0.38, 0.12, 0.36);
  vec3 c3 = vec3(0.08, 0.28, 0.34);
  vec3 col = mix(c1, c2, n) * cloud + c3 * n2 * 0.18;
  float alpha = cloud * 0.22 + n2 * 0.04;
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
  float r = length(p);
  float disc = smoothstep(0.22, 0.08, r);
  float corona = exp(-r * 3.4) * 0.85;
  float glow = exp(-r * 1.35) * 0.35;
  vec3 col = uColor * (disc * 1.8 + corona) + vec3(1.0, 0.92, 0.75) * glow;
  float alpha = clamp(disc + corona + glow, 0.0, 1.0);
  if (alpha < 0.01) discard;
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
varying vec2 vUv;
void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  float core = exp(-r * r * 6.5);
  float ring = exp(-pow((r - 0.28) * 6.0, 2.0));
  vec3 col = vec3(0.65, 0.85, 1.0) * core * 1.6 + vec3(0.35, 0.55, 1.0) * ring;
  float alpha = (core * 0.85 + ring * 0.35) * uIntensity;
  gl_FragColor = vec4(col, alpha);
}
`;

function makeBadgeTexture(label: string, fill: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, 128, 128);
    ctx.beginPath();
    ctx.arc(64, 64, 52, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(6, 12, 20, 0.82)';
    ctx.fill();
    ctx.lineWidth = 6;
    ctx.strokeStyle = fill;
    ctx.stroke();
    ctx.fillStyle = fill;
    ctx.font = 'bold 48px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, 64, 68);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function stellarColor(t: number): THREE.Color {
  if (t < 0.12) return new THREE.Color(0.62, 0.78, 1.0);
  if (t < 0.38) return new THREE.Color(0.92, 0.95, 1.0);
  if (t < 0.7) return new THREE.Color(1.0, 0.96, 0.82);
  if (t < 0.88) return new THREE.Color(1.0, 0.82, 0.52);
  return new THREE.Color(1.0, 0.55, 0.42);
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
  private nebula: THREE.Mesh;
  private nebulaUniforms: Record<string, THREE.IUniform>;
  private sunSprite: THREE.Mesh;
  private sunUniforms: Record<string, THREE.IUniform>;
  private orbitLine: THREE.Line;
  private orbitPositions: Float32Array;
  private orbitGeom: THREE.BufferGeometry;
  private orbitMat: THREE.LineBasicMaterial;
  private apSprite: THREE.Sprite;
  private peSprite: THREE.Sprite;
  private streaks: THREE.LineSegments;
  private streakPositions: Float32Array;
  private streakGeom: THREE.BufferGeometry;
  private streakDirs: Float32Array;
  private streakPhase: Float32Array;
  private warpCore: THREE.Mesh;
  private warpUniforms: Record<string, THREE.IUniform>;
  private tmpForward = new THREE.Vector3();
  private tmpRight = new THREE.Vector3();
  private tmpUp = new THREE.Vector3();
  private tmpQuat = new THREE.Quaternion();

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'SpaceVfx';

    this.stars = this.buildStarfield();
    this.group.add(this.stars);

    this.nebulaUniforms = { uTime: { value: 0 } };
    const nebulaMat = new THREE.ShaderMaterial({
      uniforms: this.nebulaUniforms,
      vertexShader: NEBULA_VERT,
      fragmentShader: NEBULA_FRAG,
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
      depthTest: false,
    });
    this.nebula = new THREE.Mesh(new THREE.SphereGeometry(900, 32, 24), nebulaMat);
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

    this.orbitPositions = new Float32Array(ORBIT_MAX_POINTS * 3);
    this.orbitGeom = new THREE.BufferGeometry();
    this.orbitGeom.setAttribute('position', new THREE.BufferAttribute(this.orbitPositions, 3));
    this.orbitGeom.setDrawRange(0, 0);
    this.orbitMat = new THREE.LineBasicMaterial({
      color: 0x38e8ff,
      transparent: true,
      opacity: 0.92,
    });
    this.orbitLine = new THREE.Line(this.orbitGeom, this.orbitMat);
    this.orbitLine.frustumCulled = false;
    this.group.add(this.orbitLine);

    const apTex = makeBadgeTexture('AP', '#38e8ff');
    const peTex = makeBadgeTexture('PE', '#ffbb45');
    this.apSprite = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: apTex, transparent: true, depthTest: false })
    );
    this.peSprite = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: peTex, transparent: true, depthTest: false })
    );
    this.apSprite.visible = false;
    this.peSprite.visible = false;
    this.group.add(this.apSprite);
    this.group.add(this.peSprite);

    this.streakPositions = new Float32Array(STREAK_COUNT * 2 * 3);
    this.streakDirs = new Float32Array(STREAK_COUNT * 3);
    this.streakPhase = new Float32Array(STREAK_COUNT);
    for (let i = 0; i < STREAK_COUNT; i++) {
      const u = Math.random();
      const v = Math.random();
      const theta = u * Math.PI * 2;
      const phi = Math.acos(2 * v - 1);
      const sx = Math.sin(phi) * Math.cos(theta);
      const sy = Math.sin(phi) * Math.sin(theta);
      const sz = Math.cos(phi);
      this.streakDirs[i * 3] = sx;
      this.streakDirs[i * 3 + 1] = sy;
      this.streakDirs[i * 3 + 2] = sz;
      this.streakPhase[i] = Math.random();
    }
    this.streakGeom = new THREE.BufferGeometry();
    this.streakGeom.setAttribute('position', new THREE.BufferAttribute(this.streakPositions, 3));
    const streakMat = new THREE.LineBasicMaterial({
      color: 0xc8e8ff,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.streaks = new THREE.LineSegments(this.streakGeom, streakMat);
    this.streaks.frustumCulled = false;
    this.streaks.visible = false;
    this.group.add(this.streaks);

    this.warpUniforms = { uIntensity: { value: 0 } };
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
  }

  setPlanet(planet: PlanetDef): void {
    this.planet = planet;
    const star = planet.palette.star;
    this.sunUniforms.uColor.value.setRGB(star[0], star[1], star[2]);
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

    this.nebulaUniforms.uTime.value = elapsedTime;
    this.stars.rotation.y = elapsedTime * 0.002;
    this.nebula.rotation.y = elapsedTime * 0.0012;

    const sun = planet.sunDir;
    this.sunSprite.position.set(
      sun.x * SUN_DISTANCE - cameraWorldPos.x,
      sun.y * SUN_DISTANCE - cameraWorldPos.y,
      sun.z * SUN_DISTANCE - cameraWorldPos.z
    );
    const sunDist = this.sunSprite.position.length();
    const sunScale = Math.max(1800, sunDist * 0.085);
    this.sunSprite.scale.set(sunScale, sunScale, 1);
    this.sunSprite.lookAt(0, 0, 0);

    this.updateOrbit(orbitPath, ship, cameraWorldPos, cameraMode);
    this.updateJump(ship, jump, cameraWorldPos, cameraMode, elapsedTime);
  }

  dispose(): void {
    disposeTree(this.group);
    this.group.clear();
  }

  private buildStarfield(): THREE.Points {
    const positions = new Float32Array(STAR_COUNT * 3);
    const colors = new Float32Array(STAR_COUNT * 3);
    const sizes = new Float32Array(STAR_COUNT);
    const radius = 820;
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
      const mag = 0.55 + Math.random() * 0.45;
      colors[i * 3] = col.r * mag;
      colors[i * 3 + 1] = col.g * mag;
      colors[i * 3 + 2] = col.b * mag;
      sizes[i] = Math.random() < 0.08 ? 2.4 + Math.random() * 2.2 : 0.7 + Math.random() * 1.3;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.setAttribute('size', new THREE.BufferAttribute(sizes, 1));
    const mat = new THREE.PointsMaterial({
      size: 1.6,
      vertexColors: true,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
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
    cameraMode: CameraMode
  ): void {
    const pts = orbitPath.points;
    const count = Math.min(pts.length, ORBIT_MAX_POINTS);
    if (count < 2 || ship.landed) {
      this.orbitGeom.setDrawRange(0, 0);
      this.orbitLine.visible = false;
      this.apSprite.visible = false;
      this.peSprite.visible = false;
      return;
    }

    this.orbitLine.visible = true;
    for (let i = 0; i < count; i++) {
      const p = pts[i];
      this.orbitPositions[i * 3] = p.x - cameraWorldPos.x;
      this.orbitPositions[i * 3 + 1] = p.y - cameraWorldPos.y;
      this.orbitPositions[i * 3 + 2] = p.z - cameraWorldPos.z;
    }
    const attr = this.orbitGeom.getAttribute('position') as THREE.BufferAttribute;
    attr.needsUpdate = true;
    this.orbitGeom.setDrawRange(0, count);
    this.orbitGeom.computeBoundingSphere();

    if (orbitPath.impactsSurface) {
      this.orbitMat.color.set(0xff5c72);
    } else if (orbitPath.isEscape) {
      this.orbitMat.color.set(0xffbb45);
    } else {
      this.orbitMat.color.set(0x38e8ff);
    }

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
    const scale = THREE.MathUtils.clamp(dist * 0.045, 10, 220);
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
    const streakMat = this.streaks.material as THREE.LineBasicMaterial;
    streakMat.opacity = intensity * 0.9;
    this.warpUniforms.uIntensity.value = intensity;
    if (!active) return;

    this.tmpQuat.set(ship.orientation.x, ship.orientation.y, ship.orientation.z, ship.orientation.w);
    this.tmpForward.set(0, 0, -1).applyQuaternion(this.tmpQuat);
    this.tmpUp.set(0, 1, 0).applyQuaternion(this.tmpQuat);
    this.tmpRight.set(1, 0, 0).applyQuaternion(this.tmpQuat);

    const originX = cameraMode === 'COCKPIT' ? 0 : ship.position.x - cameraWorldPos.x;
    const originY = cameraMode === 'COCKPIT' ? 0 : ship.position.y - cameraWorldPos.y;
    const originZ = cameraMode === 'COCKPIT' ? 0 : ship.position.z - cameraWorldPos.z;

    const speed = 18 + intensity * 90;
    const length = 4 + intensity * 38;

    for (let i = 0; i < STREAK_COUNT; i++) {
      const dx = this.streakDirs[i * 3];
      const dy = this.streakDirs[i * 3 + 1];
      const dz = this.streakDirs[i * 3 + 2];
      const radial = 6 + (i % 17) * 1.35;
      const travel = ((this.streakPhase[i] + elapsedTime * speed * 0.08) % 1) * 70;
      const along = -20 + travel;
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
    const coreScale = 10 + intensity * 22;
    this.warpCore.scale.set(coreScale, coreScale, 1);
    this.warpCore.lookAt(0, 0, 0);
  }
}
