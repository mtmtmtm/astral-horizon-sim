import type { JumpState, ShipState } from '../core/types.ts';

/**
 * Pure WebAudio procedural synthesizer for Astral Horizon.
 * Generates engine thrusters, VTOL lift, atmospheric wind/reentry roar,
 * space ambience, hyperspace warp sweep, and touchdown cues without external audio files.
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

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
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

    // 3. Atmospheric Wind / Reentry plasma roar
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

    if (this.mainNoiseGain && this.mainFilter && this.mainSubGain && this.mainSubOsc) {
      this.mainNoiseGain.gain.setTargetAtTime(mainT * 0.34, t, 0.06);
      this.mainFilter.frequency.setTargetAtTime(160 + mainT * 620, t, 0.08);
      this.mainSubGain.gain.setTargetAtTime(mainT * 0.16, t, 0.06);
      this.mainSubOsc.frequency.setTargetAtTime(42 + mainT * 38, t, 0.08);
    }

    if (this.vtolGain && this.vtolFilter) {
      this.vtolGain.gain.setTargetAtTime(vtolT * 0.24, t, 0.05);
      this.vtolFilter.frequency.setTargetAtTime(340 + vtolT * 480, t, 0.06);
    }

    if (this.windGain && this.windFilter) {
      const aeroIntensity = Math.min(1, (ship.atmosphericDensity * ship.speed) / 95);
      const totalWind = Math.min(1, aeroIntensity * 0.65 + ship.reentryHeat * 0.75);
      this.windGain.gain.setTargetAtTime(totalWind * 0.28, t, 0.1);
      this.windFilter.frequency.setTargetAtTime(220 + totalWind * 980, t, 0.1);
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

    if (this.ambientGain) {
      const spaceBlend = ship.landed ? 0.025 : 0.05;
      this.ambientGain.gain.setTargetAtTime(spaceBlend, t, 0.3);
    }
  }

  public playTouchdown(impactSpeed: number): void {
    if (!this.initialized || !this.ctx || !this.masterGain || this.muted) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    const intensity = Math.min(1, Math.max(0.2, impactSpeed / 15));
    osc.frequency.setValueAtTime(105, t);
    osc.frequency.exponentialRampToValueAtTime(32, t + 0.22);
    gain.gain.setValueAtTime(intensity * 0.45, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
    osc.connect(gain).connect(this.masterGain);
    osc.start(t);
    osc.stop(t + 0.28);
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
