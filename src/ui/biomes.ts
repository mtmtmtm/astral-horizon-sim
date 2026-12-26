import type { BiomeType } from '../core/types.ts';

export const BIOME_INFO: Record<BiomeType, { label: string; color: string }> = {
  temperate: { label: 'Temperate', color: '#6fdc8c' },
  oceanic: { label: 'Oceanic', color: '#3f9dff' },
  volcanic: { label: 'Volcanic', color: '#ff6a3d' },
  ice: { label: 'Ice', color: '#c4ecff' },
  desert: { label: 'Desert', color: '#eab765' },
  jungle: { label: 'Jungle', color: '#22b573' },
  crystal: { label: 'Crystal', color: '#b88cff' },
  toxic: { label: 'Toxic', color: '#c0dc3c' },
  barren: { label: 'Barren', color: '#9ba6b5' },
  gas_giant: { label: 'Gas Giant', color: '#ffc9a0' },
};
