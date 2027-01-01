// A range of frames as one .vrscene, as V-Ray animates one: what stays the same is written once, a value that changes
// is keyed, `interpolate((frame, value), …)`, and a mesh that deforms goes as a file for each version of it (.vrmesh), named
// by frame. A renderer then loads the scene once for the whole range (boa-ray's `--frames`). Written frame by frame, 270
// frames of a 54 MB scene were 270 loads of the same images and meshes.
import { materialsReady } from "@3js-studio/materials";
import { type MeshData, sameMesh, writeVrmesh } from "@3js-studio/renderers/vrmesh";
import { currentTime, showFrame } from "../animation.ts";
import { materialsSettled, pause, pluginWorkDone, sceneArrived, sceneArriving, yieldToPage } from "../settled.ts";
import { model } from "../studio.ts";
import { objectNameOf, pluginsForRender } from "./render.ts";
import { type VrPlugin, type Vrscene, vrsceneText } from "./vrscene.ts";
import { HEAVY } from "./vrsceneEdit.ts";

export interface RangeOptions {
  from: number;
  to: number;
  /** Every how many frames (1). */
  every?: number;
  /**
   * Objects whose mesh is in files already, by object name: a simulation's frames, written with `writeVrmesh` in the
   * object's own space. `#` stands for the frame's digits ("water.####.vrmesh").
   */
  proxies?: Record<string, string>;
  bakeChannel?: number;
  /** For V-Ray, which has no plugin for a Code Map: their slots go at their own values. */
  forVRay?: boolean;
  /**
   * How each frame's scene is written, given the names of the files the range has already: as `pluginsForRender` does, for a
   * renderer on the disk, without one. With one, the static meshes past `HEAVY` go as files too, as the tab sends its own renderer them.
   */
  scene?: (has: (name: string) => boolean) => Promise<Vrscene>;
  /** Takes each file as it is made, so a long range isn't held in memory. */
  write: (name: string, bytes: Uint8Array) => Promise<void>;
  progress?: (done: number, total: number) => void;
  /** Says what of the scene it is waiting for before the first frame (in words), and [] once it has it all. */
  waiting?: (what: string[]) => void;
  /** How long to wait for the scene to arrive whole before refusing, in milliseconds (five minutes). */
  sceneLimit?: number;
  /** Stops it between frames when it is aborted. */
  signal?: AbortSignal;
}

export interface RangeResult {
  frames: number;
  /** The objects whose mesh deforms, and how many versions of it were written. */
  deforming: Record<string, number>;
  /** What changes, as plugin.parameter, beyond meshes. */
  keyed: string[];
  files: number;
  bytes: number;
  /** What the scene went without (images that hadn't loaded). */
  warning?: string;
  /** The materials written plain, and the maps left out beside or under Code Maps, as `Vrscene` has them. */
  plain?: string[];
  /** The Bitmaps with Break Up Tiling written repeating. */
  repeating?: string[];
  without?: Vrscene["without"];
}

/** A value's history: the frame each new value began, and the last frame it was seen. */
type Run = { from: number; to: number; value: string };
interface Track {
  type: string;
  params: Map<string, Run[]>;
  meshes: { from: number; to: number; data: MeshData }[];
  seen: Run[];
}

const digits = (frame: number, width = 4) => (frame < 0 ? "-" : "") + String(Math.abs(frame)).padStart(width, "0");

/** One value, or its keys: a value that held for a while has a key where it stops too, so nothing drifts towards the next. */
function keyed(runs: Run[]): string {
  if (runs.length === 1) return runs[0]!.value;
  const keys = runs.flatMap((r, k) => (r.to > r.from && k < runs.length - 1 ? [[r.from, r.value], [r.to, r.value]] : [[r.from, r.value]]));
  return `interpolate(${keys.map(([frame, value]) => `(${frame}, ${value})`).join(", ")})`;
}

function extend(runs: Run[], frame: number, value: string): void {
  const last = runs.at(-1);
  if (last?.value === value) last.to = frame;
  else runs.push({ from: frame, to: frame, value });
}

/** Writes the range's files, `scene.vrscene` last; the time slider goes back where it was. */
export async function writeRange(options: RangeOptions): Promise<RangeResult> {
  const step = Math.max(1, Math.round(options.every ?? 1));
  const frames: number[] = [];
  for (let f = Math.round(options.from); f <= options.to; f += step) frames.push(f);
  if (!frames.length) throw new Error(`No frames from ${options.from} to ${options.to}.`);
  const result: RangeResult = { frames: frames.length, deforming: {}, keyed: [], files: 0, bytes: 0 };
  const write = async (name: string, bytes: Uint8Array) => {
    result.files++;
    result.bytes += bytes.length;
    await options.write(name, bytes);
  };
  const tracks = new Map<string, Track>();
  const sent = new Set<string>();
  const objects = new Map<string, string>();
  const missing = new Set(Object.keys(options.proxies ?? {}));
  const unknown = [...missing].filter((name) => !Object.values(model.doc.nodes).some((n) => n.name === name));
  if (unknown.length) throw new Error(`No object ${unknown.map((m) => `"${m}"`).join(", ")} in the scene, to take a mesh from files.`);
  const meshFile = (name: string, frame: number) => `${name}.${digits(frame)}.vrmesh`;
  // The whole scene first: begun in a tab that had just opened it, a range wrote the frames before the open's objects landed
  // without them, keyed hidden. It waits, saying for what, and refuses rather than write part of the scene.
  const until = performance.now() + (options.sceneLimit ?? 300_000);
  for (let left = sceneArriving(); left.length; left = sceneArriving()) {
    options.signal?.throwIfAborted();
    if (performance.now() > until) throw new Error(`The scene hadn't finished arriving in this tab after ${Math.round((options.sceneLimit ?? 300_000) / 1000)} s (${left.join("; ")}), so nothing was exported.`);
    options.waiting?.(left);
    await pause(100);
  }
  options.waiting?.([]);
  const was = currentTime.value;
  /** What the first frame's materials were still without when it was written. */
  let unloaded = { images: 0, compiling: 0 };
  try {
    for (const [k, frame] of frames.entries()) {
      options.signal?.throwIfAborted();
      // A frame to itself: the page answers what came meanwhile (another tool's call, the views) between frames, so a long
      // range doesn't hold it.
      await yieldToPage();
      showFrame(frame);
      // The first frame waits for the views to redraw and the materials to be whole; a later one only where more is on its way
      // than the first frame was left without: six redraws a frame were 0.9 s of each frame, spent waiting, and an image that
      // never came cost every frame the whole wait.
      // What plugins make for the frame, each frame's own: the wait below has it only where it is taken.
      if (k) await pluginWorkDone();
      const now = k ? await materialsReady(0) : null;
      if (!now || now.images > unloaded.images || now.compiling > unloaded.compiling) {
        const left = await materialsSettled(15_000);
        if (!k) unloaded = left;
      }
      // Something of the scene on its way again (another scene opened meanwhile, a file read again): never a frame without it.
      const left = sceneArriving().length ? await sceneArrived(60_000) : [];
      if (left.length) throw new Error(`Part of the scene was on its way again at frame ${frame} (${left.join("; ")}), so its scene.vrscene wasn't written.`);
      const written = await (options.scene ? options.scene((name) => sent.has(name)) : pluginsForRender(options.bakeChannel, options.forVRay));
      for (const { node, mesh } of written.nodes) objects.set(node, objectNameOf(mesh));
      if (written.plain?.length) result.plain = written.plain;
      if (written.repeating?.length) result.repeating = written.repeating;
      if (written.without?.length) result.without = written.without;
      const proxied = new Map<string, string>();
      for (const [node, object] of objects) {
        const file = options.proxies?.[object];
        if (!file) continue;
        proxied.set(node.replace(/_node$/, ""), file);
        missing.delete(object);
      }
      for (const file of written.files)
        if (!sent.has(file.name)) {
          sent.add(file.name);
          await write(file.name, file.bytes);
        }
      for (const p of written.plugins) {
        let track = tracks.get(p.name);
        if (!track) tracks.set(p.name, (track = { type: p.type, params: new Map(), meshes: [], seen: [] }));
        if (track.type !== p.type) throw new Error(`${p.name} is a ${track.type} at first and a ${p.type} at frame ${frame}: a range can't change what a thing is. Export the two parts apart.`);
        const at = track.seen.at(-1);
        if (at && at.to === frames[k - 1]) at.to = frame;
        else track.seen.push({ from: frame, to: frame, value: "1" });
        for (const [name, value] of Object.entries(p.params)) {
          let runs = track.params.get(name);
          if (!runs) track.params.set(name, (runs = []));
          extend(runs, frame, value);
        }
        const file = p.mesh && proxied.get(p.name);
        if (file) {
          track.type = p.type;
          track.params.set("file", [{ from: frames[0]!, to: frame, value: JSON.stringify(file) }]);
        } else if (p.mesh) {
          const last = track.meshes.at(-1);
          if (last && sameMesh(last.data, p.mesh)) last.to = frame;
          else {
            // The second version says it deforms: the first is written then, and each is let go once it is.
            if (last && track.meshes.length === 1) await write(meshFile(p.name, last.from), writeVrmesh(last.data));
            if (last) await write(meshFile(p.name, frame), writeVrmesh(p.mesh));
            track.meshes.push({ from: frame, to: frame, data: p.mesh });
            if (track.meshes.length > 2) track.meshes.at(-2)!.data = EMPTY;
          }
        }
      }
      options.progress?.(k + 1, frames.length);
    }
  } finally {
    showFrame(was);
  }
  if (missing.size) throw new Error(`No object ${[...missing].map((m) => `"${m}"`).join(", ")} in the render, to take a mesh from files.`);
  if (unloaded.images) result.warning = `${unloaded.images} ${unloaded.images === 1 ? "image hadn't" : "images hadn't"} loaded when the first frame was written: those surfaces go without.`;
  const plugins: VrPlugin[] = [];
  for (const [name, track] of tracks) {
    const params: Record<string, string> = {};
    for (const [param, runs] of track.params) {
      params[param] = keyed(runs);
      if (runs.length > 1) result.keyed.push(`${objects.get(name) || name}.${param}`);
    }
    // Not there for part of the range (hidden, switched off): its Node or light is shown by a key.
    const first = track.seen[0]!;
    const always = track.seen.length === 1 && first.from === frames[0] && first.to === frames.at(-1);
    // The shape of a mesh of copies is hidden throughout: the node that places the copies comes and goes.
    const hidden = track.type === "Node" && track.params.get("visible")?.every((r) => r.value === "0");
    if (!always && !hidden && (track.type === "Node" || track.type.startsWith("Light"))) {
      const param = track.type === "Node" ? "visible" : "enabled";
      const there = (f: number) => track.seen.some((s) => f >= s.from && f <= s.to);
      const runs: Run[] = [];
      for (const f of frames) extend(runs, f, there(f) ? "1" : "0");
      params[param] = keyed(runs);
      result.keyed.push(`${objects.get(name) || name}.${param}`);
    }
    if (params.file && track.type === "GeomStaticMesh") plugins.push({ type: "GeomMeshFile", name, params: { file: params.file } });
    else if (track.meshes.length > 1) {
      result.deforming[objects.get(`${name}_node`) || name] = track.meshes.length;
      plugins.push({ type: "GeomMeshFile", name, params: { file: keyed(track.meshes.map((m) => ({ from: m.from, to: m.to, value: `"${meshFile(name, m.from)}"` }))) } });
    } else if (options.scene && (track.meshes[0]?.data.positions.length ?? 0) > HEAVY) {
      await write(`${name}.vrmesh`, writeVrmesh(track.meshes[0]!.data));
      plugins.push({ type: "GeomMeshFile", name, params: { file: `"${name}.vrmesh"` } });
    } else plugins.push({ type: track.type, name, params, ...(track.meshes[0] && { mesh: track.meshes[0].data }) });
  }
  await write("scene.vrscene", new TextEncoder().encode(vrsceneText(plugins)));
  return result;
}

const EMPTY: MeshData = { positions: new Float32Array(), faces: new Int32Array() };
