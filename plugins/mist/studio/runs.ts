// Runs of the Mist Simulator, in the tab: the solver on the page's WebGPU (solver/), its frames written into the tab's project
// through the resolver, whichever backend holds it (the local server in development, the browser's folder in the published studio).
// One run at a time (the Footsteps demo's box takes about 3 GB of the GPU). A run that stops, or ends, leaves a checkpoint beside its frames
// (`resume/`: the air, the two frames of it kept, the droplets), and the next Start goes on from the last frame written while what
// that state was made of still holds; Start Over clears every frame it made before and begins again.
import type { Id, Params } from "@3js-studio/scene";
import * as THREE from "three";
import { reactive, ref } from "vue";

import { stepsIn } from "../../../apps/studio/src/lib/footsteps.ts";
import { tabProject } from "../../../apps/studio/src/lib/project/project.ts";
import { backendOf } from "../../../apps/studio/src/lib/project/resolver.ts";
import { model, sceneView } from "../../../apps/studio/src/lib/studio.ts";
import { forgetVolumeHeaders } from "../../../apps/studio/src/lib/volumes/fileVolume.ts";
import { cacheFolder } from "../settings.ts";
import { mistDevice, NEEDS_WEBGPU } from "../solver/gpu.ts";
import { run as runSolver } from "../solver/run.ts";
import type { Setup } from "../solver/setup.ts";
import { type FrameOut, MistSolver } from "../solver/solver.ts";
import { emissionMaps } from "./maps.ts";
import { setupOf, TYPE } from "./simulator.ts";
import type { ObjectMesh } from "./solids.ts";
import { TO_THREE } from "./space.ts";

export interface Frame {
  frame: number;
  bytes: number;
}
export type Stage = "starting" | "air" | "droplets" | "frames" | "saving" | "done" | "stopped" | "failed";
export interface RunState {
  stage: Stage;
  message: string;
  from: number;
  to: number;
  airFrom: number;
  dropFrom: number;
  /** The frame of air and of droplets stepped. */
  air: number;
  drops: number;
  written: number[];
  seconds: number;
  running: boolean;
  /** Gone on from a checkpoint at this frame of droplets. */
  resumed?: number;
  gpuBytes?: number;
}
export interface Status {
  folder: string;
  frames: Frame[];
  /** The checkpoint beside the frames: the last frame of droplets it holds. */
  resume: { drops: number; air: number; bytes: number } | null;
  run?: RunState;
}

/** Whether this browser gives WebGPU: known once asked. */
export const gpuThere = ref<boolean | null>(null);
export async function askGpu(): Promise<boolean> {
  try {
    await mistDevice();
    gpuThere.value = true;
  } catch {
    gpuThere.value = false;
  }
  return gpuThere.value;
}

/** Each simulator's last status, by node id. */
export const statuses = reactive(new Map<Id, Status | { error: string }>());
const running = new Map<Id, { state: RunState; stop: boolean }>();

const simulatorOf = (id: Id) => {
  const node = model.doc.nodes[id];
  const base = node?.object ? model.doc.objects[node.object]?.base : undefined;
  return node && base?.kind === "helper" && base.type === TYPE ? { node, params: base.params as Params } : null;
};
/** The simulators in the scene, by node. */
export const simulators = () => Object.values(model.doc.nodes).filter((n) => simulatorOf(n.id)).map((n) => n.id);

/** Why a simulator can't run now, or null. */
export function cantRun(id: Id): string | null {
  if (gpuThere.value === false) return NEEDS_WEBGPU;
  if (!tabProject.value) return "The frames are written into the tab's project: make or open one (File > New Project or Open Project).";
  if (!simulatorOf(id)) return "Select a Mist Simulator.";
  const other = [...running.keys()].find((k) => k !== id);
  if (other) return `${model.doc.nodes[other]?.name ?? "Another simulator"} is running: one at a time.`;
  return null;
}

/** An object's mesh in its own space (Max's axes, the scene's units), from what the views draw. */
function meshOf(id: Id): ObjectMesh | null {
  const group = sceneView.groupOf(id);
  if (!group) return null;
  group.updateMatrixWorld(true);
  const toObject = new THREE.Matrix4().copy(TO_THREE).invert().multiply(new THREE.Matrix4().copy(group.matrixWorld).invert());
  const positions: number[] = [];
  const index: number[] = [];
  const v = new THREE.Vector3();
  group.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry?.attributes.position) return;
    const m = new THREE.Matrix4().multiplyMatrices(toObject, mesh.matrixWorld);
    const p = mesh.geometry.attributes.position;
    const start = positions.length / 3;
    for (let i = 0; i < p.count; i++) positions.push(...v.fromBufferAttribute(p, i).applyMatrix4(m).toArray());
    const ix = mesh.geometry.index;
    if (ix) for (let i = 0; i < ix.count; i++) index.push(start + ix.getX(i));
    else for (let i = 0; i < p.count; i++) index.push(start + i);
  });
  return positions.length ? { positions, index } : null;
}

/** A simulator's setup as the scene has it now. */
export async function setupNow(id: Id) {
  const sim = simulatorOf(id);
  if (!sim) throw new Error("Select a Mist Simulator.");
  const steps = stepsIn(model.doc, null).map((s) => [s.time, s.x, s.y] as [number, number, number]);
  const maps = await emissionMaps(model.doc, sim.params);
  return { sim, ...setupOf(model.doc, id, sim.params, { meshOf, steps, mapOf: (e) => maps.get(e) }) };
}

const framePath = (folder: string, f: number) => `${folder}/steam.${String(f).padStart(4, "0")}.vdb`;

/** The frame a file in a simulator's folder is, by the very name framePath gives it; null for any other file. */
function frameNamed(path: string): number | null {
  const frame = Number(/\/steam\.0*(-?\d+)\.vdb$/.exec(path)?.[1] ?? NaN);
  return path === framePath(path.slice(0, path.lastIndexOf("/")), frame) ? frame : null;
}

/** Removes a simulator's frames (those `which` picks), and marks its checkpoint as spent; throws where it can't. */
async function clearFrames(folder: string, which: (frame: number) => boolean): Promise<void> {
  const backend = backendOf();
  // Said in the checkpoint's own file, not by removing it: the local server removes frames only. Its parts are written over as the run
  // ends. Written first, so the folder is there, and a listing that fails is a failure.
  await backend.write(`${folder}/resume/state.json`, "null");
  // Again until none is left: a listing stops at 5,000 files.
  for (let first = ""; ; ) {
    const old = (await backend.list(folder, false)).filter((e) => {
      const frame = e.kind === "file" ? frameNamed(e.path) : null;
      return frame !== null && which(frame);
    });
    if (!old.length) return;
    if (old[0]!.path === first) throw new Error(`${first} is still there`);
    first = old[0]!.path;
    for (const e of old) await backend.remove(e.path);
  }
}

/** What a checkpoint depends on: the setup but the frames written, its frames of air up to `air` (a hash). */
function signature(s: Setup, air: number): string {
  const n = air - s.airFrom + 2;
  const plain = JSON.stringify({ ...s, from: undefined, to: undefined, solids: s.solids.map((x) => ({ ...x, poses: x.poses.slice(0, n), shape: x.shape.kind === "box" ? x.shape : { ...x.shape.field, depth: hashOf(x.shape.field.depth) } })), emitters: s.emitters.map((e) => ({ ...e, map: e.map && hashOf(e.map.frames instanceof Float32Array ? e.map.frames : new Float32Array()) })) });
  return hashOf(plain);
}
function hashOf(x: string | Float32Array): string {
  let h = 0x811c9dc5;
  const bytes = typeof x === "string" ? new TextEncoder().encode(x) : new Uint8Array(x.buffer, x.byteOffset, x.byteLength);
  for (const b of bytes) h = Math.imul(h ^ b, 0x01000193) >>> 0;
  return h.toString(16);
}

/** A simulator's status: its frames in the project, its checkpoint, its run. */
export async function refresh(id: Id): Promise<Status | { error: string }> {
  const sim = simulatorOf(id);
  const project = tabProject.value;
  if (!sim || !project) return { error: cantRun(id) ?? "" };
  const folder = cacheFolder(sim.node.name);
  let status: Status | { error: string };
  try {
    const entries = await backendOf().list(folder, true).catch(() => []);
    const frames = entries
      .flatMap((e) => {
        const m = /(?:^|\/)steam\.(-?\d+)\.vdb$/.exec(e.path);
        return m && e.kind === "file" ? [{ frame: Number(m[1]), bytes: e.size ?? 0 }] : [];
      })
      .sort((a, b) => a.frame - b.frame);
    const state = entries.some((e) => /resume\/state\.json$/.test(e.path)) ? (JSON.parse(new TextDecoder().decode(await backendOf().read(`${folder}/resume/state.json`))) as { dropsAt: number; airAt: number }) : null;
    const bytes = entries.filter((e) => /\/resume\//.test(e.path)).reduce((s, e) => s + (e.size ?? 0), 0);
    const live = running.get(id)?.state;
    status = { folder, frames, resume: state ? { drops: state.dropsAt, air: state.airAt, bytes } : null, ...(live ? { run: { ...live, written: [...live.written] } } : statuses.get(id) && "run" in statuses.get(id)! ? { run: (statuses.get(id) as Status).run } : {}) };
  } catch (error) {
    status = { error: error instanceof Error ? error.message : String(error) };
  }
  statuses.set(id, status);
  return status;
}

let worker: Worker | null = null;
let asks = 0;
const waiting = new Map<number, (r: { bytes?: Uint8Array; error?: string }) => void>();
function encode(out: FrameOut): Promise<Uint8Array> {
  worker ??= new Worker(new URL("./frameWorker.ts", import.meta.url), { type: "module" });
  worker.onmessage = (e: MessageEvent<{ id: number; bytes?: Uint8Array; error?: string }>) => {
    waiting.get(e.data.id)?.(e.data);
    waiting.delete(e.data.id);
  };
  const id = ++asks;
  return new Promise((done, fail) => {
    waiting.set(id, (r) => (r.bytes ? done(r.bytes) : fail(new Error(r.error ?? "the frame wasn't written"))));
    worker!.postMessage({ id, out }, [out.values.buffer, out.origins.buffer, out.air.values.buffer]);
  });
}

/**
 * Starts a run: from the checkpoint where it still holds and the frames before it are there (`over` begins again), else from the
 * air's first frame, the range's frames cleared as it starts; with `over`, every frame made before: those of an earlier, longer
 * range would play on after the new ones.
 */
export async function startRun(id: Id, { over = false } = {}): Promise<Status | { error: string }> {
  const why = cantRun(id);
  if (why) throw new Error(why);
  if (running.has(id)) throw new Error("It is running already: stop it first.");
  const { sim, setup, fileOffset, notes } = await setupNow(id);
  const folder = cacheFolder(sim.node.name);
  const state: RunState = { stage: "starting", message: notes.join(" ") || "Starting…", from: setup.from, to: setup.to, airFrom: setup.airFrom, dropFrom: setup.dropFrom, air: setup.airFrom - 1, drops: setup.dropFrom - 1, written: [], seconds: 0, running: true };
  const job = reactive({ state, stop: false });
  running.set(id, job);
  void work(id, folder, setup, fileOffset, over, job);
  return refresh(id);
}

async function work(id: Id, folder: string, setup: Setup, fileOffset: [number, number, number], over: boolean, job: { state: RunState; stop: boolean }) {
  const state = job.state;
  const backend = backendOf();
  const t0 = performance.now();
  let solver: MistSolver | null = null;
  try {
    const device = await mistDevice();
    solver = new MistSolver(device, setup, { fileOffset });
    state.gpuBytes = solver.bytes;
    // go on from the checkpoint where it holds
    const status = await refresh(id);
    const resume = !over && "resume" in status ? status.resume : null;
    let resumed = false;
    if (resume && resume.drops < setup.to) {
      const kept = JSON.parse(new TextDecoder().decode(await backend.read(`${folder}/resume/state.json`))) as { signature: string; airAt: number; dropsAt: number; keptFrames: [number | null, number | null]; nextKept: number };
      const have = new Set("frames" in status ? status.frames.map((f) => f.frame) : []);
      const before = Array.from({ length: Math.max(0, kept.dropsAt - setup.from + 1) }, (_, k) => setup.from + k).every((f) => have.has(f));
      if (kept.signature === signature(setup, kept.airAt) && before) {
        state.message = `Going on from frame ${kept.dropsAt}…`;
        const parts = new Map<string, Uint8Array>();
        for (const name of ["air-v0.bin", "air-v1.bin", "air-v2.bin", "air-t.bin", "kept-0.bin", "kept-1.bin", ...[0, 1, 2, 3].flatMap((b) => [`drops-${b}.bin`, `drop-state-${b}.bin`])]) parts.set(name, await backend.read(`${folder}/resume/${name}`));
        solver.restore(kept, (name) => parts.get(name)!);
        state.resumed = kept.dropsAt;
        state.written = Array.from({ length: Math.max(0, kept.dropsAt - setup.from + 1) }, (_, k) => setup.from + k);
        resumed = true;
      }
    }
    if (!resumed) {
      state.message = over ? "Clearing the frames made before…" : "Clearing the range's frames…";
      try {
        await clearFrames(folder, (f) => over || (f >= setup.from && f <= setup.to));
      } catch (error) {
        throw new Error(`The frames made before couldn't be cleared, so nothing was run: ${error instanceof Error ? error.message : String(error)}`);
      }
      solver.startAir();
      solver.startDroplets();
    }
    const done = await runSolver(solver, {
      async write(out) {
        const bytes = await encode(out);
        await backend.write(framePath(folder, out.frame), new Blob([bytes as Uint8Array<ArrayBuffer>]));
        state.written.push(out.frame);
        state.gpuBytes = Math.max(state.gpuBytes ?? 0, solver!.bytes);
        forgetVolumeHeaders();
      },
      progress(p) {
        state.stage = p.stage;
        state.air = p.air;
        state.drops = p.drops;
        state.seconds = (performance.now() - t0) / 1000;
        state.message =
          p.stage === "air" ? `The air, frame ${p.air} (the droplets start at ${setup.dropFrom}).` : p.stage === "droplets" ? `The air and the droplets, frame ${p.drops} (frames from ${setup.from}).` : `Frame ${p.drops}: ${state.written.length} of ${setup.to - setup.from + 1} written.`;
      },
      stopping: () => job.stop,
    });
    state.stage = "saving";
    state.message = "Keeping where it stands, to go on from…";
    const cp = await solver.checkpoint();
    for (const [name, bytes] of cp.parts) await backend.write(`${folder}/resume/${name}`, new Blob([bytes as Uint8Array<ArrayBuffer>]));
    await backend.write(`${folder}/resume/state.json`, JSON.stringify({ ...cp.state, signature: signature(setup, cp.state.airAt) }));
    state.stage = done.finished ? "done" : "stopped";
    state.seconds = (performance.now() - t0) / 1000;
    state.message = done.finished ? `Done: frames ${setup.from} to ${setup.to} in ${Math.round(state.seconds)} s${state.resumed !== undefined ? `, going on from frame ${state.resumed}` : ""}.` : `Stopped at frame ${solver.dropsAt}. Start goes on from there.`;
  } catch (error) {
    state.stage = "failed";
    state.message = error instanceof Error ? error.message : String(error);
  } finally {
    solver?.destroy();
    state.running = false;
    state.seconds = (performance.now() - t0) / 1000;
    running.delete(id);
    const last = await refresh(id);
    if ("folder" in last) statuses.set(id, { ...last, run: { ...state, written: [...state.written] } });
    forgetVolumeHeaders();
  }
}

/** Stops a run at its next frame; it keeps a checkpoint to go on from. */
export async function stopRun(id: Id): Promise<Status | { error: string }> {
  const job = running.get(id);
  if (job) job.stop = true;
  return refresh(id);
}

/** Follows a simulator's run until it ends, every second. */
const following = new Set<Id>();
export function follow(id: Id): void {
  if (following.has(id)) return;
  following.add(id);
  const tick = async () => {
    const status = await refresh(id);
    if (running.has(id) || ("run" in status && status.run?.running)) setTimeout(tick, 1000);
    else following.delete(id);
  };
  void tick();
}
export const isRunning = (id: Id) => running.has(id);

/** Frames made, as runs of consecutive numbers: [first, last, bytes]. */
export function frameRanges(frames: Frame[]): { first: number; last: number; bytes: number }[] {
  const out: { first: number; last: number; bytes: number }[] = [];
  for (const f of frames) {
    const last = out.at(-1);
    if (last && f.frame === last.last + 1) {
      last.last = f.frame;
      last.bytes += f.bytes;
    } else out.push({ first: f.frame, last: f.frame, bytes: f.bytes });
  }
  return out;
}

export const gb = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`);
