// What the passes three records cost the GPU, each timed alone and added up: a page's render passes, and three's own compute. (gpuTimer.ts
// times the compute passes a page records itself.)
//
// three's GPUTimer times a stretch of a frame from its first pass's start to its last one's end, the waits between them too, so a frame held
// back by the page's own work reads as a slow GPU, and a quality ladder lowers the picture for nothing. Here each pass has a timer of its own,
// open only while the pass takes its pair of timestamps.
import type { WebGPURenderer } from "three/webgpu";

/** What is three's own (its Backend.js and WebGPUBackend.js). A device without timestamps gives null. */
interface TimedBackend {
  initTimestampQuery(context: { isRenderContext?: boolean }, descriptor: unknown): void;
  beginTimer(): object | null;
  endTimer(timer: object | null): Promise<{ delta: number } | null>;
}

/** GPU milliseconds, each kind of pass added up; 0 where the device has no timestamps. */
export interface PassSums {
  render: number;
  compute: number;
}

export class PassTimes {
  #passes: Promise<{ kind: keyof PassSums; ms: number }>[] | null = null;

  constructor(renderer: WebGPURenderer) {
    const backend = renderer.backend as unknown as TimedBackend;
    const init = backend.initTimestampQuery;
    backend.initTimestampQuery = (context, descriptor) => {
      if (!this.#passes) return init.call(backend, context, descriptor);
      const timer = backend.beginTimer();
      init.call(backend, context, descriptor);
      const kind = context.isRenderContext ? "render" : "compute";
      this.#passes.push(backend.endTimer(timer).then((t) => ({ kind, ms: t?.delta ?? 0 })));
    };
  }

  /** From here to `end`, every pass three records is timed. */
  begin(): void {
    this.#passes = [];
  }

  /** The passes since `begin`, once the GPU has run them and three has read their times back: a frame or two later, so not while the page is hidden, when no frame comes. */
  async end(): Promise<PassSums> {
    const passes = this.#passes ?? [];
    this.#passes = null;
    const sums = { render: 0, compute: 0 };
    for (const { kind, ms } of await Promise.all(passes)) sums[kind] += ms;
    return sums;
  }
}
