import * as THREE from 'three';
import { SHIP_CONSTANTS } from '../core/constants.ts';

/**
 * Dedicated 3D industrial Shipworks Maintenance Bay shown while Hangar mode is active.
 * Positioned in ship-local space so the floor deck sits cleanly at Y = -GEAR_HEIGHT (-3.4 m).
 */
export class HangarBayRenderer {
  readonly group = new THREE.Group();
  private readonly floorTexture: THREE.CanvasTexture;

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

    // 2. Dark steel hangar pillars & overhead gantry crane beams (frames the 80t craft)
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

        // Amber safety base collar on each pillar
        const collar = new THREE.Mesh(new THREE.BoxGeometry(1.12, 1.4, 1.12), craneYellow);
        collar.position.set(side * 18.5, floorY + 0.7, z);
        this.group.add(collar);
      }
      // Overhead cross-gantry steel girder
      const beam = new THREE.Mesh(beamGeo, darkSteel);
      beam.position.set(0, floorY + 15.2, z);
      this.group.add(beam);

      // Overhead inspection light strips
      const strip = new THREE.Mesh(new THREE.BoxGeometry(16, 0.14, 0.35), lightBarMat);
      strip.position.set(0, floorY + 14.7, z);
      this.group.add(strip);
    }

    // Longitudinal overhead crane rails + yellow movable gantry bridge crane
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

    // 3. Rear bulkhead industrial bay wall with glowing amber status strip
    const backWall = new THREE.Mesh(new THREE.BoxGeometry(44, 18, 0.8), darkSteel);
    backWall.position.set(0, floorY + 9, -22);
    this.group.add(backWall);
    const wallStripe = new THREE.Mesh(new THREE.BoxGeometry(24, 0.22, 0.15), amberBeaconMat);
    wallStripe.position.set(0, floorY + 2.6, -21.5);
    this.group.add(wallStripe);

    // 4. Human-scale 1.82m technician silhouette + mobile work cart for dramatic 80t scale!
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

    // 5. Crisp 3-point industrial studio lighting (only active while Hangar is visible)
    const keyLight = new THREE.DirectionalLight(0xfff1dc, 2.5);
    keyLight.position.set(16, 18, -14);
    const rimLight = new THREE.DirectionalLight(0x8ec8ff, 2.1);
    rimLight.position.set(-14, 9, 16);
    const underFill = new THREE.DirectionalLight(0xb8d4f0, 0.95);
    underFill.position.set(2, -10, 6);
    const hemi = new THREE.HemisphereLight(0xdce8f8, 0x303844, 0.72);
    this.group.add(keyLight, rimLight, underFill, hemi);
  }

  setVisible(visible: boolean): void {
    this.group.visible = visible;
  }

  /** Keep the bay aligned to floating-origin camera offset. */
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

  // Dark concrete & brushed steel deck base
  ctx.fillStyle = '#151a22';
  ctx.fillRect(0, 0, size, size);

  // Grating grid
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
    ctx.lineTo(size, i);
    ctx.stroke();
  }

  // Painted circular turntable & safety ring around the spacecraft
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

  // Centerline & bow-aft alignment ticks
  ctx.strokeStyle = 'rgba(227, 155, 36, 0.48)';
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(cx, size * 0.12);
  ctx.lineTo(cx, size * 0.88);
  ctx.moveTo(size * 0.18, cy);
  ctx.lineTo(size * 0.82, cy);
  ctx.stroke();

  // Outer bay hazard border
  ctx.strokeStyle = 'rgba(227, 155, 36, 0.55)';
  ctx.lineWidth = 12;
  ctx.strokeRect(48, 48, size - 96, size - 96);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}
