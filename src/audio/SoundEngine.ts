import { SHIP_CONSTANTS } from '../core/constants.ts';
import type { JumpState, ShipState } from '../core/types.ts';

/**
 * Pure WebAudio procedural synthesizer for Astral Horizon.
 * Generates engine thrusters, launchpad acoustic reflection rumble, VTOL lift,
 * atmospheric wind/Max-Q/reentry roar, radar altimeter descent pings,
 * space ambience, hyperspace warp sweep, and touchdown cues.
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
  private warpGain: GainNode | null = null;

  private ambientGain: GainNode | null = null;

  private muted = false;
  private initialized = false;
  private prevJumpPhase: JumpState['phase'] = 'IDLE';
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

    // 4. Hyperspace Warp harmonic tone
    const warpOsc = ctx.createOscillator();
    warpOsc.type = 'triangle';
    warpOsc.frequency.value = 90;
    const warpFilter = ctx.createBiquadFilter();
    warpFilter.type = 'lowpass';
    warpFilter.frequency.value = 800;
    const warpGain = ctx.createGain();
    warpGain.gain.value = 0;
    warpOsc.connect(warpFilter).connect(warpGain).connect(master);
    warpOsc.start();
    this.warpOsc = warpOsc;
    this.warpGain = warpGain;

    // 5. Subtle Space Ambience
    const ambOsc1 = ctx.createOscillator();
    ambOsc1.type = 'sine';
    ambOsc1.frequency.value = 55;
    const ambOsc2 = ctx.createOscillator();
    ambOsc2.type = 'sine';
    ambOsc2.frequency.value = 82.41;
    const ambGain = ctx.createGain();
    ambGain.gain.value = 0.045;
    ambOsc1.connect(ambGain);
    ambOsc2.connect(ambGain);
    ambGain.connect(master);
    ambOsc1.start();
    ambOsc2.start();
    this.ambientGain = ambGain;

    this.initialized = true;
  }

  public update(ship: ShipState, jump: JumpState): void {
    if (!this.initialized || !this.ctx) return;
    const t = this.ctx.currentTime;

    const mainT = ship.fuel > 0 ? ship.throttle : 0;
    const vtolT = ship.fuel > 0 ? ship.vtolThrottle : 0;
    // Acoustic ground-effect reflection makes launchpad liftoff & low hover feel weighty
    const groundBoost = ship.altitudeAGL < 55 ? 1 + (1 - ship.altitudeAGL / 55) * 0.45 : 1;

    if (this.mainNoiseGain && this.mainFilter && this.mainSubGain && this.mainSubOsc) {
      this.mainNoiseGain.gain.setTargetAtTime(Math.min(0.48, mainT * 0.34 * groundBoost), t, 0.06);
      this.mainFilter.frequency.setTargetAtTime(160 + mainT * 620, t, 0.08);
      this.mainSubGain.gain.setTargetAtTime(Math.min(0.28, (mainT * 0.16 + vtolT * 0.07) * groundBoost), t, 0.06);
      this.mainSubOsc.frequency.setTargetAtTime(40 + mainT * 38, t, 0.08);
    }

    if (this.vtolGain && this.vtolFilter) {
      this.vtolGain.gain.setTargetAtTime(Math.min(0.36, vtolT * 0.24 * groundBoost), t, 0.05);
      this.vtolFilter.frequency.setTargetAtTime(340 + vtolT * 480, t, 0.06);
    }

    if (this.windGain && this.windFilter) {
      const qIntensity = Math.min(1, (ship.dynamicPressure || 0) / 4800);
      const aeroIntensity = Math.min(1, (ship.atmosphericDensity * ship.speed) / 95);
      const totalWind = Math.min(1, Math.max(aeroIntensity, qIntensity) * 0.65 + ship.reentryHeat * 0.78);
      this.windGain.gain.setTargetAtTime(totalWind * 0.3, t, 0.1);
      this.windFilter.frequency.setTargetAtTime(200 + totalWind * 1020, t, 0.1);
    }

    if (this.warpOsc && this.warpGain) {
      if (jump.phase === 'CHARGING') {
        const p = jump.phaseProgress;
        this.warpOsc.frequency.setTargetAtTime(85 + p * 340, t, 0.05);
        this.warpGain.gain.setTargetAtTime(0.08 + p * 0.22, t, 0.05);
      } else if (jump.phase === 'JUMPING') {
        this.warpOsc.frequency.setTargetAtTime(140 + Math.sin(t * 14) * 18, t, 0.06);
        this.warpGain.gain.setTargetAtTime(0.28, t, 0.06);
      } else if (jump.phase === 'ARRIVING') {
        const p = jump.phaseProgress;
        this.warpOsc.frequency.setTargetAtTime(220 * (1 - p * 0.65), t, 0.08);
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
      const interval = 0.85 - proximity * 0.67; // 0.85s at 120m -> 0.18s near touchdown
      if (t - this.lastRadarPingTime >= interval) {
        this.lastRadarPingTime = t;
        const fast = -ship.verticalSpeed > SHIP_CONSTANTS.SAFE_LANDING_SPEED;
        this.playRadarPing(fast, proximity);
      }
    }

    if (this.ambientGain) {
      const spaceBlend = ship.landed ? 0.025 : 0.05;
      this.ambientGain.gain.setTargetAtTime(spaceBlend, t, 0.3);
    }
  }

  public playTouchdown(impactSpeed: number, landingScore?: string | null): void {
    if (!this.initialized || !this.ctx || !this.masterGain || this.muted) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    const intensity = Math.min(1, Math.max(0.2, impactSpeed / 15));
    osc.frequency.setValueAtTime(108, t);
    osc.frequency.exponentialRampToValueAtTime(30, t + 0.24);
    gain.gain.setValueAtTime(intensity * 0.48, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.28);
    osc.connect(gain).connect(this.masterGain);
    osc.start(t);
    osc.stop(t + 0.3);

    // Subtle harmonic confirmation chime for precision or starport pad landings
    if (
      landingScore === 'STARPORT PAD TOUCHDOWN' ||
      landingScore === 'PRECISION LANDING'
    ) {
      const notes = landingScore === 'STARPORT PAD TOUCHDOWN' ? [523.25, 659.25, 783.99] : [523.25, 659.25];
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
    osc.frequency.setValueAtTime(190, t);
    osc.frequency.exponentialRampToValueAtTime(38, t + 0.55);
    gain.gain.setValueAtTime(0.5, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.6);
    osc.connect(gain).connect(this.masterGain);
    osc.start(t);
    osc.stop(t + 0.65);
  }

  public dispose(): void {
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.initialized = false;
  }
}
