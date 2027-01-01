import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RUNWAY, runwayDirection, runwayFrame, type RunwayFrame } from '../core/runway.ts';
import { samplePlanetTerrain } from '../core/terrainMath.ts';
import type { PlanetDef, Vec3 } from '../core/types.ts';

const AIRPORT = { along0: -480, along1: 2200, lat0: -650, lat1: -105 } as const;
export const CITY = { along0: 1100, along1: 3900, lat0: 700, lat1: 2450, lotWidth: 86, lotDepth: 92 } as const;
const CULL_PORT = 62000;
const CULL_DETAIL = 14000;
const CULL_VEHICLE = 9000;

type HazeUniforms = {
  uHazeColor: THREE.IUniform<THREE.Color>;
  uHazeDensity: THREE.IUniform<number>;
};

interface SitePose {
  along: number;
  lateral: number;
  dir: THREE.Vector3;
  up: THREE.Vector3;
  fwd: THREE.Vector3;
  right: THREE.Vector3;
  radius: number;
  local: THREE.Vector3;
}

interface HighwaySample {
  local: THREE.Vector3;
  up: THREE.Vector3;
  tangent: THREE.Vector3;
  dist: number;
}

interface Vehicle {
  mesh: THREE.InstancedMesh;
  path: HighwaySample[];
  pathLen: number;
  offset: number;
  speed: number;
  lane: number;
}

function hash01(n: number): number {
  let x = Math.imul(n | 0, 1597334677);
  x = Math.imul(x ^ (x >>> 16), 2246822507);
  x = Math.imul(x ^ (x >>> 13), 3266489909);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

function clamp(v: number, a: number, b: number): number {
  return Math.max(a, Math.min(b, v));
}

function hypot3(x: number, y: number, z: number): number {
  return Math.hypot(x, y, z);
}

function makeDataTexture(width: number, height: number, paint: (x: number, y: number, i: number, data: Uint8Array) => void): THREE.DataTexture {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) paint(x, y, (y * width + x) * 4, data);
  }
  const tex = new THREE.DataTexture(data, width, height);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  tex.anisotropy = 4;
  return tex;
}

function paintFacade(seed: number, night: boolean): THREE.DataTexture {
  return makeDataTexture(64, 128, (x, y, i, data) => {
    const col = x % 8;
    const row = y % 10;
    const window = col >= 1 && col <= 6 && row >= 2 && row <= 8;
    const lit = hash01(seed + Math.floor(x / 8) * 19 + Math.floor(y / 10) * 47) > (night ? 0.38 : 0.72);
    if (window) {
      if (night && lit) {
        data[i] = 255;
        data[i + 1] = 196;
        data[i + 2] = 118;
      } else if (!night && lit) {
        data[i] = 168;
        data[i + 1] = 196;
        data[i + 2] = 214;
      } else {
        data[i] = night ? 18 : 42;
        data[i + 1] = night ? 24 : 52;
        data[i + 2] = night ? 34 : 64;
      }
    } else if (night) {
      data[i] = data[i + 1] = data[i + 2] = 0;
    } else {
      const n = 0.86 + hash01(seed + x * 3 + y) * 0.14;
      const warm = hash01(seed + 9) > 0.5;
      data[i] = Math.round((warm ? 196 : 168) * n);
      data[i + 1] = Math.round((warm ? 176 : 168) * n);
      data[i + 2] = Math.round((warm ? 154 : 172) * n);
    }
    data[i + 3] = 255;
  });
}

function paintHangarSkin(): THREE.DataTexture {
  return makeDataTexture(64, 64, (x, y, i, data) => {
    const stripe = Math.floor(y / 8) % 2 === 0;
    const rib = x % 16 < 2;
    data[i] = rib ? 92 : stripe ? 214 : 232;
    data[i + 1] = rib ? 108 : stripe ? 206 : 222;
    data[i + 2] = rib ? 112 : stripe ? 188 : 204;
    data[i + 3] = 255;
  });
}

function ensureIndexed(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  if (!geo.getAttribute('uv')) {
    const count = geo.getAttribute('position').count;
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(count * 2), 2));
  }
  if (!geo.getAttribute('normal')) geo.computeVertexNormals();
  return geo;
}

function transformed(geo: THREE.BufferGeometry, matrix: THREE.Matrix4): THREE.BufferGeometry {
  const g = ensureIndexed(geo.clone());
  g.applyMatrix4(matrix);
  return g;
}

class GeoBatch {
  private readonly parts: THREE.BufferGeometry[] = [];

  add(geo: THREE.BufferGeometry, matrix?: THREE.Matrix4): void {
    this.parts.push(matrix ? transformed(geo, matrix) : ensureIndexed(geo.clone()));
  }

  merge(): THREE.BufferGeometry | null {
    if (this.parts.length === 0) return null;
    const merged = mergeGeometries(this.parts, false);
    for (const part of this.parts) part.dispose();
    this.parts.length = 0;
    if (merged) {
      merged.computeBoundingSphere();
      merged.computeBoundingBox();
    }
    return merged;
  }
}

function applyHaze(material: THREE.MeshStandardMaterial, haze: HazeUniforms): void {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uHazeColor = haze.uHazeColor;
    shader.uniforms.uHazeDensity = haze.uHazeDensity;
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform vec3 uHazeColor;
uniform float uHazeDensity;`
      )
      .replace(
        '#include <dithering_fragment>',
        `float hazeAmt = 1.0 - exp(-uHazeDensity * length(vViewPosition));
gl_FragColor.rgb = mix(gl_FragColor.rgb, uHazeColor, clamp(hazeAmt, 0.0, 0.78));
#include <dithering_fragment>`
      );
  };
  material.customProgramCacheKey = () => 'aurelia-port-haze';
}

function archRoofGeometry(width: number, depth: number, wallH: number, rise: number, segs = 14): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const hw = width * 0.5;
  for (let z = 0; z <= 1; z++) {
    const zz = (z - 0.5) * depth;
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const a = Math.PI * t;
      const x = Math.cos(a) * hw;
      const y = wallH + Math.sin(a) * rise;
      positions.push(x, y, zz);
      uvs.push(t, z);
    }
  }
  const stride = segs + 1;
  for (let i = 0; i < segs; i++) {
    const a = i;
    const b = i + 1;
    const c = stride + i;
    const d = stride + i + 1;
    indices.push(a, c, b, b, c, d);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function archRibGeometry(width: number, wallH: number, rise: number, thickness: number, segs = 12): THREE.BufferGeometry {
  const batch = new GeoBatch();
  const hw = width * 0.5;
  for (let i = 0; i < segs; i++) {
    const t0 = i / segs;
    const t1 = (i + 1) / segs;
    const a0 = Math.PI * t0;
    const a1 = Math.PI * t1;
    const x0 = Math.cos(a0) * hw;
    const y0 = wallH + Math.sin(a0) * rise;
    const x1 = Math.cos(a1) * hw;
    const y1 = wallH + Math.sin(a1) * rise;
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len = Math.hypot(dx, dy);
    const box = new THREE.BoxGeometry(thickness, thickness, len);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(dx, dy, 0).normalize());
    m.compose(new THREE.Vector3((x0 + x1) * 0.5, (y0 + y1) * 0.5, 0), q, new THREE.Vector3(1, 1, 1));
    batch.add(box, m);
    box.dispose();
  }
  return batch.merge()!;
}

function makeBasisMatrix(pose: SitePose, lift: number, yaw = 0): THREE.Matrix4 {
  const up = pose.up;
  const fwd = pose.fwd.clone().applyAxisAngle(up, yaw);
  const right = new THREE.Vector3().crossVectors(fwd, up).normalize();
  const x = new THREE.Vector3().crossVectors(up, right).normalize();
  const m = new THREE.Matrix4().makeBasis(x, up, right);
  m.setPosition(pose.local.clone().addScaledVector(up, lift));
  return m;
}

/**
 * Cinematic airport + skyline dressing for Aurelia Prime.
 * Geometry lives in planet space relative to the runway aiming point;
 * update() applies the floating-origin camera offset.
 */
export class AureliaPort {
  readonly group: THREE.Group;

  private readonly planet: PlanetDef;
  private readonly frame: RunwayFrame;
  private readonly origin = new THREE.Vector3();
  private readonly haze: HazeUniforms;
  private readonly owned: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly textures: THREE.Texture[] = [];
  private readonly vehicles: Vehicle[] = [];
  private readonly beaconMats: THREE.MeshBasicMaterial[] = [];
  private readonly windowMats: THREE.MeshStandardMaterial[] = [];
  private readonly dummy = new THREE.Object3D();
  private readonly tmp = new THREE.Vector3();
  private cityRoot = new THREE.Group();
  private airportRoot = new THREE.Group();
  private vehicleRoot = new THREE.Group();
  private shadowRoot = new THREE.Group();

  constructor(planet: PlanetDef) {
    this.planet = planet;
    this.frame = runwayFrame(planet);
    this.origin.set(this.frame.up.x, this.frame.up.y, this.frame.up.z).multiplyScalar(this.frame.radius);
    this.group = new THREE.Group();
    this.group.name = 'Aurelia Port';
    this.haze = {
      uHazeColor: { value: new THREE.Color(0.62, 0.74, 0.86) },
      uHazeDensity: { value: 0.00016 },
    };
    this.airportRoot.name = 'Aurelia Airport';
    this.cityRoot.name = 'Aurelia Skyline';
    this.vehicleRoot.name = 'Aurelia Traffic';
    this.shadowRoot.name = 'Aurelia Contact Shadows';
    this.group.add(this.shadowRoot, this.airportRoot, this.cityRoot, this.vehicleRoot);
    this.buildAirport();
    this.buildCity();
    this.buildTraffic();
  }

  update(shipPos: Vec3, cameraWorldPos: Vec3, time: number, dt: number): void {
    this.group.position.set(
      this.origin.x - cameraWorldPos.x,
      this.origin.y - cameraWorldPos.y,
      this.origin.z - cameraWorldPos.z
    );

    const portDist = hypot3(shipPos.x - this.origin.x, shipPos.y - this.origin.y, shipPos.z - this.origin.z);
    this.group.visible = portDist < CULL_PORT && this.group.position.lengthSq() < CULL_PORT ** 2;
    if (!this.group.visible) return;

    const shipR = Math.max(1, hypot3(shipPos.x, shipPos.y, shipPos.z));
    const sun = this.planet.sunDir;
    const sunDot = (shipPos.x * sun.x + shipPos.y * sun.y + shipPos.z * sun.z) / shipR;
    const day = THREE.MathUtils.smoothstep(sunDot, -0.18, 0.42);
    const night = 1 - day;
    const agl = Math.max(0, shipR - this.frame.radius);

    this.haze.uHazeColor.value.setRGB(
      THREE.MathUtils.lerp(.012, .24, day),
      THREE.MathUtils.lerp(.023, .375, day),
      THREE.MathUtils.lerp(.055, .55, day)
    );
    this.haze.uHazeDensity.value = THREE.MathUtils.lerp(.00009, .000051, day) * THREE.MathUtils.lerp(1.15, 0.55, clamp(agl / 8000, 0, 1));

    for (const mat of this.windowMats) {
      mat.emissiveIntensity = THREE.MathUtils.lerp(1.35, .048, day);
      mat.roughness = THREE.MathUtils.lerp(0.62, 0.78, day);
    }
    for (let i = 0; i < this.beaconMats.length; i++) {
      const pulse = 0.35 + 0.65 * Math.pow(0.5 + 0.5 * Math.sin(time * (3.4 + i * 0.37) + i), 5);
      const mat = this.beaconMats[i];
      mat.opacity = 0.35 + 0.65 * pulse;
      mat.color.setRGB(1.4 * pulse + night * 0.8, 0.18 * pulse, 0.12 * pulse);
    }

    this.airportRoot.visible = portDist < CULL_DETAIL * 2.4;
    this.cityRoot.visible = portDist < CULL_PORT;
    this.vehicleRoot.visible = portDist < CULL_VEHICLE;
    this.shadowRoot.visible = portDist < CULL_DETAIL * 1.6;

    if (this.vehicleRoot.visible) this.advanceTraffic(dt);
  }

  dispose(): void {
    const geometries = new Set(this.owned);
    this.group.traverse((obj) => {
      if (obj instanceof THREE.InstancedMesh) obj.dispose();
      if (obj instanceof THREE.Mesh) geometries.add(obj.geometry);
    });
    for (const geo of geometries) geo.dispose();
    for (const mat of this.materials) mat.dispose();
    for (const tex of this.textures) tex.dispose();
    this.group.clear();
    this.owned.length = 0;
    this.materials.length = 0;
    this.textures.length = 0;
    this.vehicles.length = 0;
    this.beaconMats.length = 0;
    this.windowMats.length = 0;
  }

  private trackGeo(geo: THREE.BufferGeometry): THREE.BufferGeometry {
    this.owned.push(geo);
    return geo;
  }

  private trackMat<T extends THREE.Material>(mat: T): T {
    this.materials.push(mat);
    return mat;
  }

  private trackTex(tex: THREE.Texture): THREE.Texture {
    this.textures.push(tex);
    return tex;
  }

  private std(params: THREE.MeshStandardMaterialParameters, haze = true): THREE.MeshStandardMaterial {
    const mat = this.trackMat(new THREE.MeshStandardMaterial(params));
    if (haze) applyHaze(mat, this.haze);
    return mat;
  }

  private groundRadius(along: number, lateral: number): number {
    const dir = runwayDirection(this.frame, along, lateral);
    return samplePlanetTerrain(this.planet, dir).surfaceRadius;
  }

  private poseAt(along: number, lateral: number): SitePose {
    const dirV = runwayDirection(this.frame, along, lateral);
    const dir = new THREE.Vector3(dirV.x, dirV.y, dirV.z);
    const radius = samplePlanetTerrain(this.planet, dirV).surfaceRadius;
    const up = dir.clone();
    const fwd = new THREE.Vector3(this.frame.forward.x, this.frame.forward.y, this.frame.forward.z);
    fwd.addScaledVector(up, -fwd.dot(up)).normalize();
    const right = new THREE.Vector3().crossVectors(fwd, up).normalize();
    const local = dir.clone().multiplyScalar(radius).sub(this.origin);
    return { along, lateral, dir, up, fwd, right, radius, local };
  }

  private footprint(along: number, lateral: number, halfAlong: number, halfLat: number): { min: number; max: number; center: number } {
    let min = Infinity;
    let max = -Infinity;
    for (const da of [-halfAlong, 0, halfAlong]) {
      for (const dl of [-halfLat, 0, halfLat]) {
        const r = this.groundRadius(along + da, lateral + dl);
        min = Math.min(min, r);
        max = Math.max(max, r);
      }
    }
    return { min, max, center: this.groundRadius(along, lateral) };
  }

  private blocked(along: number, lateral: number, pad = 0): boolean {
    if (along > RUNWAY.start - 90 && along < RUNWAY.end + 90 && Math.abs(lateral) < RUNWAY.halfWidth + 32 + pad) return true;
    if (along < RUNWAY.start + 40 && along > RUNWAY.intercept - 240 && Math.abs(lateral) < 78 + pad) return true;
    const padDist = Math.hypot(along - 0, lateral + 2000);
    if (padDist < 180 + pad) return true;
    return false;
  }

  private inAirport(along: number, lateral: number): boolean {
    return along >= AIRPORT.along0 && along <= AIRPORT.along1 && lateral >= AIRPORT.lat0 && lateral <= AIRPORT.lat1;
  }

  private inCity(along: number, lateral: number): boolean {
    return along >= CITY.along0 && along <= CITY.along1 && lateral >= CITY.lat0 && lateral <= CITY.lat1;
  }

  private addMesh(root: THREE.Group, geo: THREE.BufferGeometry, mat: THREE.Material, shadows = true): THREE.Mesh {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = shadows;
    mesh.receiveShadow = true;
    root.add(mesh);
    return mesh;
  }

  private addShadow(pose: SitePose, radius: number, lift = 0.08): void {
    const geo = this.trackGeo(new THREE.CircleGeometry(radius, 16));
    const mat = this.trackMat(new THREE.MeshBasicMaterial({
      color: 0x05070c,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    }));
    const mesh = new THREE.Mesh(geo, mat);
    const m = makeBasisMatrix(pose, lift);
    mesh.quaternion.setFromRotationMatrix(m);
    mesh.position.copy(pose.local).addScaledVector(pose.up, lift);
    mesh.rotateX(-Math.PI / 2);
    mesh.renderOrder = 1;
    this.shadowRoot.add(mesh);
  }

  private buildAirport(): void {
    const hangarMap = this.trackTex(paintHangarSkin());
    const concrete = this.std({ color: 0xb7b1a4, roughness: 0.86, metalness: 0.06 });
    const hangarMat = this.std({ map: hangarMap, color: 0xf0e6d2, roughness: 0.62, metalness: 0.18 });
    const ribMat = this.std({ color: 0x6d7c84, roughness: 0.48, metalness: 0.42 });
    const stripeMat = this.std({ color: 0xc46a32, roughness: 0.55, metalness: 0.22 });
    const doorMat = this.std({ color: 0x1b242c, roughness: 0.7, metalness: 0.2 });
    const tankMat = this.std({ color: 0xd8d2c4, roughness: 0.5, metalness: 0.28 });
    const tankBand = this.std({ color: 0x8a4630, roughness: 0.58, metalness: 0.2 });
    const towerMat = this.std({ color: 0xd5dee6, roughness: 0.46, metalness: 0.22 });
    const glassMat = this.std({
      color: 0x8fd4de,
      roughness: 0.12,
      metalness: 0.18,
      transparent: true,
      opacity: 0.55,
      emissive: 0x3aa0b0,
      emissiveIntensity: 0.35,
    });
    this.windowMats.push(glassMat);
    const truckMat = this.std({ color: 0xd9a441, roughness: 0.55, metalness: 0.25 });
    const darkMat = this.std({ color: 0x243038, roughness: 0.6, metalness: 0.35 });


    const hangarShell = new GeoBatch();
    const hangarRibs = new GeoBatch();
    const hangarStripe = new GeoBatch();
    const hangarDoor = new GeoBatch();
    const hangarFound = new GeoBatch();
    const hangars = [
      { along: 40, lat: -355, w: 52, d: 38 },
      { along: 160, lat: -368, w: 58, d: 40 },
      { along: 290, lat: -350, w: 48, d: 36 },
      { along: 980, lat: -372, w: 62, d: 42 },
      { along: 1140, lat: -358, w: 50, d: 36 },
      { along: 1480, lat: -390, w: 54, d: 38 },
    ];
    for (const h of hangars) {
      if (!this.inAirport(h.along, h.lat) || this.blocked(h.along, h.lat, 8)) continue;
      const pose = this.poseAt(h.along, h.lat);
      const pad = this.footprint(h.along, h.lat, h.w * 0.5, h.d * 0.5);
      const lift = pad.max - pose.radius;
      const drop = Math.max(1.4, pad.max - pad.min + 1.6);
      const wallH = 7.2;
      const rise = 11.4;
      const basis = makeBasisMatrix(pose, lift);
      const wall = new THREE.BoxGeometry(h.w, wallH, h.d);
      const wallM = basis.clone().multiply(new THREE.Matrix4().makeTranslation(0, wallH * 0.5, 0));
      hangarShell.add(wall, wallM);
      wall.dispose();
      hangarShell.add(archRoofGeometry(h.w, h.d, wallH, rise), basis);
      const door = new THREE.BoxGeometry(h.w * 0.62, wallH * 0.78, 0.35);
      hangarDoor.add(door, basis.clone().multiply(new THREE.Matrix4().makeTranslation(0, wallH * 0.42, h.d * 0.5 + 0.05)));
      door.dispose();
      const found = new THREE.BoxGeometry(h.w + 1.6, drop, h.d + 1.6);
      hangarFound.add(found, makeBasisMatrix(pose, lift - drop * 0.5 + 0.15));
      found.dispose();
      for (let i = -2; i <= 2; i++) {
        const rib = archRibGeometry(h.w + 0.4, wallH, rise + 0.15, 0.28);
        hangarRibs.add(rib, basis.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0, i * (h.d / 5))));
        rib.dispose();
      }
      for (const t of [0.28, 0.5, 0.72]) {
        const band = archRoofGeometry(h.w + 0.25, 0.55, wallH, rise + 0.08, 12);
        hangarStripe.add(band, basis.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0, (t - 0.5) * h.d)));
        band.dispose();
      }
      this.addShadow(pose, Math.max(h.w, h.d) * 0.62, lift + 0.05);
    }

    const shellGeo = hangarShell.merge();
    const ribGeo = hangarRibs.merge();
    const stripeGeo = hangarStripe.merge();
    const doorGeo = hangarDoor.merge();
    const foundGeo = hangarFound.merge();
    if (shellGeo) this.addMesh(this.airportRoot, this.trackGeo(shellGeo), hangarMat);
    if (ribGeo) this.addMesh(this.airportRoot, this.trackGeo(ribGeo), ribMat);
    if (stripeGeo) this.addMesh(this.airportRoot, this.trackGeo(stripeGeo), stripeMat);
    if (doorGeo) this.addMesh(this.airportRoot, this.trackGeo(doorGeo), doorMat);
    if (foundGeo) this.addMesh(this.airportRoot, this.trackGeo(foundGeo), concrete);

    this.buildControlTower(towerMat, glassMat, concrete);
    this.buildTanks(tankMat, tankBand, concrete);
    this.buildAntennas(darkMat);
    this.buildParkedTrucks(truckMat, darkMat);
  }

  private buildControlTower(
    towerMat: THREE.Material,
    glassMat: THREE.Material,
    concrete: THREE.Material
  ): void {
    const along = 210;
    const lat = -292;
    if (!this.inAirport(along, lat) || this.blocked(along, lat)) return;
    const pose = this.poseAt(along, lat);
    const pad = this.footprint(along, lat, 8, 8);
    const lift = pad.max - pose.radius;
    const drop = Math.max(1.6, pad.max - pad.min + 1.8);
    const batch = new GeoBatch();
    const glass = new GeoBatch();
    const basis = makeBasisMatrix(pose, lift);
    const base = new THREE.BoxGeometry(14, 6.5, 12);
    batch.add(base, basis.clone().multiply(new THREE.Matrix4().makeTranslation(0, 3.25, 0)));
    base.dispose();
    const shaft = new THREE.CylinderGeometry(2.3, 3.1, 28, 12);
    batch.add(shaft, basis.clone().multiply(new THREE.Matrix4().makeTranslation(0, 20.4, 0)));
    shaft.dispose();
    const gallery = new THREE.CylinderGeometry(5.4, 5.1, 3.4, 16);
    glass.add(gallery, basis.clone().multiply(new THREE.Matrix4().makeTranslation(0, 35.6, 0)));
    gallery.dispose();
    const roof = new THREE.CylinderGeometry(5.8, 5.8, 0.55, 16);
    batch.add(roof, basis.clone().multiply(new THREE.Matrix4().makeTranslation(0, 37.55, 0)));
    roof.dispose();
    const mast = new THREE.CylinderGeometry(0.12, 0.18, 6.5, 8);
    batch.add(mast, basis.clone().multiply(new THREE.Matrix4().makeTranslation(0, 41.1, 0)));
    mast.dispose();
    const found = new THREE.CylinderGeometry(8.2, 8.6, drop, 12);
    const foundGeo = transformed(found, makeBasisMatrix(pose, lift - drop * 0.5 + 0.1));
    found.dispose();
    const towerGeo = batch.merge();
    const glassGeo = glass.merge();
    if (towerGeo) this.addMesh(this.airportRoot, this.trackGeo(towerGeo), towerMat);
    if (glassGeo) this.addMesh(this.airportRoot, this.trackGeo(glassGeo), glassMat, false);
    this.addMesh(this.airportRoot, this.trackGeo(foundGeo), concrete);
    const beaconMat = this.trackMat(new THREE.MeshBasicMaterial({
      color: 0xff3a28,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
    }));
    this.beaconMats.push(beaconMat);
    const beacon = new THREE.Mesh(this.trackGeo(new THREE.SphereGeometry(0.48, 10, 8)), beaconMat);
    beacon.position.copy(pose.local).addScaledVector(pose.up, lift + 44.4);
    this.airportRoot.add(beacon);
    this.addShadow(pose, 12, lift + 0.05);
  }

  private buildTanks(tankMat: THREE.Material, bandMat: THREE.Material, concrete: THREE.Material): void {
    const tanks = new GeoBatch();
    const bands = new GeoBatch();
    const founds = new GeoBatch();
    const sites = [
      { along: -280, lat: -520 },
      { along: -210, lat: -548 },
      { along: 1680, lat: -530 },
      { along: 1760, lat: -505 },
    ];
    for (const site of sites) {
      if (!this.inAirport(site.along, site.lat) || this.blocked(site.along, site.lat)) continue;
      const pose = this.poseAt(site.along, site.lat);
      const pad = this.footprint(site.along, site.lat, 7, 7);
      const lift = pad.max - pose.radius;
      const drop = Math.max(1.5, pad.max - pad.min + 1.5);
      const basis = makeBasisMatrix(pose, lift);
      const body = new THREE.CylinderGeometry(6.2, 6.4, 11.5, 14);
      tanks.add(body, basis.clone().multiply(new THREE.Matrix4().makeTranslation(0, 5.75, 0)));
      body.dispose();
      const dome = new THREE.SphereGeometry(6.2, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.5);
      tanks.add(dome, basis.clone().multiply(new THREE.Matrix4().makeTranslation(0, 11.5, 0)));
      dome.dispose();
      const band = new THREE.CylinderGeometry(6.45, 6.45, 0.55, 14);
      bands.add(band, basis.clone().multiply(new THREE.Matrix4().makeTranslation(0, 6.4, 0)));
      band.dispose();
      const found = new THREE.CylinderGeometry(7.1, 7.4, drop, 12);
      founds.add(found, makeBasisMatrix(pose, lift - drop * 0.5 + 0.1));
      found.dispose();
      this.addShadow(pose, 9, lift + 0.05);
    }
    const tankGeo = tanks.merge();
    const bandGeo = bands.merge();
    const foundGeo = founds.merge();
    if (tankGeo) this.addMesh(this.airportRoot, this.trackGeo(tankGeo), tankMat);
    if (bandGeo) this.addMesh(this.airportRoot, this.trackGeo(bandGeo), bandMat);
    if (foundGeo) this.addMesh(this.airportRoot, this.trackGeo(foundGeo), concrete);
  }

  private buildAntennas(darkMat: THREE.Material): void {
    const masts = new GeoBatch();
    const sites = [
      { along: -360, lat: -610 },
      { along: 420, lat: -600 },
      { along: 1320, lat: -615 },
      { along: 1980, lat: -590 },
    ];
    for (const site of sites) {
      if (!this.inAirport(site.along, site.lat) || this.blocked(site.along, site.lat)) continue;
      const pose = this.poseAt(site.along, site.lat);
      const pad = this.footprint(site.along, site.lat, 1.5, 1.5);
      const lift = pad.max - pose.radius;
      const basis = makeBasisMatrix(pose, lift);
      const mast = new THREE.CylinderGeometry(0.16, 0.28, 26, 8);
      masts.add(mast, basis.clone().multiply(new THREE.Matrix4().makeTranslation(0, 13, 0)));
      mast.dispose();
      const beaconMat = this.trackMat(new THREE.MeshBasicMaterial({
        color: 0xff4a30,
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
      }));
      this.beaconMats.push(beaconMat);
      const bulb = new THREE.Mesh(this.trackGeo(new THREE.SphereGeometry(0.42, 8, 6)), beaconMat);
      bulb.position.copy(pose.local).addScaledVector(pose.up, lift + 26.3);
      this.airportRoot.add(bulb);
      this.addShadow(pose, 2.4, lift + 0.04);
    }
    const geo = masts.merge();
    if (geo) this.addMesh(this.airportRoot, this.trackGeo(geo), darkMat);
  }

  private buildParkedTrucks(truckMat: THREE.Material, darkMat: THREE.Material): void {
    const bodies = new GeoBatch();
    const cabs = new GeoBatch();
    const spots = [
      { along: 90, lat: -210 },
      { along: 130, lat: -198 },
      { along: 250, lat: -205 },
      { along: 1040, lat: -214 },
      { along: 1090, lat: -200 },
      { along: 1210, lat: -188 },
    ];
    for (const spot of spots) {
      if (!this.inAirport(spot.along, spot.lat) || this.blocked(spot.along, spot.lat)) continue;
      const pose = this.poseAt(spot.along, spot.lat);
      const lift = 0.15;
      const basis = makeBasisMatrix(pose, lift, 0.2);
      const body = new THREE.BoxGeometry(2.2, 1.5, 4.6);
      bodies.add(body, basis.clone().multiply(new THREE.Matrix4().makeTranslation(0, 1.05, 0)));
      body.dispose();
      const cab = new THREE.BoxGeometry(2.05, 1.35, 1.6);
      cabs.add(cab, basis.clone().multiply(new THREE.Matrix4().makeTranslation(0, 1.35, 2.4)));
      cab.dispose();
      this.addShadow(pose, 3.2, 0.06);
    }
    const bodyGeo = bodies.merge();
    const cabGeo = cabs.merge();
    if (bodyGeo) this.addMesh(this.airportRoot, this.trackGeo(bodyGeo), truckMat);
    if (cabGeo) this.addMesh(this.airportRoot, this.trackGeo(cabGeo), darkMat);
  }

  private terraceTowerGeometry(seed: number): THREE.BufferGeometry {
    const batch = new GeoBatch();
    const tiers = 3 + Math.floor(hash01(seed) * 3);
    let y = 0;
    let w = 16 + hash01(seed + 1) * 14;
    let d = 14 + hash01(seed + 2) * 12;
    for (let i = 0; i < tiers; i++) {
      const h = 10 + hash01(seed + 10 + i) * 16;
      const box = new THREE.BoxGeometry(w, h, d);
      batch.add(box, new THREE.Matrix4().makeTranslation(0, y + h * 0.5, 0));
      box.dispose();
      y += h;
      w *= 0.78 + hash01(seed + 20 + i) * 0.08;
      d *= 0.78 + hash01(seed + 30 + i) * 0.08;
    }
    const crown = new THREE.BoxGeometry(Math.max(3.2, w * 0.7), 3.4, Math.max(3.2, d * 0.7));
    batch.add(crown, new THREE.Matrix4().makeTranslation(0, y + 1.7, 0));
    crown.dispose();
    return batch.merge()!;
  }

  private slabTowerGeometry(seed: number): THREE.BufferGeometry {
    const batch = new GeoBatch();
    const w = 18 + hash01(seed) * 16;
    const d = 10 + hash01(seed + 1) * 8;
    const h = 42 + hash01(seed + 2) * 38;
    const podium = new THREE.BoxGeometry(w + 6, 8, d + 6);
    batch.add(podium, new THREE.Matrix4().makeTranslation(0, 4, 0));
    podium.dispose();
    const shaft = new THREE.BoxGeometry(w, h, d);
    batch.add(shaft, new THREE.Matrix4().makeTranslation(0, 8 + h * 0.5, 0));
    shaft.dispose();
    return batch.merge()!;
  }

  private needleTowerGeometry(seed: number): THREE.BufferGeometry {
    const batch = new GeoBatch();
    const h = 70 + hash01(seed) * 50;
    const shaft = new THREE.BoxGeometry(8.5, h, 8.5);
    batch.add(shaft, new THREE.Matrix4().makeTranslation(0, h * 0.5, 0));
    shaft.dispose();
    const cap = new THREE.CylinderGeometry(1.1, 3.4, 8, 8);
    batch.add(cap, new THREE.Matrix4().makeTranslation(0, h + 4, 0));
    cap.dispose();
    return batch.merge()!;
  }

  private buildCity(): void {
    const facadeA = this.trackTex(paintFacade(3, false));
    const facadeB = this.trackTex(paintFacade(11, false));
    const emitA = this.trackTex(paintFacade(3, true));
    const emitB = this.trackTex(paintFacade(11, true));
    const foundMat = this.std({ color: 0x8d877c, roughness: 0.88, metalness: 0.05 });
    const mats = [
      this.std({ map: facadeA, emissiveMap: emitA, emissive: 0xffc48a, emissiveIntensity: 0.2, roughness: 0.76, metalness: 0.08 }),
      this.std({ map: facadeB, emissiveMap: emitB, emissive: 0xffd2a0, emissiveIntensity: 0.2, color: 0x9fc1df, roughness: 0.74, metalness: 0.1 }),
      this.std({ map: facadeA, emissiveMap: emitA, emissive: 0xffb070, emissiveIntensity: 0.2, color: 0x85adbd, roughness: 0.8, metalness: 0.06 }),
    ];
    for (const mat of mats) this.windowMats.push(mat);

    const archetypes = [
      this.trackGeo(this.terraceTowerGeometry(4)),
      this.trackGeo(this.slabTowerGeometry(8)),
      this.trackGeo(this.needleTowerGeometry(15)),
      this.trackGeo(this.terraceTowerGeometry(21)),
    ];
    const foundGeo = this.trackGeo(new THREE.BoxGeometry(1, 1, 1));
    const shadowGeo = this.trackGeo(new THREE.CircleGeometry(1, 12));
    const shadowMat = this.trackMat(new THREE.MeshBasicMaterial({
      color: 0x05070c,
      transparent: true,
      opacity: 0.3,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    }));

    const spacingA = CITY.lotWidth;
    const spacingL = CITY.lotDepth;
    const buckets: { pose: SitePose; lift: number; drop: number; scale: number; yaw: number; kind: number }[][] = [[], [], [], []];
    let id = 0;
    for (let along = CITY.along0 + 40; along <= CITY.along1 - 40; along += spacingA) {
      for (let lat = CITY.lat0 + 50 + spacingL; lat <= CITY.lat1 - 40; lat += spacingL) {
        id++;
        const jitterA = (hash01(id * 3) - 0.5) * spacingA * 0.12;
        const jitterL = (hash01(id * 5) - 0.5) * spacingL * 0.12;
        const a = along + jitterA;
        const l = lat + jitterL;
        if (!this.inCity(a, l) || this.blocked(a, l, 12)) continue;
        if (hash01(id * 53) < .09) continue; // open plazas
        const kind = Math.floor(hash01(id * 7) * archetypes.length);
        const scale = 1.03 + hash01(id * 11) * .65;
        const half = 12 * scale;
        const pose = this.poseAt(a, l);
        const pad = this.footprint(a, l, half, half);
        const lift = pad.max - pose.radius;
        const drop = Math.max(2.2, pad.max - pad.min + 2.4);
        buckets[kind].push({ pose, lift, drop, scale, yaw: hash01(id * 13) > .5 ? Math.PI * .5 : 0, kind });
      }
    }

    const foundCount = buckets.reduce((n, b) => n + b.length, 0);
    const foundations = new THREE.InstancedMesh(foundGeo, foundMat, foundCount);
    const shadows = new THREE.InstancedMesh(shadowGeo, shadowMat, foundCount);
    foundations.castShadow = true;
    foundations.receiveShadow = true;
    foundations.name = 'City Foundations';
    shadows.name = 'City Shadows';
    shadows.renderOrder = 1;
    let fi = 0;
    for (let k = 0; k < archetypes.length; k++) {
      const list = buckets[k];
      if (list.length === 0) continue;
      const mesh = new THREE.InstancedMesh(archetypes[k], mats[k % mats.length], list.length);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.name = `City Towers ${k}`;
      for (let i = 0; i < list.length; i++) {
        const item = list[i];
        const { along, lateral } = item.pose;
        const core = Math.exp(-(((along - 2300) / 520) ** 2 + ((lateral - 1630) / 420) ** 2));
        const heightScale = item.scale * (.21 + hash01(fi + 22) * .72 + core * 1.86);
        const tint = [0xf3fbff, 0xcdd9e9, 0xffdebf, 0xaadce8, 0xd6e4ec, 0x778798][Math.floor(hash01(fi + 44) * 6)];
        mesh.setColorAt(i, new THREE.Color(tint));
        this.dummy.position.copy(item.pose.local).addScaledVector(item.pose.up, item.lift);
        this.dummy.quaternion.setFromRotationMatrix(makeBasisMatrix(item.pose, 0, item.yaw));
        this.dummy.scale.set(item.scale, heightScale, item.scale);
        this.dummy.updateMatrix();
        mesh.setMatrixAt(i, this.dummy.matrix);

        this.dummy.position.copy(item.pose.local).addScaledVector(item.pose.up, item.lift - item.drop * 0.5 + 0.2);
        this.dummy.scale.set(27 * item.scale, item.drop, 28 * item.scale);
        this.dummy.updateMatrix();
        foundations.setMatrixAt(fi, this.dummy.matrix);

        this.dummy.position.copy(item.pose.local).addScaledVector(item.pose.up, item.lift + 0.06);
        this.dummy.quaternion.setFromRotationMatrix(makeBasisMatrix(item.pose, 0));
        this.dummy.rotateX(-Math.PI / 2);
        this.dummy.scale.set(16 * item.scale, 16 * item.scale, 1);
        this.dummy.updateMatrix();
        shadows.setMatrixAt(fi, this.dummy.matrix);
        fi++;
      }
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
      this.cityRoot.add(mesh);
    }
    foundations.instanceMatrix.needsUpdate = true;
    shadows.instanceMatrix.needsUpdate = true;
    foundations.computeBoundingSphere();
    shadows.computeBoundingSphere();
    this.cityRoot.add(foundations, shadows);
  }

  private sampleHighway(along0: number, along1: number, lateral: number, step: number): HighwaySample[] {
    const samples: HighwaySample[] = [];
    let dist = 0;
    let prev: THREE.Vector3 | null = null;
    for (let along = along0; along <= along1 + 0.1; along += step) {
      const pose = this.poseAt(along, lateral);
      const local = pose.local.clone().addScaledVector(pose.up, 0.35);
      if (prev) dist += local.distanceTo(prev);
      samples.push({ local, up: pose.up.clone(), tangent: pose.fwd.clone(), dist });
      prev = local;
    }
    return samples;
  }

  private makeCarGeometry(): THREE.BufferGeometry {
    const batch = new GeoBatch();
    const body = new THREE.BoxGeometry(1.7, 0.7, 3.6);
    batch.add(body, new THREE.Matrix4().makeTranslation(0, 0.55, 0));
    body.dispose();
    const cabin = new THREE.BoxGeometry(1.5, 0.55, 1.6);
    batch.add(cabin, new THREE.Matrix4().makeTranslation(0, 1.1, -0.2));
    cabin.dispose();
    return this.trackGeo(batch.merge()!);
  }

  private buildTraffic(): void {
    const highway = this.sampleHighway(CITY.along0 + 20, CITY.along1 - 20, 790, 36);
    const taxi = this.sampleHighway(40, 1280, -148, 30);
    const carGeo = this.makeCarGeometry();
    const carMat = this.std({ color: 0xc45a3a, roughness: 0.48, metalness: 0.28 });
    const taxiMat = this.std({ color: 0xe0c15a, roughness: 0.5, metalness: 0.22 });
    const carCount = 28;
    const truckCount = 7;
    const cars = new THREE.InstancedMesh(carGeo, carMat, carCount);
    const trucks = new THREE.InstancedMesh(carGeo, taxiMat, truckCount);
    cars.castShadow = true;
    trucks.castShadow = true;
    cars.name = 'Highway Cars';
    trucks.name = 'Apron Trucks';
    this.vehicleRoot.add(cars, trucks);
    const pathLen = highway[highway.length - 1]?.dist ?? 1;
    const taxiLen = taxi[taxi.length - 1]?.dist ?? 1;
    for (let i = 0; i < carCount; i++) {
      this.vehicles.push({
        mesh: cars,
        path: highway,
        pathLen,
        offset: (i / carCount) * pathLen,
        speed: (i % 2 ? -1 : 1) * (14 + hash01(i + 40) * 10),
        lane: (i % 2 === 0 ? -1 : 1) * 3.2,
      });
    }
    for (let i = 0; i < truckCount; i++) {
      this.vehicles.push({
        mesh: trucks,
        path: taxi,
        pathLen: taxiLen,
        offset: (i / truckCount) * taxiLen,
        speed: 6 + hash01(i + 80) * 3,
        lane: 0,
      });
    }
    this.advanceTraffic(0);
  }

  private samplePath(path: HighwaySample[], dist: number): HighwaySample {
    const len = path[path.length - 1].dist || 1;
    let d = dist % len;
    if (d < 0) d += len;
    let i = 1;
    while (i < path.length && path[i].dist < d) i++;
    const a = path[i - 1];
    const b = path[Math.min(i, path.length - 1)];
    const span = Math.max(1e-4, b.dist - a.dist);
    const t = clamp((d - a.dist) / span, 0, 1);
    return {
      local: a.local.clone().lerp(b.local, t),
      up: a.up.clone().lerp(b.up, t).normalize(),
      tangent: a.tangent.clone().lerp(b.tangent, t).normalize(),
      dist: d,
    };
  }

  private readonly turnAround = new THREE.Matrix4().makeRotationY(Math.PI);

  private advanceTraffic(dt: number): void {
    const written = new Set<THREE.InstancedMesh>();
    const cursor = new Map<THREE.InstancedMesh, number>();
    for (const vehicle of this.vehicles) {
      vehicle.offset = (vehicle.offset + vehicle.speed * dt) % vehicle.pathLen;
      const sample = this.samplePath(vehicle.path, vehicle.offset);
      const right = new THREE.Vector3().crossVectors(sample.tangent, sample.up).normalize();
      this.tmp.copy(sample.local).addScaledVector(right, vehicle.lane).addScaledVector(sample.up, 0.2);
      const y = sample.up;
      const z = new THREE.Vector3().crossVectors(sample.tangent, y).normalize();
      const x = new THREE.Vector3().crossVectors(y, z).normalize();
      this.dummy.matrix.makeBasis(z.negate(), y, x);
      if (vehicle.speed < 0) this.dummy.matrix.multiply(this.turnAround);
      this.dummy.matrix.setPosition(this.tmp);
      const index = cursor.get(vehicle.mesh) ?? 0;
      vehicle.mesh.setMatrixAt(index, this.dummy.matrix);
      cursor.set(vehicle.mesh, index + 1);
      written.add(vehicle.mesh);
    }
    for (const mesh of written) mesh.instanceMatrix.needsUpdate = true;
  }
}
