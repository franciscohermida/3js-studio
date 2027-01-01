// What boa-ray says of the scene's code maps. It reads each function itself (another compiler than the views', with a limit
// of its own on the work done at a point), so one the views draw may be refused there. What it says is kept by map, whichever
// renderer said it, and shown where the views' own compiler's mistakes are: on the map in Slate, and in the answer to the
// script or page tool that wrote it. A map just written is asked about by itself, on the processor, so its answer waits for
// no render.
import type { BoaRayProblem, BoaRayRenderer } from "@boxofapps/ray-wasm";
import { breaksUp, checkCodeMap, codeInputLinear, codeMapForRay, type CodeMapProblem, codeMapInputs, codeMapSource, codeOf, rayRefuses, sceneTime } from "@3js-studio/materials";
import { codeInputs, type Id, type MapRecord } from "@3js-studio/scene";
import { ref, shallowRef } from "vue";

import { model } from "../studio.ts";
import type { Vrscene } from "./vrscene.ts";

/**
 * By map: what boa-ray read of it (`stateOf`) and what is wrong with it (null: nothing is). `alone` when it was asked about by itself,
 * with the map's own numbers in place of what is wired into it.
 */
const said = shallowRef(new Map<Id, { state: string; problem: CodeMapProblem | null; alone: boolean }>());

/** A map as boa-ray's answer depends on it: the function whole, its numbers and its wires (a loop as long as `x` is too long at some `x`). */
const stateOf = (map: MapRecord): string => JSON.stringify([codeMapSource(codeOf(map)), Object.entries(map.params).filter(([name]) => name !== "code"), map.maps]);

/** boa-ray's lines are of the function with the library's after it: past the author's own there is no line to point at. */
function problemOf(p: BoaRayProblem, map: MapRecord | undefined, before: number): CodeMapProblem {
  const own = !!map && p.line > 0 && p.line <= codeOf(map).split("\n").length;
  return { reason: `boa-ray can't draw it: ${p.message}`, ...(own && { line: p.line, column: p.line === 1 ? Math.max(1, p.column - before) : p.column }) };
}

/** Keeps what a renderer says is wrong with the code maps of the scene it was given. */
export function heardFromRay(problems: readonly BoaRayProblem[], written: { codeMaps?: Record<string, { id: Id; source: string; before?: number }> }, alone = false): void {
  const found = new Map<Id, CodeMapProblem | null>();
  for (const [plugin, { id, source, before = 0 }] of Object.entries(written.codeMaps ?? {})) {
    const map = model.doc.maps?.[id];
    // Edited since, or drawn as an earlier version while this one doesn't work: nothing said of the map as it is.
    if (!map || codeMapSource(codeOf(map)) !== source) continue;
    const p = problems.find((x) => x.map === plugin);
    found.set(id, (p && problemOf(p, map, before)) ?? found.get(id) ?? null);
  }
  if (!found.size) return;
  const next = new Map(said.value);
  for (const [id, problem] of found) {
    const state = stateOf(model.doc.maps![id]!);
    const known = next.get(id);
    // By itself it knows less than a scene does, whose wires reach the function.
    if (alone && !problem && known?.problem && !known.alone && known.state === state) continue;
    next.set(id, { state, problem, alone });
  }
  said.value = next;
}

/** What boa-ray says is wrong with a code map as it is written now; null when nothing is, or it hasn't read this version. */
export function rayProblem(map: MapRecord): CodeMapProblem | null {
  // What it can't be given is known before any render.
  const refused = rayRefuses(map, codeOf(map), codeInputs(map.params));
  if (refused) return { reason: refused };
  const known = said.value.get(map.id);
  return known?.problem && known.state === stateOf(map) ? known.problem : null;
}

/** Whether the scene has a map boa-ray draws by a function: a Code Map, or a Bitmap with Break Up Tiling. */
export const usesCodeMaps = (): boolean => Object.values(model.doc.maps ?? {}).some((m) => m.type === "code" || breaksUp(m));
/** Whether any code map changes with the scene's time. */
export const codeMapsMove = (): boolean => Object.values(model.doc.maps ?? {}).some((m) => m.type === "code" && codeMapInputs(codeOf(m)).includes("time"));

// ---- waiting for their compiled form

/** Since when a render has waited for the scene's code maps to be compiled (performance.now()), for the frame window and the page tools to say so; 0 when none does. */
export const compilingSince = ref(0);
/** The size a renderer traces at while it waits: a picture this small is soon done even by a function read step by step. */
export const SMALL = { width: 64, height: 80 };
/** What a render waits for at most, in ms: a browser takes up to a minute over a heavy function, and one it can't compile would never come. */
const LONGEST_COMPILE = 180_000;
/** How long one pass of the render may take read step by step, in ms, and still begin at once: about the least a compile takes, so waiting would gain nothing. */
const SHORT_PASS = 8000;
/** A picture at `SMALL` that takes longer than this, in ms, is slow by what is on it; under it most is the sending and the reading back. */
const SLOW_SMALL = 120;

/**
 * Whether boa-ray's GPU still reads the scene's code maps step by step, as it last said. Its class keeps that to itself for now, so
 * this looks inside; one that no longer has it there is taken as compiled, and a render starts as it did before.
 */
const readsStepByStep = (r: BoaRayRenderer): boolean => (r as unknown as { gpu?: { interprets?(): boolean } | null }).gpu?.interprets?.() ?? false;

/**
 * Waits until boa-ray has the scene's code maps compiled, where a picture of `size` would be long without. A function just written is read step by step, many times slower, and
 * boa-ray changes over only between two pictures: a large one begun before held the graphics card for all it took, a quarter of
 * an hour for a heavy material, and Stop could do nothing about what was on the card already. So the renderer is at `SMALL` here,
 * where a picture or two is timed, and takes the render's size after. Answers "left" as soon as `wanted` says nobody waits any more, "late" when it didn't come.
 */
export async function codeMapsCompiled(r: BoaRayRenderer, size: { width: number; height: number }, wanted: () => boolean): Promise<"ready" | "late" | "left"> {
  if (r.backend !== "gpu" || !usesCodeMaps()) return "ready";
  const from = performance.now();
  const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
  /** One picture at `SMALL`, its sides so many times longer: what it takes, in ms, or null where it isn't there after `most`. */
  const timed = async (times: number, most: number): Promise<number | null> => {
    await r.setResolution(SMALL.width * times, SMALL.height * times);
    const at = performance.now();
    let took = 0;
    const off = r.onFrame(() => void (took ||= performance.now() - at));
    while (!took && wanted() && performance.now() - at < most) await pause(4);
    off();
    return took || null;
  };
  /** Whether a pass at `size` is soon done as it is: from two sizes, so that what every picture takes isn't counted by the pixel. */
  const soonDone = async (): Promise<boolean> => {
    const area = SMALL.width * SMALL.height;
    const pass = (more: number, pixels: number) => (more * size.width * size.height) / pixels;
    // Timed until a pass can't be short any more: one given up sooner says only that it takes longer than that.
    const one = await timed(1, Math.max(SLOW_SMALL, SHORT_PASS / pass(1, area)));
    if (one === null || one >= SLOW_SMALL) return one !== null && pass(one, area) < SHORT_PASS;
    const nine = await timed(3, 9 * SLOW_SMALL);
    // At the size it waits at again.
    await r.setResolution(SMALL.width, SMALL.height);
    return nine !== null && pass(Math.max(0, nine - one), 8 * area) < SHORT_PASS;
  };
  let short: boolean | null = null;
  try {
    for (;;) {
      // Asked for what it has already, it does nothing, and what it says of itself comes with its answer.
      let answered = false;
      void r.prepareCodeMaps().catch(() => undefined).then(() => (answered = true));
      while (!answered && wanted() && performance.now() - from < LONGEST_COMPILE) {
        // What it is on comes first: a function heavy enough is slow at any size.
        if (performance.now() - from > 700) compilingSince.value ||= from;
        await pause(20);
      }
      if (!wanted()) return "left";
      if (answered && !readsStepByStep(r)) return "ready";
      if (performance.now() - from >= LONGEST_COMPILE) return "late";
      if (short === null) {
        short = await soonDone();
        if (short && wanted()) return "ready";
        continue;
      }
      compilingSince.value ||= from;
      await pause(150);
    }
  } finally {
    if (compilingSince.value === from) compilingSince.value = 0;
  }
}

/** Said of a render that went on without them. */
export const LATE_NOTE = "boa-ray still reads the scene's Code Maps step by step (their compiled form didn't come in three minutes): this render is many times slower, and Stop can take a while to free the graphics card.";
/** What a render waits for, in words; "" when it waits for no compile. */
export const compilingText = (now = performance.now()): string => (compilingSince.value ? `Compiling the scene's Code Maps for boa-ray (${Math.round((now - compilingSince.value) / 1000)} s so far)…` : "");

// ---- one map by itself

/** A square with the function on it, a few pixels across: boa-ray tries a map at points of the objects that wear it. */
const alone = (map: string) => `
SettingsOutput output { img_width=8; img_height=8; }
RenderView camera { transform=Transform(Matrix(Vector(1, 0, 0), Vector(0, 1, 0), Vector(0, 0, 1)), Vector(0, 0, 3)); fov=0.6; }
LightDome light { color=Color(1, 1, 1); intensity=1; }
UVWGenChannel uvw { uvw_channel=1; }
${map}
BRDFVRayMtl brdf { diffuse=map; }
MtlSingleBRDF mtl { brdf=brdf; }
GeomStaticMesh mesh {
  vertices=ListVector(Vector(-1, -1, 0), Vector(1, -1, 0), Vector(1, 1, 0), Vector(-1, 1, 0));
  faces=ListInt(0, 1, 2, 0, 2, 3);
  map_channels=List(List(1, ListVector(Vector(0, 0, 0), Vector(1, 0, 0), Vector(1, 1, 0), Vector(0, 1, 0)), ListInt(0, 1, 2, 0, 2, 3)));
}
Node node { geometry=mesh; material=mtl; transform=Transform(Matrix(Vector(1, 0, 0), Vector(0, 1, 0), Vector(0, 0, 1)), Vector(0, 0, 0)); }
`;

let reader: BoaRayRenderer | null = null;
let letGo = 0;
let turn: Promise<unknown> = Promise.resolve();
let files = 0;

/** Asks boa-ray's processor side about one map with the numbers it has, and keeps the answer. */
async function read(id: Id): Promise<void> {
  const map = model.doc.maps?.[id];
  if (map?.type !== "code") return;
  const source = codeMapSource(codeOf(map));
  window.clearTimeout(letGo);
  try {
    const inputs = codeInputs(map.params).map((i) => ({ name: i.name, kind: i.kind, value: codeInputLinear(map, i) }));
    const given = codeMapForRay(codeOf(map), inputs)!;
    const settings = given.settings.map(([setting, input]) => {
      const { kind, value } = inputs.find((i) => i.name === input)!;
      return `${setting}=${kind === "number" ? value[0] : `AColor(${value.join(", ")}, 1)`}; `;
    });
    const file = `code_${++files}.wgsl`;
    const plugin = `BoaCodeMap map { file="${file}"; ${settings.join("")}time=${sceneTime.value}; uvwgen=uvw; }`;
    const sent = [{ name: file, bytes: new TextEncoder().encode(given.source) }];
    if (reader) await reader.update(alone(plugin), sent);
    else {
      const { BoaRayRenderer } = await import("@boxofapps/ray-wasm");
      reader = await BoaRayRenderer.create(alone(plugin), sent, { gpu: false, workers: 1, passes: 1, coarse: 1, guides: false, maxDepth: 1 });
    }
    heardFromRay(reader.scene.problems, { codeMaps: { map: { id, source, before: given.before } } }, true);
  } catch (error) {
    // Nothing learnt of the map: a render says what it finds.
    console.warn("boa-ray couldn't be asked about a code map:", error);
    reader?.dispose();
    reader = null;
  } finally {
    letGo = window.setTimeout(() => {
      reader?.dispose();
      reader = null;
    }, 60_000);
  }
}

/** What boa-ray says of a code map that the views' compiler takes; null when nothing is wrong. */
export async function askRay(id: Id): Promise<CodeMapProblem | null> {
  const map = model.doc.maps?.[id];
  if (map?.type !== "code" || (await checkCodeMap(codeOf(map)))) return null;
  // It couldn't be given as it is wired; what it says of the function itself waits for that.
  if (rayRefuses(map, codeOf(map), codeInputs(map.params))) return rayProblem(map);
  if (said.value.get(id)?.state !== stateOf(map)) {
    turn = turn.then(() => read(id));
    await turn;
  }
  const now = model.doc.maps?.[id];
  return now ? rayProblem(now) : null;
}

/** Asks about each code map a person or a tool writes, once the writing pauses. */
export function followCodeMaps(): void {
  const changed = new Set<Id>();
  let timer = 0;
  model.onChange((changes, cause) => {
    if (cause === "load") return void changed.clear();
    for (const { path } of changes) {
      const id = /^map:([^/]+)/.exec(path)?.[1];
      if (id && model.doc.maps?.[id]?.type === "code") changed.add(id);
    }
    if (!changed.size) return;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      const ids = [...changed];
      changed.clear();
      for (const id of ids) void askRay(id);
    }, 400);
  });
}
