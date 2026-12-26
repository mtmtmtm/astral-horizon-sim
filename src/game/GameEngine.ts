import * as THREE from 'three';
import { SoundEngine } from '../audio/SoundEngine.ts';
import { GALAXY_CONSTANTS } from '../core/constants.ts';
import type {
  CameraMode,
  FlightInput,
  GameSnapshot,
  SASMode,
  Vec3,
} from '../core/types.ts';
import { GALAXY_WORLDS, getPlanetById } from '../data/galaxy.ts';
import { FlightController } from '../physics/flightController.ts';
import { PlanetRenderer } from '../render/PlanetRenderer.ts';
import { ShipRenderer } from '../render/ShipRenderer.ts';
import { SpaceVfxRenderer } from '../render/SpaceVfxRenderer.ts';
import { GalaxyMapUI } from '../ui/GalaxyMapUI.ts';
import { HudManager } from '../ui/HudManager.ts';
import { InputManager } from '../ui/InputManager.ts';

const CAMERA_MODES: readonly CameraMode[] = ['CHASE', 'COCKPIT', 'ORBITAL'];

const BASE_FOV = 62;

export class GameEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;

  private readonly flight: FlightController;
  private readonly planetRenderer: PlanetRenderer;
  private readonly shipRenderer: ShipRenderer;
  private readonly vfxRenderer: SpaceVfxRenderer;
  private readonly sound: SoundEngine;
  private readonly input: InputManager;
  private readonly hud: HudManager;
  private readonly galaxyMap: GalaxyMapUI;

  private cameraMode: CameraMode = 'CHASE';
  private galaxyMapOpen = false;
  private elapsedTime = 0;
  private lastFrameMs = 0;
  private rafId = 0;
  private disposed = false;

  // Camera orbit parameters
  private chaseYaw = 0;
  private chasePitch = 0.24;
  private chaseDistance = 24;
  private orbitalYaw = 0.65;
  private orbitalPitch = 0.38;
  private orbitalDistance = 5200;

  // Smoothed camera world state
  private readonly cameraWorldPos: Vec3 = { x: 0, y: 0, z: 0 };
  private cameraInitialized = false;

  // Transient UI status message
  private statusMessage: string | null = null;
  private statusTimeoutAt = 0;

  // Pending actions queued by HUD / Galaxy Map buttons
  private pendingSAS: SASMode | null = null;
  private pendingToggleGear = false;
  private pendingToggleHover = false;
  private pendingTimeWarpDelta = 0;
  private pendingQuickOrbit = false;

  // Reusable Three.js scratch vectors
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpForward = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpRadial = new THREE.Vector3();
  private readonly tmpOffset = new THREE.Vector3();
  private readonly tmpTarget = new THREE.Vector3();
  private readonly tmpLookMat = new THREE.Matrix4();
  private readonly tmpCamQuat = new THREE.Quaternion();

  constructor(
    canvas: HTMLCanvasElement,
    hudRoot: HTMLElement,
    galaxyMapRoot: HTMLElement
  ) {
    this.canvas = canvas;

    // 1. WebGL2 Renderer with logarithmic depth for seamless surface-to-orbit precision
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
      logarithmicDepthBuffer: true,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    // 2. Scene & Floating-Origin Camera (always stays at (0,0,0) in scene space)
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x02050b);

    this.camera = new THREE.PerspectiveCamera(
      BASE_FOV,
      window.innerWidth / Math.max(1, window.innerHeight),
      0.15,
      160000
    );
    this.scene.add(this.camera);

    // 3. Simulation & Render Subsystems (PlanetRenderer owns dynamic sun/sky lighting)
    const homeworld = getPlanetById(GALAXY_CONSTANTS.HOMEWORLD_ID);
    this.flight = new FlightController(homeworld);
    this.orbitalDistance = homeworld.radius * 2.35;

    this.planetRenderer = new PlanetRenderer(homeworld);
    this.scene.add(this.planetRenderer.group);

    this.shipRenderer = new ShipRenderer();
    this.scene.add(this.shipRenderer.group);
    this.camera.add(this.shipRenderer.cockpitGroup);

    this.vfxRenderer = new SpaceVfxRenderer();
    this.vfxRenderer.setPlanet(homeworld);
    this.scene.add(this.vfxRenderer.group);

    // 5. Audio & Input
    this.sound = new SoundEngine();
    this.input = new InputManager(canvas, {
      onUserGesture: () => this.sound.unlock(),
    });

    // 6. HUD & Galaxy Atlas UI
    this.hud = new HudManager(hudRoot, {
      onToggleGalaxyMap: () => this.setGalaxyMapOpen(!this.galaxyMapOpen),
      onCycleCamera: () => this.cycleCamera(),
      onSetSAS: (mode) => {
        this.pendingSAS = mode;
      },
      onToggleGear: () => {
        this.pendingToggleGear = true;
      },
      onToggleHover: () => {
        this.pendingToggleHover = true;
      },
      onSetTimeWarpDelta: (delta) => {
        this.pendingTimeWarpDelta += delta;
      },
      onQuickOrbit: () => {
        this.pendingQuickOrbit = true;
      },
      onResetSurface: () => {
        this.flight.resetToSurface();
        this.cameraInitialized = false;
        this.showStatus('Returned to Launchpad Alpha');
      },
      onToggleMute: () => {
        this.sound.unlock();
        const muted = this.sound.toggleMute();
        this.showStatus(muted ? 'Audio muted' : 'Audio enabled');
      },
    });

    this.galaxyMap = new GalaxyMapUI(galaxyMapRoot, GALAXY_WORLDS, {
      onClose: () => this.setGalaxyMapOpen(false),
      onJumpToPlanet: (planetId) => this.handleJumpRequest(planetId, false),
      onQuickOrbitAndJump: (planetId) => this.handleJumpRequest(planetId, true),
    });

    window.addEventListener('resize', this.onResize);
    this.showStatus('Aurelia Prime · Launchpad Alpha — Hold SPACE to lift off');
  }

  public start(): void {
    this.lastFrameMs = performance.now();
    this.rafId = requestAnimationFrame(this.loop);
  }

  public dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.onResize);
    this.input.dispose();
    this.hud.dispose();
    this.galaxyMap.dispose();
    this.planetRenderer.dispose();
    this.shipRenderer.dispose();
    this.vfxRenderer.dispose();
    this.sound.dispose();
    this.renderer.dispose();
  }

  private onResize = (): void => {
    const w = window.innerWidth;
    const h = Math.max(1, window.innerHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  };

  private showStatus(msg: string, durationSec = 4.2): void {
    this.statusMessage = msg;
    this.statusTimeoutAt = this.elapsedTime + durationSec;
  }

  private cycleCamera(): void {
    const idx = CAMERA_MODES.indexOf(this.cameraMode);
    this.cameraMode = CAMERA_MODES[(idx + 1) % CAMERA_MODES.length];
    this.showStatus(`Camera: ${this.cameraMode}`, 2.2);
  }

  private setGalaxyMapOpen(open: boolean): void {
    if (this.galaxyMapOpen === open) return;
    this.galaxyMapOpen = open;
    this.galaxyMap.setOpen(open, this.buildSnapshot());
  }

  private handleJumpRequest(planetId: string, autoOrbitFirst: boolean): void {
    this.sound.unlock();
    if (autoOrbitFirst) {
      const check = this.flight.canInitiateJump(planetId);
      if (!check.ok && check.reason && !check.reason.toLowerCase().includes('already')) {
        this.flight.insertIntoQuickOrbit();
        this.cameraInitialized = false;
      }
    }
    const res = this.flight.initiateJump(planetId);
    if (res.ok) {
      const target = getPlanetById(planetId);
      this.setGalaxyMapOpen(false);
      this.showStatus(`Spooling Jump Drive → ${target.name}`, 4.5);
    } else if (res.reason) {
      this.showStatus(res.reason, 3.8);
    }
  }

  private buildSnapshot(): GameSnapshot {
    const activeStatus =
      this.statusMessage && this.elapsedTime < this.statusTimeoutAt
        ? this.statusMessage
        : null;
    return {
      planet: this.flight.getPlanet(),
      ship: this.flight.getShipState(),
      orbit: this.flight.getOrbitElements(),
      jump: this.flight.getJumpState(),
      cameraMode: this.cameraMode,
      timeWarp: this.flight.getTimeWarp(),
      galaxyMapOpen: this.galaxyMapOpen,
      audioMuted: this.sound.isMuted(),
      statusMessage: activeStatus,
      elapsedTime: this.elapsedTime,
    };
  }

  private mergePendingHudInput(base: FlightInput): FlightInput {
    const merged: FlightInput = {
      ...base,
      setSAS: this.pendingSAS ?? base.setSAS,
      toggleGear: base.toggleGear || this.pendingToggleGear,
      toggleHoverAssist: base.toggleHoverAssist || this.pendingToggleHover,
      timeWarpDelta: base.timeWarpDelta + this.pendingTimeWarpDelta,
      quickOrbitAssist: base.quickOrbitAssist || this.pendingQuickOrbit,
    };
    this.pendingSAS = null;
    this.pendingToggleGear = false;
    this.pendingToggleHover = false;
    this.pendingTimeWarpDelta = 0;
    this.pendingQuickOrbit = false;
    return merged;
  }

  private updateCamera(dt: number): void {
    const planet = this.flight.getPlanet();
    const ship = this.flight.getShipState();
    const jump = this.flight.getJumpState();
    const orbitDelta = this.input.consumeCameraOrbitDelta();

    if (!this.galaxyMapOpen) {
      if (this.cameraMode === 'CHASE') {
        this.chaseYaw -= orbitDelta.dx * 0.0055;
        this.chasePitch = THREE.MathUtils.clamp(
          this.chasePitch + orbitDelta.dy * 0.0045,
          -1.25,
          1.25
        );
        if (orbitDelta.zoomDelta !== 0) {
          this.chaseDistance = THREE.MathUtils.clamp(
            this.chaseDistance * Math.pow(1.14, orbitDelta.zoomDelta),
            12,
            240
          );
        }
      } else if (this.cameraMode === 'ORBITAL') {
        this.orbitalYaw -= orbitDelta.dx * 0.0055;
        this.orbitalPitch = THREE.MathUtils.clamp(
          this.orbitalPitch + orbitDelta.dy * 0.0045,
          -1.42,
          1.42
        );
        if (orbitDelta.zoomDelta !== 0) {
          this.orbitalDistance = THREE.MathUtils.clamp(
            this.orbitalDistance * Math.pow(1.16, orbitDelta.zoomDelta),
            planet.radius * 0.45,
            planet.radius * 8.5
          );
        }
      }
    }

    this.tmpQuat.set(
      ship.orientation.x,
      ship.orientation.y,
      ship.orientation.z,
      ship.orientation.w
    );
    this.tmpForward.set(0, 0, -1).applyQuaternion(this.tmpQuat).normalize();
    this.tmpUp.set(0, 1, 0).applyQuaternion(this.tmpQuat).normalize();
    this.tmpRight.set(1, 0, 0).applyQuaternion(this.tmpQuat).normalize();

    const rLen = Math.hypot(ship.position.x, ship.position.y, ship.position.z) || 1;
    this.tmpRadial.set(
      ship.position.x / rLen,
      ship.position.y / rLen,
      ship.position.z / rLen
    );

    if (this.cameraMode === 'COCKPIT') {
      // First-person cockpit seat inside ship nose canopy
      this.cameraWorldPos.x =
        ship.position.x + this.tmpForward.x * 1.45 + this.tmpUp.x * 0.78;
      this.cameraWorldPos.y =
        ship.position.y + this.tmpForward.y * 1.45 + this.tmpUp.y * 0.78;
      this.cameraWorldPos.z =
        ship.position.z + this.tmpForward.z * 1.45 + this.tmpUp.z * 0.78;
      this.camera.quaternion.copy(this.tmpQuat);
      this.cameraInitialized = true;
    } else if (this.cameraMode === 'ORBITAL') {
      // Planet-centered orbital overview showing the entire trajectory ring
      const cosP = Math.cos(this.orbitalPitch);
      const sinP = Math.sin(this.orbitalPitch);
      const sinY = Math.sin(this.orbitalYaw);
      const cosY = Math.cos(this.orbitalYaw);

      const desiredX = this.orbitalDistance * cosP * sinY;
      const desiredY = this.orbitalDistance * sinP;
      const desiredZ = this.orbitalDistance * cosP * cosY;

      const blend = this.cameraInitialized ? 1 - Math.exp(-8 * dt) : 1;
      this.cameraWorldPos.x += (desiredX - this.cameraWorldPos.x) * blend;
      this.cameraWorldPos.y += (desiredY - this.cameraWorldPos.y) * blend;
      this.cameraWorldPos.z += (desiredZ - this.cameraWorldPos.z) * blend;
      this.cameraInitialized = true;

      // Look from cameraWorldPos toward planet center (0,0,0) -> direction is -cameraWorldPos
      this.tmpTarget.set(
        -this.cameraWorldPos.x,
        -this.cameraWorldPos.y,
        -this.cameraWorldPos.z
      );
      this.tmpLookMat.lookAt(
        new THREE.Vector3(0, 0, 0),
        this.tmpTarget,
        new THREE.Vector3(0, 1, 0)
      );
      this.camera.quaternion.setFromRotationMatrix(this.tmpLookMat);
    } else {
      // CHASE camera: anchored behind the starship, smoothly respecting planet up near ground
      const groundBlend =
        jump.tunnelIntensity > 0.05
          ? 0
          : THREE.MathUtils.clamp(1 - ship.altitudeAGL / 450, 0, 1);

      const basisUp = this.tmpUp
        .clone()
        .lerp(this.tmpRadial, groundBlend * 0.75)
        .normalize();
      const basisBack = this.tmpForward.clone().negate();
      // Orthogonalize right/back around basisUp
      let basisRight = new THREE.Vector3().crossVectors(basisUp, basisBack);
      if (basisRight.lengthSq() < 1e-5) {
        basisRight.copy(this.tmpRight);
      } else {
        basisRight.normalize();
      }
      const orthoBack = new THREE.Vector3()
        .crossVectors(basisRight, basisUp)
        .normalize();

      const cosP = Math.cos(this.chasePitch);
      const sinP = Math.sin(this.chasePitch);
      const sinY = Math.sin(this.chaseYaw);
      const cosY = Math.cos(this.chaseYaw);

      const jumpPullback = jump.tunnelIntensity * 8;
      const dist = this.chaseDistance + jumpPullback;

      this.tmpOffset
        .set(0, 0, 0)
        .addScaledVector(orthoBack, dist * cosP * cosY)
        .addScaledVector(basisRight, dist * cosP * sinY)
        .addScaledVector(basisUp, dist * sinP + 2.2);

      const desiredX = ship.position.x + this.tmpOffset.x;
      const desiredY = ship.position.y + this.tmpOffset.y;
      const desiredZ = ship.position.z + this.tmpOffset.z;

      const blend = this.cameraInitialized ? 1 - Math.exp(-10 * dt) : 1;
      this.cameraWorldPos.x += (desiredX - this.cameraWorldPos.x) * blend;
      this.cameraWorldPos.y += (desiredY - this.cameraWorldPos.y) * blend;
      this.cameraWorldPos.z += (desiredZ - this.cameraWorldPos.z) * blend;
      this.cameraInitialized = true;

      // Look slightly ahead of ship center for cinematic framing
      const lookX =
        ship.position.x + this.tmpForward.x * 3.5 - this.cameraWorldPos.x;
      const lookY =
        ship.position.y + this.tmpForward.y * 3.5 - this.cameraWorldPos.y;
      const lookZ =
        ship.position.z + this.tmpForward.z * 3.5 - this.cameraWorldPos.z;
      this.tmpTarget.set(lookX, lookY, lookZ);
      this.tmpLookMat.lookAt(new THREE.Vector3(0, 0, 0), this.tmpTarget, basisUp);
      this.tmpCamQuat.setFromRotationMatrix(this.tmpLookMat);
      this.camera.quaternion.slerp(this.tmpCamQuat, Math.min(1, 1 - Math.exp(-14 * dt)));
    }

    // Floating-origin invariant: Three.js camera always sits at origin
    this.camera.position.set(0, 0, 0);

    // Dynamic hyperspace FOV stretch
    const targetFov = BASE_FOV + jump.tunnelIntensity * 24 + ship.throttle * 2.5;
    if (Math.abs(this.camera.fov - targetFov) > 0.05) {
      this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, 8 * dt);
      this.camera.updateProjectionMatrix();
    }
  }

  private loop = (nowMs: number): void => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.loop);

    const dt = Math.min(0.05, Math.max(0.001, (nowMs - this.lastFrameMs) / 1000));
    this.lastFrameMs = nowMs;
    this.elapsedTime += dt;

    // 1. Gather keyboard + HUD button inputs
    const rawInput = this.input.consumeFrameInput(this.galaxyMapOpen);
    if (rawInput.toggleGalaxyMap) {
      this.setGalaxyMapOpen(!this.galaxyMapOpen);
    }
    if (!this.galaxyMapOpen && rawInput.cycleCamera) {
      this.cycleCamera();
    }

    const input = this.mergePendingHudInput(rawInput);

    // Track gear toggle for audio cue
    const prevGear = this.flight.getShipState().gearDeployed;

    // 2. Step orbital & flight physics
    const stepRes = this.flight.step(dt, input);
    const ship = this.flight.getShipState();
    const planet = this.flight.getPlanet();
    const jump = this.flight.getJumpState();

    if (ship.gearDeployed !== prevGear) {
      this.sound.playGearToggle(ship.gearDeployed);
    }
    if (stepRes.justLanded) {
      this.sound.playTouchdown(stepRes.touchdownSpeed);
    }
    if (stepRes.statusEvent) {
      this.showStatus(stepRes.statusEvent, 4.2);
    }

    // 3. Handle destination planet swap mid-hyperspace jump
    if (stepRes.justArrivedPlanet) {
      const arrived = stepRes.justArrivedPlanet;
      this.planetRenderer.setPlanet(arrived);
      this.vfxRenderer.setPlanet(arrived);
      this.orbitalDistance = arrived.radius * 2.35;
      this.cameraInitialized = false;
      this.showStatus(
        `Arrived in capture orbit around ${arrived.name} (${arrived.designation})`,
        5.0
      );
    }

    // 4. Update camera (floating origin)
    this.updateCamera(dt);

    // 5. Update 3D Renderers
    const orbitPath = this.flight.getOrbitPath(180);
    this.planetRenderer.update(ship.position, this.cameraWorldPos, this.elapsedTime, dt);
    this.shipRenderer.update(ship, this.cameraWorldPos, this.cameraMode, this.elapsedTime);
    this.vfxRenderer.update(
      planet,
      ship,
      orbitPath,
      jump,
      this.cameraWorldPos,
      this.cameraMode,
      this.elapsedTime
    );

    // 6. Render WebGL frame
    this.renderer.render(this.scene, this.camera);

    // 7. Update WebAudio & HUD / Galaxy Map UI
    this.sound.update(ship, jump);
    const snapshot = this.buildSnapshot();
    this.hud.update(snapshot);
    if (this.galaxyMapOpen) {
      this.galaxyMap.update(snapshot);
    }
  };
}
