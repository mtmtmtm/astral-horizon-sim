import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { SoundEngine } from '../audio/SoundEngine.ts';
import { GALAXY_CONSTANTS } from '../core/constants.ts';
import { getQualityProfile, type QualityProfile } from '../core/device.ts';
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
import { TouchControls } from '../ui/TouchControls.ts';

const CAMERA_MODES: readonly CameraMode[] = ['CHASE', 'COCKPIT', 'ORBITAL'];

const BASE_FOV = 62;
const BASE_BLOOM_STRENGTH = 0.55;

export class GameEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly quality: QualityProfile;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly composer: EffectComposer | null;
  private readonly bloomPass: UnrealBloomPass | null;
  private readonly renderTarget: THREE.WebGLRenderTarget | null;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;

  private readonly flight: FlightController;
  private readonly planetRenderer: PlanetRenderer;
  private readonly shipRenderer: ShipRenderer;
  private readonly vfxRenderer: SpaceVfxRenderer;
  private readonly sound: SoundEngine;
  private readonly input: InputManager;
  private readonly touchControls: TouchControls;
  private readonly hud: HudManager;
  private readonly galaxyMap: GalaxyMapUI;

  private cameraMode: CameraMode = 'CHASE';
  private galaxyMapOpen = false;
  private touchControlsEnabled: boolean;
  private contextLost = false;
  private elapsedTime = 0;
  private lastFrameMs = 0;
  private rafId = 0;
  private disposed = false;

  // Camera orbit parameters (framed cleanly around the 14m corvette starship)
  private chaseYaw = 0.34;
  private chasePitch = 0.24;
  private chaseDistance = 28;
  private orbitalYaw = 0.65;
  private orbitalPitch = 0.38;
  private orbitalDistance = 5200;

  // Tactile camera impulse shake (decays smoothly on touchdown / warp / thrust)
  private shakeImpulse = 0;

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
  private pendingToggleAutoLand = false;
  private pendingTimeWarpDelta = 0;
  private pendingQuickOrbit = false;

  // Smoothed landing-approach camera framing factor (0 = cruise, 1 = final approach)
  private landingCamBlend = 0;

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
  private readonly tmpShakeEuler = new THREE.Euler();
  private readonly tmpShakeQuat = new THREE.Quaternion();

  constructor(
    canvas: HTMLCanvasElement,
    hudRoot: HTMLElement,
    galaxyMapRoot: HTMLElement
  ) {
    this.canvas = canvas;
    this.quality = getQualityProfile();
    this.touchControlsEnabled = this.quality.isPrimaryTouch;

    const width = window.innerWidth;
    const height = Math.max(1, window.innerHeight);
    const dpr = this.quality.maxDpr;

    // 1. WebGL2 Renderer with logarithmic depth & ACES Filmic tone mapping
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: !this.quality.isMobile,
      powerPreference: 'high-performance',
      logarithmicDepthBuffer: true,
    });
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(width, height);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    // 2. Scene & Floating-Origin Camera (always stays at (0,0,0) in scene space)
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x02050b);

    this.camera = new THREE.PerspectiveCamera(
      BASE_FOV,
      width / height,
      0.15,
      160000
    );
    this.scene.add(this.camera);

    // 3. HDR Half-Float Post-Processing Pipeline (iOS-safe sample count & scaled bloom)
    let composer: EffectComposer | null = null;
    let bloomPass: UnrealBloomPass | null = null;
    let renderTarget: THREE.WebGLRenderTarget | null = null;
    if (this.quality.bloomEnabled) {
      try {
        renderTarget = new THREE.WebGLRenderTarget(
          Math.max(1, Math.floor(width * dpr)),
          Math.max(1, Math.floor(height * dpr)),
          {
            type: THREE.HalfFloatType,
            samples: this.quality.bloomSamples,
          }
        );
        composer = new EffectComposer(this.renderer, renderTarget);
        composer.setPixelRatio(dpr);
        composer.setSize(width, height);

        const renderPass = new RenderPass(this.scene, this.camera);
        const bloomW = Math.max(1, Math.floor(width * this.quality.bloomResolutionScale));
        const bloomH = Math.max(1, Math.floor(height * this.quality.bloomResolutionScale));
        bloomPass = new UnrealBloomPass(
          new THREE.Vector2(bloomW, bloomH),
          BASE_BLOOM_STRENGTH,
          0.48,
          0.95
        );
        const outputPass = new OutputPass();
        composer.addPass(renderPass);
        composer.addPass(bloomPass);
        composer.addPass(outputPass);
      } catch {
        composer?.dispose();
        renderTarget?.dispose();
        composer = null;
        bloomPass = null;
        renderTarget = null;
      }
    }
    this.composer = composer;
    this.bloomPass = bloomPass;
    this.renderTarget = renderTarget;

    // 4. Simulation & Render Subsystems (PlanetRenderer owns dynamic sun/sky lighting)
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

    // 5. Audio, Input & Virtual Touch Flight Deck
    this.sound = new SoundEngine();
    this.input = new InputManager(canvas, {
      onUserGesture: () => this.sound.unlock(),
    });

    this.touchControls = new TouchControls({
      onUserGesture: () => this.sound.unlock(),
    });
    this.touchControls.setVisible(this.touchControlsEnabled);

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
      onToggleAutoLand: () => {
        this.pendingToggleAutoLand = true;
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
      onToggleTouchControls: () => {
        this.setTouchControlsEnabled(!this.touchControlsEnabled);
      },
    });
    this.hud.setTouchMode(this.touchControlsEnabled);
    hudRoot.appendChild(this.touchControls.element);

    this.galaxyMap = new GalaxyMapUI(galaxyMapRoot, GALAXY_WORLDS, {
      onClose: () => this.setGalaxyMapOpen(false),
      onJumpToPlanet: (planetId) => this.handleJumpRequest(planetId, false),
      onQuickOrbitAndJump: (planetId) => this.handleJumpRequest(planetId, true),
    });

    window.addEventListener('resize', this.onResize);
    window.addEventListener('orientationchange', this.onResize);
    canvas.addEventListener('webglcontextlost', this.onContextLost, false);
    canvas.addEventListener('webglcontextrestored', this.onContextRestored, false);

    this.showStatus(
      this.touchControlsEnabled
        ? 'Aurelia Prime · Launchpad Alpha — Hold VTOL LIFT to take off'
        : 'Aurelia Prime · Launchpad Alpha — Hold SPACE to lift off'
    );
  }

  public start(): void {
    this.lastFrameMs = performance.now();
    this.rafId = requestAnimationFrame(this.loop);
  }

  public dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('orientationchange', this.onResize);
    this.canvas.removeEventListener('webglcontextlost', this.onContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onContextRestored);
    this.input.dispose();
    this.touchControls.dispose();
    this.hud.dispose();
    this.galaxyMap.dispose();
    this.planetRenderer.dispose();
    this.shipRenderer.dispose();
    this.vfxRenderer.dispose();
    this.sound.dispose();
    this.composer?.dispose();
    this.renderTarget?.dispose();
    this.renderer.dispose();
  }

  private onContextLost = (event: Event): void => {
    event.preventDefault();
    this.contextLost = true;
  };

  private onContextRestored = (): void => {
    this.contextLost = false;
    this.onResize();
  };

  private onResize = (): void => {
    const w = window.innerWidth;
    const h = Math.max(1, window.innerHeight);
    const dpr = Math.min(window.devicePixelRatio || 1, this.quality.maxDpr);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h);
    if (this.composer) {
      this.composer.setPixelRatio(dpr);
      this.composer.setSize(w, h);
    }
    if (this.bloomPass) {
      this.bloomPass.setSize(
        Math.max(1, Math.floor(w * this.quality.bloomResolutionScale)),
        Math.max(1, Math.floor(h * this.quality.bloomResolutionScale))
      );
    }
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

  private setTouchControlsEnabled(enabled: boolean): void {
    this.touchControlsEnabled = enabled;
    this.hud.setTouchMode(enabled);
    this.touchControls.setVisible(enabled && !this.galaxyMapOpen);
    this.showStatus(enabled ? 'Touch flight controls enabled' : 'Touch flight controls hidden', 2.4);
  }

  private setGalaxyMapOpen(open: boolean): void {
    if (this.galaxyMapOpen === open) return;
    this.galaxyMapOpen = open;
    this.touchControls.setVisible(this.touchControlsEnabled && !open);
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
      this.shakeImpulse = Math.max(this.shakeImpulse, 0.35);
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

  private mergeInputs(base: FlightInput): FlightInput {
    const touch = this.touchControls.consumeState();
    const clampAxis = (v: number) => Math.max(-1, Math.min(1, v));

    const merged: FlightInput = {
      ...base,
      pitch: clampAxis(base.pitch + touch.pitch),
      yaw: clampAxis(base.yaw + touch.yaw),
      roll: clampAxis(base.roll + touch.roll),
      setThrottle: base.setThrottle ?? touch.setThrottle,
      vtolBoost: base.vtolBoost || touch.vtolBoost,
      vtolDescend: base.vtolDescend || touch.vtolDescend,
      setSAS: this.pendingSAS ?? base.setSAS,
      toggleGear: base.toggleGear || this.pendingToggleGear,
      toggleHoverAssist: base.toggleHoverAssist || this.pendingToggleHover,
      toggleAutoLand: base.toggleAutoLand || this.pendingToggleAutoLand,
      timeWarpDelta: base.timeWarpDelta + this.pendingTimeWarpDelta,
      quickOrbitAssist: base.quickOrbitAssist || this.pendingQuickOrbit,
    };
    this.pendingSAS = null;
    this.pendingToggleGear = false;
    this.pendingToggleHover = false;
    this.pendingToggleAutoLand = false;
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
            14,
            260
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
      // First-person starship command bridge seat
      this.cameraWorldPos.x =
        ship.position.x + this.tmpForward.x * 1.9 + this.tmpUp.x * 1.15;
      this.cameraWorldPos.y =
        ship.position.y + this.tmpForward.y * 1.9 + this.tmpUp.y * 1.15;
      this.cameraWorldPos.z =
        ship.position.z + this.tmpForward.z * 1.9 + this.tmpUp.z * 1.15;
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
      // CHASE camera: anchored behind the starship, respecting planet up near ground
      const groundBlend =
        jump.tunnelIntensity > 0.05
          ? 0
          : THREE.MathUtils.clamp(1 - ship.altitudeAGL / 450, 0, 1);

      const basisUp = this.tmpUp
        .clone()
        .lerp(this.tmpRadial, groundBlend * 0.75)
        .normalize();
      const basisBack = this.tmpForward.clone().negate();
      let basisRight = new THREE.Vector3().crossVectors(basisUp, basisBack);
      if (basisRight.lengthSq() < 1e-5) {
        basisRight.copy(this.tmpRight);
      } else {
        basisRight.normalize();
      }
      const orthoBack = new THREE.Vector3()
        .crossVectors(basisRight, basisUp)
        .normalize();

      const descendingNearGround =
        planet.landable &&
        !ship.landed &&
        jump.tunnelIntensity < 0.05 &&
        ((ship.altitudeAGL < 190 && ship.verticalSpeed < -0.8) || ship.autoLandAssist);
      const targetLandCam = descendingNearGround ? 1 : 0;
      this.landingCamBlend += (targetLandCam - this.landingCamBlend) * Math.min(1, 2.5 * dt);

      const effectivePitch = THREE.MathUtils.clamp(
        this.chasePitch + this.landingCamBlend * 0.22,
        -1.25,
        1.25
      );
      const cosP = Math.cos(effectivePitch);
      const sinP = Math.sin(effectivePitch);
      const sinY = Math.sin(this.chaseYaw);
      const cosY = Math.cos(this.chaseYaw);

      const jumpPullback = jump.tunnelIntensity * 9;
      const dist = this.chaseDistance + jumpPullback + this.landingCamBlend * 6;

      this.tmpOffset
        .set(0, 0, 0)
        .addScaledVector(orthoBack, dist * cosP * cosY)
        .addScaledVector(basisRight, dist * cosP * sinY)
        .addScaledVector(basisUp, dist * sinP + 2.6 + this.landingCamBlend * 2.2);

      const desiredX = ship.position.x + this.tmpOffset.x;
      const desiredY = ship.position.y + this.tmpOffset.y;
      const desiredZ = ship.position.z + this.tmpOffset.z;

      const blend = this.cameraInitialized ? 1 - Math.exp(-10 * dt) : 1;
      this.cameraWorldPos.x += (desiredX - this.cameraWorldPos.x) * blend;
      this.cameraWorldPos.y += (desiredY - this.cameraWorldPos.y) * blend;
      this.cameraWorldPos.z += (desiredZ - this.cameraWorldPos.z) * blend;
      this.cameraInitialized = true;

      // Look slightly downward toward ground reticle during final approach
      const lookDrop = this.landingCamBlend * 3.8;
      const lookX =
        ship.position.x + this.tmpForward.x * 3.5 - basisUp.x * lookDrop - this.cameraWorldPos.x;
      const lookY =
        ship.position.y + this.tmpForward.y * 3.5 - basisUp.y * lookDrop - this.cameraWorldPos.y;
      const lookZ =
        ship.position.z + this.tmpForward.z * 3.5 - basisUp.z * lookDrop - this.cameraWorldPos.z;
      this.tmpTarget.set(lookX, lookY, lookZ);
      this.tmpLookMat.lookAt(new THREE.Vector3(0, 0, 0), this.tmpTarget, basisUp);
      this.tmpCamQuat.setFromRotationMatrix(this.tmpLookMat);
      this.camera.quaternion.slerp(
        this.tmpCamQuat,
        Math.min(1, 1 - Math.exp(-14 * dt))
      );
    }

    // Subtle tactile camera micro-shake on thrust, reentry heat, jump, or touchdown
    this.shakeImpulse = Math.max(0, this.shakeImpulse - dt * 1.8);
    if (this.cameraMode !== 'ORBITAL') {
      const continuousShake =
        ship.reentryHeat * 0.008 +
        jump.tunnelIntensity * 0.006 +
        (ship.throttle * 0.0014 + ship.vtolThrottle * 0.0012);
      const shakeMag = continuousShake + this.shakeImpulse * 0.014;
      if (shakeMag > 0.0002) {
        const t = this.elapsedTime;
        this.tmpShakeEuler.set(
          Math.sin(t * 43.1) * shakeMag,
          Math.cos(t * 37.7) * shakeMag,
          Math.sin(t * 29.3) * shakeMag * 0.65
        );
        this.tmpShakeQuat.setFromEuler(this.tmpShakeEuler);
        this.camera.quaternion.multiply(this.tmpShakeQuat);
      }
    }

    // Floating-origin invariant: Three.js camera always sits at origin
    this.camera.position.set(0, 0, 0);

    // Dynamic hyperspace FOV stretch & HDR bloom boost
    const targetFov = BASE_FOV + jump.tunnelIntensity * 24 + ship.throttle * 3.0;
    if (Math.abs(this.camera.fov - targetFov) > 0.05) {
      this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, 8 * dt);
      this.camera.updateProjectionMatrix();
    }
    if (this.bloomPass) {
      this.bloomPass.strength =
        BASE_BLOOM_STRENGTH + jump.tunnelIntensity * 0.35 + ship.reentryHeat * 0.18;
    }
  }

  private loop = (nowMs: number): void => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.loop);
    if (this.contextLost) return;

    const dt = Math.min(0.05, Math.max(0.001, (nowMs - this.lastFrameMs) / 1000));
    this.lastFrameMs = nowMs;
    this.elapsedTime += dt;

    // 1. Gather keyboard + touch + HUD button inputs
    const rawInput = this.input.consumeFrameInput(this.galaxyMapOpen);
    if (rawInput.toggleGalaxyMap) {
      this.setGalaxyMapOpen(!this.galaxyMapOpen);
    }
    if (!this.galaxyMapOpen && rawInput.cycleCamera) {
      this.cycleCamera();
    }

    const input = this.mergeInputs(rawInput);

    // Track gear & auto-land toggles for audio cues
    const prevState = this.flight.getShipState();
    const prevGear = prevState.gearDeployed;
    const prevAutoLand = prevState.autoLandAssist;

    // 2. Step orbital & flight physics
    const stepRes = this.flight.step(dt, input);
    const ship = this.flight.getShipState();
    const planet = this.flight.getPlanet();
    const jump = this.flight.getJumpState();

    // Sync touch throttle slider indicator with physics state (e.g. auto-cut on landing)
    this.touchControls.syncThrottle(ship.throttle);

    if (ship.gearDeployed !== prevGear) {
      this.sound.playGearToggle(ship.gearDeployed);
    }
    if (ship.autoLandAssist !== prevAutoLand && !stepRes.justLanded) {
      this.sound.playAssistToggle(ship.autoLandAssist);
    }
    if (stepRes.justLanded) {
      this.sound.playTouchdown(stepRes.touchdownSpeed, ship.landingScore);
      this.shakeImpulse = Math.min(1, 0.25 + stepRes.touchdownSpeed / 12);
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
      this.shakeImpulse = 0.45;
      this.showStatus(
        `Arrived in capture orbit around ${arrived.name} (${arrived.designation})`,
        5.0
      );
    }

    // 4. Update camera (floating origin)
    this.updateCamera(dt);

    // 5. Update 3D Renderers (passing jump state so the starship jump ring spins & flares!)
    const orbitPath = this.flight.getOrbitPath(180);
    this.planetRenderer.update(ship.position, this.cameraWorldPos, this.elapsedTime, dt);
    this.shipRenderer.update(
      ship,
      this.cameraWorldPos,
      this.cameraMode,
      this.elapsedTime,
      jump
    );
    this.vfxRenderer.update(
      planet,
      ship,
      orbitPath,
      jump,
      this.cameraWorldPos,
      this.cameraMode,
      this.elapsedTime
    );

    // 6. Render HDR WebGL frame (with graceful non-bloom fallback)
    if (this.composer) {
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }

    // 7. Update WebAudio & HUD / Galaxy Map UI
    this.sound.update(ship, jump);
    const snapshot = this.buildSnapshot();
    this.hud.update(snapshot);
    if (this.galaxyMapOpen) {
      this.galaxyMap.update(snapshot);
    }
  };
}
