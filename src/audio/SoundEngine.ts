import { SHIP_CONSTANTS } from '../core/constants.ts';
import type { JumpState, ShipState } from '../core/types.ts';

/**
 * Pure WebAudio procedural synthesizer for Astral Horizon.
 * Generates engine thrusters, heavy launchpad ignition roar, VTOL lift,
 * atmospheric wind/Max-Q/reentry roar, radar altimeter descent pings,
 * 3-second warp drive charge crescendo, docking clamps, solar servo hum,
 * space ambience, and touchdown chimes.
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;

  private mainNoiseGain: GainNode | null = null;
  private mainFilter: BiquadFilterNode | null = null;
  private mainSubOsc: OscillatorNode | null = null;
  private mainSubGain: GainNode | null = null;

  private vtolGain: GainNode | null = null;
  private vtolFilter: BiquadFilterNode | null = null;

  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;

  private warpOsc: OscillatorNode | null = null;
  private warpOsc2: OscillatorNode | null = null;
  private warpGain: GainNode | null = null;

  private ambientGain: GainNode | null = null;
  private padOscs: OscillatorNode[] = [];
  private padFilter: BiquadFilterNode | null = null;

  private muted = false;
  private initialized = false;
  private prevJumpPhase: JumpState['phase'] = 'IDLE';
  private prevMach = 0;
  private lastRadarPingTime = 0;

  public isMuted(): boolean {
    return this.muted;
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.42, this.ctx.currentTime, 0.05);
    }
  }

  public toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  public unlock(): void {
    if (this.initialized) {
      if (this.ctx && this.ctx.state !== 'running') {
        void this.ctx.resume();
      }
      return;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    this.ctx = ctx;

    // iOS Safari requires starting a tiny silent buffer synchronously inside a user gesture
    try {
      const silent = ctx.createBuffer(1, 1, ctx.sampleRate);
      const silentSrc = ctx.createBufferSource();
      silentSrc.buffer = silent;
      silentSrc.connect(ctx.destination);
      silentSrc.start(0);
      if (ctx.state !== 'running') {
        void ctx.resume();
      }
    } catch {
      // Ignore if audio playback is blocked by browser policy
    }

    const master = ctx.createGain();
    master.gain.value = this.muted ? 0 : 0.42;
    master.connect(ctx.destination);
    this.masterGain = master;

    // Shared 2-second white noise buffer
    const bufLen = ctx.sampleRate * 2;
    const noiseBuf = ctx.createBuffer(1, bufLen, ctx.sampleRate);
    const data = noiseBuf.getChannelData(0);
    for (let i = 0; i < bufLen; i++) {
      data[i] = Math.random() * 2 - 1;
    }

    const makeLoopNoise = (): AudioBufferSourceNode => {
      const src = ctx.createBufferSource();
      src.buffer = noiseBuf;
      src.loop = true;
      src.start();
      return src;
    };

    // 1. Main Engine (low-pass noise + sub rumble)
    const mainNoise = makeLoopNoise();
    const mainFilter = ctx.createBiquadFilter();
    mainFilter.type = 'lowpass';
    mainFilter.frequency.value = 180;
    mainFilter.Q.value = 1.4;
    const mainNoiseGain = ctx.createGain();
    mainNoiseGain.gain.value = 0;
    mainNoise.connect(mainFilter).connect(mainNoiseGain).connect(master);
    this.mainFilter = mainFilter;
    this.mainNoiseGain = mainNoiseGain;

    const mainSubOsc = ctx.createOscillator();
    mainSubOsc.type = 'sawtooth';
    mainSubOsc.frequency.value = 48;
    const subFilter = ctx.createBiquadFilter();
    subFilter.type = 'lowpass';
    subFilter.frequency.value = 120;
    const mainSubGain = ctx.createGain();
    mainSubGain.gain.value = 0;
    mainSubOsc.connect(subFilter).connect(mainSubGain).connect(master);
    mainSubOsc.start();
    this.mainSubOsc = mainSubOsc;
    this.mainSubGain = mainSubGain;

    // 2. VTOL Thruster (bandpass rush)
    const vtolNoise = makeLoopNoise();
    const vtolFilter = ctx.createBiquadFilter();
    vtolFilter.type = 'bandpass';
    vtolFilter.frequency.value = 460;
    vtolFilter.Q.value = 0.9;
    const vtolGain = ctx.createGain();
    vtolGain.gain.value = 0;
    vtolNoise.connect(vtolFilter).connect(vtolGain).connect(master);
    this.vtolFilter = vtolFilter;
    this.vtolGain = vtolGain;

    // 3. Atmospheric Wind / Max-Q / Reentry plasma roar
    const windNoise = makeLoopNoise();
    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = 300;
    windFilter.Q.value = 1.2;
    const windGain = ctx.createGain();
    windGain.gain.value = 0;
    windNoise.connect(windFilter).connect(windGain).connect(master);
    this.windFilter = windFilter;
    this.windGain = windGain;

    // 4. Hyperspace Warp dual harmonic crescendo (for dramatic 3-second charge & tunnel)
    const warpOsc = ctx.createOscillator();
    warpOsc.type = 'triangle';
    warpOsc.frequency.value = 72;
    const warpOsc2 = ctx.createOscillator();
    warpOsc2.type = 'sine';
    warpOsc2.frequency.value = 144;
    const warpFilter = ctx.createBiquadFilter();
    warpFilter.type = 'lowpass';
    warpFilter.frequency.value = 1100;
    const warpGain = ctx.createGain();
    warpGain.gain.value = 0;
    warpOsc.connect(warpFilter);
    warpOsc2.connect(warpFilter);
    warpFilter.connect(warpGain).connect(master);
    warpOsc.start();
    warpOsc2.start();
    this.warpOsc = warpOsc;
    this.warpOsc2 = warpOsc2;
    this.warpGain = warpGain;

    // 5. Evolving Ethereal Interstellar Synth Pad (warm A-minor / D-sus2 space chord)
    const padFilter = ctx.createBiquadFilter();
    padFilter.type = 'lowpass';
    padFilter.frequency.value = 340;
    padFilter.Q.value = 0.8;
    const ambGain = ctx.createGain();
    ambGain.gain.value = 0.038;
    padFilter.connect(ambGain).connect(master);

    const chordFreqs: Array<[number, OscillatorType]> = [
      [55.0, 'sine'],      // A1 deep sub
      [110.0, 'triangle'], // A2 warm root
      [164.81, 'sine'],    // E3 fifth
      [220.0, 'sine'],     // A3 octave shimmer
      [246.94, 'sine'],    // B3 interstellar sus2 color
    ];
    this.padOscs = chordFreqs.map(([freq, type], idx) => {
      const osc = ctx.createOscillator();
      osc.type = type;
      osc.frequency.value = freq * (1 + (idx % 2 === 0 ? 0.0018 : -0.0015));
      const voiceGain = ctx.createGain();
      voiceGain.gain.value = idx === 0 ? 0.48 : idx < 3 ? 0.24 : 0.14;
      osc.connect(voiceGain).connect(padFilter);
      osc.start();
      return osc;
    });
    this.padFilter = padFilter;
    this.ambientGain = ambGain;

    this.initialized = true;
  }

  public update(ship: ShipState, jump: JumpState): void {
    if (!this.initialized || !this.ctx) return;
    const t = this.ctx.currentTime;

    const mainT = ship.fuel > 0 ? ship.throttle : 0;
    const vtolT = ship.fuel > 0 ? Math.max(ship.vtolThrottle, ship.subEngineThrottle || 0) : 0;
    const smokeBoost = 1 + (ship.takeoffSmokeIntensity || 0) * 0.72;

    if (this.mainNoiseGain && this.mainFilter && this.mainSubGain && this.mainSubOsc) {
      this.mainNoiseGain.gain.setTargetAtTime(Math.min(0.55, mainT * 0.34 * smokeBoost), t, 0.05);
      this.mainFilter.frequency.setTargetAtTime(160 + mainT * 620 + (ship.takeoffSmokeIntensity || 0) * 140, t, 0.08);
      this.mainSubGain.gain.setTargetAtTime(
        Math.min(0.36, (mainT * 0.16 + vtolT * 0.09 + (ship.takeoffSmokeIntensity || 0) * 0.12) * smokeBoost),
        t,
        0.05
      );
      this.mainSubOsc.frequency.setTargetAtTime(38 + mainT * 38, t, 0.08);
    }

    if (this.vtolGain && this.vtolFilter) {
      this.vtolGain.gain.setTargetAtTime(Math.min(0.45, vtolT * (ship.retroBrake ? 0.31 : 0.25) * smokeBoost), t, 0.05);
      // Reverse sub-engine braking shifts to a deeper, punchier retro-thruster roar
      const baseFreq = ship.retroBrake ? 210 + vtolT * 340 : 320 + vtolT * 480;
      this.vtolFilter.frequency.setTargetAtTime(baseFreq, t, 0.06);
    }

    if (this.windGain && this.windFilter) {
      const qIntensity = Math.min(1, (ship.dynamicPressure || 0) / 4800);
      const aeroIntensity = Math.min(1, (ship.atmosphericDensity * ship.speed) / 95);
      const totalWind = Math.min(1, Math.max(aeroIntensity, qIntensity) * 0.65 + ship.reentryHeat * 0.78);
      this.windGain.gain.setTargetAtTime(totalWind * 0.3, t, 0.1);
      this.windFilter.frequency.setTargetAtTime(200 + totalWind * 1020, t, 0.1);
    }

    if (this.warpOsc && this.warpOsc2 && this.warpGain) {
      if (jump.phase === 'CHARGING') {
        // Dramatic 3-second exponential turbine spool & harmonic rise
        const p = jump.phaseProgress;
        const expP = p * p;
        const pulse = 1 + Math.sin(t * (10 + p * 36)) * 0.12;
        this.warpOsc.frequency.setTargetAtTime(68 + expP * 380, t, 0.04);
        this.warpOsc2.frequency.setTargetAtTime((136 + expP * 760) * 1.005, t, 0.04);
        this.warpGain.gain.setTargetAtTime((0.06 + p * 0.26) * pulse, t, 0.05);
      } else if (jump.phase === 'JUMPING') {
        this.warpOsc.frequency.setTargetAtTime(140 + Math.sin(t * 14) * 18, t, 0.06);
        this.warpOsc2.frequency.setTargetAtTime(280 + Math.cos(t * 11) * 24, t, 0.06);
        this.warpGain.gain.setTargetAtTime(0.28, t, 0.06);
      } else if (jump.phase === 'ARRIVING') {
        const p = jump.phaseProgress;
        this.warpOsc.frequency.setTargetAtTime(220 * (1 - p * 0.65), t, 0.08);
        this.warpOsc2.frequency.setTargetAtTime(440 * (1 - p * 0.7), t, 0.08);
        this.warpGain.gain.setTargetAtTime(0.22 * (1 - p), t, 0.08);
      } else {
        this.warpGain.gain.setTargetAtTime(0, t, 0.12);
      }
    }

    if (this.prevJumpPhase !== jump.phase) {
      if (jump.phase === 'JUMPING') {
        this.playJumpBoom();
      }
      this.prevJumpPhase = jump.phase;
    }

    // Radar Altimeter descent sonar pings below 120 m AGL
    if (
      !this.muted &&
      !ship.landed &&
      jump.phase === 'IDLE' &&
      ship.altitudeAGL > 1.5 &&
      ship.altitudeAGL < 120 &&
      ship.verticalSpeed < -1.2
    ) {
      const proximity = 1 - Math.min(1, ship.altitudeAGL / 120);
      const interval = 0.85 - proximity * 0.67;
      if (t - this.lastRadarPingTime >= interval) {
        this.lastRadarPingTime = t;
        const fast = -ship.verticalSpeed > SHIP_CONSTANTS.SAFE_LANDING_SPEED;
        this.playRadarPing(fast, proximity);
      }
    }

    // Sonic Boom crack when crossing Mach 1.0 in atmosphere
    const curMach = ship.mach || 0;
    if (this.prevMach < 1.0 && curMach >= 1.0 && ship.atmosphericDensity > 0.015 && !ship.landed) {
      this.playSonicBoom();
    }
    this.prevMach = curMach;

    if (this.ambientGain && this.padFilter) {
      const inSpace = !ship.landed && ship.atmosphericDensity < 0.01;
      const spaceBlend = ship.landed ? 0.022 : inSpace ? 0.06 : 0.036;
      const filterSweep = (inSpace ? 420 : 240) + Math.sin(t * 0.17) * 110;
      this.ambientGain.gain.setTargetAtTime(spaceBlend, t, 0.45);
      this.padFilter.frequency.setTargetAtTime(filterSweep, t, 0.45);
    }
  }

  public playSonicBoom(): void {
    if (!this.initialized || !this.ctx || !this.masterGain || this.muted) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(175, t);
    osc.frequency.exponentialRampToValueAtTime(28, t + 0.34);
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1400, t);
    filter.frequency.exponentialRampToValueAtTime(120, t + 0.32);
    gain.gain.setValueAtTime(0.42, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.38);
    osc.connect(filter).connect(gain).connect(this.masterGain);
    osc.start(t);
    osc.stop(t + 0.4);
  }

  public playMissionComplete(): void {
    if (!this.initialized || !this.ctx || !this.masterGain || this.muted) return;
    const t = this.ctx.currentTime;
    const notes = [440, 554.37, 659.25, 880];
    notes.forEach((freq, idx) => {
      if (!this.ctx || !this.masterGain) return;
      const start = t + idx * 0.085;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.11, start);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.42);
      osc.connect(gain).connect(this.masterGain);
      osc.start(start);
      osc.stop(start + 0.45);
    });
  }

  public playDiscoveryChime(): void {
    if (!this.initialized || !this.ctx || !this.masterGain || this.muted) return;
    const t = this.ctx.currentTime;
    const notes = [329.63, 493.88, 659.25];
    notes.forEach((freq, idx) => {
      if (!this.ctx || !this.masterGain) return;
      const start = t + idx * 0.1;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.095, start);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.5);
      osc.connect(gain).connect(this.masterGain);
      osc.start(start);
      osc.stop(start + 0.54);
    });
  }

  public playUiClick(): void {
    if (!this.initialized || !this.ctx || !this.masterGain || this.muted) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(680, t);
    osc.frequency.exponentialRampToValueAtTime(420, t + 0.045);
    gain.gain.setValueAtTime(0.045, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.05);
    osc.connect(gain).connect(this.masterGain);
    osc.start(t);
    osc.stop(t + 0.06);
  }

  public playTouchdown(impactSpeed: number, landingScore?: string | null): void {
    if (!this.initialized || !this.ctx || !this.masterGain || this.muted) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    const intensity = Math.min(1, Math.max(0.25, impactSpeed / 14));
    osc.frequency.setValueAtTime(108, t);
    osc.frequency.exponentialRampToValueAtTime(28, t + 0.26);
    gain.gain.setValueAtTime(intensity * 0.52, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
    osc.connect(gain).connect(this.masterGain);
    osc.start(t);
    osc.stop(t + 0.32);

    if (
      landingScore === 'STARPORT PAD TOUCHDOWN' ||
      landingScore === 'PRECISION LANDING'
    ) {
      const notes =
        landingScore === 'STARPORT PAD TOUCHDOWN'
          ? [523.25, 659.25, 783.99]
          : [523.25, 659.25];
      notes.forEach((freq, idx) => {
        if (!this.ctx || !this.masterGain) return;
        const start = t + 0.09 + idx * 0.085;
        const chime = this.ctx.createOscillator();
        const cg = this.ctx.createGain();
        chime.type = 'triangle';
        chime.frequency.setValueAtTime(freq, start);
        cg.gain.setValueAtTime(0.09, start);
        cg.gain.exponentialRampToValueAtTime(0.001, start + 0.28);
        chime.connect(cg).connect(this.masterGain);
        chime.start(start);
        chime.stop(start + 0.3);
      });
    }
  }

  public playDockingEvent(docked: boolean): void {
    if (!this.initialized || !this.ctx || !this.masterGain || this.muted) return;
    const t = this.ctx.currentTime;
    // Mechanical airlock clamp thump
    const thump = this.ctx.createOscillator();
    const tg = this.ctx.createGain();
    thump.type = 'triangle';
    thump.frequency.setValueAtTime(docked ? 125 : 160, t);
    thump.frequency.exponentialRampToValueAtTime(42, t + 0.16);
    tg.gain.setValueAtTime(0.28, t);
    tg.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
    thump.connect(tg).connect(this.masterGain);
    thump.start(t);
    thump.stop(t + 0.2);

    // Confirmation chord on docking, soft release tone on undocking
    const notes = docked ? [440, 554.37, 659.25] : [554.37, 415.3];
    notes.forEach((freq, idx) => {
      if (!this.ctx || !this.masterGain) return;
      const start = t + 0.1 + idx * 0.075;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.085, start);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.25);
      osc.connect(gain).connect(this.masterGain);
      osc.start(start);
      osc.stop(start + 0.28);
    });
  }

  public playSolarToggle(deployed: boolean): void {
    if (!this.initialized || !this.ctx || !this.masterGain || this.muted) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(deployed ? 280 : 480, t);
    osc.frequency.linearRampToValueAtTime(deployed ? 520 : 240, t + 0.26);
    gain.gain.setValueAtTime(0.06, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.28);
    osc.connect(gain).connect(this.masterGain);
    osc.start(t);
    osc.stop(t + 0.3);
  }

  public playGearToggle(deployed: boolean): void {
    if (!this.initialized || !this.ctx || !this.masterGain || this.muted) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(deployed ? 260 : 380, t);
    osc.frequency.linearRampToValueAtTime(deployed ? 390 : 210, t + 0.16);
    gain.gain.setValueAtTime(0.12, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
    osc.connect(gain).connect(this.masterGain);
    osc.start(t);
    osc.stop(t + 0.2);
  }

  public playAssistToggle(active: boolean): void {
    if (!this.initialized || !this.ctx || !this.masterGain || this.muted) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(active ? 520 : 420, t);
    osc.frequency.linearRampToValueAtTime(active ? 760 : 300, t + 0.11);
    gain.gain.setValueAtTime(0.085, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.13);
    osc.connect(gain).connect(this.masterGain);
    osc.start(t);
    osc.stop(t + 0.15);
  }

  private playRadarPing(warning: boolean, proximity: number): void {
    if (!this.ctx || !this.masterGain) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = warning ? 'sawtooth' : 'sine';
    const baseFreq = warning ? 920 : 620 + proximity * 240;
    osc.frequency.setValueAtTime(baseFreq, t);
    gain.gain.setValueAtTime(warning ? 0.08 : 0.045, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.075);
    osc.connect(gain).connect(this.masterGain);
    osc.start(t);
    osc.stop(t + 0.09);
  }

  private playJumpBoom(): void {
    if (!this.initialized || !this.ctx || !this.masterGain || this.muted) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(210, t);
    osc.frequency.exponentialRampToValueAtTime(34, t + 0.6);
    gain.gain.setValueAtTime(0.55, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.65);
    osc.connect(gain).connect(this.masterGain);
    osc.start(t);
    osc.stop(t + 0.68);
  }

  public dispose(): void {
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.initialized = false;
  }
}
