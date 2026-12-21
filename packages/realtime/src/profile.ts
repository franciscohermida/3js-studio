// Real-time quality profiles and per-effect GPU timing types. The finish's values are the scene's look record (look.ts).

export type QualityPresetId = "high" | "light";

export interface QualityPreset {
  id: QualityPresetId;
  label: string;
  /** Resolution scale for the primary scene render (1.0 = native, 0.75 for laptop). */
  renderScale: number;
  /** Water FFT grid size for the steps' waves (power of 2). */
  waterGrid: 512 | 256;
  /** Water ambient/breath FFT grid size. */
  breathGrid: 256 | 128;
  /** Planar reflection render target scale relative to scene buffer. */
  reflectionScale: number;
  /** Steam volume compute internal scale relative to scene buffer. */
  steamScale: number;
  /** Primary ray-march step size inside occupied 32 mm macrocells (metres). */
  steamStepM: number;
  /** Shadow cache march step size (metres). */
  steamShadowStepM: number;
  /** Enable steam reflection in water. */
  steamWaterRefl: boolean;
  /** Temporal blend factor for steam noise cleanup (0 = off, 0.85 = strong EMA). */
  steamTemporalAlpha: number;
  /** Water mesh subdivision density. */
  waterMeshSegs: number;
}

export const QUALITY_PRESETS: Record<QualityPresetId, QualityPreset> = {
  high: {
    id: "high",
    label: "High (1440p · 60 fps)",
    renderScale: 1.0,
    waterGrid: 512,
    breathGrid: 256,
    reflectionScale: 0.5,
    steamScale: 0.5,
    steamStepM: 0.008,
    steamShadowStepM: 0.016,
    steamWaterRefl: true,
    steamTemporalAlpha: 0.72,
    waterMeshSegs: 256,
  },
  light: {
    id: "light",
    label: "Light (Laptop · 30 fps)",
    renderScale: 0.75,
    waterGrid: 256,
    breathGrid: 128,
    reflectionScale: 0.35,
    steamScale: 0.5,
    steamStepM: 0.012,
    steamShadowStepM: 0.024,
    steamWaterRefl: false,
    steamTemporalAlpha: 0.78,
    waterMeshSegs: 160,
  },
};

export interface EffectToggles {
  waterSim: boolean;
  planarReflection: boolean;
  steamVolume: boolean;
  postFinish: boolean;
}

export interface FrameTimings {
  /** GPU milliseconds of the water's cooks: the idle water and breath tiles, the fine and the wide grids of steps. */
  waterTilesMs: number;
  waterFineMs: number;
  waterWideMs: number;
  /** GPU milliseconds of the steam's light cache and march. */
  /** The beam from above: its light and its haze (litAir.ts). */
  airMs: number;
  steamMs: number;
  /** GPU milliseconds of three's render passes together: the water's reflection, the scene, the finish. */
  renderMs: number;
  totalGpuMs: number;
  /** Milliseconds between this frame and the last (what a player sees), and the page's own work in it. */
  frameMs: number;
  cpuMs: number;
  hasGpuTimestamps: boolean;
}
