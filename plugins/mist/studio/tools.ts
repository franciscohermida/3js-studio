// Mist's page tools: make a simulator or an emitter, or set their settings; run a simulator, read its progress, list its frames, stop
// it. What a person does in the panels and the window, by name (AGENTS.md says how an agent uses them).
import { DEFAULT_LAYER, type Id, newId, type Params, type PrimitiveParameter, type SceneNode, type SceneObject, type Value } from "@3js-studio/scene";
import type { ToolDef } from "@3js-studio/script";
import * as THREE from "three";

import { nextName } from "../../../apps/studio/src/lib/names.ts";
import { updateBase } from "../../../apps/studio/src/lib/stacks.ts";
import { model } from "../../../apps/studio/src/lib/studio.ts";
import { askGpu, follow, frameRanges, gb, refresh, setupNow, startRun, type Status, stopRun } from "./runs.ts";
import { EMITTER, EMITTER_PARAMETERS, emittersOf, framesOf, framesPath, gridOf, PARAMETERS, pickedList, TYPE } from "./simulator.ts";

function objectOf(ref: unknown, type: string, label: string): { id: Id; params: Params } {
  const name = String(ref ?? "");
  const node = model.doc.nodes[name] ?? Object.values(model.doc.nodes).find((n) => n.name === name);
  const base = node?.object ? model.doc.objects[node.object]?.base : undefined;
  if (!node) throw new Error(`There is no object ${name || "(none named)"}.`);
  if (base?.kind !== "helper" || base.type !== type) throw new Error(`${node.name} isn't a ${label}.`);
  return { id: node.id, params: base.params as Params };
}
const simulator = (ref: unknown) => objectOf(ref, TYPE, "Mist Simulator");
const nodeNamed = (ref: string): Id => {
  const node = model.doc.nodes[ref] ?? Object.values(model.doc.nodes).find((n) => n.name === ref);
  if (!node) throw new Error(`There is no object ${ref}.`);
  return node.id;
};

/** A simulator as an agent reads it: its settings, what it takes from the scene, the run it would make. */
async function described(id: Id) {
  const { params } = simulator(id);
  const settings = Object.fromEntries(PARAMETERS.filter((p) => !["solids", "emitters", "walkerStart"].includes(p.name)).map((p) => [p.name, params[p.name] ?? p.default]));
  const g = gridOf(params);
  const { setup, notes } = await setupNow(id);
  return {
    object: model.doc.nodes[id]!.name,
    settings,
    grid: { cells: [g.nx, g.ny, g.nz], box: [g.length, g.width, g.height], cell: g.dx },
    solids: pickedList(params.solids).map((s) => model.doc.nodes[s]?.name ?? "(deleted)"),
    emitters: { picked: pickedList(params.emitters).length > 0, used: emittersOf(model.doc, params).map((e) => model.doc.nodes[e]?.name) },
    walker: setup.walker ? { rows: setup.walker.rows.length, from: setup.walker.rows[0], to: setup.walker.rows.at(-1) } : "nobody walks",
    run: framesOf(params),
    frames: framesPath(model.doc.nodes[id]!.name),
    notes,
  };
}

function summary(status: Status | { error: string }) {
  if ("error" in status) return { error: status.error };
  const r = status.run;
  return {
    folder: status.folder,
    ...(r && { run: { stage: r.stage, running: r.running, message: r.message, from: r.from, to: r.to, air: r.air, droplets: r.drops, written: r.written.length, seconds: Math.round(r.seconds), ...(r.resumed !== undefined && { wentOnFrom: r.resumed }), ...(r.gpuBytes && { gpu: gb(r.gpuBytes) }) } }),
    checkpoint: status.resume ? { frame: status.resume.drops, size: gb(status.resume.bytes) } : "none",
    frames: frameRanges(status.frames).map((f) => ({ first: f.first, last: f.last, size: gb(f.bytes) })),
  };
}

/** Settings by name, checked against their kinds, onto an object: one undo step with what else the call does. */
function setAll(id: Id, list: PrimitiveParameter[], settings: Record<string, Value>, label: string) {
  for (const [name, value] of Object.entries(settings)) {
    const spec = list.find((p) => p.name === name);
    if (!spec || name === "solids" || name === "emitters") throw new Error(`A ${label} has no setting ${name}: ${list.map((p) => p.name).join(", ")}.`);
    const fine = name === "walkerStart" ? value === "" || Array.isArray(value) : spec.kind === "boolean" ? typeof value === "boolean" : spec.kind === "color" || spec.kind === "map" ? typeof value === "string" : typeof value === "number" && Number.isFinite(value);
    if (!fine) throw new Error(`${name} takes ${name === "walkerStart" ? "rows [seconds, x, y]" : spec.kind === "color" ? "a colour, #rrggbb" : spec.kind === "map" ? "a map's id in the scene, or \"\"" : spec.kind}.`);
    updateBase(id, name, value);
  }
}

function make(type: string, list: PrimitiveParameter[], label: string, a: Record<string, unknown>, color: string): Id {
  const object: SceneObject = { id: newId(), base: { kind: "helper", type, params: Object.fromEntries(list.map((p) => [p.name, p.default])) }, modifiers: [] };
  const p = Array.isArray(a.position) ? (a.position as number[]) : [0, 0, 0];
  const turn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(Number(a.rotation ?? 0)));
  const node: SceneNode = {
    id: newId(),
    name: typeof a.name === "string" && a.name.trim() ? a.name.trim() : nextName(label),
    parent: null,
    object: object.id,
    layer: model.doc.layers[model.doc.currentLayer] ? model.doc.currentLayer : DEFAULT_LAYER,
    wireColor: color,
    transform: { position: [p[0] ?? 0, p[2] ?? 0, -(p[1] ?? 0)], rotation: turn.toArray() as [number, number, number, number], scale: [1, 1, 1] },
  };
  model.set(`object:${object.id}`, object);
  model.set(`node:${node.id}`, node);
  return node.id;
}

const OBJECT = { type: "string", description: "The object's name or id." };
const PLACE = {
  create: { type: "boolean" },
  name: { type: "string" },
  position: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3, description: "Max's axes, the scene's units" },
  rotation: { type: "number", description: "Degrees about Z" },
};
const SETTINGS =
  "Settings by name: the box (length, width, height: where the steam can rise to, metres, its base centre at the object's pivot; cell, the air's cell; voxel, the frames' voxel); startFrame, endFrame, warmUp (s of air before the start), fill (frames the droplets ride before it); the air: pace, seed, buoyancy, stir, stir_size, cooling, swirl, smooth, surface_drag, windDirection (degrees from the world's +X), windSpeed (m/s), gust, spot_grain, warm_grain; its open sides: dampXlo, dampXhi, dampYlo, dampYhi (how far in the air is stilled), fadeXlo, fadeXhi, fadeYlo, fadeYhi (how far in the steam fades); the droplets: droplets (millions), life, dry (0 for smoke), warm, spread, spread_soft, soft_share, fine, fine_size, low, leave; the one who walks the scene's footsteps (the `footsteps` tool places them): walker (0.8; 0 nobody), walker_radius, walkerStart ([[seconds, x, y], …] in the world before the first step); how it renders: density, color, anisotropy, scatterGI.";

export const TOOLS: ToolDef[] = [
  {
    name: "mist_simulator",
    description: `Makes a Mist Simulator (create: true) or changes one (\`object\`): a box of air and steam, its base centre at its pivot. \`solids\`: the scene's objects the air goes round, by name or id (replaces the list; [] for none): any object, still or animated (a Box primitive as the box it is, others by their mesh). \`emitters\`: the Mist Emitters it takes (replaces; [] for every one in the scene). ${SETTINGS} One undo step. Answers its settings, its grid, what it takes from the scene, the run it would make and where its frames go.`,
    inputSchema: { type: "object", properties: { object: OBJECT, ...PLACE, solids: { type: "array", items: { type: "string" } }, emitters: { type: "array", items: { type: "string" } }, settings: { type: "object" } } },
    writes: true,
    run: async (_s, a) => {
      let id = "";
      model.transact(a.create ? "Create Mist Simulator" : "Modify Mist Simulator", () => {
        id = a.create ? make(TYPE, PARAMETERS, "Mist Simulator", a, "#b9a7ff") : simulator(a.object).id;
        for (const which of ["solids", "emitters"] as const) if (Array.isArray(a[which])) updateBase(id, which, (a[which] as string[]).map((n) => ({ node: nodeNamed(n) })));
        setAll(id, PARAMETERS, (a.settings ?? {}) as Record<string, Value>, "Mist Simulator");
      });
      return described(id);
    },
  },
  {
    name: "mist_emitter",
    description:
      "Makes a Mist Emitter (create: true, at `position`, turned `rotation` degrees about Z) or changes one (`object`): a soft patch giving off steam and warmth, its core length × width (it reaches about 2.4 times as far, fading), on its own level (it emits upward from where it stands). Settings: length, width (metres), steam, warmth, variation (emitters with one variation breathe alike), emissionMap (a map's id in the scene: its steam is multiplied by the map at each place; \"\" for none). One undo step.",
    inputSchema: { type: "object", properties: { object: OBJECT, ...PLACE, settings: { type: "object" } } },
    writes: true,
    run: (_s, a) => {
      let id = "";
      model.transact(a.create ? "Create Mist Emitter" : "Modify Mist Emitter", () => {
        id = a.create ? make(EMITTER, EMITTER_PARAMETERS, "Mist Emitter", a, "#cfc6ff") : objectOf(a.object, EMITTER, "Mist Emitter").id;
        setAll(id, EMITTER_PARAMETERS, (a.settings ?? {}) as Record<string, Value>, "Mist Emitter");
      });
      const { params } = objectOf(id, EMITTER, "Mist Emitter");
      return { object: model.doc.nodes[id]!.name, settings: Object.fromEntries(EMITTER_PARAMETERS.map((p) => [p.name, params[p.name] ?? p.default])) };
    },
  },
  {
    name: "mist_run",
    description:
      "Runs a Mist Simulator in the tab, on the page's GPU, writing its frames into the tab's project (assets/mist/<its name>/steam.####.vdb, density and the air's speed): it goes on from the checkpoint the last run left while the scene that made it holds (over: true begins again, clearing every frame made before). The Footsteps demo's box (256 × 256 × 64 cells, 40 million droplets) takes about 3 GB of the GPU and about 25 s for the air's 12 s of warm-up and the droplets' lead, then about 2 s a frame written. One run at a time. waitSeconds: answers when it ends, or after that many seconds (it goes on); without, at once, and mist_progress follows it.",
    inputSchema: { type: "object", properties: { object: OBJECT, over: { type: "boolean" }, waitSeconds: { type: "number", description: "Wait for the run to end, at most this long." } }, required: ["object"] },
    writes: true,
    run: async (_s, a) => {
      const { id } = simulator(a.object);
      await askGpu();
      await startRun(id, { over: a.over === true });
      follow(id);
      const wait = Number(a.waitSeconds ?? 0);
      if (!(wait > 0)) return summary(await refresh(id));
      const until = Date.now() + 1000 * wait;
      for (;;) {
        await new Promise((done) => setTimeout(done, 2000));
        const status = await refresh(id);
        if (!("run" in status) || !status.run?.running || Date.now() > until) return summary(status);
      }
    },
  },
  {
    name: "mist_progress",
    description: "A Mist Simulator's run: its stage (starting, air, droplets, frames, saving, done, stopped, failed), what it is doing, the frames of air and droplets stepped, the frames written, the seconds, the GPU memory; its checkpoint; the frames made.",
    inputSchema: { type: "object", properties: { object: OBJECT }, required: ["object"] },
    writes: false,
    run: async (_s, a) => summary(await refresh(simulator(a.object).id)),
  },
  {
    name: "mist_frames",
    description: "The frames a Mist Simulator has made, as ranges with their size, and the path the simulator renders (# for the frame). go_to_frame shows one; render it with boa-ray.",
    inputSchema: { type: "object", properties: { object: OBJECT }, required: ["object"] },
    writes: false,
    run: async (_s, a) => {
      const { id } = simulator(a.object);
      const status = await refresh(id);
      if ("error" in status) return { error: status.error };
      return { path: framesPath(model.doc.nodes[id]!.name), frames: frameRanges(status.frames).map((f) => ({ first: f.first, last: f.last, size: gb(f.bytes) })), each: status.frames.map((f) => ({ frame: f.frame, size: gb(f.bytes) })) };
    },
  },
  {
    name: "mist_stop",
    description: "Stops a Mist Simulator's run at its next frame. The frames written stay, and it keeps a checkpoint: the next mist_run goes on from there.",
    inputSchema: { type: "object", properties: { object: OBJECT }, required: ["object"] },
    writes: true,
    run: async (_s, a) => summary(await stopRun(simulator(a.object).id)),
  },
];
