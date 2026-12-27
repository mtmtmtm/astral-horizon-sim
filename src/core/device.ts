export interface QualityProfile {
  isMobile: boolean;
  isTouch: boolean;
  isPrimaryTouch: boolean;
  maxDpr: number;
  bloomSamples: number;
  bloomResolutionScale: number;
  bloomEnabled: boolean;
  terrainMaxDepth: number;
  terrainSplitsPerFrame: number;
}

export function isPrimaryTouchDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const coarse =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches;
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const mobileUa = /iPhone|iPad|iPod|Android|Mobile/i.test(ua);
  return coarse || mobileUa;
}

export function isTouchDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const maxTouch = typeof navigator !== 'undefined' ? navigator.maxTouchPoints || 0 : 0;
  return isPrimaryTouchDevice() || maxTouch > 0 || 'ontouchstart' in window;
}

export function isMobileDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const mobileUa = /iPhone|iPad|iPod|Android|Mobile/i.test(ua);
  const smallScreen = Math.min(window.innerWidth, window.innerHeight) <= 920;
  return mobileUa || (isPrimaryTouchDevice() && smallScreen);
}

export function getQualityProfile(): QualityProfile {
  const isPrimaryTouch = isPrimaryTouchDevice();
  const isTouch = isTouchDevice();
  const isMobile = isMobileDevice();

  if (isMobile) {
    return {
      isMobile: true,
      isTouch,
      isPrimaryTouch,
      maxDpr: Math.min(window.devicePixelRatio || 1, 1.5),
      // Avoid 4x MSAA on HalfFloat targets on iOS Safari to prevent GPU memory crashes
      bloomSamples: 0,
      bloomResolutionScale: 0.5,
      bloomEnabled: true,
      // Depth 12 on 600 km planets yields ~20 m surface triangles right under the ship
      terrainMaxDepth: 12,
      terrainSplitsPerFrame: 10,
    };
  }

  return {
    isMobile: false,
    isTouch,
    isPrimaryTouch,
    maxDpr: Math.min(window.devicePixelRatio || 1, 2),
    bloomSamples: 4,
    bloomResolutionScale: 1.0,
    bloomEnabled: true,
    // Depth 14 on 600 km planets yields ~5 m surface triangles right under the landing gear
    terrainMaxDepth: 14,
    terrainSplitsPerFrame: 16,
  };
}
