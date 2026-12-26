import * as THREE from 'three';
import { SHIP_CONSTANTS } from '../core/constants.ts';
import type { CameraMode, ShipState, Vec3 } from '../core/types.ts';

function matStandard(color: number, metalness: number, roughness: number, emissive = 0x000000, emissiveIntensity = 0): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color,
    metalness,
    roughness,
    emissive,
    emissiveIntensity,
  });
}

function disposeTree(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    const mat = mesh.material;
    if (mat) {
      const mats = Array.isArray(mat) ? mat : [mat];
      for (const m of mats) m.dispose();
    }
  });
}

interface GearLeg {
  group: THREE.Group;
  strut: THREE.Mesh;
  foot: THREE.Mesh;
  retractedAngle: number;
  deployedAngle: number;
}

export class ShipRenderer {
  readonly group: THREE.Group;
  readonly cockpitGroup: THREE.Group;

  private hull: THREE.Group;
  private engineCones: THREE.Mesh[] = [];
  private engineLight: THREE.PointLight;
  private vtolCones: THREE.Mesh[] = [];
  private gearLegs: GearLeg[] = [];
  private strobe: THREE.Mesh;
  private landingSpot: THREE.SpotLight;
  private landingSpotTarget: THREE.Object3D;
  private heatShield: THREE.Mesh;
  private heatMat: THREE.MeshBasicMaterial;
  private engineMats: THREE.MeshBasicMaterial[] = [];
  private vtolMats: THREE.MeshBasicMaterial[] = [];

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'ShipExterior';
    this.cockpitGroup = new THREE.Group();
    this.cockpitGroup.name = 'ShipCockpit';
    this.cockpitGroup.visible = false;

    this.hull = new THREE.Group();
    this.group.add(this.hull);

    const ceramic = matStandard(0xe8edf2, 0.28, 0.38);
    const slate = matStandard(0x4a5562, 0.72, 0.34);
    const gunmetal = matStandard(0x2c333c, 0.84, 0.28);
    const canopy = new THREE.MeshStandardMaterial({
      color: 0x0b1a28,
      metalness: 0.35,
      roughness: 0.08,
      transparent: true,
      opacity: 0.82,
    });
    const cyanTrim = matStandard(0x38e8ff, 0.25, 0.32, 0x1ad4f0, 1.15);
    const darkPanel = matStandard(0x1a2128, 0.6, 0.42);

    // Fuselage: ~11 m long along Z, nose toward -Z.
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.55, 1.15, 7.4), ceramic);
    body.position.set(0, 0.05, 0.15);
    this.hull.add(body);

    const belly = new THREE.Mesh(new THREE.BoxGeometry(1.35, 0.42, 6.6), slate);
    belly.position.set(0, -0.62, 0.25);
    this.hull.add(belly);

    const nose = new THREE.Mesh(new THREE.ConeGeometry(0.72, 2.35, 6), ceramic);
    nose.rotation.x = -Math.PI / 2;
    nose.position.set(0, 0.02, -4.55);
    this.hull.add(nose);

    const noseCap = new THREE.Mesh(new THREE.SphereGeometry(0.28, 10, 8), slate);
    noseCap.position.set(0, 0.02, -5.62);
    this.hull.add(noseCap);

    const dorsal = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.28, 5.2), gunmetal);
    dorsal.position.set(0, 0.72, 0.35);
    this.hull.add(dorsal);

    const spine = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.16, 3.4), cyanTrim);
    spine.position.set(0, 0.92, 0.1);
    this.hull.add(spine);

    const canopyMesh = new THREE.Mesh(new THREE.SphereGeometry(0.78, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.55), canopy);
    canopyMesh.scale.set(0.95, 0.72, 1.35);
    canopyMesh.position.set(0, 0.48, -2.55);
    this.hull.add(canopyMesh);

    const canopyFrame = new THREE.Mesh(new THREE.TorusGeometry(0.62, 0.045, 8, 18, Math.PI), gunmetal);
    canopyFrame.rotation.x = Math.PI / 2;
    canopyFrame.position.set(0, 0.52, -2.15);
    this.hull.add(canopyFrame);

    // Swept delta wings, ~9 m span.
    const wingShape = new THREE.Shape();
    wingShape.moveTo(0.7, 1.6);
    wingShape.lineTo(4.45, 2.55);
    wingShape.lineTo(4.55, 1.85);
    wingShape.lineTo(1.15, -2.35);
    wingShape.lineTo(0.7, -1.7);
    wingShape.closePath();
    const wingGeo = new THREE.ExtrudeGeometry(wingShape, { depth: 0.12, bevelEnabled: false });
    wingGeo.rotateX(Math.PI / 2);
    wingGeo.translate(0, -0.18, 0);

    const wingL = new THREE.Mesh(wingGeo, slate);
    this.hull.add(wingL);
    const wingR = new THREE.Mesh(wingGeo.clone(), slate);
    wingR.scale.x = -1;
    this.hull.add(wingR);

    const trimGeo = new THREE.BoxGeometry(3.6, 0.05, 0.08);
    const trimL = new THREE.Mesh(trimGeo, cyanTrim);
    trimL.position.set(2.55, -0.08, 0.15);
    trimL.rotation.y = 0.22;
    this.hull.add(trimL);
    const trimR = trimL.clone();
    trimR.position.x = -2.55;
    trimR.rotation.y = -0.22;
    this.hull.add(trimR);

    // Twin ion nacelles at +Z.
    const makeNacelle = (x: number) => {
      const nacelle = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.46, 2.4, 12), gunmetal);
      nacelle.rotation.x = Math.PI / 2;
      nacelle.position.set(x, -0.05, 3.55);
      this.hull.add(nacelle);
      const intake = new THREE.Mesh(new THREE.TorusGeometry(0.4, 0.06, 8, 16), cyanTrim);
      intake.position.set(x, -0.05, 2.4);
      this.hull.add(intake);
      const coneMat = new THREE.MeshBasicMaterial({
        color: 0x7af0ff,
        transparent: true,
        opacity: 0.0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      this.engineMats.push(coneMat);
      const cone = new THREE.Mesh(new THREE.ConeGeometry(0.32, 1.8, 12, 1, true), coneMat);
      cone.rotation.x = Math.PI / 2;
      cone.position.set(x, -0.05, 5.15);
      this.hull.add(cone);
      this.engineCones.push(cone);
    };
    makeNacelle(0.95);
    makeNacelle(-0.95);

    this.engineLight = new THREE.PointLight(0x66e8ff, 0, 28, 2);
    this.engineLight.position.set(0, -0.05, 4.6);
    this.hull.add(this.engineLight);

    // Four ventral VTOL nozzles.
    const vtolPos: Array<[number, number]> = [
      [0.55, -1.6],
      [-0.55, -1.6],
      [0.62, 1.7],
      [-0.62, 1.7],
    ];
    for (const [x, z] of vtolPos) {
      const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.2, 0.22, 10), darkPanel);
      nozzle.position.set(x, -0.88, z);
      this.hull.add(nozzle);
      const vMat = new THREE.MeshBasicMaterial({
        color: 0xc8f4ff,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      this.vtolMats.push(vMat);
      const cone = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.9, 10, 1, true), vMat);
      cone.rotation.x = Math.PI;
      cone.position.set(x, -1.4, z);
      this.hull.add(cone);
      this.vtolCones.push(cone);
    }

    this.buildLandingGear(gunmetal, slate);
    this.strobe = this.buildNavLights();

    this.landingSpotTarget = new THREE.Object3D();
    this.landingSpotTarget.position.set(0, -18, -2);
    this.hull.add(this.landingSpotTarget);
    this.landingSpot = new THREE.SpotLight(0xfff2d0, 0, 90, 0.55, 0.45, 1.4);
    this.landingSpot.position.set(0, -0.7, -1.2);
    this.landingSpot.target = this.landingSpotTarget;
    this.hull.add(this.landingSpot);

    this.heatMat = new THREE.MeshBasicMaterial({
      color: 0xff6a22,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.heatShield = new THREE.Mesh(new THREE.SphereGeometry(1.55, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.62), this.heatMat);
    this.heatShield.rotation.x = Math.PI / 2;
    this.heatShield.scale.set(1.15, 1.55, 0.85);
    this.heatShield.position.set(0, -0.15, -3.4);
    this.hull.add(this.heatShield);

    this.buildCockpit();
  }

  update(ship: ShipState, cameraWorldPos: Vec3, cameraMode: CameraMode, elapsedTime: number): void {
    this.group.position.set(
      ship.position.x - cameraWorldPos.x,
      ship.position.y - cameraWorldPos.y,
      ship.position.z - cameraWorldPos.z
    );
    this.group.quaternion.set(ship.orientation.x, ship.orientation.y, ship.orientation.z, ship.orientation.w);

    const cockpit = cameraMode === 'COCKPIT';
    this.group.visible = !cockpit;
    this.cockpitGroup.visible = cockpit;

    const throttle = THREE.MathUtils.clamp(ship.throttle, 0, 1);
    const vtol = THREE.MathUtils.clamp(ship.vtolThrottle, 0, 1);
    const flicker = 0.88 + 0.12 * Math.sin(elapsedTime * 37.0);

    for (let i = 0; i < this.engineCones.length; i++) {
      const cone = this.engineCones[i];
      const len = 0.25 + throttle * 1.55 * flicker;
      cone.scale.set(0.7 + throttle * 0.55, len, 0.7 + throttle * 0.55);
      cone.position.z = 4.55 + len * 0.55;
      this.engineMats[i].opacity = throttle * 0.85;
    }
    this.engineLight.intensity = throttle * 6.5 * flicker;

    for (let i = 0; i < this.vtolCones.length; i++) {
      const cone = this.vtolCones[i];
      const len = 0.2 + vtol * 1.15 * flicker;
      cone.scale.set(0.75 + vtol * 0.4, len, 0.75 + vtol * 0.4);
      cone.position.y = -0.95 - len * 0.45;
      this.vtolMats[i].opacity = vtol * 0.9;
    }

    const gp = THREE.MathUtils.clamp(ship.gearProgress, 0, 1);
    for (const leg of this.gearLegs) {
      const ang = THREE.MathUtils.lerp(leg.retractedAngle, leg.deployedAngle, gp);
      leg.group.rotation.x = ang;
      leg.strut.visible = gp > 0.02;
      leg.foot.visible = gp > 0.02;
    }

    const strobeOn = Math.sin(elapsedTime * 8.5) > 0.55;
    const strobeMat = this.strobe.material as THREE.MeshBasicMaterial;
    strobeMat.opacity = strobeOn ? 1 : 0.08;

    const landLight = ship.gearDeployed && ship.altitudeAGL < 160 ? 1 : 0;
    this.landingSpot.intensity = landLight * 18;

    const heat = THREE.MathUtils.clamp(ship.reentryHeat, 0, 1);
    this.heatMat.opacity = heat * 0.72;
    this.heatMat.color.setRGB(1, 0.35 + heat * 0.4, 0.08 + heat * 0.15);
    this.heatShield.visible = heat > 0.02;
    this.heatShield.scale.set(1.15 + heat * 0.12, 1.55 + heat * 0.2, 0.85 + heat * 0.1);

    if (cockpit) {
      const thrust = throttle * 0.55 + vtol * 0.45;
      const vib = thrust * 0.011;
      this.cockpitGroup.position.set(
        Math.sin(elapsedTime * 41.0) * vib,
        Math.sin(elapsedTime * 37.0) * vib * 0.85,
        Math.sin(elapsedTime * 29.0) * vib * 0.4
      );
      this.cockpitGroup.rotation.z = Math.sin(elapsedTime * 23.0) * vib * 0.35;
      this.cockpitGroup.rotation.x = Math.sin(elapsedTime * 19.0) * vib * 0.22;
    } else {
      this.cockpitGroup.position.set(0, 0, 0);
      this.cockpitGroup.rotation.set(0, 0, 0);
    }
  }

  dispose(): void {
    disposeTree(this.group);
    disposeTree(this.cockpitGroup);
    this.group.clear();
    this.cockpitGroup.clear();
  }

  private buildLandingGear(gunmetal: THREE.MeshStandardMaterial, slate: THREE.MeshStandardMaterial): void {
    const gearH = SHIP_CONSTANTS.GEAR_HEIGHT;
    const attachY = -0.55;
    const footHalf = 0.05;
    const specs: Array<{ x: number; z: number; retract: number; deploy: number }> = [
      { x: 0, z: -2.35, retract: 1.15, deploy: 0 },
      { x: 1.15, z: 1.55, retract: 1.05, deploy: 0 },
      { x: -1.15, z: 1.55, retract: 1.05, deploy: 0 },
    ];
    for (const spec of specs) {
      const g = new THREE.Group();
      g.position.set(spec.x, attachY, spec.z);
      const strutLen = gearH + attachY - footHalf;
      const strut = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.09, strutLen, 8), gunmetal);
      strut.position.y = -strutLen * 0.5;
      g.add(strut);
      const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.32, 0.1, 10), slate);
      foot.position.y = -strutLen;
      g.add(foot);
      this.hull.add(g);
      this.gearLegs.push({
        group: g,
        strut,
        foot,
        retractedAngle: spec.retract,
        deployedAngle: spec.deploy,
      });
    }
  }

  private buildNavLights(): THREE.Mesh {
    const makeLight = (color: number, x: number, y: number, z: number, name?: string) => {
      const m = new THREE.Mesh(
        new THREE.SphereGeometry(0.09, 8, 6),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 1 })
      );
      m.position.set(x, y, z);
      if (name) m.name = name;
      this.hull.add(m);
      const pl = new THREE.PointLight(color, 0.55, 8, 2);
      pl.position.copy(m.position);
      this.hull.add(pl);
      return m;
    };
    makeLight(0xff2a2a, 4.5, -0.05, 2.15);
    makeLight(0x2aff55, -4.5, -0.05, 2.15);
    return makeLight(0xf4f7ff, 0, 1.02, 0.2, 'dorsalStrobe');
  }

  private buildCockpit(): void {
    const frame = matStandard(0x1c232b, 0.78, 0.32);
    const consoleMat = matStandard(0x141a20, 0.55, 0.4);
    const glow = new THREE.MeshBasicMaterial({
      color: 0x38e8ff,
      transparent: true,
      opacity: 0.85,
    });
    const amber = new THREE.MeshBasicMaterial({
      color: 0xffbb45,
      transparent: true,
      opacity: 0.7,
    });

    const strut = (w: number, h: number, d: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), frame);
      m.position.set(x, y, z);
      m.rotation.set(rx, ry, rz);
      this.cockpitGroup.add(m);
    };

    // Canopy frame — wide forward view.
    strut(0.07, 0.07, 1.35, -0.62, 0.42, -0.85, 0.18, 0.22, 0);
    strut(0.07, 0.07, 1.35, 0.62, 0.42, -0.85, 0.18, -0.22, 0);
    strut(1.28, 0.06, 0.06, 0, 0.62, -1.42);
    strut(1.15, 0.05, 0.05, 0, 0.18, -1.48);
    strut(0.06, 0.55, 0.06, -0.58, 0.38, -1.42);
    strut(0.06, 0.55, 0.06, 0.58, 0.38, -1.42);
    strut(0.05, 0.05, 0.9, 0, 0.68, -0.95);

    const dash = new THREE.Mesh(new THREE.BoxGeometry(1.35, 0.22, 0.42), consoleMat);
    dash.position.set(0, -0.28, -0.95);
    dash.rotation.x = -0.35;
    this.cockpitGroup.add(dash);

    const bezel = new THREE.Mesh(new THREE.BoxGeometry(1.22, 0.035, 0.08), glow);
    bezel.position.set(0, -0.16, -1.12);
    this.cockpitGroup.add(bezel);

    const leftConsole = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.18, 0.7), consoleMat);
    leftConsole.position.set(-0.72, -0.22, -0.55);
    leftConsole.rotation.z = 0.18;
    this.cockpitGroup.add(leftConsole);
    const rightConsole = leftConsole.clone();
    rightConsole.position.x = 0.72;
    rightConsole.rotation.z = -0.18;
    this.cockpitGroup.add(rightConsole);

    for (let i = 0; i < 5; i++) {
      const btn = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.02, 0.06), i % 2 === 0 ? glow : amber);
      btn.position.set(-0.42 + i * 0.21, -0.18, -1.05);
      this.cockpitGroup.add(btn);
    }

    const holoL = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.015, 0.16), glow);
    holoL.position.set(-0.72, -0.1, -0.72);
    this.cockpitGroup.add(holoL);
    const holoR = holoL.clone();
    holoR.position.x = 0.72;
    this.cockpitGroup.add(holoR);

    const seatHint = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.08, 0.4), consoleMat);
    seatHint.position.set(0, -0.55, 0.15);
    this.cockpitGroup.add(seatHint);
  }
}
