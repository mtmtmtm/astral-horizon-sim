import * as THREE from 'three';
import type { NpcShipState, NpcShipVariant, ShipState, SpaceStationState, Vec3 } from '../core/types.ts';

const HABITAT_RADIUS = 38;
const HABITAT_SPIN = 0.18;
const DOCK_Z = -32;
const CHEVRON_ZS = [-38, -56, -75, -95] as const;
const CORRIDOR_PULSE_COUNT = 10;
const STROBE_COUNT = 8;
const WAKE_POINTS = 18;
const BEACON_RANGE = 180;
const APPROACH_GLOW_DIST = 600;

const HULL = 0x8b97a6;
const HULL_DARK = 0x3a4452;
const ARMOR = 0x6d7888;
const TRUSS = 0x4a5564;
const SOLAR = 0x1a3a62;
const WINDOW = 0xffc978;
const CYAN = 0x3ef0d8;
const EMERALD = 0x4be89a;

interface NpcInstance {
  root: THREE.Group;
  variant: NpcShipVariant;
  engines: THREE.Mesh[];
  engineMats: THREE.MeshBasicMaterial[];
  strobe: THREE.Mesh;
  strobeMat: THREE.MeshBasicMaterial;
  wake: THREE.Mesh;
  wakeGeom: THREE.BufferGeometry;
  wakePos: Float32Array;
  wakeCol: Float32Array;
  wakeMat: THREE.MeshBasicMaterial;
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

function std(color: number, metal = 0.58, rough = 0.44): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color,
    metalness: metal,
    roughness: rough,
  });
}

function glow(color: number, opacity: number, intensity = 1): THREE.MeshBasicMaterial {
  const c = new THREE.Color(color);
  // A transparent marker's front and back faces add together at close range.
  c.multiplyScalar(intensity * 0.68);
  return new THREE.MeshBasicMaterial({
    color: c,
    transparent: true,
    opacity,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

function emissive(color: number, intensity: number): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color: 0x1a140c,
    emissive: color,
    emissiveIntensity: intensity,
    metalness: 0.2,
    roughness: 0.45,
  });
}

function makeStationBeaconTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, 256, 256);
    const glowGrad = ctx.createRadialGradient(128, 128, 18, 128, 128, 122);
    glowGrad.addColorStop(0, 'rgba(90, 255, 220, 0.55)');
    glowGrad.addColorStop(0.55, 'rgba(40, 210, 190, 0.18)');
    glowGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = glowGrad;
    ctx.beginPath();
    ctx.arc(128, 128, 122, 0, Math.PI * 2);
    ctx.fill();

    ctx.save();
    ctx.translate(128, 118);
    ctx.rotate(Math.PI / 4);
    ctx.strokeStyle = '#7dffd8';
    ctx.lineWidth = 8;
    ctx.shadowColor = '#4be89a';
    ctx.shadowBlur = 18;
    ctx.strokeRect(-42, -42, 84, 84);
    ctx.fillStyle = 'rgba(8, 28, 26, 0.72)';
    ctx.fillRect(-42, -42, 84, 84);
    ctx.restore();

    ctx.fillStyle = '#d8fff4';
    ctx.font = 'bold 28px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = '#4be89a';
    ctx.shadowBlur = 12;
    ctx.fillText('STATION', 128, 214);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function addMesh(
  parent: THREE.Object3D,
  geom: THREE.BufferGeometry,
  mat: THREE.Material,
  pos?: [number, number, number],
  rot?: [number, number, number],
  scale?: [number, number, number]
): THREE.Mesh {
  const mesh = new THREE.Mesh(geom, mat);
  if (pos) mesh.position.set(pos[0], pos[1], pos[2]);
  if (rot) mesh.rotation.set(rot[0], rot[1], rot[2]);
  if (scale) mesh.scale.set(scale[0], scale[1], scale[2]);
  parent.add(mesh);
  return mesh;
}

export class StationAndNpcRenderer {
  readonly group: THREE.Group;

  private readonly stationRoot: THREE.Group;
  private readonly habitat: THREE.Group;
  private readonly strobes: THREE.Mesh[] = [];
  private readonly strobeMats: THREE.MeshBasicMaterial[] = [];
  private readonly strobeFlares: THREE.Mesh[] = [];
  private readonly strobeFlareMats: THREE.MeshBasicMaterial[] = [];
  private readonly chevrons: THREE.Mesh[] = [];
  private readonly chevronMats: THREE.MeshBasicMaterial[] = [];
  private readonly corridorPulses: THREE.Mesh[] = [];
  private readonly corridorPulseMats: THREE.MeshBasicMaterial[] = [];
  private readonly dockRingMat: THREE.MeshBasicMaterial;
  private readonly dockCrossMat: THREE.LineBasicMaterial;
  private readonly reactorMat: THREE.MeshStandardMaterial;
  private readonly windowMat: THREE.MeshStandardMaterial;
  private readonly beacon: THREE.Sprite;
  private readonly beaconMat: THREE.SpriteMaterial;
  private readonly npcRoot: THREE.Group;
  private readonly npcPool = new Map<string, NpcInstance>();
  private readonly tmpQuat = new THREE.Quaternion();

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'StationAndNpc';

    this.stationRoot = new THREE.Group();
    this.stationRoot.name = 'OrbitalStation';
    this.group.add(this.stationRoot);

    this.windowMat = emissive(WINDOW, 0.85);
    this.reactorMat = emissive(0x66e8ff, 1.1);
    this.dockRingMat = glow(CYAN, 0.92, 1.35);
    this.dockCrossMat = new THREE.LineBasicMaterial({
      color: EMERALD,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    this.habitat = this.buildHabitat();
    this.stationRoot.add(this.habitat);
    this.buildCoreSpine();
    this.buildDockingBay();

    this.beaconMat = new THREE.SpriteMaterial({
      map: makeStationBeaconTexture(),
      transparent: true,
      depthTest: false,
      blending: THREE.AdditiveBlending,
    });
    this.beacon = new THREE.Sprite(this.beaconMat);
    this.beacon.visible = false;
    this.beacon.frustumCulled = false;
    this.group.add(this.beacon);

    this.npcRoot = new THREE.Group();
    this.npcRoot.name = 'NpcFleet';
    this.group.add(this.npcRoot);
  }

  update(
    station: SpaceStationState,
    npcShips: readonly NpcShipState[],
    ship: ShipState,
    cameraWorldPos: Vec3,
    elapsedTime: number
  ): void {
    this.stationRoot.position.set(
      station.position.x - cameraWorldPos.x,
      station.position.y - cameraWorldPos.y,
      station.position.z - cameraWorldPos.z
    );
    this.tmpQuat.set(station.orientation.x, station.orientation.y, station.orientation.z, station.orientation.w);
    this.stationRoot.quaternion.copy(this.tmpQuat);

    this.habitat.rotation.z = elapsedTime * HABITAT_SPIN;
    this.reactorMat.emissiveIntensity = 1.1 + 0.25 * Math.sin(elapsedTime * 3.4);
    this.windowMat.emissiveIntensity = 0.85 + 0.09 * Math.sin(elapsedTime * 1.7);

    for (let i = 0; i < this.strobes.length; i++) {
      const phase = (elapsedTime * 1.85 + i / STROBE_COUNT) % 1;
      const on = phase < 0.12 || (phase > 0.22 && phase < 0.3);
      const mat = this.strobeMats[i];
      if (i % 2 === 0) {
        mat.color.setRGB(on ? 1.6 : 0.18, on ? 0.18 : 0.04, on ? 0.16 : 0.04);
        mat.opacity = on ? 1 : 0.22;
      } else {
        mat.color.setRGB(on ? 1.55 : 0.22, on ? 1.55 : 0.22, on ? 1.6 : 0.24);
        mat.opacity = on ? 1 : 0.2;
      }
      const flareMat = this.strobeFlareMats[i];
      const flare = this.strobeFlares[i];
      if (flareMat && flare) {
        const burst = on ? 1 : Math.max(0, 1 - phase * 4.2);
        flareMat.opacity = burst * 0.38;
        const scale = 0.85 + burst * 1.35;
        flare.scale.setScalar(scale);
      }
    }

    const approaching = ship.dockingPhase !== 'FREE' || station.distanceToShip < APPROACH_GLOW_DIST;
    const dockPulse = 0.72 + 0.28 * Math.sin(elapsedTime * (approaching ? 7.2 : 3.4));
    this.dockRingMat.opacity = (approaching ? 0.95 : 0.62) * dockPulse;
    this.dockCrossMat.opacity = (approaching ? 0.98 : 0.55) * dockPulse;

    for (let i = 0; i < this.chevrons.length; i++) {
      const travel = (elapsedTime * (approaching ? 0.85 : 0.42) + i / this.chevrons.length) % 1;
      const towardBay = 1 - travel;
      const bright = approaching ? 0.55 + 0.45 * towardBay : 0.18 + 0.22 * towardBay;
      const pulse = 0.7 + 0.3 * Math.sin(elapsedTime * 5.5 - i * 0.9);
      this.chevronMats[i].opacity = bright * pulse;
      const scale = 1 + towardBay * (approaching ? 0.18 : 0.08);
      this.chevrons[i].scale.setScalar(scale);
    }

    for (let i = 0; i < this.corridorPulses.length; i++) {
      const travel = (elapsedTime * (approaching ? 1.15 : 0.55) - i / this.corridorPulses.length) % 1;
      const wrapped = travel < 0 ? travel + 1 : travel;
      const crest = Math.exp(-(((wrapped - 0.18) / 0.16) ** 2));
      const mat = this.corridorPulseMats[i];
      mat.opacity = (approaching ? 0.28 : 0.12) + crest * (approaching ? 0.82 : 0.38);
      const scale = 0.82 + crest * 0.55;
      this.corridorPulses[i].scale.setScalar(scale);
    }

    const showBeacon = !ship.landed && station.distanceToShip > BEACON_RANGE;
    this.beacon.visible = showBeacon;
    if (showBeacon) {
      const bx = station.position.x - cameraWorldPos.x;
      const by = station.position.y - cameraWorldPos.y;
      const bz = station.position.z - cameraWorldPos.z;
      this.beacon.position.set(bx, by, bz);
      const dist = Math.hypot(bx, by, bz);
      const scale = THREE.MathUtils.clamp(dist * 0.036, 12, dist * 0.06);
      this.beacon.scale.set(scale, scale, 1);
      this.beaconMat.opacity = THREE.MathUtils.clamp(0.55 + station.distanceToShip / 200_000, 0.55, 0.98);
    }

    this.updateNpcFleet(npcShips, cameraWorldPos, elapsedTime);
  }

  dispose(): void {
    disposeTree(this.group);
    this.group.clear();
    this.npcPool.clear();
  }

  private buildHabitat(): THREE.Group {
    const habitat = new THREE.Group();
    habitat.name = 'HabitatTorus';

    const hullMat = std(HULL, 0.7, 0.34);
    const armorMat = std(ARMOR, 0.74, 0.3);
    const darkMat = std(HULL_DARK, 0.55, 0.48);
    const trussMat = std(TRUSS, 0.68, 0.4);

    addMesh(habitat, new THREE.TorusGeometry(HABITAT_RADIUS, 4.35, 14, 72), hullMat);

    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      const cx = Math.cos(a) * HABITAT_RADIUS;
      const cy = Math.sin(a) * HABITAT_RADIUS;
      const armor = addMesh(
        habitat,
        new THREE.BoxGeometry(5.6, 3.4, 7.2),
        armorMat,
        [cx, cy, 0]
      );
      armor.rotation.z = a;
    }

    const windowOuter = addMesh(
      habitat,
      new THREE.TorusGeometry(HABITAT_RADIUS + 4.15, 0.28, 8, 96),
      this.windowMat
    );
    windowOuter.rotation.x = 0;
    addMesh(habitat, new THREE.TorusGeometry(HABITAT_RADIUS - 4.05, 0.22, 8, 96), this.windowMat);

    for (let i = 0; i < 32; i++) {
      const a = (i / 32) * Math.PI * 2 + 0.08;
      const r = HABITAT_RADIUS + 4.22;
      addMesh(
        habitat,
        new THREE.BoxGeometry(1.15, 0.55, 0.18),
        this.windowMat,
        [Math.cos(a) * r, Math.sin(a) * r, 1.55],
        [0, 0, a]
      );
      addMesh(
        habitat,
        new THREE.BoxGeometry(1.15, 0.55, 0.18),
        this.windowMat,
        [Math.cos(a) * r, Math.sin(a) * r, -1.55],
        [0, 0, a]
      );
    }

    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      const inner = 7.2;
      const outer = HABITAT_RADIUS - 4.6;
      const mid = (inner + outer) * 0.5;
      const len = outer - inner;
      const spoke = addMesh(
        habitat,
        new THREE.BoxGeometry(1.35, len, 1.35),
        trussMat,
        [Math.cos(a) * mid, Math.sin(a) * mid, 0]
      );
      spoke.rotation.z = a - Math.PI / 2;
      const brace = addMesh(
        habitat,
        new THREE.BoxGeometry(0.45, len * 0.92, 0.45),
        darkMat,
        [Math.cos(a) * mid, Math.sin(a) * mid, 1.55]
      );
      brace.rotation.z = a - Math.PI / 2;
      const brace2 = addMesh(
        habitat,
        new THREE.BoxGeometry(0.45, len * 0.92, 0.45),
        darkMat,
        [Math.cos(a) * mid, Math.sin(a) * mid, -1.55]
      );
      brace2.rotation.z = a - Math.PI / 2;
    }

    for (let i = 0; i < STROBE_COUNT; i++) {
      const a = (i / STROBE_COUNT) * Math.PI * 2;
      const r = HABITAT_RADIUS + 4.7;
      const mat = glow(i % 2 === 0 ? 0xff3344 : 0xffffff, 0.9, 1.4);
      const strobe = addMesh(
        habitat,
        new THREE.SphereGeometry(0.42, 10, 8),
        mat,
        [Math.cos(a) * r, Math.sin(a) * r, 0]
      );
      this.strobes.push(strobe);
      this.strobeMats.push(mat);
      const flareMat = glow(i % 2 === 0 ? 0xff5566 : 0xd8f4ff, 0.0, 1.6);
      const flare = addMesh(
        habitat,
        new THREE.RingGeometry(0.55, 1.85, 20),
        flareMat,
        [Math.cos(a) * r, Math.sin(a) * r, 0]
      );
      flare.rotation.x = Math.PI / 2;
      this.strobeFlares.push(flare);
      this.strobeFlareMats.push(flareMat);
    }

    return habitat;
  }

  private buildCoreSpine(): void {
    const hullMat = std(HULL, 0.68, 0.36);
    const darkMat = std(HULL_DARK, 0.58, 0.46);
    const armorMat = std(ARMOR, 0.72, 0.32);
    const trussMat = std(TRUSS, 0.66, 0.42);
    const solarMat = new THREE.MeshStandardMaterial({
      color: SOLAR,
      metalness: 0.35,
      roughness: 0.28,
      emissive: 0x123055,
      emissiveIntensity: 0.45,
    });

    addMesh(
      this.stationRoot,
      new THREE.CylinderGeometry(5.4, 6.1, 66, 16),
      hullMat,
      [0, 0, 1],
      [Math.PI / 2, 0, 0]
    );
    addMesh(
      this.stationRoot,
      new THREE.CylinderGeometry(6.6, 6.6, 8.5, 12),
      armorMat,
      [0, 0, 22],
      [Math.PI / 2, 0, 0]
    );
    addMesh(
      this.stationRoot,
      new THREE.CylinderGeometry(4.2, 5.2, 7.2, 12),
      darkMat,
      [0, 0, 32.4],
      [Math.PI / 2, 0, 0]
    );

    for (let i = 0; i < 8; i++) {
      const z = 28 - i * 7.4;
      addMesh(
        this.stationRoot,
        new THREE.TorusGeometry(6.35, 0.22, 8, 24),
        this.reactorMat,
        [0, 0, z]
      );
    }

    addMesh(
      this.stationRoot,
      new THREE.SphereGeometry(3.4, 16, 12),
      this.reactorMat,
      [0, 0, 8]
    );

    addMesh(
      this.stationRoot,
      new THREE.CylinderGeometry(0.18, 0.18, 9.5, 8),
      trussMat,
      [0, 8.4, 26]
    );
    addMesh(
      this.stationRoot,
      new THREE.SphereGeometry(1.15, 12, 10),
      glow(CYAN, 0.7, 1.2),
      [0, 13.2, 26]
    );
    addMesh(
      this.stationRoot,
      new THREE.TorusGeometry(2.4, 0.12, 8, 24),
      glow(EMERALD, 0.75, 1.15),
      [0, 13.2, 26],
      [Math.PI / 2, 0, 0]
    );
    addMesh(
      this.stationRoot,
      new THREE.CylinderGeometry(0.16, 0.16, 7.2, 8),
      trussMat,
      [3.8, 6.6, 18],
      [0, 0, 0.55]
    );
    addMesh(
      this.stationRoot,
      new THREE.BoxGeometry(2.8, 0.18, 2.8),
      armorMat,
      [5.6, 9.4, 18]
    );

    for (const side of [1, -1]) {
      addMesh(
        this.stationRoot,
        new THREE.BoxGeometry(0.55, 18.5, 1.4),
        trussMat,
        [0, side * 14.2, 10]
      );
      addMesh(
        this.stationRoot,
        new THREE.BoxGeometry(0.4, 0.4, 22),
        trussMat,
        [0, side * 23.2, 10]
      );
      for (let p = 0; p < 4; p++) {
        addMesh(
          this.stationRoot,
          new THREE.BoxGeometry(7.4, 0.12, 4.6),
          solarMat,
          [0, side * 23.2, 1.2 + p * 5.4]
        );
      }
    }
  }

  private buildDockingBay(): void {
    const armorMat = std(ARMOR, 0.76, 0.28);
    const darkMat = std(HULL_DARK, 0.6, 0.44);
    const hullMat = std(HULL, 0.7, 0.34);

    addMesh(
      this.stationRoot,
      new THREE.CylinderGeometry(9.4, 8.2, 4.6, 8),
      armorMat,
      [0, 0, DOCK_Z],
      [Math.PI / 2, 0, 0]
    );
    addMesh(
      this.stationRoot,
      new THREE.CylinderGeometry(7.1, 7.6, 2.4, 8),
      darkMat,
      [0, 0, DOCK_Z - 2.4],
      [Math.PI / 2, 0, 0]
    );
    addMesh(
      this.stationRoot,
      new THREE.TorusGeometry(8.55, 0.38, 10, 8),
      this.dockRingMat,
      [0, 0, DOCK_Z - 3.5]
    );
    addMesh(
      this.stationRoot,
      new THREE.TorusGeometry(6.4, 0.22, 8, 32),
      glow(EMERALD, 0.88, 1.3),
      [0, 0, DOCK_Z - 3.7]
    );

    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
      addMesh(
        this.stationRoot,
        new THREE.BoxGeometry(1.6, 1.1, 3.4),
        hullMat,
        [Math.cos(a) * 9.1, Math.sin(a) * 9.1, DOCK_Z - 0.4]
      );
      addMesh(
        this.stationRoot,
        new THREE.SphereGeometry(0.28, 8, 6),
        glow(i % 2 === 0 ? CYAN : EMERALD, 0.95, 1.45),
        [Math.cos(a) * 8.7, Math.sin(a) * 8.7, DOCK_Z - 3.55]
      );
    }

    const crossGeom = new THREE.BufferGeometry();
    crossGeom.setAttribute(
      'position',
      new THREE.BufferAttribute(
        new Float32Array([
          -4.6, 0, DOCK_Z - 3.85, 4.6, 0, DOCK_Z - 3.85,
          0, -4.6, DOCK_Z - 3.85, 0, 4.6, DOCK_Z - 3.85,
          -1.1, 0, DOCK_Z - 3.85, 1.1, 0, DOCK_Z - 3.85,
          0, -1.1, DOCK_Z - 3.85, 0, 1.1, DOCK_Z - 3.85,
        ]),
        3
      )
    );
    this.stationRoot.add(new THREE.LineSegments(crossGeom, this.dockCrossMat));

    for (let i = 0; i < CHEVRON_ZS.length; i++) {
      const z = CHEVRON_ZS[i];
      const radius = 7.4 + i * 1.55;
      const mat = glow(i % 2 === 0 ? CYAN : EMERALD, 0.55, 1.25);
      const ring = addMesh(
        this.stationRoot,
        new THREE.TorusGeometry(radius, 0.16 + i * 0.03, 8, 40),
        mat,
        [0, 0, z]
      );
      this.chevrons.push(ring);
      this.chevronMats.push(mat);

      const chevronGeom = new THREE.BufferGeometry();
      const pts: number[] = [];
      for (let k = 0; k < 4; k++) {
        const a = (k / 4) * Math.PI * 2;
        const x = Math.cos(a) * radius;
        const y = Math.sin(a) * radius;
        pts.push(x, y, z, x * 0.82, y * 0.82, z + 2.4);
      }
      chevronGeom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pts), 3));
      this.stationRoot.add(
        new THREE.LineSegments(
          chevronGeom,
          new THREE.LineBasicMaterial({
            color: i % 2 === 0 ? CYAN : EMERALD,
            transparent: true,
            opacity: 0.8,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
          })
        )
      );
    }

    for (let i = 0; i < CORRIDOR_PULSE_COUNT; i++) {
      const t = i / (CORRIDOR_PULSE_COUNT - 1);
      const z = DOCK_Z - 6 - t * 92;
      const radius = 6.6 + t * 5.4;
      const mat = glow(i % 2 === 0 ? CYAN : EMERALD, 0.35, 1.35);
      const pulse = addMesh(
        this.stationRoot,
        new THREE.TorusGeometry(radius, 0.09, 8, 36),
        mat,
        [0, 0, z]
      );
      this.corridorPulses.push(pulse);
      this.corridorPulseMats.push(mat);
    }
  }

  private updateNpcFleet(npcShips: readonly NpcShipState[], cameraWorldPos: Vec3, elapsedTime: number): void {
    const seen = new Set<string>();
    for (const npc of npcShips) {
      seen.add(npc.id);
      let inst = this.npcPool.get(npc.id);
      if (!inst || inst.variant !== npc.variant) {
        if (inst) {
          this.npcRoot.remove(inst.root);
          disposeTree(inst.root);
        }
        inst = this.buildNpc(npc.variant);
        this.npcPool.set(npc.id, inst);
        this.npcRoot.add(inst.root);
      }

      inst.root.visible = true;
      inst.root.position.set(
        npc.position.x - cameraWorldPos.x,
        npc.position.y - cameraWorldPos.y,
        npc.position.z - cameraWorldPos.z
      );
      this.tmpQuat.set(npc.orientation.x, npc.orientation.y, npc.orientation.z, npc.orientation.w);
      inst.root.quaternion.copy(this.tmpQuat);

      const [ar, ag, ab] = npc.accentColor;
      const flicker = 0.88 + 0.12 * Math.sin(elapsedTime * 28 + npc.position.x * 0.01);
      for (const mat of inst.engineMats) {
        mat.color.setRGB(ar * 1.55 * flicker, ag * 1.55 * flicker, ab * 1.55 * flicker);
        mat.opacity = 0.38 + 0.26 * flicker;
      }
      inst.wakeMat.color.setRGB(ar * 1.55, ag * 1.55, ab * 1.55);

      const blink = (elapsedTime * 2.4 + npc.position.z * 0.002) % 1;
      const strobeOn = blink < 0.14;
      inst.strobeMat.opacity = strobeOn ? 1 : 0.12;
      inst.strobeMat.color.setRGB(strobeOn ? 1.6 : 0.3, strobeOn ? 0.25 : 0.05, strobeOn ? 0.22 : 0.05);

      const speed = Math.hypot(npc.velocity.x, npc.velocity.y, npc.velocity.z);
      const wakeLen = THREE.MathUtils.clamp(16 + speed * 0.32, 22, 78);
      for (let i = 0; i < WAKE_POINTS; i++) {
        const t = i / (WAKE_POINTS - 1);
        const fade = Math.pow(1 - t, 1.15);
        const width = 0.18 + t * 1.15;
        const cx = Math.sin(elapsedTime * 3.2 + i) * 0.16 * t;
        const cy = Math.cos(elapsedTime * 2.6 + i * 0.7) * 0.14 * t;
        const cz = 6.5 + t * wakeLen;
        const v = i * 2;
        inst.wakePos[v * 3] = cx - width;
        inst.wakePos[v * 3 + 1] = cy;
        inst.wakePos[v * 3 + 2] = cz;
        inst.wakePos[(v + 1) * 3] = cx + width;
        inst.wakePos[(v + 1) * 3 + 1] = cy;
        inst.wakePos[(v + 1) * 3 + 2] = cz;
        inst.wakeCol[v * 3] = ar * (1.85 * fade + 0.15);
        inst.wakeCol[v * 3 + 1] = ag * (1.85 * fade + 0.15);
        inst.wakeCol[v * 3 + 2] = ab * (1.85 * fade + 0.15);
        inst.wakeCol[(v + 1) * 3] = inst.wakeCol[v * 3];
        inst.wakeCol[(v + 1) * 3 + 1] = inst.wakeCol[v * 3 + 1];
        inst.wakeCol[(v + 1) * 3 + 2] = inst.wakeCol[v * 3 + 2];
      }
      (inst.wakeGeom.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      (inst.wakeGeom.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;
      inst.wakeMat.opacity = THREE.MathUtils.clamp(0.22 + speed * 0.004, 0.22, 0.58);
    }

    for (const [id, inst] of this.npcPool) {
      if (!seen.has(id)) inst.root.visible = false;
    }
  }

  private buildNpc(variant: NpcShipVariant): NpcInstance {
    const root = new THREE.Group();
    root.name = `Npc-${variant}`;
    const engines: THREE.Mesh[] = [];
    const engineMats: THREE.MeshBasicMaterial[] = [];

    const hullMat = std(0x9aa6b4, 0.66, 0.34);
    const darkMat = std(0x2e3846, 0.55, 0.48);
    const armorMat = std(0x6f7c8c, 0.72, 0.3);
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0x7ec8e8,
      metalness: 0.15,
      roughness: 0.32,
      emissive: 0x1a4a66,
      emissiveIntensity: 0.55,
      transparent: true,
      opacity: 0.88,
    });

    const addEngine = (x: number, y: number, z: number, radius: number, length: number): void => {
      const mat = glow(0x66e8ff, 0.75, 1.4);
      const cone = addMesh(root, new THREE.ConeGeometry(radius, length, 12), mat, [x, y, z], [Math.PI / 2, 0, 0]);
      engines.push(cone);
      engineMats.push(mat);
      addMesh(root, new THREE.CylinderGeometry(radius * 0.72, radius * 0.85, 0.55, 10), darkMat, [x, y, z - length * 0.42], [
        Math.PI / 2,
        0,
        0,
      ]);
    };

    if (variant === 'freighter') {
      addMesh(root, new THREE.BoxGeometry(6.4, 4.2, 16.5), hullMat, [0, 0, 0.4]);
      addMesh(root, new THREE.BoxGeometry(7.2, 3.4, 5.2), armorMat, [0, 0.2, 3.6]);
      addMesh(root, new THREE.BoxGeometry(5.2, 2.6, 4.4), armorMat, [0, 0.15, -3.8]);
      addMesh(root, new THREE.BoxGeometry(3.4, 2.2, 3.6), hullMat, [0, 2.6, -5.4]);
      addMesh(root, new THREE.BoxGeometry(2.4, 1.1, 2.2), glassMat, [0, 3.15, -6.3]);
      addMesh(root, new THREE.BoxGeometry(2.2, 2.8, 6.4), darkMat, [4.3, -0.2, 1.2]);
      addMesh(root, new THREE.BoxGeometry(2.2, 2.8, 6.4), darkMat, [-4.3, -0.2, 1.2]);
      addEngine(2.15, -0.3, 9.4, 1.15, 3.6);
      addEngine(-2.15, -0.3, 9.4, 1.15, 3.6);
    } else if (variant === 'courier') {
      addMesh(root, new THREE.CylinderGeometry(0.55, 1.15, 14.5, 10), hullMat, [1.55, 0, 0], [Math.PI / 2, 0, 0]);
      addMesh(root, new THREE.CylinderGeometry(0.55, 1.15, 14.5, 10), hullMat, [-1.55, 0, 0], [Math.PI / 2, 0, 0]);
      addMesh(root, new THREE.ConeGeometry(0.55, 3.4, 10), armorMat, [1.55, 0, -8.6], [-Math.PI / 2, 0, 0]);
      addMesh(root, new THREE.ConeGeometry(0.55, 3.4, 10), armorMat, [-1.55, 0, -8.6], [-Math.PI / 2, 0, 0]);
      addMesh(root, new THREE.BoxGeometry(3.6, 0.55, 4.8), darkMat, [0, 0, -0.4]);
      addMesh(root, new THREE.BoxGeometry(1.5, 1.15, 2.6), glassMat, [0, 0.7, -3.4]);
      addEngine(1.55, 0, 8.1, 0.72, 2.8);
      addEngine(-1.55, 0, 8.1, 0.72, 2.8);
    } else if (variant === 'corvette') {
      addMesh(root, new THREE.CylinderGeometry(2.15, 2.55, 13.8, 8), hullMat, [0, 0, 0.2], [Math.PI / 2, 0, 0]);
      addMesh(root, new THREE.ConeGeometry(2.15, 4.2, 8), armorMat, [0, 0, -8.4], [-Math.PI / 2, 0, 0]);
      addMesh(root, new THREE.BoxGeometry(1.15, 1.35, 9.4), darkMat, [0, 2.15, 0.4]);
      addMesh(root, new THREE.BoxGeometry(1.6, 0.9, 2.4), glassMat, [0, 1.55, -4.6]);
      addMesh(root, new THREE.BoxGeometry(4.8, 0.45, 3.2), armorMat, [0, -0.2, 1.6]);
      addEngine(1.15, 1.05, 8.2, 0.62, 2.5);
      addEngine(-1.15, 1.05, 8.2, 0.62, 2.5);
      addEngine(1.15, -1.05, 8.2, 0.62, 2.5);
      addEngine(-1.15, -1.05, 8.2, 0.62, 2.5);
    } else {
      addMesh(root, new THREE.SphereGeometry(2.35, 14, 12), hullMat, [0, 0, 0], undefined, [1.15, 0.82, 1.45]);
      addMesh(root, new THREE.BoxGeometry(2.6, 1.3, 3.4), armorMat, [0, 0.15, -1.6]);
      addMesh(root, new THREE.BoxGeometry(1.7, 0.85, 1.5), glassMat, [0, 0.85, -2.3]);
      addMesh(root, new THREE.BoxGeometry(1.1, 0.22, 2.4), glow(0xffe7a8, 0.7, 1.2), [0, -1.55, 0.2]);
      addEngine(0.85, -0.15, 3.6, 0.48, 1.9);
      addEngine(-0.85, -0.15, 3.6, 0.48, 1.9);
    }

    const strobeMat = glow(0xff3344, 0.9, 1.5);
    const strobe = addMesh(root, new THREE.SphereGeometry(0.16, 8, 6), strobeMat, [0, variant === 'shuttle' ? 1.7 : 2.35, -1.2]);

    const wakePos = new Float32Array(WAKE_POINTS * 2 * 3);
    const wakeCol = new Float32Array(WAKE_POINTS * 2 * 3);
    const wakeIdx: number[] = [];
    for (let i = 0; i < WAKE_POINTS - 1; i++) {
      const a = i * 2;
      wakeIdx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    const wakeGeom = new THREE.BufferGeometry();
    wakeGeom.setAttribute('position', new THREE.BufferAttribute(wakePos, 3));
    wakeGeom.setAttribute('color', new THREE.BufferAttribute(wakeCol, 3));
    wakeGeom.setIndex(wakeIdx);
    const wakeMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      vertexColors: true,
      transparent: true,
      opacity: 0.72,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const wake = new THREE.Mesh(wakeGeom, wakeMat);
    wake.frustumCulled = false;
    root.add(wake);

    return { root, variant, engines, engineMats, strobe, strobeMat, wake, wakeGeom, wakePos, wakeCol, wakeMat };
  }
}
