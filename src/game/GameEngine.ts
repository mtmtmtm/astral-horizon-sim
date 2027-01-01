import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { SoundEngine } from '../audio/SoundEngine.ts';
import {
  BLOCK_GRID,
  cellKey,
  cloneBlueprint,
  isWithinBuildBounds,
  loadSavedBlueprint,
  placeBlockOnBlueprint,
  removeBlockFromBlueprint,
  saveBlueprint,
  type BlockShipBlueprint,
} from '../core/blockShip.ts';
import { GALAXY_CONSTANTS } from '../core/constants.ts';
import { getQualityProfile, type QualityProfile } from '../core/device.ts';
import type {
  CameraMode,
  FlightInput,
  GameSnapshot,
  JumpState,
  OrbitPathSample,
  SASMode,
  ShipState,
  Vec3,
} from '../core/types.ts';
import { GALAXY_WORLDS, getPlanetById, getSystemForPlanet } from '../data/galaxy.ts';
import { FlightController } from '../physics/flightController.ts';
import { HangarBayRenderer, type HangarGhostState } from '../render/HangarBayRenderer.ts';
import { AureliaFlightPass } from '../render/AureliaFlightPass.ts';
import { PlanetRenderer } from '../render/PlanetRenderer.ts';
import { ShipRenderer } from '../render/ShipRenderer.ts';
import { SpaceVfxRenderer } from '../render/SpaceVfxRenderer.ts';
import { StationAndNpcRenderer } from '../render/StationAndNpcRenderer.ts';
import { GalaxyMapUI } from '../ui/GalaxyMapUI.ts';
import {
  defaultBuildToolState,
  defaultTestbenchState,
  HangarUI,
  type HangarBuildToolState,
  type HangarCameraPreset,
  type HangarTestbenchState,
} from '../ui/HangarUI.ts';
import { HudManager } from '../ui/HudManager.ts';
import { InputManager } from '../ui/InputManager.ts';
import { TouchControls } from '../ui/TouchControls.ts';
import { MissionManager } from './MissionManager.ts';

const CAMERA_MODES: readonly CameraMode[] = ['CHASE', 'COCKPIT', 'ORBITAL'];

const BASE_FOV = 62;
// Bloom sees linear HDR before OutputPass. Keep its gain fixed even at peak heat
// and warp, where the effects already animate their own radiance and coverage.
const BLOOM_STRENGTH = 0.22;
const BLOOM_RADIUS = 0.2;
const BLOOM_THRESHOLD = 1.35;

export class GameEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly quality: QualityProfile;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly flightPass = new AureliaFlightPass();
  private readonly composer: EffectComposer | null;
  private readonly bloomPass: UnrealBloomPass | null;
  private readonly renderTarget: THREE.WebGLRenderTarget | null;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;

  private readonly flight: FlightController;
  private readonly missionManager: MissionManager;
  private readonly planetRenderer: PlanetRenderer;
  private readonly shipRenderer: ShipRenderer;
  private readonly hangarBay: HangarBayRenderer;
  private readonly stationRenderer: StationAndNpcRenderer;
  private readonly vfxRenderer: SpaceVfxRenderer;
  private readonly sound: SoundEngine;
  private readonly input: InputManager;
  private readonly touchControls: TouchControls;
  private readonly hud: HudManager;
  private readonly galaxyMap: GalaxyMapUI;
  private readonly hangarUI: HangarUI;

  private activeBlueprint: BlockShipBlueprint;
  private draftBlueprint: BlockShipBlueprint;
  private readonly hangarUndoStack: BlockShipBlueprint[] = [];
  private hangarTool: HangarBuildToolState = defaultBuildToolState();
  private hangarPointerNdc: { x: number; y: number } | null = null;
  private hangarPointerDown: { x: number; y: number; button: number } | null = null;
  private hangarHoveredHit: {
    gx: number;
    gy: number;
    gz: number;
    nx: number;
    ny: number;
    nz: number;
    isCommand: boolean;
  } | null = null;
  private cameraMode: CameraMode = 'CHASE';
  private galaxyMapOpen = false;
  private hangarOpen = false;
  private hangarCamPreset: HangarCameraPreset = 'overview';
  private hangarYaw = 2.42;
  private hangarPitch = 0.28;
  private hangarDistance = 26;
  private hangarTargetYaw = 2.42;
  private hangarTargetPitch = 0.28;
  private hangarTargetDistance = 26;
  private readonly hangarFocus = new THREE.Vector3(0, 0.2, -0.5);
  private readonly hangarTargetFocus = new THREE.Vector3(0, 0.2, -0.5);
  private hangarTestbench: HangarTestbenchState = defaultTestbenchState();
  private hangarCycleTime = 0;
  private readonly spaceBgColor = new THREE.Color(0x02050b);
  private readonly hangarBgColor = new THREE.Color(0x0d121a);
  private titleScreenOpen = true;
  private touchControlsEnabled: boolean;
  private contextLost = false;
  private elapsedTime = 0;
  private lastFrameMs = 0;
  private rafId = 0;
  private disposed = false;

  // Chase framing accommodates the full 24 m deployed wingspan.
  private chaseYaw = 0.34;
  private chasePitch = 0.24;
  private chaseDistance = 32;
  private cockpitYaw = 0;
  private cockpitPitch = 0;
  private cockpitTargetYaw = 0;
  private cockpitTargetPitch = 0;
  private cockpitFov = BASE_FOV;
  private orbitalYaw = 0.65;
  private orbitalPitch = 0.38;
  private orbitalDistance = 5200;

  // Ship-relative smoothed chase offset (immune to high-speed orbital/time-warp lag!)
  private readonly smoothedChaseOffset = new THREE.Vector3();
  private readonly cockpitMount = new THREE.Group();
  private readonly tmpCockpitEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly tmpCockpitQuat = new THREE.Quaternion();

  // Tactile camera shake impulses (takeoff blast, landing touchdown, docking clamp, warp)
  private shakeImpulse = 0;
  private landingImpactJolt = 0;

  // Smoothed camera framing factors
  private landingCamBlend = 0;
  private dockedCamBlend = 0;

  // Smoothed camera world state
  private readonly cameraWorldPos: Vec3 = { x: 0, y: 0, z: 0 };
  private cameraInitialized = false;

  // Transient UI status message
  private statusMessage: string | null = null;
  private statusTimeoutAt = 0;

  // Pending actions queued by HUD / Galaxy Map buttons
  private pendingSAS: SASMode | null = null;
  private pendingToggleWings = false;
  private pendingToggleAirbrake = false;
  private pendingToggleGearMode = false;
  private pendingToggleGear = false;
  private pendingToggleSpotlight = false;
  private pendingToggleHover = false;
  private pendingToggleAutoLand = false;
  private pendingToggleDocking = false;
  private pendingTimeWarpDelta = 0;
  private pendingQuickOrbit = false;

  // Latest sampled orbit path + scratch objects for orbital-view right-click picking
  private lastOrbitPath: OrbitPathSample | null = null;
  private readonly raycaster = new THREE.Raycaster();
  private readonly pickNdc = new THREE.Vector2();
  private readonly pickSphere = new THREE.Sphere();
  private readonly pickHit = new THREE.Vector3();
  private readonly pickProjA = new THREE.Vector3();
  private readonly pickProjB = new THREE.Vector3();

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
    this.renderer.shadowMap.enabled = !this.quality.isMobile;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(width, height);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.84;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    // 2. Scene & Floating-Origin Camera (always stays at (0,0,0) in scene space)
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x02050b);

    this.camera = new THREE.PerspectiveCamera(
      BASE_FOV,
      width / height,
      0.2,
      80_000_000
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
            depthTexture: this.quality.isMobile ? null : new THREE.DepthTexture(1, 1),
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
          BLOOM_STRENGTH,
          BLOOM_RADIUS,
          BLOOM_THRESHOLD
        );
        const outputPass = new OutputPass();
        composer.addPass(renderPass);
        if (!this.quality.isMobile) composer.addPass(this.flightPass);
        composer.addPass(bloomPass);
        // addPass resets the pass to full composer resolution, including on mobile.
        bloomPass.setSize(bloomW, bloomH);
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
    this.activeBlueprint = loadSavedBlueprint();
    this.draftBlueprint = cloneBlueprint(this.activeBlueprint);
    this.flight = new FlightController(homeworld);
    this.flight.setBlockBlueprint(this.activeBlueprint);
    this.missionManager = new MissionManager(homeworld);
    this.orbitalDistance = homeworld.radius * 2.35;

    this.planetRenderer = new PlanetRenderer(homeworld);
    this.scene.add(this.planetRenderer.group);

    this.shipRenderer = new ShipRenderer(this.activeBlueprint);
    this.scene.add(this.shipRenderer.group);
    // Mount cockpit in scene space oriented to ship attitude so cockpit freelook turns the pilot's head
    this.cockpitMount.add(this.shipRenderer.cockpitGroup);
    this.scene.add(this.cockpitMount);

    this.hangarBay = new HangarBayRenderer();
    this.scene.add(this.hangarBay.group);

    this.stationRenderer = new StationAndNpcRenderer();
    this.scene.add(this.stationRenderer.group);

    this.vfxRenderer = new SpaceVfxRenderer();
    this.vfxRenderer.setPlanet(homeworld);
    this.scene.add(this.vfxRenderer.group);

    // 5. Audio, Input & Virtual Touch Flight Deck
    this.sound = new SoundEngine();
    this.input = new InputManager(canvas, {
      onUserGesture: () => this.sound.unlock(),
      onToggleSystemMap: () => {
        if (this.titleScreenOpen || this.hangarOpen) return;
        this.sound.unlock();
        this.sound.playUiClick();
        if (this.galaxyMapOpen) {
          this.setGalaxyMapOpen(false);
        } else {
          this.openMapInMode('system');
        }
      },
      onToggleHangar: () => {
        this.sound.unlock();
        this.sound.playUiClick();
        if (this.hangarOpen) {
          this.closeHangar(false);
        } else {
          this.tryOpenHangar();
        }
      },
      onEscapeModal: () => {
        if (this.hangarOpen) {
          this.closeHangar(false);
        }
      },
    });

    this.touchControls = new TouchControls({
      onUserGesture: () => this.sound.unlock(),
    });
    // Hide touch deck while the cinematic title screen is active
    this.touchControls.setVisible(false);

    // 6. HUD & Galaxy Atlas UI
    this.hud = new HudManager(hudRoot, {
      onStartGame: () => this.startGame(),
      onOpenMissionTarget: (planetId) => this.openMissionTarget(planetId),
      onSkipMission: () => {
        this.sound.unlock();
        this.sound.playUiClick();
        this.missionManager.skipCurrentMission(this.flight.getPlanet());
      },
      onToggleGalaxyMap: () => {
        if (this.galaxyMapOpen) this.setGalaxyMapOpen(false);
        else this.openMapInMode('galaxy');
      },
      onOpenSystemMap: () => {
        this.sound.unlock();
        this.sound.playUiClick();
        this.openMapInMode('system');
      },
      onCycleCamera: () => this.cycleCamera(),
      onSetSAS: (mode) => {
        this.sound.unlock();
        this.sound.playUiClick();
        this.pendingSAS = mode;
      },
      onToggleWings: () => { this.pendingToggleWings = true; },
      onToggleAirbrake: () => { this.pendingToggleAirbrake = true; },
      onToggleGearMode: () => { this.pendingToggleGearMode = true; },
      onToggleGear: () => {
        this.pendingToggleGear = true;
      },
      onToggleSpotlight: () => {
        this.sound.unlock();
        this.sound.playUiClick();
        this.pendingToggleSpotlight = true;
      },
      onToggleHover: () => {
        this.pendingToggleHover = true;
      },
      onToggleAutoLand: () => {
        this.pendingToggleAutoLand = true;
      },
      onToggleDocking: () => {
        this.pendingToggleDocking = true;
      },
      onSetTimeWarpDelta: (delta) => {
        this.sound.playUiClick();
        this.pendingTimeWarpDelta += delta;
      },
      onQuickOrbit: () => {
        this.sound.playUiClick();
        this.pendingQuickOrbit = true;
      },
      onUpdateManeuver: (progradeDv, normalDv, radialDv) => {
        this.sound.unlock();
        this.sound.playUiClick();
        this.flight.updateManeuverNode(progradeDv, normalDv, radialDv);
      },
      onExecuteManeuver: () => {
        this.sound.unlock();
        this.sound.playUiClick();
        if (this.flight.executeManeuverNode()) {
          this.showStatus('Executing planned maneuver burn', 3.4);
        }
      },
      onClearManeuver: () => {
        this.sound.unlock();
        this.sound.playUiClick();
        this.flight.clearManeuverNode();
        this.showStatus('Maneuver node cleared', 2.4);
      },
      onAutoLandAtTarget: () => {
        this.sound.unlock();
        this.sound.playUiClick();
        const ship = this.flight.getShipState();
        if (!ship.autoLandAssist) {
          this.pendingToggleAutoLand = true;
        }
        this.showStatus(ship.gearMode === 'WHEELS' ? 'Auto-land · Runway 09' : 'Auto-Land targeting custom LZ', 3.4);
      },
      onClearLandingTarget: () => {
        this.sound.unlock();
        this.sound.playUiClick();
        this.flight.clearLandingTarget();
        this.showStatus('Landing target cleared', 2.4);
      },
      onResetSurface: () => {
        this.sound.playUiClick();
        this.flight.resetToSurface();
        this.cameraInitialized = false;
        this.showStatus(this.flight.getShipState().gearMode === 'WHEELS'
          ? 'Runway 09 · Ready for takeoff' : 'Returned to Launchpad Alpha');
      },
      onToggleMute: () => {
        this.sound.unlock();
        const muted = this.sound.toggleMute();
        this.showStatus(muted ? 'Audio muted' : 'Audio enabled');
      },
      onToggleTouchControls: () => {
        this.setTouchControlsEnabled(!this.touchControlsEnabled);
      },
      onOpenHangar: () => {
        this.sound.unlock();
        this.sound.playUiClick();
        this.tryOpenHangar();
      },
    });
    this.hud.setTouchMode(this.touchControlsEnabled);
    hudRoot.appendChild(this.touchControls.element);

    this.galaxyMap = new GalaxyMapUI(galaxyMapRoot, GALAXY_WORLDS, {
      onClose: () => this.setGalaxyMapOpen(false),
      onJumpToPlanet: (planetId) => this.handleJumpRequest(planetId, false),
      onQuickOrbitAndJump: (planetId) => this.handleJumpRequest(planetId, true),
    });

    this.hangarUI = new HangarUI(galaxyMapRoot, {
      onBlueprintPreview: (blueprint) => {
        this.sound.playUiClick();
        this.pushHangarUndo();
        this.draftBlueprint = cloneBlueprint(blueprint);
        this.shipRenderer.rebuildFromBlueprint(this.draftBlueprint);
        this.hangarUI.syncBlueprint(this.draftBlueprint, this.hangarUndoStack.length > 0);
      },
      onApplyAndClose: (blueprint) => {
        this.sound.playUiClick();
        this.activeBlueprint = cloneBlueprint(blueprint);
        this.draftBlueprint = cloneBlueprint(blueprint);
        saveBlueprint(this.activeBlueprint);
        this.flight.setBlockBlueprint(this.activeBlueprint);
        this.shipRenderer.rebuildFromBlueprint(this.activeBlueprint);
        this.closeHangar(true);
      },
      onCancel: () => {
        this.sound.playUiClick();
        this.closeHangar(false);
      },
      onSelectCameraPreset: (preset) => {
        this.sound.playUiClick();
        this.applyHangarCameraPreset(preset);
      },
      onToolStateChange: (state) => {
        this.hangarTool = state;
      },
      onTestbenchChange: (state) => {
        this.hangarTestbench = state;
      },
      onUndo: () => {
        this.undoHangarEdit();
      },
      onDropTest: () => {
        this.sound.playTouchdown(7.5, 'SOFT TOUCHDOWN');
        this.shipRenderer.triggerTouchdownCompression(9.5);
      },
    });

    window.addEventListener('resize', this.onResize);
    window.addEventListener('orientationchange', this.onResize);
    window.addEventListener('keydown', this.onHangarKeyDown);
    canvas.addEventListener('pointermove', this.onHangarPointerMove);
    canvas.addEventListener('pointerdown', this.onHangarPointerDown);
    canvas.addEventListener('pointerup', this.onHangarPointerUp);
    canvas.addEventListener('contextmenu', this.onCanvasContextMenu);
    canvas.addEventListener('dblclick', this.onCanvasDoubleClick);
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
    window.removeEventListener('keydown', this.onHangarKeyDown);
    this.canvas.removeEventListener('pointermove', this.onHangarPointerMove);
    this.canvas.removeEventListener('pointerdown', this.onHangarPointerDown);
    this.canvas.removeEventListener('pointerup', this.onHangarPointerUp);
    this.canvas.removeEventListener('contextmenu', this.onCanvasContextMenu);
    this.canvas.removeEventListener('dblclick', this.onCanvasDoubleClick);
    this.canvas.removeEventListener('webglcontextlost', this.onContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onContextRestored);
    this.input.dispose();
    this.touchControls.dispose();
    this.hud.dispose();
    this.galaxyMap.dispose();
    this.hangarUI.dispose();
    this.hangarBay.dispose();
    this.planetRenderer.dispose();
    this.shipRenderer.dispose();
    this.stationRenderer.dispose();
    this.vfxRenderer.dispose();
    this.sound.dispose();
    this.flightPass.dispose();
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
    this.cameraInitialized = false;
    if (this.cameraMode === 'COCKPIT') {
      this.cockpitYaw = 0;
      this.cockpitPitch = 0;
      this.cockpitTargetYaw = 0;
      this.cockpitTargetPitch = 0;
      this.cockpitFov = BASE_FOV;
      this.showStatus('Camera: COCKPIT — Drag to look around · Double-click to center', 3.4);
      return;
    }
    this.showStatus(`Camera: ${this.cameraMode}`, 2.2);
  }

  private onCanvasDoubleClick = (): void => {
    if (this.cameraMode !== 'COCKPIT' || this.galaxyMapOpen || this.titleScreenOpen) return;
    this.cockpitTargetYaw = 0;
    this.cockpitTargetPitch = 0;
    this.cockpitFov = BASE_FOV;
    this.sound.playUiClick();
  };

  private startGame(): void {
    if (!this.titleScreenOpen) return;
    this.sound.unlock();
    this.sound.playUiClick();
    this.titleScreenOpen = false;
    this.chaseYaw = 0.34;
    this.chasePitch = 0.24;
    this.chaseDistance = 32;
    this.touchControls.setVisible(this.touchControlsEnabled && !this.galaxyMapOpen);
    this.showStatus(
      this.touchControlsEnabled
        ? 'Aurelia Prime · Launchpad Alpha — Hold VTOL LIFT to take off'
        : 'Aurelia Prime · Launchpad Alpha — Hold SPACE to lift off'
    );
  }

  private openMapInMode(mode: 'system' | 'galaxy'): void {
    this.galaxyMap.setMode(mode);
    this.setGalaxyMapOpen(true);
  }

  private onCanvasContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
    if (this.cameraMode !== 'ORBITAL' || this.galaxyMapOpen || this.titleScreenOpen) return;

    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const clickX = e.clientX - rect.left;
    const clickY = e.clientY - rect.top;

    this.sound.unlock();
    const ship = this.flight.getShipState();
    const planet = this.flight.getPlanet();

    // 1. Check proximity to the projected orbital trajectory first -> plan a Maneuver Node!
    if (!ship.landed && this.lastOrbitPath && this.lastOrbitPath.points.length >= 2) {
      const pts = this.lastOrbitPath.points;
      const cam = this.cameraWorldPos;
      let bestDistSq = 24 * 24;
      let bestPoint: Vec3 | null = null;

      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        this.pickProjA.set(a.x - cam.x, a.y - cam.y, a.z - cam.z).project(this.camera);
        this.pickProjB.set(b.x - cam.x, b.y - cam.y, b.z - cam.z).project(this.camera);
        if (this.pickProjA.z > 1 || this.pickProjB.z > 1) continue;

        const ax = (this.pickProjA.x * 0.5 + 0.5) * rect.width;
        const ay = (0.5 - this.pickProjA.y * 0.5) * rect.height;
        const bx = (this.pickProjB.x * 0.5 + 0.5) * rect.width;
        const by = (0.5 - this.pickProjB.y * 0.5) * rect.height;

        const dx = bx - ax;
        const dy = by - ay;
        const lenSq = dx * dx + dy * dy;
        const t =
          lenSq > 1e-4
            ? Math.max(0, Math.min(1, ((clickX - ax) * dx + (clickY - ay) * dy) / lenSq))
            : 0;
        const px = ax + dx * t;
        const py = ay + dy * t;
        const dSq = (clickX - px) * (clickX - px) + (clickY - py) * (clickY - py);
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestPoint = {
            x: a.x + (b.x - a.x) * t,
            y: a.y + (b.y - a.y) * t,
            z: a.z + (b.z - a.z) * t,
          };
        }
      }

      if (bestPoint) {
        const node = this.flight.planManeuverNode(bestPoint);
        if (node) {
          this.sound.playUiClick();
          this.showStatus(
            `Maneuver node planned (${Math.round(node.totalDv)} m/s) — adjust ΔV or click EXECUTE BURN`,
            4.0
          );
          return;
        }
      }
    }

    // 2. Otherwise intersect ray with the active planet sphere -> assign Landing Target (LZ)!
    this.pickNdc.set((clickX / rect.width) * 2 - 1, -(clickY / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(this.pickNdc, this.camera);
    this.pickSphere.center.set(
      -this.cameraWorldPos.x,
      -this.cameraWorldPos.y,
      -this.cameraWorldPos.z
    );
    this.pickSphere.radius = planet.radius + planet.terrainAmplitude * 0.1;

    if (this.raycaster.ray.intersectSphere(this.pickSphere, this.pickHit)) {
      if (!planet.landable) {
        this.showStatus(`${planet.name} is a gas giant — no solid surface to land on`, 3.4);
        return;
      }
      const nx = this.pickHit.x - this.pickSphere.center.x;
      const ny = this.pickHit.y - this.pickSphere.center.y;
      const nz = this.pickHit.z - this.pickSphere.center.z;
      const lz = this.flight.setLandingTarget({ x: nx, y: ny, z: nz }, 'TARGET LZ');
      if (lz) {
        this.sound.playUiClick();
        const ns = lz.latDeg >= 0 ? 'N' : 'S';
        const ew = lz.lonDeg >= 0 ? 'E' : 'W';
        this.showStatus(
          ship.gearMode === 'WHEELS' ? 'Site saved for pads · Wheels use runway 09'
            : `Landing Target assigned (${Math.abs(lz.latDeg).toFixed(1)}°${ns}, ${Math.abs(lz.lonDeg).toFixed(1)}°${ew}) — click AUTO-LAND HERE or press L`,
          4.2
        );
      }
    }
  };

  private openMissionTarget(planetId: string): void {
    this.sound.unlock();
    this.sound.playUiClick();
    const target = getPlanetById(planetId);
    const current = this.flight.getPlanet();
    this.galaxyMap.setMode(target.systemId === current.systemId ? 'system' : 'galaxy');
    this.setGalaxyMapOpen(true);
    this.galaxyMap.focusPlanet(planetId);
  }

  private setTouchControlsEnabled(enabled: boolean): void {
    this.touchControlsEnabled = enabled;
    this.hud.setTouchMode(enabled);
    this.touchControls.setVisible(enabled && !this.galaxyMapOpen && !this.hangarOpen && !this.titleScreenOpen);
    this.showStatus(enabled ? 'Touch flight controls enabled' : 'Touch flight controls hidden', 2.4);
  }

  private setGalaxyMapOpen(open: boolean): void {
    if (this.galaxyMapOpen === open) return;
    this.galaxyMapOpen = open;
    this.touchControls.setVisible(this.touchControlsEnabled && !open && !this.hangarOpen && !this.titleScreenOpen);
    this.galaxyMap.setOpen(open, this.buildSnapshot());
  }

  private tryOpenHangar(): void {
    const ship = this.flight.getShipState();
    const jump = this.flight.getJumpState();
    if (!this.titleScreenOpen && (jump.phase !== 'IDLE' || (!ship.landed && ship.dockingPhase !== 'DOCKED'))) {
      this.showStatus('Land on a planet or dock at a station to enter Shipworks Hangar', 3.4);
      return;
    }
    this.setGalaxyMapOpen(false);
    this.hangarOpen = true;
    this.hangarCycleTime = 0;
    this.hangarUndoStack.length = 0;
    this.draftBlueprint = cloneBlueprint(this.activeBlueprint);
    this.hangarHoveredHit = null;
    this.hangarTestbench = defaultTestbenchState();
    this.applyHangarCameraPreset('overview');
    this.hangarYaw = this.hangarTargetYaw;
    this.hangarPitch = this.hangarTargetPitch;
    this.hangarDistance = this.hangarTargetDistance;
    this.hangarFocus.copy(this.hangarTargetFocus);
    this.cockpitYaw = this.cockpitTargetYaw = 0;
    this.cockpitPitch = this.cockpitTargetPitch = 0;
    this.planetRenderer.group.visible = false;
    this.stationRenderer.group.visible = false;
    this.vfxRenderer.group.visible = false;
    this.hangarBay.setVisible(true);
    this.scene.background = this.hangarBgColor;
    this.touchControls.setVisible(false);
    this.hangarUI.balance.setFuel(this.flight.getShipState().fuel);
    this.hangarUI.setOpen(true, this.draftBlueprint);
  }

  private closeHangar(applied: boolean): void {
    if (!this.hangarOpen) return;
    this.hangarOpen = false;
    this.camera.zoom = 1;
    this.camera.clearViewOffset();
    this.hangarHoveredHit = null;
    this.hangarBay.updateBuildGhost(null);
    this.hangarUI.setOpen(false);
    if (!applied) {
      this.draftBlueprint = cloneBlueprint(this.activeBlueprint);
      this.shipRenderer.rebuildFromBlueprint(this.activeBlueprint);
    }
    this.hangarBay.setVisible(false);
    this.planetRenderer.group.visible = true;
    this.stationRenderer.group.visible = true;
    this.vfxRenderer.group.visible = true;
    this.scene.background = this.spaceBgColor;
    this.cameraInitialized = false;
    this.touchControls.setVisible(this.touchControlsEnabled && !this.galaxyMapOpen && !this.titleScreenOpen);
    if (applied && !this.titleScreenOpen) {
      this.showStatus(`Custom ship applied (${this.activeBlueprint.blocks.length} boxes) · Bounded specs updated`, 3.6);
    }
  }

  private pushHangarUndo(): void {
    this.hangarUndoStack.push(cloneBlueprint(this.draftBlueprint));
    if (this.hangarUndoStack.length > 40) this.hangarUndoStack.shift();
  }

  private undoHangarEdit(): void {
    const prev = this.hangarUndoStack.pop();
    if (!prev) return;
    this.sound.playUiClick();
    this.draftBlueprint = prev;
    this.shipRenderer.rebuildFromBlueprint(this.draftBlueprint);
    this.hangarUI.syncBlueprint(this.draftBlueprint, this.hangarUndoStack.length > 0);
  }

  private onHangarKeyDown = (e: KeyboardEvent): void => {
    if (!this.hangarOpen) return;
    if (e.code === 'KeyJ' && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      this.hangarUI.toggleWingPreview();
    } else if (e.code === 'KeyR') {
      e.preventDefault();
      this.sound.playUiClick();
      this.hangarUI.rotateSelectedBlock();
    } else if (e.code === 'KeyX') {
      e.preventDefault();
      this.sound.playUiClick();
      this.hangarUI.toggleMirrorX();
    } else if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') {
      e.preventDefault();
      this.undoHangarEdit();
    }
  };

  private onHangarPointerMove = (e: PointerEvent): void => {
    if (!this.hangarOpen) return;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    this.hangarPointerNdc = {
      x: ((e.clientX - rect.left) / rect.width) * 2 - 1,
      y: -((e.clientY - rect.top) / rect.height) * 2 + 1,
    };
  };

  private onHangarPointerDown = (e: PointerEvent): void => {
    if (!this.hangarOpen) return;
    this.hangarPointerDown = { x: e.clientX, y: e.clientY, button: e.button };
  };

  private onHangarPointerUp = (e: PointerEvent): void => {
    if (!this.hangarOpen || !this.hangarPointerDown) return;
    const down = this.hangarPointerDown;
    this.hangarPointerDown = null;
    if (this.hangarCamPreset === 'cockpit') return;
    // Only treat crisp clicks (< 6px drag) as block snap/remove; longer drags orbit the camera.
    if (Math.hypot(e.clientX - down.x, e.clientY - down.y) >= 6) return;

    this.onHangarPointerMove(e);
    this.updateHangarRaycast();
    const hit = this.hangarHoveredHit;
    if (!hit) return;

    const removeAction = down.button === 2 || this.hangarTool.tool === 'delete';
    if (removeAction) {
      const next = removeBlockFromBlueprint(this.draftBlueprint, hit.gx, hit.gy, hit.gz, this.hangarTool.mirrorX);
      if (next) {
        this.pushHangarUndo();
        this.draftBlueprint = next;
        this.shipRenderer.rebuildFromBlueprint(this.draftBlueprint);
        this.hangarUI.syncBlueprint(this.draftBlueprint, this.hangarUndoStack.length > 0);
        this.sound.playGearToggle(false);
      }
      return;
    }

    if (down.button === 0) {
      const tx = hit.gx + hit.nx;
      const ty = hit.gy + hit.ny;
      const tz = hit.gz + hit.nz;
      const next = placeBlockOnBlueprint(
        this.draftBlueprint,
        this.hangarTool.selectedBlock,
        tx,
        ty,
        tz,
        this.hangarTool.rotY,
        this.hangarTool.mirrorX
      );
      if (next) {
        this.pushHangarUndo();
        this.draftBlueprint = next;
        this.shipRenderer.rebuildFromBlueprint(this.draftBlueprint);
        this.hangarUI.syncBlueprint(this.draftBlueprint, this.hangarUndoStack.length > 0);
        this.sound.playGearToggle(true);
      }
    }
  };

  private updateHangarRaycast(): void {
    if (!this.hangarOpen || this.hangarCamPreset === 'cockpit' || !this.hangarPointerNdc) {
      this.hangarHoveredHit = null;
      this.hangarBay.updateBuildGhost(null);
      return;
    }
    this.pickNdc.set(this.hangarPointerNdc.x, this.hangarPointerNdc.y);
    this.raycaster.setFromCamera(this.pickNdc, this.camera);
    const colliders = this.shipRenderer.getBlockColliders();
    const hits = this.raycaster.intersectObjects(colliders, false);
    if (hits.length === 0 || !hits[0].face) {
      this.hangarHoveredHit = null;
      this.hangarBay.updateBuildGhost(null);
      return;
    }

    const first = hits[0];
    const face = first.face;
    if (!face) {
      this.hangarHoveredHit = null;
      this.hangarBay.updateBuildGhost(null);
      return;
    }
    const ud = first.object.userData as { gx: number; gy: number; gz: number; isCommand: boolean };
    const n = face.normal;
    const nx = Math.round(n.x);
    const ny = Math.round(n.y);
    const nz = Math.round(n.z);
    this.hangarHoveredHit = { gx: ud.gx, gy: ud.gy, gz: ud.gz, nx, ny, nz, isCommand: ud.isCommand };

    const yOff = this.shipRenderer.getVerticalOffset();
    const toWorld = (gx: number, gy: number, gz: number) =>
      new THREE.Vector3(gx * BLOCK_GRID, gy * BLOCK_GRID + yOff, gz * BLOCK_GRID);

    if (this.hangarTool.tool === 'delete') {
      const ghost: HangarGhostState = {
        mode: 'delete',
        valid: !ud.isCommand,
        primaryPos: toWorld(ud.gx, ud.gy, ud.gz),
        mirrorPos: this.hangarTool.mirrorX && ud.gx !== 0 ? toWorld(-ud.gx, ud.gy, ud.gz) : null,
        rotYRad: 0,
      };
      this.hangarBay.updateBuildGhost(ghost);
      return;
    }

    const tx = ud.gx + nx;
    const ty = ud.gy + ny;
    const tz = ud.gz + nz;
    const occupied = new Set(this.draftBlueprint.blocks.map((b) => cellKey(b.x, b.y, b.z)));
    const valid = isWithinBuildBounds(tx, ty, tz) && !occupied.has(cellKey(tx, ty, tz));
    const faceCenter = toWorld(ud.gx, ud.gy, ud.gz).add(
      new THREE.Vector3(nx * BLOCK_GRID * 0.5, ny * BLOCK_GRID * 0.5, nz * BLOCK_GRID * 0.5)
    );
    const ghost: HangarGhostState = {
      mode: 'place',
      valid,
      primaryPos: toWorld(tx, ty, tz),
      mirrorPos:
        valid && this.hangarTool.mirrorX && tx !== 0 && isWithinBuildBounds(-tx, ty, tz) && !occupied.has(cellKey(-tx, ty, tz))
          ? toWorld(-tx, ty, tz)
          : null,
      rotYRad: (this.hangarTool.rotY * Math.PI) / 2,
      faceCenter,
      faceNormal: new THREE.Vector3(nx, ny, nz),
    };
    this.hangarBay.updateBuildGhost(ghost);
  }

  private applyHangarCameraPreset(preset: HangarCameraPreset): void {
    this.hangarCamPreset = preset;
    const presets: Record<Exclude<HangarCameraPreset, 'cockpit'>, { yaw: number; pitch: number; dist: number; target: [number, number, number] }> = {
      overview: { yaw: 2.36, pitch: 0.36, dist: 21, target: [0, 0, -1] },
      bow: { yaw: 2.65, pitch: 0.2, dist: 19, target: [0, 0.3, -2.0] },
      chase: { yaw: 0.46, pitch: 0.26, dist: 22, target: [0, 0.4, 1.2] },
      profile: { yaw: Math.PI * 0.5, pitch: 0.08, dist: 23, target: [0, 0.0, 0] },
      belly: { yaw: 2.2, pitch: -0.55, dist: 20, target: [0, -1.4, 0] },
    };
    if (preset === 'cockpit') {
      this.cockpitYaw = this.cockpitTargetYaw = 0;
      this.cockpitPitch = this.cockpitTargetPitch = 0;
      this.hangarBay.updateBuildGhost(null);
      return;
    }
    const p = presets[preset];
    this.hangarTargetYaw = p.yaw;
    this.hangarTargetPitch = p.pitch;
    this.hangarTargetDistance = p.dist;
    this.hangarTargetFocus.set(...p.target);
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
      this.showStatus(`Charging Warp Drive (3.0s) → ${target.name}`, 3.5);
    } else if (res.reason) {
      this.showStatus(res.reason, 3.8);
    }
  }

  private buildSnapshot(): GameSnapshot {
    const activeStatus =
      this.statusMessage && this.elapsedTime < this.statusTimeoutAt
        ? this.statusMessage
        : null;
    const planet = this.flight.getPlanet();
    const maneuverNode = this.flight.getManeuverNode();
    const maneuverPreviewPoints = maneuverNode ? this.flight.getManeuverPreviewPath(120) : [];
    return {
      planet,
      system: getSystemForPlanet(planet.id),
      ship: this.flight.getShipState(),
      orbit: this.flight.getOrbitElements(),
      jump: this.flight.getJumpState(),
      station: this.flight.getStationState(),
      npcShips: this.flight.getNpcShips(),
      maneuverNode,
      maneuverPreviewPoints,
      landingTarget: this.flight.getLandingTarget(),
      cameraMode: this.cameraMode,
      timeWarp: this.flight.getTimeWarp(),
      galaxyMapOpen: this.galaxyMapOpen,
      hangarOpen: this.hangarOpen,
      titleScreenOpen: this.titleScreenOpen,
      audioMuted: this.sound.isMuted(),
      statusMessage: activeStatus,
      elapsedTime: this.elapsedTime,
      mission: this.missionManager.getMission(),
      profile: this.missionManager.getProfile(),
      activeToast: this.missionManager.getActiveToast(),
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
      retroBrake: base.retroBrake || touch.retroBrake,
      setSAS: this.pendingSAS ?? base.setSAS,
      toggleWings: base.toggleWings || this.pendingToggleWings,
      toggleAirbrake: base.toggleAirbrake || this.pendingToggleAirbrake,
      toggleGearMode: base.toggleGearMode || this.pendingToggleGearMode,
      toggleGear: base.toggleGear || this.pendingToggleGear,
      toggleSpotlight: Boolean(base.toggleSpotlight || this.pendingToggleSpotlight),
      toggleHoverAssist: base.toggleHoverAssist || this.pendingToggleHover,
      toggleAutoLand: base.toggleAutoLand || this.pendingToggleAutoLand,
      toggleDocking: base.toggleDocking || this.pendingToggleDocking,
      timeWarpDelta: base.timeWarpDelta + this.pendingTimeWarpDelta,
      quickOrbitAssist: base.quickOrbitAssist || this.pendingQuickOrbit,
    };
    this.pendingSAS = null;
    this.pendingToggleWings = this.pendingToggleAirbrake = false;
    this.pendingToggleGearMode = this.pendingToggleGear = false;
    this.pendingToggleSpotlight = false;
    this.pendingToggleHover = false;
    this.pendingToggleAutoLand = false;
    this.pendingToggleDocking = false;
    this.pendingTimeWarpDelta = 0;
    this.pendingQuickOrbit = false;
    return merged;
  }

  private updateCamera(dt: number): void {
    const planet = this.flight.getPlanet();
    const ship = this.flight.getShipState();
    const jump = this.flight.getJumpState();
    const orbitDelta = this.input.consumeCameraOrbitDelta();

    if (this.titleScreenOpen) {
      // Gentle cinematic hero orbit around AX-2001 on Launchpad Alpha
      this.chaseYaw = 2.48 - this.elapsedTime * 0.14;
      this.chasePitch = 0.29 + Math.sin(this.elapsedTime * 0.32) * 0.06;
      this.chaseDistance = 29;
    } else if (!this.galaxyMapOpen) {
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
            600
          );
        }
      } else if (this.cameraMode === 'COCKPIT') {
        this.cockpitTargetYaw = THREE.MathUtils.clamp(
          this.cockpitTargetYaw - orbitDelta.dx * 0.0055,
          -2.55,
          2.55
        );
        this.cockpitTargetPitch = THREE.MathUtils.clamp(
          this.cockpitTargetPitch - orbitDelta.dy * 0.005,
          -1.32,
          1.42
        );
        if (orbitDelta.zoomDelta !== 0) {
          this.cockpitFov = THREE.MathUtils.clamp(
            this.cockpitFov + orbitDelta.zoomDelta * 3.5,
            34,
            84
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
            planet.radius * 1.12,
            planet.radius * 12.0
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
      const eye = this.shipRenderer.getCockpitEye();
      const lookBlend = 1 - Math.exp(-18 * dt);
      this.cockpitYaw += (this.cockpitTargetYaw - this.cockpitYaw) * lookBlend;
      this.cockpitPitch += (this.cockpitTargetPitch - this.cockpitPitch) * lookBlend;
      this.cameraWorldPos.x =
        ship.position.x + this.tmpRight.x * eye.x + this.tmpForward.x * -eye.z + this.tmpUp.x * eye.y;
      this.cameraWorldPos.y =
        ship.position.y + this.tmpRight.y * eye.x + this.tmpForward.y * -eye.z + this.tmpUp.y * eye.y;
      this.cameraWorldPos.z =
        ship.position.z + this.tmpRight.z * eye.x + this.tmpForward.z * -eye.z + this.tmpUp.z * eye.y;
      this.cockpitMount.position.set(0, 0, 0);
      this.cockpitMount.quaternion.copy(this.tmpQuat);
      this.tmpCockpitEuler.set(this.cockpitPitch, this.cockpitYaw, 0, 'YXZ');
      this.tmpCockpitQuat.setFromEuler(this.tmpCockpitEuler);
      this.camera.quaternion.copy(this.tmpQuat).multiply(this.tmpCockpitQuat);
      this.cameraInitialized = true;
    } else if (this.cameraMode === 'ORBITAL') {
      const cosP = Math.cos(this.orbitalPitch);
      const sinP = Math.sin(this.orbitalPitch);
      const sinY = Math.sin(this.orbitalYaw);
      const cosY = Math.cos(this.orbitalYaw);

      const desiredX = this.orbitalDistance * cosP * sinY;
      const desiredY = this.orbitalDistance * sinP;
      const desiredZ = this.orbitalDistance * cosP * cosY;

      const blend = this.cameraInitialized ? 1 - Math.exp(-12 * dt) : 1;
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
      const groundBlend =
        jump.tunnelIntensity > 0.05 || ship.dockingPhase !== 'FREE'
          ? 0
          : THREE.MathUtils.clamp(1 - ship.altitudeAGL / 3_500, 0, 1);

      const basisUp = this.tmpUp
        .clone()
        .lerp(this.tmpRadial, groundBlend * (planet.id === GALAXY_CONSTANTS.HOMEWORLD_ID ? .57 : .75))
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
        ship.gearMode === 'PADS' &&
        planet.landable &&
        !ship.landed &&
        jump.tunnelIntensity < 0.05 &&
        ((ship.altitudeAGL < 145 && ship.verticalSpeed < -0.8) ||
          ship.landingStage === 'FINAL_VERTICAL');
      const targetLandCam = descendingNearGround ? 1 : 0;
      this.landingCamBlend += (targetLandCam - this.landingCamBlend) * Math.min(1, 2.5 * dt);

      const targetDockCam = ship.dockingPhase === 'DOCKED' ? 1 : ship.dockingPhase === 'APPROACH' ? 0.55 : 0;
      this.dockedCamBlend += (targetDockCam - this.dockedCamBlend) * Math.min(1, 2.2 * dt);

      const effectivePitch = THREE.MathUtils.clamp(
        this.chasePitch + this.landingCamBlend * 0.22 + this.dockedCamBlend * 0.08,
        -1.25,
        1.25
      );
      const cosP = Math.cos(effectivePitch);
      const sinP = Math.sin(effectivePitch);
      const sinY = Math.sin(this.chaseYaw);
      const cosY = Math.cos(this.chaseYaw);

      const jumpPullback = jump.tunnelIntensity * 9;
      // Keep the tips and the landing flare above the compact flight deck.
      const portrait = Math.max(0, 1 - this.camera.aspect);
      const dist =
        this.chaseDistance * (1 + 1.65 * portrait) +
        jumpPullback +
        this.landingCamBlend * 6 +
        this.dockedCamBlend * 18;

      this.tmpOffset
        .set(0, 0, 0)
        .addScaledVector(orthoBack, dist * cosP * cosY)
        .addScaledVector(basisRight, dist * cosP * sinY)
        .addScaledVector(basisUp, dist * sinP + 2.6 + this.landingCamBlend * 2.2);

      // Smooth the ship-relative offset (never world-space cameraWorldPos), so orbiting
      // and zooming remain crisp with zero velocity lag even at 2+ km/s and 1000x warp!
      if (!this.cameraInitialized) {
        this.smoothedChaseOffset.copy(this.tmpOffset);
      } else {
        const blend = 1 - Math.exp(-14 * dt);
        this.smoothedChaseOffset.lerp(this.tmpOffset, blend);
      }
      this.cameraWorldPos.x = ship.position.x + this.smoothedChaseOffset.x;
      this.cameraWorldPos.y = ship.position.y + this.smoothedChaseOffset.y;
      this.cameraWorldPos.z = ship.position.z + this.smoothedChaseOffset.z;
      const compact = THREE.MathUtils.clamp((630 - window.innerHeight) / 240, 0, 1);
      const deckOffset = this.titleScreenOpen ? 0 : Math.max(compact * 0.25, portrait * 0.44);
      const lookDrop = this.landingCamBlend * 3.8 + deckOffset * dist;
      const lookAhead = 3.5 + this.dockedCamBlend * 14;
      const lookX =
        this.tmpForward.x * lookAhead - basisUp.x * lookDrop - this.smoothedChaseOffset.x;
      const lookY =
        this.tmpForward.y * lookAhead - basisUp.y * lookDrop - this.smoothedChaseOffset.y;
      const lookZ =
        this.tmpForward.z * lookAhead - basisUp.z * lookDrop - this.smoothedChaseOffset.z;
      this.tmpTarget.set(lookX, lookY, lookZ);
      this.tmpLookMat.lookAt(new THREE.Vector3(0, 0, 0), this.tmpTarget, basisUp);
      this.tmpCamQuat.setFromRotationMatrix(this.tmpLookMat);
      this.camera.quaternion.slerp(
        this.tmpCamQuat,
        this.cameraInitialized ? 1 - Math.exp(-18 * dt) : 1
      );
      this.cameraInitialized = true;
    }

    // Pronounced camera shake for takeoff ground-blast, landing wash/touchdown, reentry & 3s warp charge
    this.shakeImpulse = Math.max(0, this.shakeImpulse - dt * 1.9);
    this.landingImpactJolt = Math.max(0, this.landingImpactJolt - dt * 2.8);

    // Floating-origin invariant: camera sits near (0,0,0), with tiny translational micro-jolt on shake
    this.camera.position.set(0, 0, 0);

    if (this.cameraMode !== 'ORBITAL') {
      const smokeShake = (ship.takeoffSmokeIntensity || 0) * 0.0115;
      const chargeShake =
        jump.phase === 'CHARGING'
          ? jump.phaseProgress * jump.phaseProgress * 0.011
          : jump.tunnelIntensity * 0.007;
      const flightShake =
        ship.reentryHeat * 0.009 +
        ship.throttle * 0.0018 +
        ship.vtolThrottle * 0.0016;
      const rotShake =
        smokeShake +
        chargeShake +
        flightShake +
        this.shakeImpulse * 0.018 +
        this.landingImpactJolt * 0.028;

      if (rotShake > 0.0002) {
        const t = this.elapsedTime;
        const lowFreq = Math.sin(t * 21.7) * 0.55 + Math.cos(t * 31.3) * 0.45;
        const hiFreq = Math.sin(t * 53.9) * 0.6 + Math.cos(t * 67.1) * 0.4;
        const impactDrop = -Math.sin(this.landingImpactJolt * Math.PI) * this.landingImpactJolt * 0.035;
        this.tmpShakeEuler.set(
          (lowFreq * 0.65 + hiFreq * 0.35) * rotShake + impactDrop,
          (Math.cos(t * 37.7) * 0.6 + Math.sin(t * 59.3) * 0.4) * rotShake,
          (Math.sin(t * 27.3) * 0.7 + Math.cos(t * 47.9) * 0.3) * rotShake * 0.75
        );
        this.tmpShakeQuat.setFromEuler(this.tmpShakeEuler);
        this.camera.quaternion.multiply(this.tmpShakeQuat);

        // Subtle positional camera jolt during heavy takeoff smoke blast & landing touchdown
        const posMag =
          (this.cameraMode === 'COCKPIT' ? 0.045 : 0.24) *
          (smokeShake * 38 + this.landingImpactJolt * 1.4 + this.shakeImpulse * 0.6);
        if (posMag > 0.001) {
          this.camera.position.set(
            Math.sin(t * 44.3) * posMag,
            (Math.cos(t * 39.1) - this.landingImpactJolt * 0.85) * posMag,
            Math.sin(t * 33.7) * posMag * 0.5
          );
        }
      }
    }

    // Dynamic hyperspace FOV stretch.
    const baseFov = this.cameraMode === 'COCKPIT' ? this.cockpitFov : BASE_FOV;
    const chargeFov = jump.phase === 'CHARGING' ? jump.phaseProgress * 6 : 0;
    const rush = this.cameraMode === 'CHASE' && planet.id === GALAXY_CONSTANTS.HOMEWORLD_ID
      ? THREE.MathUtils.smoothstep(ship.horizontalSpeed, 55, 290)
        * (1 - THREE.MathUtils.smoothstep(ship.altitudeAGL, 100, 2500))
      : 0;
    const targetFov = baseFov + rush * 4.5 + chargeFov + jump.tunnelIntensity * 24 + ship.throttle * 3.0;
    if (Math.abs(this.camera.fov - targetFov) > 0.05) {
      this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, 8 * dt);
      this.camera.updateProjectionMatrix();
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
    const rawInput = this.input.consumeFrameInput(
      this.galaxyMapOpen || this.hangarOpen || this.titleScreenOpen,
      this.hangarOpen
    );

    if (this.hangarOpen) {
      this.renderHangarFrame(dt);
      const snapshot = this.buildSnapshot();
      this.hud.update(snapshot);
      return;
    }

    if (!this.titleScreenOpen && rawInput.toggleGalaxyMap) {
      if (this.galaxyMapOpen) this.setGalaxyMapOpen(false);
      else this.openMapInMode('galaxy');
    }
    if (!this.titleScreenOpen && !this.galaxyMapOpen && rawInput.cycleCamera) {
      this.cycleCamera();
    }

    const input = this.mergeInputs(rawInput);

    // Track state transitions for audio & tactile camera shake cues
    const prevState = this.flight.getShipState();
    const prevGear = prevState.gearDeployed;
    const prevAutoLand = prevState.autoLandAssist;
    const prevDockingPhase = prevState.dockingPhase;
    const prevLanded = prevState.landed;

    // 2. Step orbital, station, NPC & flight physics
    const stepRes = this.flight.step(dt, input);
    const ship = this.flight.getShipState();
    const planet = this.flight.getPlanet();
    const orbit = this.flight.getOrbitElements();
    const jump = this.flight.getJumpState();
    const station = this.flight.getStationState();
    const npcShips = this.flight.getNpcShips();

    // Sync touch throttle slider indicator with physics state (e.g. auto-cut on landing/docking)
    this.touchControls.syncThrottle(ship.throttle);

    const justDocked = ship.dockingPhase === 'DOCKED' && prevDockingPhase !== 'DOCKED';

    if (prevLanded && !ship.landed) {
      // Visceral liftoff rumble burst right as the ship breaks pad contact!
      this.shakeImpulse = Math.max(this.shakeImpulse, ship.takeoffStage === 'CLIMB' ? 0.12 : 0.72);
    }
    if (ship.gearDeployed !== prevGear) {
      this.sound.playGearToggle(ship.gearDeployed);
    }
    if (ship.autoLandAssist !== prevAutoLand && !stepRes.justLanded) {
      this.sound.playAssistToggle(ship.autoLandAssist);
    }
    if (ship.wingsDeployed !== prevState.wingsDeployed) {
      this.sound.playWingToggle(ship.wingsDeployed);
    }
    if (ship.dockingPhase !== prevDockingPhase) {
      if (ship.dockingPhase === 'DOCKED') {
        this.sound.playDockingEvent(true);
        this.shakeImpulse = Math.max(this.shakeImpulse, 0.32);
      } else if (prevDockingPhase === 'DOCKED') {
        this.sound.playDockingEvent(false);
        this.shakeImpulse = Math.max(this.shakeImpulse, 0.22);
      }
    }
    if (stepRes.justLanded) {
      this.sound.playTouchdown(stepRes.touchdownSpeed, ship.landingScore);
      this.shipRenderer.triggerTouchdownCompression(stepRes.touchdownSpeed);
      this.landingImpactJolt = Math.min(1.25, 0.45 + stepRes.touchdownSpeed / 9);
      this.shakeImpulse = Math.min(1.1, 0.35 + stepRes.touchdownSpeed / 10);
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
      this.shakeImpulse = 0.55;
      this.showStatus(
        `Arrived in capture orbit around ${arrived.name} (${arrived.designation})`,
        5.0
      );
    }

    // 3b. Step campaign & procedural exploration missions + discovery toasts
    if (!this.titleScreenOpen) {
      const missionRes = this.missionManager.update(
        planet,
        ship,
        orbit,
        jump,
        station,
        this.elapsedTime,
        {
          justLanded: stepRes.justLanded,
          justDocked,
          justArrivedPlanet: stepRes.justArrivedPlanet,
        }
      );
      if (missionRes.missionCompleted) {
        this.sound.playMissionComplete();
      } else if (missionRes.newWorldDiscovered || missionRes.milestoneTriggered) {
        this.sound.playDiscoveryChime();
      }
    }

    // 4. Update camera (floating origin + takeoff/landing shake + docked framing)
    this.updateCamera(dt);

    // 5. Update 3D Renderers
    const orbitPath = this.flight.getOrbitPath(180);
    this.lastOrbitPath = orbitPath;
    const system = getSystemForPlanet(planet.id);
    const maneuverNode = this.flight.getManeuverNode();
    const maneuverPreviewPoints = maneuverNode ? this.flight.getManeuverPreviewPath(120) : [];
    const landingTarget = this.flight.getLandingTarget();

    // Update ship first so SHIP_SPOTLIGHT_UNIFORMS reflect the ship's latest world-to-camera beam
    this.shipRenderer.update(
      ship,
      this.cameraWorldPos,
      this.cameraMode,
      this.elapsedTime,
      jump
    );
    this.planetRenderer.update(ship.position, this.cameraWorldPos, this.elapsedTime, dt);
    this.stationRenderer.update(
      station,
      npcShips,
      ship,
      this.cameraWorldPos,
      this.elapsedTime
    );
    this.vfxRenderer.update(
      planet,
      ship,
      orbitPath,
      jump,
      this.cameraWorldPos,
      this.cameraMode,
      this.elapsedTime,
      {
        system,
        maneuverNode,
        maneuverPreviewPoints,
        landingTarget,
      }
    );

    const localView = planet.id === GALAXY_CONSTANTS.HOMEWORLD_ID && this.cameraMode !== 'ORBITAL'
      && jump.phase === 'IDLE' && ship.altitudeAGL < 10000;
    this.flightPass.enabled = localView && !this.quality.isMobile;
    if (this.flightPass.enabled) {
      this.flightPass.prepare(this.camera, ship, this.shipRenderer.group.position.length(),
        !this.titleScreenOpen && ship.altitudeAGL < 3500 && ship.reentryHeat < .05);
    }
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

  /** Renders the live 3D Shipworks Hangar bay using the real ShipRenderer.update(). */
  private renderHangarFrame(dt: number): void {
    const orbitDelta = this.input.consumeCameraOrbitDelta();
    const isCockpit = this.hangarCamPreset === 'cockpit';

    if (isCockpit) {
      const eye = this.shipRenderer.getCockpitEye();
      this.cockpitTargetYaw = THREE.MathUtils.clamp(this.cockpitTargetYaw - orbitDelta.dx * 0.0055, -2.55, 2.55);
      this.cockpitTargetPitch = THREE.MathUtils.clamp(this.cockpitTargetPitch - orbitDelta.dy * 0.0045, -1.3, 1.42);
      const blend = 1 - Math.exp(-16 * dt);
      this.cockpitYaw += (this.cockpitTargetYaw - this.cockpitYaw) * blend;
      this.cockpitPitch += (this.cockpitTargetPitch - this.cockpitPitch) * blend;

      this.cameraWorldPos.x = eye.x;
      this.cameraWorldPos.y = eye.y;
      this.cameraWorldPos.z = eye.z;
      this.cockpitMount.position.set(0, 0, 0);
      this.cockpitMount.quaternion.identity();
      this.tmpCockpitEuler.set(this.cockpitPitch, this.cockpitYaw, 0, 'YXZ');
      this.camera.quaternion.setFromEuler(this.tmpCockpitEuler);
      this.camera.position.set(0, 0, 0);
    } else {
      this.hangarTargetYaw -= orbitDelta.dx * 0.0058;
      this.hangarTargetPitch = THREE.MathUtils.clamp(
        this.hangarTargetPitch + orbitDelta.dy * 0.0048,
        -0.95,
        1.28
      );
      if (orbitDelta.zoomDelta !== 0) {
        this.hangarTargetDistance = THREE.MathUtils.clamp(
          this.hangarTargetDistance * Math.pow(1.13, orbitDelta.zoomDelta),
          10.5,
          56
        );
      }
      const blend = 1 - Math.exp(-10 * dt);
      this.hangarYaw += (this.hangarTargetYaw - this.hangarYaw) * blend;
      this.hangarPitch += (this.hangarTargetPitch - this.hangarPitch) * blend;
      this.hangarDistance += (this.hangarTargetDistance - this.hangarDistance) * blend;
      this.hangarFocus.lerp(this.hangarTargetFocus, blend);

      const cosP = Math.cos(this.hangarPitch);
      const camX = this.hangarFocus.x + Math.sin(this.hangarYaw) * cosP * this.hangarDistance;
      const camY = this.hangarFocus.y + Math.sin(this.hangarPitch) * this.hangarDistance;
      const camZ = this.hangarFocus.z + Math.cos(this.hangarYaw) * cosP * this.hangarDistance;

      this.cameraWorldPos.x = camX;
      this.cameraWorldPos.y = camY;
      this.cameraWorldPos.z = camZ;
      this.tmpTarget.set(this.hangarFocus.x - camX, this.hangarFocus.y - camY, this.hangarFocus.z - camZ);
      this.tmpLookMat.lookAt(new THREE.Vector3(0, 0, 0), this.tmpTarget, new THREE.Vector3(0, 1, 0));
      this.camera.quaternion.setFromRotationMatrix(this.tmpLookMat);
      this.camera.position.set(0, 0, 0);
    }

    if (Math.abs(this.camera.fov - BASE_FOV) > 0.05) {
      this.camera.fov += (BASE_FOV - this.camera.fov) * Math.min(1, 8 * dt);
      this.camera.updateProjectionMatrix();
    }

    // Fit the model in the gap between panels. A view offset also keeps
    // raycasting accurate when only one sidebar is present.
    const area = this.hangarUI.viewport.getBoundingClientRect();
    const width = this.canvas.clientWidth, height = this.canvas.clientHeight;
    this.camera.zoom = isCockpit ? 1 : Math.max(.1, Math.min(1.12, area.width / height * .763, area.height / height * 1.42));
    this.camera.setViewOffset(width,height,(width-area.left-area.right)*.5,(height-area.top-area.bottom)*.5,width,height);

    this.hangarUI.advanceWingPreview(dt);
    const tb = this.hangarTestbench;
    let wings = tb.wings;
    let airbrakes = tb.airbrakes;
    let gear = tb.gear;
    let gimbalDeg = tb.gimbalDeg;

    if (tb.cycleAll) {
      this.hangarCycleTime += dt;
      const t = this.hangarCycleTime;
      wings = 0.5 + 0.5 * Math.sin(t * 0.9);
      airbrakes = 0.5 + 0.5 * Math.sin(t * 1.45 - 0.6);
      gear = 0.5 + 0.5 * Math.sin(t * 0.65 + 1.1);
      gimbalDeg = ((t * 55) % 360) - 180;
      this.hangarUI.syncAnimatedTestbench(wings, airbrakes, gear, gimbalDeg);
    }

    const base = this.flight.getShipState();
    const syntheticShip: ShipState = {
      ...base,
      position: { x: 0, y: 0, z: 0 },
      velocity: { x: 0, y: 0, z: 0 },
      orientation: { x: 0, y: 0, z: 0, w: 1 },
      angularVelocity: { x: 0, y: 0, z: 0 },
      rcsThrust: { x: 0, y: 0, z: 0 },
      throttle: tb.burnPreview ? 0.85 : 0,
      vtolThrottle: tb.burnPreview ? 0.45 : tb.retroPreview ? 0.8 : 0,
      subEngineAngle: THREE.MathUtils.degToRad(gimbalDeg),
      subEngineThrottle: tb.burnPreview ? 0.72 : tb.retroPreview ? 0.9 : 0,
      retroBrake: tb.retroPreview,
      gearMode: tb.gearMode,
      gearDeployed: gear > 0.02,
      gearProgress: gear,
      wheelAngle: tb.gearMode === 'WHEELS' && tb.burnPreview ? this.elapsedTime * 8 : 0,
      wingsDeployed: wings > 0.5,
      wingProgress: wings,
      airbrakeDeployed: airbrakes > 0.5,
      airbrakeProgress: airbrakes,
      spotlightOn: tb.spotlightOn,
      reentryHeat: 0,
      landed: gear > 0.95,
      altitudeAGL: 0,
      surfaceNormal: { x: 0, y: 1, z: 0 },
    };

    const syntheticJump: JumpState = tb.jumpPreview
      ? {
          phase: 'CHARGING',
          targetPlanetId: null,
          phaseProgress: 0.5 + 0.5 * Math.sin(this.elapsedTime * 1.4),
          tunnelIntensity: 0.35,
          blockedReason: null,
        }
      : { phase: 'IDLE', targetPlanetId: null, phaseProgress: 0, tunnelIntensity: 0, blockedReason: null };

    this.hangarBay.syncCamera(this.tmpOffset.set(this.cameraWorldPos.x, this.cameraWorldPos.y, this.cameraWorldPos.z));
    this.shipRenderer.update(
      syntheticShip,
      this.cameraWorldPos,
      isCockpit ? 'COCKPIT' : 'CHASE',
      this.elapsedTime,
      syntheticJump
    );
    this.flightPass.enabled = false;
    this.shipRenderer.group.updateMatrixWorld(true);
    this.camera.updateMatrixWorld(true);
    this.hangarUI.balance.update(wings, this.shipRenderer.getVerticalOffset(), this.shipRenderer.group.matrixWorld, this.camera, area, isCockpit, syntheticShip);
    this.updateHangarRaycast();

    if (this.composer) {
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
  }
}
