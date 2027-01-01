import * as THREE from 'three';
import { BLOCK_GRID } from '../core/blockShip.ts';
import { SHIP_CONSTANTS } from '../core/constants.ts';

export interface HangarGhostState {
  mode: 'place' | 'delete';
  valid: boolean;
  /** World-space position of the primary snapped/hovered box center (in ship space). */
  primaryPos: THREE.Vector3;
  /** Optional world-space position of the X-mirrored twin box center. */
  mirrorPos: THREE.Vector3 | null;
  /** Y rotation in radians (shows forward arrow direction when placing). */
  rotYRad: number;
  /** Optional hovered face center & outward normal (in ship space) for glowing face pad. */
  faceCenter?: THREE.Vector3;
  faceNormal?: THREE.Vector3;
}

/**
 * Dedicated 3D industrial Shipworks Maintenance Bay shown while Hangar mode is active,
 * including live 3D snap-ghost wireframes & face highlight for freeform box construction.
 */
export class HangarBayRenderer {
  readonly group = new THREE.Group();
  private readonly floorTexture: THREE.CanvasTexture;

  // Live 3D construction ghosts
  private readonly ghostRoot = new THREE.Group();
  private readonly primaryFill: THREE.Mesh;
  private readonly primaryWire: THREE.LineSegments;
  private readonly primaryArrow: THREE.Mesh;
  private readonly mirrorWire: THREE.LineSegments;
  private readonly mirrorFill: THREE.Mesh;
  private readonly facePad: THREE.Mesh;
  private readonly primaryFillMat: THREE.MeshBasicMaterial;
  private readonly primaryWireMat: THREE.LineBasicMaterial;
  private readonly mirrorFillMat: THREE.MeshBasicMaterial;
  private readonly mirrorWireMat: THREE.LineBasicMaterial;
  private readonly facePadMat: THREE.MeshBasicMaterial;
  private readonly zAxis = new THREE.Vector3(0, 0, 1);

  constructor() {
    this.group.name = 'ShipworksHangarBay';
    this.group.visible = false;

    const floorY = -SHIP_CONSTANTS.GEAR_HEIGHT;
    this.floorTexture = createHangarFloorTexture();

    // 1. Grated industrial deck floor with painted amber safety bay markings
    const deck = new THREE.Mesh(
      new THREE.PlaneGeometry(76, 76).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({
        map: this.floorTexture,
        roughness: 0.68,
        metalness: 0.35,
      })
    );
    deck.position.y = floorY;
    this.group.add(deck);

    // 2. Dark steel hangar pillars & overhead gantry crane beams
    const darkSteel = new THREE.MeshStandardMaterial({ color: 0x202730, roughness: 0.72, metalness: 0.65 });
    const craneYellow = new THREE.MeshStandardMaterial({ color: 0xd99622, roughness: 0.52, metalness: 0.35 });
    const lightBarMat = new THREE.MeshBasicMaterial({ color: 0xfff0d4 });
    const amberBeaconMat = new THREE.MeshBasicMaterial({ color: 0xff9a28 });

    const pillarGeo = new THREE.BoxGeometry(0.95, 16, 0.95);
    const beamGeo = new THREE.BoxGeometry(36, 0.85, 0.9);
    const railGeo = new THREE.BoxGeometry(0.65, 0.7, 40);

    for (const z of [-16, -5.5, 5.5, 16]) {
      for (const side of [-1, 1]) {
        const pillar = new THREE.Mesh(pillarGeo, darkSteel);
        pillar.position.set(side * 18.5, floorY + 8, z);
        this.group.add(pillar);

        const collar = new THREE.Mesh(new THREE.BoxGeometry(1.12, 1.4, 1.12), craneYellow);
        collar.position.set(side * 18.5, floorY + 0.7, z);
        this.group.add(collar);
      }
      const beam = new THREE.Mesh(beamGeo, darkSteel);
      beam.position.set(0, floorY + 15.2, z);
      this.group.add(beam);

      const strip = new THREE.Mesh(new THREE.BoxGeometry(16, 0.14, 0.35), lightBarMat);
      strip.position.set(0, floorY + 14.7, z);
      this.group.add(strip);
    }

    for (const side of [-1, 1]) {
      const rail = new THREE.Mesh(railGeo, darkSteel);
      rail.position.set(side * 17.6, floorY + 13.6, 0);
      this.group.add(rail);
    }
    const bridgeCrane = new THREE.Mesh(new THREE.BoxGeometry(34.8, 1.1, 1.4), craneYellow);
    bridgeCrane.position.set(0, floorY + 13.4, -2.4);
    this.group.add(bridgeCrane);
    const trolley = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.9, 2.0), darkSteel);
    trolley.position.set(3.4, floorY + 12.6, -2.4);
    this.group.add(trolley);

    // 3. Rear bulkhead industrial bay wall
    const backWall = new THREE.Mesh(new THREE.BoxGeometry(44, 18, 0.8), darkSteel);
    backWall.position.set(0, floorY + 9, -22);
    this.group.add(backWall);
    const wallStripe = new THREE.Mesh(new THREE.BoxGeometry(24, 0.22, 0.15), amberBeaconMat);
    wallStripe.position.set(0, floorY + 2.6, -21.5);
    this.group.add(wallStripe);

    // 4. Human-scale 1.82m technician silhouette + work cart
    const human = new THREE.Group();
    const suitMat = new THREE.MeshStandardMaterial({ color: 0xe69c24, roughness: 0.6, metalness: 0.1 });
    const visorMat = new THREE.MeshStandardMaterial({ color: 0x1a2634, roughness: 0.2, metalness: 0.8 });
    const legs = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.16, 0.9, 8), darkSteel);
    legs.position.y = 0.45;
    const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.15, 0.62, 8), suitMat);
    torso.position.y = 1.21;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.135, 10, 8), visorMat);
    head.position.y = 1.66;
    human.add(legs, torso, head);
    human.position.set(6.4, floorY, -7.8);
    this.group.add(human);

    const cart = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.85, 0.8), craneYellow);
    cart.position.set(7.4, floorY + 0.48, -7.5);
    this.group.add(cart);

    // 5. Crisp 3-point industrial studio lighting
    const keyLight = new THREE.DirectionalLight(0xffefd7, 3.15);
    keyLight.position.set(16, 18, -14);
    const rimLight = new THREE.DirectionalLight(0x9ed9ff, 2.55);
    rimLight.position.set(-14, 9, 16);
    const underFill = new THREE.DirectionalLight(0xb8d4f0, 0.95);
    underFill.position.set(2, -10, 6);
    const hemi = new THREE.HemisphereLight(0xdce8f8, 0x5f6879, 1.18);
    // Keep all three lights aimed at the chassis when the camera orbits.
    this.group.add(keyLight, rimLight, underFill, hemi, keyLight.target, rimLight.target, underFill.target);

    // 6. Live 3D block-snap ghost preview boxes & glowing face highlight
    const boxGeo = new THREE.BoxGeometry(BLOCK_GRID * 1.02, BLOCK_GRID * 1.02, BLOCK_GRID * 1.02);
    const edgesGeo = new THREE.EdgesGeometry(boxGeo);

    this.primaryFillMat = new THREE.MeshBasicMaterial({
      color: 0x4de2ff,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
    });
    this.primaryWireMat = new THREE.LineBasicMaterial({ color: 0x6ef0ff });
    this.primaryFill = new THREE.Mesh(boxGeo, this.primaryFillMat);
    this.primaryWire = new THREE.LineSegments(edgesGeo, this.primaryWireMat);

    // Orientation arrow pointing along local -Z inside the primary ghost box
    const arrowGeo = new THREE.ConeGeometry(0.24, 0.56, 4);
    arrowGeo.rotateX(-Math.PI / 2);
    this.primaryArrow = new THREE.Mesh(
      arrowGeo,
      new THREE.MeshBasicMaterial({ color: 0xffd166, transparent: true, opacity: 0.85, depthWrite: false })
    );
    this.primaryFill.add(this.primaryArrow);

    this.mirrorFillMat = new THREE.MeshBasicMaterial({
      color: 0xffba49,
      transparent: true,
      opacity: 0.16,
      depthWrite: false,
    });
    this.mirrorWireMat = new THREE.LineBasicMaterial({ color: 0xffba49 });
    this.mirrorFill = new THREE.Mesh(boxGeo, this.mirrorFillMat);
    this.mirrorWire = new THREE.LineSegments(edgesGeo, this.mirrorWireMat);

    this.facePadMat = new THREE.MeshBasicMaterial({
      color: 0x4de2ff,
      transparent: true,
      opacity: 0.42,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.facePad = new THREE.Mesh(new THREE.PlaneGeometry(BLOCK_GRID * 0.92, BLOCK_GRID * 0.92), this.facePadMat);

    this.ghostRoot.add(this.primaryFill, this.primaryWire, this.mirrorFill, this.mirrorWire, this.facePad);
    this.ghostRoot.visible = false;
    this.group.add(this.ghostRoot);
  }

  setVisible(visible: boolean): void {
    this.group.visible = visible;
    if (!visible) this.ghostRoot.visible = false;
  }

  updateBuildGhost(ghost: HangarGhostState | null): void {
    if (!ghost) {
      this.ghostRoot.visible = false;
      return;
    }
    this.ghostRoot.visible = true;
    const isDelete = ghost.mode === 'delete';
    const primaryColor = isDelete ? 0xff4d6d : ghost.valid ? 0x4de2ff : 0xff5a6e;
    const mirrorColor = isDelete ? 0xff4d6d : 0xffba49;

    this.primaryFillMat.color.setHex(primaryColor);
    this.primaryWireMat.color.setHex(primaryColor);
    this.primaryFill.position.copy(ghost.primaryPos);
    this.primaryFill.rotation.y = ghost.rotYRad;
    this.primaryWire.position.copy(ghost.primaryPos);
    this.primaryWire.rotation.y = ghost.rotYRad;
    this.primaryArrow.visible = !isDelete && ghost.valid;

    const showMirror = Boolean(ghost.mirrorPos);
    this.mirrorFill.visible = showMirror;
    this.mirrorWire.visible = showMirror;
    if (ghost.mirrorPos) {
      this.mirrorFillMat.color.setHex(mirrorColor);
      this.mirrorWireMat.color.setHex(mirrorColor);
      this.mirrorFill.position.copy(ghost.mirrorPos);
      this.mirrorWire.position.copy(ghost.mirrorPos);
    }

    if (ghost.faceCenter && ghost.faceNormal && !isDelete) {
      this.facePad.visible = true;
      this.facePadMat.color.setHex(ghost.valid ? 0x4de2ff : 0xff5a6e);
      this.facePad.position.copy(ghost.faceCenter).addScaledVector(ghost.faceNormal, 0.025);
      this.facePad.quaternion.setFromUnitVectors(this.zAxis, ghost.faceNormal);
    } else {
      this.facePad.visible = false;
    }
  }

  syncCamera(cameraWorldPos: THREE.Vector3): void {
    this.group.position.set(-cameraWorldPos.x, -cameraWorldPos.y, -cameraWorldPos.z);
  }

  dispose(): void {
    this.floorTexture.dispose();
    this.group.traverse((obj) => {
      const m = obj as THREE.Mesh;
      if (m.geometry) m.geometry.dispose();
      if (m.material) {
        for (const mat of Array.isArray(m.material) ? m.material : [m.material]) mat.dispose();
      }
      const l = obj as THREE.Light;
      if (l.isLight) l.dispose();
    });
    this.group.clear();
  }
}

function createHangarFloorTexture(): THREE.CanvasTexture {
  const size = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#151a22';
  ctx.fillRect(0, 0, size, size);

  ctx.strokeStyle = 'rgba(130, 155, 180, 0.14)';
  ctx.lineWidth = 2;
  const step = 32;
  for (let i = 0; i <= size; i += step) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, size);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.stroke();
  }

  const cx = size * 0.5;
  const cy = size * 0.5;
  ctx.strokeStyle = 'rgba(227, 155, 36, 0.72)';
  ctx.lineWidth = 10;
  ctx.setLineDash([28, 16]);
  ctx.beginPath();
  ctx.arc(cx, cy, size * 0.25, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.strokeStyle = 'rgba(77, 226, 255, 0.35)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(cx, cy, size * 0.18, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(227, 155, 36, 0.48)';
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(cx, size * 0.12);
  ctx.lineTo(cx, size * 0.88);
  ctx.moveTo(size * 0.18, cy);
  ctx.lineTo(size * 0.82, cy);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(227, 155, 36, 0.55)';
  ctx.lineWidth = 12;
  ctx.strokeRect(48, 48, size - 96, size - 96);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}
