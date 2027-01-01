// How finely a frame's parts are drawn over the ladder's rung (qualityLadder.ts), by name, and what a frame's parts cost.

export type QualityPresetId = "high" | "light";

export interface QualityPreset {
  id: QualityPresetId;
  /** Resolution scale for the primary scene render (1 its own). */
  renderScale: number;
  /** Planar reflection render target scale relative to scene buffer. */
  reflectionScale: number;
  /** A volume's layer (litVolume.ts), a share of the picture's size. */
  layerScale: number;
}

export const QUALITY_PRESETS: Record<QualityPresetId, QualityPreset> = {
  high: {
    id: "high",
    renderScale: 1.0,
    reflectionScale: 0.5,
    layerScale: 0.5,
  },
  light: {
    id: "light",
    renderScale: 0.75,
    reflectionScale: 0.35,
    layerScale: 0.5,
  },
};

export interface FrameTimings {
  /** GPU milliseconds of the water's cooks: the idle water and breath tiles, the fine and the wide grids of steps. */
  waterTilesMs: number;
  waterFineMs: number;
  waterWideMs: number;
  /** The beam from above: its light and its haze (litAir.ts). */
  airMs: number;
  /** The steam's: its light cache and its march (litVolume.ts). */
  steamMs: number;
  /** GPU milliseconds of three's render passes together: the water's reflection, the scene, the finish. */
  renderMs: number;
  totalGpuMs: number;
  /** Milliseconds between this frame and the last (what a player sees), and the page's own work in it. */
  frameMs: number;
  cpuMs: number;
  hasGpuTimestamps: boolean;
}
