export * from "./types.ts";
import type { TracerId, TracerKind } from "./types.ts";

/**
 * Every tracer, each loaded only when chosen. An app that wants just one imports its own entry
 * (`@3js-studio/renderers/mutracer`) and installs only that tracer.
 */
export const TRACERS: TracerKind[] = [
  {
    id: "mutracer",
    label: "MuTracer",
    note: "GPU; follows edits, for heavy scenes",
    needsWebGPU: false,
    load: async () => (await import("./mutracer.ts")).makeTracer,
  },
  {
    id: "three-gpu-pathtracer",
    label: "three-gpu-pathtracer",
    note: "GPU, WebGPU only, on three's own renderer",
    needsWebGPU: true,
    load: async () => (await import("./threeGpuPathtracer.ts")).makeTracer,
  },
  {
    id: "boa-ray",
    label: "boa-ray",
    note: "CPU, in workers; aims to match V-Ray",
    needsWebGPU: false,
    load: async () => (await import("./boaRay.ts")).makeTracer,
  },
];

/** Whether it can run in this browser. */
export const canRun = (kind: TracerKind) => !kind.needsWebGPU || !!(navigator as Navigator & { gpu?: unknown }).gpu;

export const tracerKind = (id: string) => TRACERS.find((t) => t.id === tracerIdOf(id));

/**
 * boa-ray's id before the renderer was renamed (2026-12-14). A setting saved under it, or an agent's call that still
 * says it, reads as boa-ray: tracerIdOf, and the studio's stored settings once (render.ts, activeShade.ts).
 */
export const FORMER_ID = "fray";
export const tracerIdOf = (id: string): TracerId => (id === FORMER_ID ? "boa-ray" : id) as TracerId;
