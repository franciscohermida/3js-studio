// Scripting in the page: the MAXScript Listener's window (F11) runs what you type with `studio` in hand, and the
// Macro Recorder prints what you do. WebMCP offers the same tools to an agent in the browser, plus what only a
// browser can do: the selection, the time, a look at the views, running any action.
import { type BakeRecipe, cablesOf, codeInputs, editProblem, limitProblems, metresPerUnit, MOST_OWN_INPUTS, MOST_WIRED_INPUTS, newId, wiresProblem } from "@3js-studio/scene";
import { eulerToQuat, runTool, ScriptError, Studio, type ToolDef, TOOLS } from "@3js-studio/script";
import { placedScenes } from "./generatorTypes.ts";
import { tipOf } from "./ikHandles.ts";
import { RUN_SCRIPT_DESCRIPTION } from "@3js-studio/script/agent-text";
import { GUIDE_TOOL, readGuide } from "@3js-studio/script/guide";
import { CheckedStudio, type TypeSpec } from "@3js-studio/script/checked";
import { until } from "@vueuse/core";
import { computed, ref, shallowRef } from "vue";

import { currentTime, goToTime } from "./animation.ts";
import { addAsset, assetOf } from "./materials/assets.ts";
import { missingReport, missingText, missingUnder } from "./materials/missing.ts";
import { answerBy, stillCompiling } from "./lookCompile.ts";
import * as THREE from "three";
import { actions, docVersion, model, problem, sceneView, selected, selection, viewports } from "./studio.ts";
import { graphHooks } from "./graphState.ts";
import { graphCache, graphPieces } from "@3js-studio/cook";
import { catalog, catalogOf, catalogTree, checkCodeMap, codeMapDrawn, codeMapProblem, codeOf, DEFAULT_MATERIAL, isBitmap, LIBRARY, mapsUnder, materialSpecs, problemText, rayRefuses, settingsFor, TAGS } from "@3js-studio/materials";
import { loadModifiers, modifierParameters } from "@open-formats/three-modifiers";
import { isCopyWire } from "./sceneView.ts";
import { agentTools, almostTouching, ASKED_AT, checkingOneStep, geometryReport, materialsUnready } from "./agentTools.ts";
import { fetchWithoutCookie, pathInside } from "./sceneAddresses.ts";
import { noLonger } from "./png.ts";
import { materialsSettled, redrawn, sceneArrived } from "./settled.ts";
import { recordOf } from "./surfaceLook.ts";
import { autoLayoutSet } from "./uvEditor.ts";
import { opening } from "./opening.ts";
import { beforeReload } from "./reloadOnChange.ts";
import { glbExporting, makeGlb } from "./glbExport.ts";
import { createShapeFromEdges } from "./createShape.ts";
import { attachShapes } from "./splines.ts";
import { bakeLight, type BakeLightOptions, clearBake } from "./bake/light.ts";
import { BAKE_ELEMENTS, type BakeElement, bakeMaterial, type BakeMaterialOptions, type MaterialBake, wearable } from "./bake/material.ts";
import { allRecipes, type RecipeHooks, runRecipe } from "./bake/recipes.ts";
import { agent, agentCalled, READS, stepOf } from "./agentLink.ts";
import { AGENT_SAVES, contents, holds, SAVE_IT } from "./keeping.ts";
import { fromBytes } from "@3js-studio/poly";
import { FOOTSTEPS_TOOL } from "./footsteps.ts";
import { onPluginTools, PLUGIN_TOOL, pluginTools } from "./plugins/plugins.ts";
import { type PageTool, registerPageTools } from "@boxofapps/page-mcp";
import { INSTALLED } from "./program/installed.ts";
import { type DiskPlace, type DiskScene, diskScene, readScene } from "./project/disk.ts";
import { programOffered } from "./program/program.ts";
import { cablesSettled, cablesTold, layAgain } from "./cables.ts";
import { LENT_TOOLS } from "./sync/protocol.ts";

export const listenerOpen = ref(false);
export const macroRecorder = ref(false);
export interface ListenerLine {
  kind: "in" | "out" | "error" | "macro";
  text: string;
}
export const listenerLog = shallowRef<ListenerLine[]>([]);
const say = (kind: ListenerLine["kind"], text: string) => (listenerLog.value = [...listenerLog.value.slice(-500), { kind, text }]);
export const clearListener = () => (listenerLog.value = []);

/** What waits for a script's undo step to close: the views hear of its edits only then. */
const later: (() => void)[] = [];
const whenDrawn = (task: () => void) => {
  if (model.inProgress) later.push(task);
  else task();
};

/** Whether a script's one undo step is running now (a script without await): its actions wait for it to close. */
let inScriptStep = false;

/**
 * The material and map types as the shared checks take them (@3js-studio/script/checked): the page's specs, and the copy
 * the sandbox is given (sandbox.ts).
 */
export function typeSpecs(): TypeSpec[] {
  return materialSpecs.map((s) => ({ type: s.type, label: s.label, kind: s.category === "material" ? "material" : "map", settings: s.settings.map((x) => ({ name: x.name, label: x.label, kind: x.kind, ...(x.choices && { choices: x.choices }), ...(x.map && { map: true }) })) }));
}

/** What a script holds: the API, and what the page adds to it. Materials and maps are checked by CheckedStudio. */
export class PageStudio extends CheckedStudio {
  /**
   * A script's calls are followed by a look at the whole document (runInPage). One straight from the tab isn't, nor one a script
   * without an await of its own makes later (from a promise it started).
   */
  protected override get checkedAtEnd(): boolean {
    return inScriptStep || awaitedScripts > 0;
  }
  /**
   * A Code Map whose text says it can't be drawn is refused with its line and why (codeMap.ts), as an unknown setting is.
   * What only the compiler finds comes with the answer (codeMapReport).
   */
  override map(type: string, options: { name?: string; params?: Record<string, unknown>; maps?: Record<string, string> } = {}): string {
    if (type === "code" && typeof options.params?.code === "string") {
      const problem = codeMapProblem(options.params.code);
      if (problem) throw new ScriptError(problemText(options.params.code, problem));
    }
    return super.map(type, options);
  }
  /** Each map as the scene has it, and `problem` on one that draws without its image; a material says it of the maps wired under it. */
  override maps(): (ReturnType<CheckedStudio["maps"]>[number] & { problem?: string })[] {
    return super.maps().map((m) => {
      const problem = missingText(m.id, false);
      return problem ? { ...m, problem } : m;
    });
  }
  override materials(): (ReturnType<CheckedStudio["materials"]>[number] & { problem?: string })[] {
    return super.materials().map((m) => {
      const problem = missingUnder(this.doc, m.maps);
      return problem ? { ...m, problem } : m;
    });
  }
  override setMap(which: string, params: Record<string, unknown> = {}, maps: Record<string, string | null> = {}): string {
    if (typeof params.code === "string") {
      const problem = codeMapProblem(params.code);
      if (problem) throw new ScriptError(problemText(params.code, problem));
    }
    return super.setMap(which, params, maps);
  }
  /**
   * UVs laid out automatically, as the UV Editor's Unwrap: an Unwrap UVW on top of each object's stack holding the
   * layout three's unwrapper makes of it as drawn (uvEditor.ts, autoLayoutSet). `mode` "normal" (the default) unfolds
   * charts for texturing; "lightmap" keeps them flat and even, for baking. `channel` is Max's map channel (1, or 2 for a
   * lightmap beside the texturing UVs). Several objects (an array) share one atlas at one density, as a bake wants:
   * `resolution` and `padding` in pixels, `texelsPerUnit` a density to hold (0 fits the atlas). Returns the modifiers'
   * ids (one id for one object). The objects must be drawn: unwrap them in a call after the one that built them.
   */
  unwrap(
    which: string | { id: string; name: string } | (string | { id: string; name: string })[],
    options: { mode?: "normal" | "lightmap"; channel?: number; resolution?: number; padding?: number; texelsPerUnit?: number } = {},
  ): string | string[] {
    const list = Array.isArray(which) ? which : [which];
    const channel = Math.round(options.channel ?? 1);
    if (!(channel >= 1 && channel <= 99)) throw new Error(`A map channel is 1 to 99, not ${options.channel}.`);
    const items = list.map((w) => {
      const handle = typeof w === "string" ? this.need(w) : w;
      const objectId = model.doc.nodes[handle.id]?.object;
      const object = objectId ? model.doc.objects[objectId] : undefined;
      const stack = object && sceneView.stackOf(object.id);
      if (!object || !stack) throw new Error(`${handle.name} has no drawn mesh to unwrap yet: unwrap it in a call after the one that built it.`);
      // The drawn stack as the document has it: one this script changed isn't drawn yet, and its levels would be read
      // against the wrong mesh.
      if (stack.modifiers.length !== object.modifiers.length) throw new Error(`${handle.name}'s modifiers changed in this script and aren't drawn yet: unwrap it in a later call.`);
      // Where it stands, so a set shares one density in the world (its object space: the node's place and offset).
      const space = sceneView.groupOf(handle.id)?.children[0];
      space?.updateWorldMatrix(true, false);
      return { handle, object, mesh: fromBytes(stack.toBytes()), matrix: list.length > 1 ? space?.matrixWorld.clone() : undefined };
    });
    const layouts = autoLayoutSet(
      items.map(({ mesh, matrix }) => ({ mesh, matrix })),
      { mode: options.mode ?? "normal", resolution: options.resolution, padding: options.padding, texelsPerUnit: options.texelsPerUnit },
    );
    if (!layouts) throw new Error(`The charts didn't fit the page${list.length > 1 ? " (a larger resolution, or a lower texelsPerUnit)" : ""}.`);
    const ids: string[] = [];
    this.step(list.length > 1 ? "Unwrap UVs Together" : "Unwrap UVs", () => {
      items.forEach(({ handle, object }, k) => {
        const layout = layouts[k];
        if (!layout) throw new Error(`${handle.name}'s charts didn't come back from the unwrapper.`);
        const coords = Array.from({ length: layout.coords.length / 2 }, (_, j) => [layout.coords[2 * j]!, layout.coords[2 * j + 1]!]);
        const id = newId();
        model.set(`modifier:${id}`, { id, type: "unwrap", params: { coords, faces: layout.faces, ...(channel !== 1 && { channel }) }, enabled: true } as never);
        model.set(`object:${object.id}/modifiers`, [...object.modifiers, id]);
        ids.push(id);
      });
    });
    return Array.isArray(which) ? ids : ids[0]!;
  }
  /**
   * Max's Create Shape: edges of an object's mesh made a spline object of its own where the object stands, one spline per
   * chain, loops closed (createShape.ts). `modifier`: the row whose mesh (a modifier's id or type, the topmost of that
   * type, or "base"; the top by default); `edges`: vertex pairs on it, or left out for the edges it passes up (a
   * Boolean's seam with `selectSeam: true`: a weld bead's line); `smooth`: Max's Smooth knots (Linear by default);
   * `name`. Returns the new object's name. The object must be drawn: call it after the call that built it.
   */
  /**
   * Max's Attach: other shapes join `target` where they stand, one shape of several splines (deleted as objects), so a
   * Line and an Arc can then be welded, or two closed outlines Booleaned, with splineEdit. They must be drawn: attach
   * in a call after the one that made them.
   */
  attach(target: string | { id: string; name: string }, ...others: (string | { id: string; name: string })[]): string {
    const handle = typeof target === "string" ? this.need(target) : target;
    const ids = others.map((o) => (typeof o === "string" ? this.need(o) : o).id);
    if (!ids.length) throw new Error("attach takes the shapes to join to the target.");
    const problem = attachShapes(handle.id, ids);
    if (problem) throw new Error(problem);
    return handle.name;
  }
  createShape(which: string | { id: string; name: string }, options: { modifier?: string; edges?: [number, number][]; smooth?: boolean; name?: string } = {}): string {
    const handle = typeof which === "string" ? this.need(which) : which;
    const object = model.doc.nodes[handle.id]?.object ? model.doc.objects[model.doc.nodes[handle.id]!.object!] : undefined;
    if (!object) throw new Error(`${handle.name} has no mesh to take edges from.`);
    let modifier: string | undefined = options.modifier;
    if (modifier && modifier !== "base" && !object.modifiers.includes(modifier)) {
      modifier = [...object.modifiers].reverse().find((m) => model.doc.modifiers[m]?.type === options.modifier);
      if (!modifier) throw new Error(`${handle.name} has no modifier ${options.modifier}.`);
    }
    if (options.edges && !(Array.isArray(options.edges) && options.edges.every((e) => Array.isArray(e) && e.length === 2 && e.every((v) => Number.isInteger(v) && v >= 0))))
      throw new Error("createShape's edges are vertex pairs, [[a, b], …].");
    const made = createShapeFromEdges(handle.id, { modifier, edges: options.edges, smooth: options.smooth, name: options.name });
    if ("problem" in made) throw new Error(made.problem);
    return model.doc.nodes[made.id]!.name;
  }
  /**
   * Bakes the light these objects receive into one lightmap on map channel 2 (unwrap them together for baking first:
   * `unwrap([…], { mode: "lightmap", channel: 2 })`, in an earlier call): the bounce off other surfaces, gathered from a
   * grid of light probes, with the lights' direct light left live (`light: "all"` bakes it too). `size` in texels
   * (1024), `samples` (64, at most 1024), `probesPerMetre` (2), `bounces` (2). Resolves to the lightmap's asset key once
   * written to each object's `bake`; the views draw it (View > Show Baked Lighting). Bake again after moving lights or
   * objects; `clearBake` takes it off.
   */
  async bakeLight(which: (string | { id: string; name: string })[], options: BakeLightOptions = {}): Promise<string> {
    const ids = which.map((w) => (typeof w === "string" ? this.need(w) : w).id);
    return bakeLight(ids, options);
  }
  /**
   * Bakes these objects' materials into textures on their bake UVs (map channel 2; unwrap them together for baking
   * first, in an earlier call): base colour, roughness and metalness (`elements` adds "emission", "normal" and "height"), each a PNG
   * as the material computes it at the surface (procedural graphs included). With `apply` (the default), a new OpenPBR material of
   * plain bitmaps reading that channel is made and given to them. With `tile`, a material's name in the objects' place: a flat square
   * that repeats, and no object. Resolves to the material's name (or the images' keys without apply); with a normal, a height, a
   * tile or a `folder` to all of it (`BakedMaps`). A normal or a height alone leaves the objects in their own material.
   */
  async bakeMaterial(which: string | (string | { id: string; name: string })[], options: BakedMapsOptions = {}): Promise<string | Partial<Record<BakeElement, string>> | BakedMaps> {
    const bake = await bakeMaps(this, which, options);
    if (!options.tile && !options.folder && !options.elements?.some((e) => e === "normal" || e === "height")) return bake.material ?? bake.images;
    return bake;
  }
  /**
   * How these objects' UVs on a map channel serve a bake (or a texture): each object's density (UV area per square
   * scene unit, so a set can be compared), the share of the page the set covers, texels covered twice (overlaps: a
   * lightmap can't have them), and corners outside 0 to 1. Read from what the views draw, at `resolution` (512).
   */
  uvReport(which: (string | { id: string; name: string })[], options: { channel?: number; resolution?: number } = {}) {
    const channel = Math.round(options.channel ?? 2);
    const size = Math.min(2048, Math.max(16, Math.round(options.resolution ?? 512)));
    const cover = new Uint8Array(size * size);
    const objects: { name: string; density: number; outside: number; stretch: { mean: number; worst: number } }[] = [];
    const tri = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) => Math.abs((bx - ax) * (cy - ay) - (cx - ax) * (by - ay)) / 2;
    for (const w of which) {
      const handle = typeof w === "string" ? this.need(w) : w;
      let uvArea = 0;
      let worldArea = 0;
      let outside = 0;
      const triangles: [number, number][] = [];
      for (const part of sceneView.partsOf(handle.id)) {
        // Packed copies share one layout of UVs: they would only count as overlaps.
        if (!(part instanceof THREE.Mesh) || part instanceof THREE.InstancedMesh) continue;
        const g = part.geometry as THREE.BufferGeometry;
        const uv = g.getAttribute(channel === 1 ? "uv" : `uv${channel - 1}`);
        const pos = g.getAttribute("position");
        if (!uv || !pos) continue;
        part.updateWorldMatrix(true, false);
        const index = g.index;
        const n = index ? index.count : pos.count;
        const at = (k: number) => (index ? index.getX(k) : k);
        const p = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
        for (let i = 0; i < uv.count; i++) if (uv.getX(i) < 0 || uv.getX(i) > 1 || uv.getY(i) < 0 || uv.getY(i) > 1) outside++;
        for (let k = 0; k + 2 < n; k += 3) {
          const v = [at(k), at(k + 1), at(k + 2)];
          const u = v.map((i) => [uv.getX(i), uv.getY(i)] as const);
          const a = tri(u[0]![0], u[0]![1], u[1]![0], u[1]![1], u[2]![0], u[2]![1]);
          uvArea += a;
          v.forEach((i, j) => p[j]!.fromBufferAttribute(pos, i).applyMatrix4(part.matrixWorld));
          const w = p[1]!.clone().sub(p[0]!).cross(p[2]!.clone().sub(p[0]!)).length() / 2;
          worldArea += w;
          if (w > 0) triangles.push([a, w]);
          // Texels whose centres the triangle covers, each counted once a triangle: twice means two triangles share it.
          const xs = u.map((q) => q[0] * size);
          const ys = u.map((q) => q[1] * size);
          const [x0, x1] = [Math.max(0, Math.floor(Math.min(...xs))), Math.min(size - 1, Math.ceil(Math.max(...xs)))];
          const [y0, y1] = [Math.max(0, Math.floor(Math.min(...ys))), Math.min(size - 1, Math.ceil(Math.max(...ys)))];
          const edge = (ax: number, ay: number, bx: number, by: number, px: number, py: number) => (bx - ax) * (py - ay) - (by - ay) * (px - ax);
          const area = edge(xs[0]!, ys[0]!, xs[1]!, ys[1]!, xs[2]!, ys[2]!);
          if (Math.abs(area) < 1e-12) continue;
          for (let y = y0; y <= y1; y++)
            for (let x = x0; x <= x1; x++) {
              const [px, py] = [x + 0.5, y + 0.5];
              const e = [edge(xs[1]!, ys[1]!, xs[2]!, ys[2]!, px, py), edge(xs[2]!, ys[2]!, xs[0]!, ys[0]!, px, py), edge(xs[0]!, ys[0]!, xs[1]!, ys[1]!, px, py)];
              // Strictly inside, so a texel centre on an edge two triangles share isn't counted for both.
              if (e.every((s) => s * area > 0)) cover[y * size + x] = Math.min(255, cover[y * size + x]! + 1);
            }
        }
      }
      // Stretch: how far each triangle's own density strays from the object's, weighted by its area (0 even; 0.5 a
      // texel half as large again, or a third smaller, on average), and the worst triangle's.
      const density = worldArea ? uvArea / worldArea : 0;
      let mean = 0;
      let worst = 0;
      if (density > 0) {
        for (const [a, w] of triangles) {
          const r = a / w / density;
          const off = r > 0 ? Math.max(r, 1 / r) - 1 : 1;
          mean += off * w;
          worst = Math.max(worst, off);
        }
        mean /= worldArea;
      }
      objects.push({ name: handle.name, density: +density.toPrecision(4), outside, stretch: { mean: +mean.toFixed(3), worst: +worst.toFixed(3) } });
    }
    let covered = 0;
    let twice = 0;
    for (const c of cover) {
      if (c) covered++;
      if (c > 1) twice++;
    }
    return { channel, resolution: size, coverage: +(covered / cover.length).toFixed(3), overlapTexels: twice, objects };
  }
  /** Takes every bake off these objects (lightmap, occlusion, Complete). */
  clearBake(which: (string | { id: string; name: string })[]): void {
    clearBake(which.map((w) => (typeof w === "string" ? this.need(w) : w).id));
  }
  /**
   * Bakes these objects with a recipe: a built-in one by id ("lightmap", "lightmap-all", "complete",
   * "occlusion", "occlusion-vertices", "material"), one of the scene's own, or one written out whole
   * (`{ id, name, channel: 2, outputs: [{ kind: "occlusion", target: "texture", size: 512, rays: 24, distance: 0.5 }] }`).
   * The objects are unwrapped together on the recipe's channel first when they have no UVs there. Resolves to what each
   * output made; the views show it in their shading menu's Bake looks. `bakeRecipes()` lists the recipes. Path traced
   * light goes to the local program's line where renders do, and comes on the objects later: `made` then has its `job`;
   * `{ here: true }` bakes it in the tab.
   */
  async bake(which: (string | { id: string; name: string })[], recipe: string | BakeRecipe = "lightmap", { here = false } = {}) {
    const ids = which.map((w) => (typeof w === "string" ? this.need(w) : w).id);
    return runRecipe(ids, recipe, recipeHooks(this), here ? "tab" : "agent");
  }
  /** The recipes a bake can use: the built-in ones, then the scene's own, each with its outputs. */
  bakeRecipes(): BakeRecipe[] {
    return allRecipes();
  }
  /** The selected objects. */
  get selection() {
    return selected.value.map((id) => this.node(id)!).filter(Boolean);
  }
  /** Selects objects by name or id. */
  select(...names: string[]) {
    const ids = names.map((n) => this.need(n).id);
    whenDrawn(() => selection.set(ids));
  }
  /** The current frame. */
  get time() {
    return currentTime.value;
  }
  set time(frame: number) {
    whenDrawn(() => goToTime(frame));
  }
  /** Runs any action of the menus and keys by its id: `render.production`, `edit.undo`. */
  action(id: string) {
    if (!actions.has(id)) throw new Error(`There is no action ${id}.`);
    // An action waits for the script's step to close, so one that replaces the scene would run after the script and
    // wipe what it made, while the script answered as if all were well.
    if (inScriptStep && (id === "file.new" || id === "file.open"))
      throw new Error(`${id} replaces the scene, and an action runs once the script has ended, so it would wipe what this script makes. Start a new scene before the script: the new_scene tool (or run_action file.new), or studio.action("${id}") in a script of its own.`);
    whenDrawn(() => {
      // Never to the local program, which takes only what the person sends.
      if (id === "render.production") return void import("./render/render.ts").then((r) => r.startHere());
      // An agent's New keeps the person's notes, as a script's clear() does: they are what a rebuild is for. Their File >
      // New clears them too (Max's Reset), recoverable as the last autosave.
      if (id === "file.new" && actions.run("file.newKeepingNotes")) return;
      if (!actions.run(id)) say("error", `The action ${id} didn't run now.`);
    });
  }
  /** Frames the whole scene in every view, or only these objects (by name or id), as Zoom Extents Selected. */
  zoomExtents(nodes?: string[]) {
    whenDrawn(() => {
      const v = viewports.value;
      if (!v) return;
      if (!nodes?.length) return v.zoomExtents(null, true);
      const ids = nodes.map((n) => (model.doc.nodes[n] ? n : Object.values(model.doc.nodes).find((x) => x.name === n)?.id)).filter((id): id is string => !!id);
      const parts = ids.flatMap((id) => {
        const group = sceneView.groupOf(id);
        return group ? [group] : [];
      });
      v.zoomExtents(parts.length ? parts : null, true);
    });
  }
  /**
   * Fetches an image (an HDR for a Dome light, a texture for a Bitmap map) and keeps it with the scene; returns the key
   * an `asset` or `image` setting takes: `dome.param("image", await studio.image("/sky.hdr"))`.
   */
  async image(url: string): Promise<string> {
    const got = await fetchWithoutCookie(url);
    if (!got.ok) throw new Error(`${url} answered ${got.status}.`);
    const name = decodeURIComponent(new URL(url, location.href).pathname.split("/").pop() || "image");
    return addAsset(name, got.headers.get("content-type") ?? "application/octet-stream", new Uint8Array(await got.arrayBuffer()));
  }
  eulerToQuat = eulerToQuat;
  /**
   * Waits until the cables have settled, and tells how each lies: `await studio.settleCables()`. Given names, those are laid
   * again from the shortest way first (the panel's Settle Again).
   */
  async settleCables(which?: string | string[]) {
    const ids = which === undefined ? [] : [which].flat().map((name) => this.need(name)).map((n) => (n.cable ? n.id : refuse(`${n.name} isn't a cable.`)));
    if (ids.length) layAgain(ids);
    await cablesSettled(60_000);
    return cablesOf(this.doc).filter((n) => !ids.length || ids.includes(n.id)).map((n) => ({ name: n.name, ...this.need(n.id).cable }));
  }
}
const refuse = (says: string): never => {
  throw new ScriptError(says);
};

/** How long an agent's call waits for the cables it moved to settle, in milliseconds; those that take longer are said to be settling. */
const CABLES_WAIT = 8000;

// Made when first asked for: studio.ts imports this module, and `model` isn't there yet as it loads.
let made: PageStudio | null = null;
Studio.sceneOf = (file) => placedScenes.docOf(file);
Studio.tipOf = (id) => tipOf(id);
export const pageStudio = () => (made ??= new PageStudio(model, typeSpecs(), DEFAULT_MATERIAL));

/** What a recipe needs from the script API (bake/recipes.ts): unwrapping a set, and a material of baked images. */
export function recipeHooks(studio: PageStudio = pageStudio()): RecipeHooks {
  return {
    unwrap: (ids, channel) => void studio.unwrap(ids, { mode: "lightmap", channel }),
    applyMaterial: (ids, bake, channel) => wearBake(studio, ids, bake, channel, `${model.doc.nodes[ids[0]!]?.name ?? "Bake"} Baked`),
  };
}

/** What `bakeMaterial` takes in a script: a bake's own options, and where what it makes goes. */
export interface BakedMapsOptions extends BakeMaterialOptions {
  /** Whether the objects are given a new material of the images (true); a tile has none to give it to. */
  apply?: boolean;
  /** The new material's name, and the files'. */
  name?: string;
  /** A folder's name: the images are written there too, with a record of them (`exportsWriter`). */
  folder?: string;
}
/** Everything a bake made, and where it went. */
export interface BakedMaps extends MaterialBake {
  material?: string;
  /** Full paths of what was written: each element's image, and the record that says what they hold. */
  files?: Partial<Record<BakeElement | "record", string>>;
}

/** `bakeMaterial`, with all of its answer whatever was asked. `mayWear`: asked before the scene is changed, and throws where it mustn't be. */
async function bakeMaps(studio: PageStudio, which: string | (string | { id: string; name: string })[], options: BakedMapsOptions, mayWear: () => void = () => {}): Promise<BakedMaps> {
  const { apply = true, name, folder, ...how } = options;
  if (options.tile && typeof which !== "string") throw new Error("A tile is baked from a material, not from objects: bakeMaterial(\"its name\", { tile: { metres: 2 } }).");
  if (!options.tile && typeof which === "string") throw new Error("bakeMaterial takes the objects in an array, or a material's name with a tile.");
  const material = typeof which === "string" ? recordOf("materials", which) : null;
  const handles = typeof which === "string" ? [] : which.map((w) => (typeof w === "string" ? studio.need(w) : w));
  const called = name ?? (material ? model.doc.materials![material]!.name : `${handles[0]?.name ?? "Bake"} Baked`);
  const write = folder ? await exportsWriter(folder) : null;
  const channel = how.channel ?? 2;
  const bake = await bakeMaterial(material ?? handles.map((h) => h.id), { ...how, channel });
  if (!material && apply) mayWear();
  const given = !material && apply ? wearBake(studio, handles.map((h) => h.id), bake, channel, called) : null;
  const files = write ? await writeBake(write, called, bake, how) : null;
  return { ...(given && { material: given }), ...bake, ...(files && { files }) };
}

/** A material of a bake's images, given to the objects in one step; its name. Null where nobody is given one, and `bake.notes` says why. */
function wearBake(studio: PageStudio, ids: string[], bake: MaterialBake, channel: number, name: string): string | null {
  if (!wearable(bake)) {
    if (Object.keys(bake.images).length) bake.notes.push("The objects keep their own material: one of a normal or a height alone would take their colour away. The images are the scene's assets.");
    return null;
  }
  // One may have been deleted while it was baked.
  const here = ids.filter((id) => model.doc.nodes[id]);
  if (here.length < ids.length) bake.notes.push(`${ids.length - here.length} of the objects ${ids.length - here.length === 1 ? "was" : "were"} deleted while this was baked.`);
  if (!here.length) return null;
  let called = name;
  model.transact("Bake Material", () => (called = putOn(studio, here, bake, channel, name)));
  return called;
}
function putOn(studio: PageStudio, ids: string[], { images, height }: MaterialBake, channel: number, name: string): string {
  const bitmap = (asset: string, called?: string) => studio.map("bitmap", { ...(called && { name: called }), params: { asset, mapChannel: channel } });
  const maps: Record<string, string> = {};
  for (const [element, slot] of [["baseColor", "base_color"], ["roughness", "specular_roughness"], ["metalness", "base_metalness"], ["emission", "emission_color"]] as const) if (images[element]) maps[slot] = bitmap(images[element]);
  if (images.normal) maps.geometry_normal = studio.map("normalBump", { maps: { normal_map: bitmap(images.normal) } });
  // The normal has the height in it already, so the height is wired to nothing: a map of the scene, which keeps its image in the file.
  if (images.height && height) bitmap(images.height, `${name} height, ${height.black} to ${height.white} m`);
  // A map is the value where it is wired: the plain material path multiplies a roughness or metalness map by its setting
  // (three's way), so those are 1 under a baked map, as the node path, which takes the map alone, reads them anyway.
  const params = { ...(maps.specular_roughness && { specular_roughness: 1 }), ...(maps.base_metalness && { base_metalness: 1 }), ...(maps.emission_color && { emission_luminance: 1 }) };
  const id = studio.material("openPBR", { name, params, maps });
  for (const node of ids) studio.need(node).material = id;
  return model.doc.materials?.[id]?.name ?? name;
}

/** A bake's images on disk, and a .json beside them saying what each holds: a height's metres, which way a normal's green goes. */
async function writeBake(write: (name: string, bytes: Uint8Array) => Promise<string>, called: string, bake: MaterialBake, how: BakeMaterialOptions): Promise<NonNullable<BakedMaps["files"]>> {
  const plain = called.replace(/[^\w.-]+/g, "-").replace(/^[-.]+/, "") || "bake";
  const files: NonNullable<BakedMaps["files"]> = {};
  const maps: Record<string, object> = {};
  for (const [element, key] of Object.entries(bake.images) as [BakeElement, string][]) {
    const file = `${plain}-${element}.png`;
    files[element] = await write(file, assetOf(key)!.bytes);
    const holds =
      element === "height" ? { bits: 16, ...bake.height } : element === "normal" ? { bits: how.bits ?? 8, space: "tangent", green: "up" } : { bits: 8, colorSpace: element === "baseColor" || element === "emission" ? "srgb" : "linear" };
    maps[element] = { file, ...holds };
  }
  const record = { size: how.size ?? 1024, ...(how.tile && { tile: how.tile, repeats: bake.repeats, edges: bake.edges }), maps, notes: bake.notes };
  files.record = await write(`${plain}.json`, new TextEncoder().encode(`${JSON.stringify(record, null, 2)}\n`));
  return files;
}

function show(value: unknown): string {
  if (value === undefined) return "OK";
  if (typeof value === "string") return value;
  if (value && typeof (value as { summary?: unknown }).summary === "function") return JSON.stringify((value as { summary(): unknown }).summary(), null, 1);
  try {
    return JSON.stringify(value, null, 1) ?? String(value);
  } catch {
    return String(value);
  }
}

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (...args: string[]) => (...values: unknown[]) => Promise<unknown>;

/** Compiled as an expression if it is one, so its value comes back on its own; else as statements. */
function compile(code: string, make: new (...args: string[]) => (...values: unknown[]) => unknown) {
  try {
    return new make("studio", "console", `return (\n${code}\n);`);
  } catch {
    return new make("studio", "console", code);
  }
}

/** The most a script's printed lines and its answer may hold, each, in characters: more is cut, and said. */
const MAX_OUTPUT = 60_000;
const capped = (text: string) => (text.length > MAX_OUTPUT ? `${text.slice(0, MAX_OUTPUT)}\n… ${text.length - MAX_OUTPUT} more characters cut; return less, or a summary of it.` : text);

/**
 * The `console` a script is given: what it prints is kept for its answer (an agent never saw it: it went to the page's
 * console; returned as `logs`, as an agent runtime's scripts return theirs), and still reaches the page's console.
 */
function scriptConsole(logs: string[]): Pick<Console, "log" | "info" | "warn" | "error" | "debug"> {
  const keep =
    (kind: "log" | "info" | "warn" | "error" | "debug") =>
    (...values: unknown[]) => {
      logs.push(`${kind === "log" || kind === "info" ? "" : `${kind}: `}${values.map((v) => (typeof v === "string" ? v : show(v))).join(" ")}`);
      console[kind](...values);
    };
  return { log: keep("log"), info: keep("info"), warn: keep("warn"), error: keep("error"), debug: keep("debug") };
}

/**
 * Runs a script, printing its last expression's value, as the Listener does. A plain script is one undo step, taken back
 * whole if it throws. One that uses `await` lets go of the page as it waits, so each of its edits is a step of its own:
 * it can't be taken back whole, so a document it leaves broken is said, for Undo to take back.
 */
export async function runScript(code: string): Promise<void> {
  say("in", code);
  const paths: string[] = [];
  const off = model.onChange((changes, cause) => {
    if (cause === "edit") for (const c of changes) paths.push(c.path);
  });
  try {
    say("out", show(await executeScript(code)));
  } catch (error) {
    say("error", error instanceof Error ? error.message : String(error));
  } finally {
    off();
  }
  for (const p of [...((await codeMapReport(paths)) ?? []), ...((await missingAfter(paths)) ?? [])]) say("error", `${p.map}: ${p.problem}`);
}

/**
 * The code maps among the records a step changed whose function the GPU's compiler refuses, or boa-ray does: each with the
 * line in its own text, the reason, and what is drawn meanwhile. Undefined when all of them work.
 */
async function codeMapReport(paths: string[]): Promise<{ map: string; problem: string; line?: number; column?: number; drawn: string }[] | undefined> {
  const ids = new Set(paths.map((path) => /^map:([^/]+)/.exec(path)?.[1]).filter((id) => id !== undefined));
  const out: { map: string; problem: string; line?: number; column?: number; drawn: string }[] = [];
  // The views may not be up, or a compiler slow: an answer without it is better than none, and a caller waits 20 s for all of it.
  const until = performance.now() + 12_000;
  const late = <T>(value: T) => new Promise<T>((r) => setTimeout(r, Math.max(0, until - performance.now()), value));
  for (const id of ids) {
    const map = model.doc.maps?.[id];
    if (map?.type !== "code") continue;
    const code = codeOf(map);
    const problem = await Promise.race([checkCodeMap(code), late("late" as const)]);
    if (problem === "late") {
      out.push({ map: map.name, problem: "Nothing wrong found so far: the graphics driver is still compiling it. A look at the map waits for it, and says what it finds.", drawn: codeMapDrawn(id) ? "the last version that worked" : "flat grey" });
      continue;
    }
    if (problem) out.push({ map: map.name, problem: problemText(code, problem), ...(problem.line && { line: problem.line, column: problem.column }), drawn: codeMapDrawn(id) ? "the last version that worked" : "flat magenta" });
    else {
      const { askRay } = await import("./render/codeMapsInRay.ts");
      const refused = await Promise.race([askRay(id), late(null)]);
      const left = rayRefuses(map, code, codeInputs(map.params));
      if (refused) out.push({ map: map.name, problem: problemText(code, refused), ...(refused.line && { line: refused.line, column: refused.column }), drawn: `as written in the views; in a boa-ray render, ${left ? "left out: what it feeds has its own value" : "magenta, or its last version that worked there"}` });
    }
    const past = wiresProblem(map);
    if (past) out.push({ map: map.name, problem: past, drawn: "with the wires it reads" });
  }
  return out.length ? out : undefined;
}

/**
 * The Bitmaps a step changed, or that the materials it changed or gave to an object read, that have no image: each draws grey,
 * which passes for a choice. Undefined when all have theirs. One on nothing drawn hasn't been looked for, so isn't said.
 */
async function missingAfter(paths: string[]): Promise<ReturnType<typeof missingReport> | undefined> {
  const doc = model.doc;
  const maps = new Set<string>();
  const under = (wires: Record<string, string> | undefined) => mapsUnder(doc, wires ?? {}).forEach((m) => maps.add(m.id));
  for (const path of paths) {
    const [, kind, id] = /^(map|material|node):([^/]+)/.exec(path) ?? [];
    if (kind === "map" && id) maps.add(id);
    if (kind === "map" && id) under(doc.maps?.[id]?.maps);
    if (kind === "material" && id) under(doc.materials?.[id]?.maps);
    if (kind === "node" && id && /^node:[^/]+(\/material)?$/.test(path)) under(doc.materials?.[doc.nodes[id]?.material ?? ""]?.maps);
  }
  if (![...maps].some((id) => doc.maps?.[id] && isBitmap(doc.maps[id]))) return undefined;
  await redrawn();
  await materialsSettled(3000);
  const out = missingReport(doc, maps);
  return out.length ? out : undefined;
}

/** Runs a script as the Listener does and returns its value; throws what went wrong. */
/** Scripts running now: a code change's reload waits for them (reloadOnChange.ts). */
let scriptsRunning = 0;
beforeReload.busy.push(() => (scriptsRunning ? "a script" : null));

export async function executeScript(code: string, api: PageStudio = pageStudio(), logs: string[] = []): Promise<unknown> {
  scriptsRunning++;
  try {
    return await runInPage(code, api, logs);
  } finally {
    scriptsRunning--;
  }
}

/** Scripts that await, running now: the document is looked at as each ends. */
let awaitedScripts = 0;

async function runInPage(code: string, api: PageStudio, logs: string[]): Promise<unknown> {
  later.length = 0;
  const out = scriptConsole(logs);
  const past = limitProblems(model.doc);
  try {
    let result: unknown;
    // Async only when it must be: the word in a comment or a string compiles as a plain script.
    if (/\bawait\b/.test(code) && needsAsync(code)) {
      // One undo step however many awaits it has, and taken back whole when it fails, as a script without await is
      // (atomic scripts, as an agent runtime needs them): before, each await left a step of its own, and a script that
      // failed half-way left half a model.
      const mark = model.history.mark();
      try {
        awaitedScripts++;
        try {
          result = await compile(code, AsyncFunction)(api, out);
        } finally {
          awaitedScripts--;
        }
        const problem = editProblem(model.doc, past);
        if (problem) throw new Error(`That would break the scene: ${problem}.`);
      } catch (error) {
        if (model.inProgress) model.cancel();
        // Said in the error, so the agent knows the scene is as it was before the script.
        if (model.history.rollback(mark) && error instanceof Error) error.message += " (the script's edits were taken back)";
        throw error;
      }
      model.history.collapse(mark, "Script");
    } else {
      const run = compile(code, Function as never);
      model.transact("Script", () => {
        inScriptStep = true;
        try {
          result = run(api, out);
        } finally {
          inScriptStep = false;
        }
        // As a shared scene would: a script that leaves the document broken is taken back whole.
        const problem = editProblem(model.doc, past);
        if (problem) throw new Error(`That would break the scene: ${problem}.`);
      });
    }
    // What asks for the views waited for the document's new things to be drawn.
    for (const task of later.splice(0)) task();
    return await result;
  } catch (error) {
    later.length = 0;
    throw error;
  }
}

/** Whether a script only compiles as an async function: it uses `await` for real. */
function needsAsync(code: string): boolean {
  for (const body of [`return (\n${code}\n);`, code]) {
    try {
      new Function("studio", body);
      return false;
    } catch {
      // Not as a plain function this way.
    }
  }
  return true;
}

/** Prints edits as scripts would write them. */
function recordMacros() {
  model.onChange((changes, cause) => {
    if (!macroRecorder.value || cause !== "edit") return;
    for (const c of changes) {
      if (c.path.startsWith("scene/animation/tracks/")) continue;
      const value = JSON.stringify(c.after);
      // Too long to read, it says so rather than print a line that wouldn't run.
      say("macro", (value?.length ?? 0) > 400 ? `// studio.set(${JSON.stringify(c.path)}, …) with ${value!.length} characters` : `studio.set(${JSON.stringify(c.path)}, ${value})`);
    }
  });
}

/**
 * The page's last errors and warnings (console.error, console.warn, uncaught errors and rejections), newest last, for
 * page_errors: a cook that fails inside a timer shows nothing on screen (generators blank with no problem in
 * their stats).
 */
// Kept on the window, so the buffer the wrapper writes is the one a hot-reloaded copy of this file reads.
type PageError = { at: string; kind: string; text: string };
const errorsHome = (typeof window !== "undefined" ? window : globalThis) as unknown as { __studioErrorLog?: PageError[]; __studioErrors?: boolean };
const pageErrors: PageError[] = (errorsHome.__studioErrorLog ??= []);
/** A part of a message as short text, without serialising what it points at (a Vue warning hands over components). */
function describePart(p: unknown): string {
  if (p instanceof Error) return `${p.message}
${p.stack ?? ""}`;
  if (typeof p === "string") return p;
  if (p === null || typeof p !== "object") return String(p);
  return Object.prototype.toString.call(p);
}
function notePageError(kind: string, parts: unknown[]) {
  try {
    const text = parts.map(describePart).join(" ").slice(0, 1200);
    pageErrors.push({ at: new Date().toISOString().slice(11, 19), kind, text });
    if (pageErrors.length > 50) pageErrors.shift();
  } catch {
    // Noting it must never stop the message itself.
  }
}
if (typeof window !== "undefined" && !errorsHome.__studioErrors) {
  errorsHome.__studioErrors = true;
  for (const kind of ["error", "warn"] as const) {
    const original = console[kind].bind(console);
    console[kind] = (...parts: unknown[]) => {
      notePageError(kind, parts);
      original(...parts);
    };
  }
  window.addEventListener("error", (e) => notePageError("uncaught", [e.error ?? e.message]));
  window.addEventListener("unhandledrejection", (e) => notePageError("rejection", [e.reason]));
}

/** What only a browser can answer; the rest are the document's tools. */
const PAGE_TOOLS: ToolDef[] = [
  {
    name: "page_errors",
    description: "The page's last 50 errors and warnings (console errors and warnings, uncaught errors, rejected promises), newest last: what a cook in a timer or a failed draw left, which shows nothing on screen.",
    inputSchema: { type: "object", properties: {} },
    writes: false,
    run: () => pageErrors.slice(),
  },
  {
    name: "uv_report",
    description:
      "How objects' UVs on a map channel serve a bake or a texture, read from what the views draw: each object's density (UV area per square scene unit, to compare a set) and stretch (how far its triangles' density strays from its own: mean, area-weighted, and worst; 0 is even), the share of the page the set covers, texels covered twice (overlaps, which a lightmap can't have) and UV corners outside 0 to 1. `channel` 2 by default (where Unwrap for Baking lays them).",
    inputSchema: { type: "object", properties: { nodes: { type: "array", items: { type: "string" } }, channel: { type: "number" }, resolution: { type: "number" } }, required: ["nodes"] },
    writes: false,
    run: (_s, a) => pageStudio().uvReport((a.nodes as string[]) ?? [], { channel: a.channel as number | undefined, resolution: a.resolution as number | undefined }),
  },
  {
    name: "bake_recipes",
    description:
      "The bake recipes this scene can use: the built-in ones (lightmap: bounced light, direct light live; lightmap-all; complete: the final lit colour drawn unlit; occlusion: in a texture; occlusion-vertices: per vertex, stored for the Baked looks (not the `occlusion` attribute a material reads: the views and the cooker bake that, finer); material: procedural materials to images and a new material of them), then the scene's own. Each with its note, channel and outputs.",
    inputSchema: { type: "object", properties: {} },
    writes: false,
    run: () => allRecipes(),
  },
  {
    name: "bake_material",
    description:
      "A material as the images a game wants, from one call: baseColor, roughness, metalness, emission, normal (tangent space, green up, the material's normal map and its bump together) and height (what its bump slot reads, 16 bits, 0 to 1; `height` in the answer gives its black and white in metres). Either `nodes`, objects laid out for it (studio.unwrap([nodes], { mode: \"lightmap\", channel: 2 }) in a call before; or `channel: 1`, their own UVs, where these don't overlap), which are given a new material of the images unless `apply` is false or only a normal or a height was asked for; or `material` with `tile`, a flat square `metres` a side with no object, to repeat: `repeats` in the answer says whether its edges meet, and `edges` how far apart they are. The square's lower left corner is the world's origin: \"wall\" (X across, Z up, facing -Y) or \"floor\" (X across, Y up), so a pattern made by place repeats when it does every `metres` along those. With `folder`, a name, the images are written to disk with a .json saying what each holds, into the tab's project's exports/<folder>/ (or the studio's scratch/exports without a project), and `files` gives their full paths: without it they are the scene's assets, by key. `notes` says what an image can't hold, and which elements the material hasn't got: read it. It answers when it is done or after `waitSeconds` (15), whichever comes first: `done` false then, and `wait: true` waits again and gives the result.",
    inputSchema: {
      type: "object",
      properties: {
        nodes: { type: "array", items: { type: "string" }, description: "Objects, by name or id." },
        material: { type: "string", description: "A material by name or id, with tile." },
        tile: { type: "object", properties: { metres: { type: "number" }, shape: { enum: ["wall", "floor"] }, uvs: { type: "number", description: "What the UVs count to across it (1), for a pattern made in them." } }, required: ["metres"] },
        elements: { type: "array", items: { enum: [...BAKE_ELEMENTS] }, description: "baseColor, roughness and metalness when left out; a tile's normal and height too." },
        size: { type: "number", description: "Each image's side in texels (1024), up to 4096 for a tile, a normal or a height." },
        channel: { type: "number", description: "The map channel the objects' page is on (2)." },
        bits: { enum: [8, 16], description: "The normal map's (8): 16 where slopes are slow." },
        range: { type: "array", items: { type: "number" }, description: "The heights drawn black and white, in metres: [-0.2, 0.2]. Found from the surface when left out." },
        apply: { type: "boolean" },
        name: { type: "string", description: "The new material's name, and the files'." },
        folder: { type: "string", description: "A folder's name (letters, digits, - _ .)." },
        waitSeconds: { type: "number" },
        wait: { type: "boolean", description: "Wait again for the bake this tool started." },
      },
    },
    writes: true,
    run: async (_s, { waitSeconds, wait, nodes, material, ...options }) => {
      if (wait && !mapsJob) throw new Error("bake_material has nothing under way to wait for: call it without wait to bake.");
      if (!wait) {
        if (mapsJob && !mapsJob.settled) throw new Error("A material is being baked now: bake_material with wait: true waits for it.");
        if (!options.tile === !Array.isArray(nodes)) throw new Error("Give nodes, or a material with a tile.");
        const job: MapsJob = { started: performance.now(), settled: false, result: Promise.resolve({ value: {} }) };
        mapsJob = job;
        job.result = bakeMaps(pageStudio(), (options.tile ? String(material ?? "") : nodes) as string[], options as BakedMapsOptions, () => {
          if (agent.value.stopped) throw new Error("The user pressed Stop in 3js Studio to take over: the objects keep the material they had. Wait until they press Resume.");
        })
          .then((made) => ({ value: made }))
          .catch((error: unknown) => ({ error }))
          .finally(() => (job.settled = true));
      }
      const job = mapsJob!;
      const made = await Promise.race([job.result, new Promise<null>((r) => setTimeout(() => r(null), 1000 * (typeof waitSeconds === "number" ? waitSeconds : 15)))]);
      const seconds = Number(((performance.now() - job.started) / 1000).toFixed(1));
      if (!made) return { done: false, seconds, next: "bake_material with wait: true waits again." };
      if (mapsJob === job) mapsJob = null;
      if ("error" in made) throw made.error;
      return { done: true, seconds, ...made.value };
    },
  },
  {
    name: "get_selection",
    description: "The selected objects.",
    inputSchema: { type: "object", properties: {} },
    writes: false,
    run: () => pageStudio().selection.map((n) => n.summary()),
  },
  {
    name: "select_objects",
    description: "Selects objects by name or id.",
    inputSchema: { type: "object", properties: { nodes: { type: "array", items: { type: "string" } } }, required: ["nodes"] },
    writes: false,
    run: (_s, a) => pageStudio().select(...(a.nodes as string[])),
  },
  {
    name: "go_to_frame",
    description: "Moves the time slider: the scene shows that frame.",
    inputSchema: { type: "object", properties: { frame: { type: "number" } }, required: ["frame"] },
    writes: false,
    run: (_s, a) => goToTime(Number(a.frame)),
  },
  {
    name: "zoom_extents",
    description: "Frames the whole scene in every view, or only the objects named (Zoom Extents Selected, without selecting them).",
    inputSchema: { type: "object", properties: { nodes: { type: "array", items: { type: "string" }, description: "Names or ids; the whole scene when left out." } } },
    writes: false,
    run: (_s, a) => pageStudio().zoomExtents(Array.isArray(a.nodes) ? (a.nodes as string[]) : undefined),
  },
  {
    name: "load_image",
    description: "Fetches an image by URL (an HDR or EXR for a Dome light's image, a texture for a bitmap map's asset) and keeps it with the scene. Returns its key, the value those settings take.",
    inputSchema: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
    writes: false,
    run: async (_s, a) => ({ key: await pageStudio().image(String(a.url)) }),
  },
  {
    name: "create_graph_object",
    description:
      "Makes a procedural graph object (docs/graphs.md) from a starting graph: \"rock\", \"pebbles\", \"moss\" or \"empty\", selected. Its graph is at object:<id>/base/graph (nodes by id, each { op: \"type@version\", params, inputs }, and `output`): edit it with the path tools; graph_operators lists the operators.",
    inputSchema: { type: "object", properties: { start: { type: "string" }, name: { type: "string" }, pos: { type: "array", items: { type: "number" }, description: "Where, in Max's axes (Z up), the scene's unit." } } },
    writes: true,
    run: async (_s, a) => {
      const createGraphObject = graphHooks.create;
      if (!createGraphObject) throw new Error("The graph editor hasn't loaded yet.");
      const p = Array.isArray(a.pos) ? (a.pos as number[]) : [0, 0, 0];
      const node = createGraphObject(typeof a.start === "string" ? a.start : "rock", { ...(typeof a.name === "string" ? { name: a.name } : {}), at: [p[0] ?? 0, p[2] ?? 0, -(p[1] ?? 0)] });
      return { node, object: model.doc.nodes[node]?.object };
    },
  },
  {
    name: "graph_operators",
    description: "The operators a graph object's nodes can name (`type@version`), each with its inputs, settings and defaults, and what Houdini and Blender call it. `op` gives one alone, with what it does in full.",
    inputSchema: { type: "object", properties: { op: { type: "string", description: "One operator, by its type (volumeFromObjects)." } } },
    writes: false,
    run: async (_s, a) => {
      const { graphOperators } = await import("@3js-studio/cook");
      const asked = typeof a.op === "string" ? a.op.split("@")[0] : null;
      const found = asked === null ? graphOperators : graphOperators.filter((o) => o.type === asked);
      if (!found.length) throw new Error(`No operator is called ${asked}: graph_operators without "op" lists them all.`);
      return found.map((o) => ({ op: `${o.type}@${o.version}`, label: o.label, ...(asked === null ? {} : { summary: o.summary }), inputs: o.many ? "any number" : o.inputs, params: o.params.map((s) => ({ name: s.name, kind: s.kind, default: s.default, ...(s.choices ? { choices: s.choices } : {}), ...(s.length ? { length: true } : {}), ...(s.shape ? { shape: s.shape } : {}) })), houdini: o.houdini, blender: o.blender }));
    },
  },
  {
    name: "run_action",
    description: "Runs any action of the studio's menus and keys by its id, such as render.production, edit.undo or modifiers (all of them: list_actions). file.new is refused while the open scene can't be kept (take it with save_scene_file, then it goes ahead), and keeps the scene's notes (the person's review of what you rebuild), as a script's clear() does.",
    inputSchema: { type: "object", properties: { action: { type: "string" } }, required: ["action"] },
    writes: true,
    run: (_s, a) => pageStudio().action(String(a.action)),
  },
  {
    name: "list_actions",
    description:
      "Every action of the studio's menus and keys that this build runs: id, the menu's label, what it does and its 3ds Max key. Many open a dialog or start a tool that waits for the pointer, which an agent can't finish; most of what they do has a tool of its own. `search` keeps those whose id, label or description holds it.",
    inputSchema: { type: "object", properties: { search: { type: "string" } } },
    writes: false,
    run: async (_s, a) => {
      const { actions: described, chordFor, maxKeymap } = await import("@3js-studio/behaviour");
      const known = new Map(described.map((d) => [d.id, d]));
      const search = typeof a.search === "string" ? a.search.toLowerCase() : "";
      return actions
        .ids()
        .map((id) => ({ id, label: known.get(id)?.label, description: known.get(id)?.description, key: chordFor(maxKeymap, id) }))
        .filter((d) => !search || [d.id, d.label, d.description].some((t) => t?.toLowerCase().includes(search)))
        .sort((x, y) => x.id.localeCompare(y.id));
    },
  },
  {
    name: "show_graph",
    description:
      "What a graph object's views show, as the editor's flags set it (each person's own, not saved): a node of its graph in place of its output (`node`: its key; left out, the output) and a point attribute as colour (`attribute`; left out, its material).",
    inputSchema: { type: "object", properties: { object: { type: "string", description: "The graph object's name or id." }, node: { type: "string" }, attribute: { type: "string" } }, required: ["object"] },
    writes: false,
    run: (_s, a) => {
      const n = model.doc.nodes[String(a.object)] ?? Object.values(model.doc.nodes).find((x) => x.name === a.object);
      if (!n?.object || !graphHooks.show) throw new Error(`${String(a.object)} is no graph object here`);
      graphHooks.show(n.object, typeof a.node === "string" ? a.node : null, typeof a.attribute === "string" ? a.attribute : null);
      return { ok: true };
    },
  },
  {
    name: "graph_stats",
    description: "A graph object's nodes as the editor shows them: each one's points, primitives, time, attributes and problem, for the output's chain (or a node's, by its key).",
    inputSchema: { type: "object", properties: { object: { type: "string" }, node: { type: "string" } }, required: ["object"] },
    writes: false,
    run: (_s, a) => {
      const n = model.doc.nodes[String(a.object)] ?? Object.values(model.doc.nodes).find((x) => x.name === a.object);
      // `node` is a node of the graph; the scene object is `object` (an agent passing the object as `node` was told "undefined is no graph object").
      if (a.object === undefined) throw new Error(`graph_stats takes the graph object as "object" (its name or id); "node" is one of its graph's nodes, by key.`);
      if (!n?.object || !graphHooks.stats) throw new Error(`${String(a.object)} is no graph object here`);
      return graphHooks.stats(n.object, typeof a.node === "string" ? a.node : null);
    },
  },
  {
    name: "summary_info",
    description:
      "File > Summary Info: what the scene weighs as a save writes it (bytes, compressed) and what the file holds (the document, meshes from imported files, glTF sources, images); counts by kind; triangles and vertices drawn; each object with what it keeps in the document (bytes: a stored mesh, an Editable Poly or a collapse, weighs most) and the triangles it draws, heaviest first; and the images by size. For checking a scene stays light, or finding what made it heavy.",
    inputSchema: { type: "object", properties: { top: { type: "number", description: "How many objects to list (20)." } } },
    writes: false,
    run: async (_studio, a) => {
      const { sceneSummary } = await import("./summaryInfo.ts");
      const s = await sceneSummary();
      const top = Math.max(1, Math.round(Number(a.top) || 20));
      return { ...s, objects: s.objects.slice(0, top).map(({ id: _id, ...o }) => o), objectsListed: Math.min(top, s.objects.length), objectsInAll: s.objects.length };
    },
  },
  {
    name: "page_memory",
    description:
      "What the page holds in memory, for a cook failing with 'Array buffer allocation failed': the JavaScript heap used and its limit (Chrome's), the graph cache's results and fields, and the scene's heaviest objects by triangles drawn.",
    inputSchema: { type: "object", properties: {} },
    writes: false,
    run: async () => {
      const mb = (n: number) => Math.round(n / 1e6);
      // The engine's WebAssembly memory (its field kernels'): outside the JavaScript heap, and it never shrinks.
      const wasm = (await loadModifiers()) as { memory?: WebAssembly.Memory } | undefined;
      const heap = (performance as unknown as { memory?: { usedJSHeapSize: number; totalJSHeapSize: number; jsHeapSizeLimit: number } }).memory;
      const heavy: { name: string; triangles: number }[] = [];
      for (const n of Object.values(model.doc.nodes)) {
        const group = sceneView.groupOf(n.id);
        if (!group) continue;
        let triangles = 0;
        group.traverse((o) => {
          const g = (o as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
          if (!(o as THREE.Mesh).isMesh || !g || isCopyWire(o)) return;
          const count = g.index ? g.index.count / 3 : (g.getAttribute("position")?.count ?? 0) / 3;
          triangles += count * ((o as THREE.InstancedMesh).isInstancedMesh ? (o as THREE.InstancedMesh).count : 1);
        });
        if (triangles) heavy.push({ name: n.name, triangles: Math.round(triangles) });
      }
      heavy.sort((x, y) => y.triangles - x.triangles);
      return {
        heapUsedMB: heap ? mb(heap.usedJSHeapSize) : null,
        heapTotalMB: heap ? mb(heap.totalJSHeapSize) : null,
        heapLimitMB: heap ? mb(heap.jsHeapSizeLimit) : null,
        wasmMB: wasm?.memory ? mb(wasm.memory.buffer.byteLength) : null,
        graphCache: { results: graphCache.size, fields: graphCache.fieldCount, MB: mb(graphCache.bytesHeld) },
        heaviest: heavy.slice(0, 10),
      };
    },
  },
  {
    name: "object_bounds",
    description:
      "Where objects' drawn parts reach in the world, by name or id: each mesh's box (min and max, the document's axes, Y up) and its vertex or instance count. For checking what a generator or a graph made without a picture.",
    inputSchema: { type: "object", properties: { nodes: { type: "array", items: { type: "string" } } }, required: ["nodes"] },
    writes: false,
    run: (_s, a) =>
      (a.nodes as string[]).map((ref) => {
        const node = model.doc.nodes[ref] ?? Object.values(model.doc.nodes).find((n) => n.name === ref);
        const group = node ? sceneView.groupOf(node.id) : undefined;
        if (!node || !group) return { node: ref, missing: true };
        group.updateMatrixWorld(true);
        const parts: { kind: string; count: number; min: number[]; max: number[] }[] = [];
        group.traverse((o) => {
          const mesh = o as THREE.Mesh;
          if (!mesh.isMesh || !mesh.visible || isCopyWire(mesh) || !mesh.geometry?.getAttribute("position")?.count) return;
          const box = new THREE.Box3().setFromObject(mesh, true);
          const instanced = (mesh as unknown as THREE.InstancedMesh).isInstancedMesh ? (mesh as unknown as THREE.InstancedMesh).count : 0;
          const round = (v: THREE.Vector3) => v.toArray().map((c) => Math.round(c * 10000) / 10000);
          parts.push({ kind: instanced ? "instanced" : "mesh", count: instanced || mesh.geometry.getAttribute("position").count, min: round(box.min), max: round(box.max) });
        });
        return { node: node.name, parts };
      }),
  },
  {
    name: "save_repro",
    description:
      "Saves an object's mesh at a point in its stack for open-formats, as a repro: `before` names a modifier (id or type, the topmost of that type) and saves its input, or `upTo` a stack index (0 the first modifier's output; -1 the base); neither, the stack's result. Written as scratch/repros/<name>.bin in the 3js-studio repo: the mesh alone as `toBytes` writes it (OFM1). When `before` names a Boolean, a 3JSR instead (open-formats' repro_bin reads it): the Boolean's input as the base, each operand's mesh with its operation and its matrix into the base's object space, in the Boolean's order (one switched off is kept, `enabled: false`), the Boolean's own result as role \"result\", and its settings in the header; one Boolean a file. `note` goes beside it as <name>.md: what was expected and what came out, the modifier's settings, where it goes wrong. Dev server only.",
    inputSchema: { type: "object", properties: { object: { type: "string" }, name: { type: "string", description: "Lowercase, digits, dots, dashes: monitor-chin-chamfer-input" }, before: { type: "string" }, upTo: { type: "number" }, note: { type: "string" } }, required: ["object", "name"] },
    writes: false,
    run: async (_s, a) => {
      const name = String(a.name);
      if (!/^[a-z0-9][a-z0-9._-]{0,80}$/.test(name)) throw new Error(`A repro's name is lowercase letters, digits, dots and dashes, not ${JSON.stringify(name)}.`);
      const node = Object.values(model.doc.nodes).find((n) => n.name === a.object || n.id === a.object);
      if (!node?.object) throw new Error(`No object ${String(a.object)}.`);
      const record = model.doc.objects[node.object]!;
      const stack = sceneView.stackOf(node.object);
      if (!stack) throw new Error(`${node.name} has no stack evaluated (hidden, or drawing nothing).`);
      let upTo = stack.modifiers.length - 1;
      if (typeof a.before === "string") {
        const ids = record.modifiers;
        const k = ids.includes(a.before) ? ids.indexOf(a.before) : ids.findLastIndex((id) => model.doc.modifiers[id]?.type === a.before);
        if (k < 0) throw new Error(`${node.name} has no modifier ${a.before}: ${ids.map((id) => model.doc.modifiers[id]?.type).join(", ") || "none"}.`);
        upTo = k - 1;
      } else if (typeof a.upTo === "number") upTo = Math.trunc(a.upTo);
      if (upTo < -1 || upTo >= stack.modifiers.length) throw new Error(`upTo runs from -1 (the base) to ${stack.modifiers.length - 1}.`);
      // Before a Boolean: its input, its operands and its result in one 3JSR (magic, version 1, the header's length, a JSON
      // header listing the parts, then each part's bytes), the layout open-formats' repro_bin reads.
      const boolean = typeof a.before === "string" ? model.doc.modifiers[record.modifiers[upTo + 1]!] : undefined;
      let bytes: Uint8Array = stack.toBytes(upTo);
      let operands = 0;
      if (boolean?.type === "boolean") {
        const placed = sceneView.booleanOperands(node.object, boolean);
        operands = placed.length;
        const bodies: Uint8Array[] = [];
        let offset = 0;
        const part = (body: Uint8Array, fields: Record<string, unknown>) => {
          bodies.push(body);
          const out = { ...fields, byteOffset: offset, byteLength: body.length };
          offset += body.length;
          return out;
        };
        const parts = [
          part(bytes, { name: node.name, role: "base", operation: null, upTo, matrix: null }),
          ...placed.map((o) => part(o.bytes, { name: o.name, role: "operand", operation: o.operation, enabled: o.enabled, matrix: o.matrix })),
          part(stack.toBytes(upTo + 1), { name: `${node.name} result`, role: "result", operation: null, upTo: upTo + 1, matrix: null }),
        ];
        const { operands: _, ...settings } = boolean.params;
        const header = new TextEncoder().encode(
          JSON.stringify({
            repro: name,
            metresPerUnit: metresPerUnit(model.doc),
            axes: "Max (Z up), each part in its own object space",
            matrices: "column-major 4x4 (THREE.Matrix4.elements): operand object space into the base's object space",
            boolean: { id: boolean.id, settings },
            parts,
          }),
        );
        const head = new Uint8Array(12);
        head.set([0x33, 0x4a, 0x53, 0x52]);
        new DataView(head.buffer).setUint32(4, 1, true);
        new DataView(head.buffer).setUint32(8, header.length, true);
        bytes = new Uint8Array(12 + header.length + offset);
        bytes.set(head, 0);
        bytes.set(header, 12);
        let at = 12 + header.length;
        for (const body of bodies) {
          bytes.set(body, at);
          at += body.length;
        }
      }
      // The dev server answers with where it wrote the file.
      const put = async (file: string, body: BodyInit) => {
        const response = await fetch(`/@repros/${file}`, { method: "PUT", body });
        if (!response.ok) throw new Error(`The dev server didn't write ${file} (${response.status}).`);
        return response.text();
      };
      const file = await put(`${name}.bin`, bytes.slice().buffer);
      if (typeof a.note === "string" && a.note.trim()) await put(`${name}.md`, a.note);
      const level = upTo < 0 ? "the base" : `after ${model.doc.modifiers[record.modifiers[upTo]!]?.type ?? `modifier ${upTo}`} (${upTo})`;
      return { file, object: node.name, level, upTo, bytes: bytes.length, ...(boolean?.type === "boolean" && { format: "3JSR", operands }) };
    },
  },
  {
    name: "recent_scenes",
    description:
      "The scenes this browser keeps that no tab has open now, newest first: a tab that crashed or was closed, or a page opened afresh where one was before (its scene is kept, not lost). Each with its id, name (and `asset`, the host and file, when it held a host's asset: two hosts' \"v2\" read alike by name; `olderThanFile` when that asset's file was saved after it, so the file holds later work: open_host_asset rather than recover it), when it was last saved, how many objects and a few of their names (`holds` says what is in one with no objects yet), and whether a file holds it. `recover_scene` opens one in this tab. File > Recover Scene does the same for a person. When the project's folder didn't answer, a last entry with only `notListed` says so: call again to look again.",
    inputSchema: { type: "object", properties: {} },
    writes: false,
    run: async () => {
      const files = await import("./files.ts");
      const kept = await files.listKept();
      const sessions = kept.sessions.filter((s) => !s.live && holds(s)).sort((a, b) => b.savedAt - a.savedAt);
      // An autosave of a host's asset older than the asset's file: the file holds later work, and recovering this goes back.
      const fileTimes = new Map<string, number>();
      for (const asset of new Set(sessions.slice(0, 12).flatMap((s) => (s.asset ? [s.asset] : [])))) {
        const [host, file] = asset.split(": ");
        try {
          const response = await fetch(`/@hosts/${encodeURIComponent(host!)}/assets/${pathInside(file!)}`, { method: "HEAD" });
          const modified = response.ok ? Date.parse(response.headers.get("Last-Modified") ?? "") : NaN;
          if (Number.isFinite(modified)) fileTimes.set(asset, modified);
        } catch {
          // No host server: nothing to compare.
        }
      }
      // Last-Modified is to the second.
      const olderThanFile = (s: { asset?: string; savedAt: number }) => !!s.asset && (fileTimes.get(s.asset) ?? 0) > s.savedAt + 1000;
      const scenes = sessions.slice(0, 12).map((s) => ({ id: s.id, name: s.name, ...(s.asset && { asset: s.asset }), ...(olderThanFile(s) && { olderThanFile: true }), savedAt: new Date(s.savedAt).toISOString(), objects: s.objects, ...(!s.objects && { holds: contents(s) }), sample: s.sample, unsaved: s.unsaved }));
      return kept.folderSilent ? [...scenes, { notListed: files.FOLDER_SILENT }] : scenes;
    },
  },
  {
    name: "recover_scene",
    description:
      "Opens a scene `recent_scenes` lists (by its id) in this tab. What this tab holds unsaved stays recoverable in turn. A host's asset comes back as a plain scene: open the asset again to save into its file.",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    writes: true,
    run: async (_s, args) => {
      const files = await import("./files.ts");
      const id = String(args.id ?? "");
      if (!(await files.listSessions()).some((s) => s.id === id)) throw new Error(`No kept scene ${id}: recent_scenes lists them.`);
      if (!(await files.recoverSession(id))) throw new Error(problem.value);
      return { recovered: id, objects: Object.keys((await import("./studio.ts")).model.doc.nodes).length };
    },
  },
  {
    name: "save_scene_file",
    description:
      "The scene as a .3js file (File > Save's own bytes), returned as base64 for the caller to write to disk: the page can't open a save dialog for an agent. Save the user's scene this way before open_scene_file replaces it: once you have it, a scene this browser can't keep may be replaced too, so write the file first. What a file doesn't hold doesn't come back when it is opened again: the undo history, the file on disk it was being saved to (Save asks for one again), and a host's asset it was open as (it comes back as a plain scene). `restoreHeld: true` says the scene shown is empty because the user's last scene couldn't be read back and is being kept: what was saved is that empty scene, not theirs." +
      (INSTALLED ? " With `path`, a full path on this computer ending in .3js or .scene.json (text, for a scene that holds no meshes or images of its own), the scene is written there instead, and is that file's from then on: File > Save goes to it. A file that is there already is written over only where it is the one this scene was opened from or saved to, or with `replace: true`; ask the person before you replace another." : ""),
    inputSchema: { type: "object", properties: INSTALLED ? { path: { type: "string", description: "Where to save it: a full path on this computer. Without it the file comes back as base64." }, replace: { type: "boolean", description: "Write over a file that is there and isn't this scene's own, or was changed since." } } : {} },
    writes: false,
    run: async (_s, a) => {
      const files = await import("./files.ts");
      if (INSTALLED && a?.disk) {
        await files.saveForAgent(a.disk as DiskPlace, a.replace === true);
        return { saved: (a.disk as DiskPlace).path, ...(files.fileNotice.value && { said: files.fileNotice.value }), ...(files.restoreHeld() && { restoreHeld: true }) };
      }
      const file = await files.sceneForAgent((bytes) => ({ bytes: bytes.length, base64: base64Of(bytes) }));
      return { name: `${files.baseName()}.3js`, bytes: file.bytes, ...(files.restoreHeld() && { restoreHeld: true }), base64: file.base64 };
    },
  },
  {
    name: "open_scene_file",
    description:
      "Opens a .3js or .max file given as base64 (File > Open), replacing the scene that is open, without asking: its unsaved changes stay in File > Recover Scene (recent_scenes), and it isn't opened when they can't be kept (take them with save_scene_file, then it is)." +
      (INSTALLED ? " Or give `path` alone, the file's full path on this computer (.3js, .scene.json, .max, .glb): the scenes it places and its images are then found from its folder and those above it, `notFound` lists those that weren't (the person locates them with File > Locate Files), and save_scene_file with the same path writes back to it." : ""),
    inputSchema: {
      type: "object",
      properties: { ...(INSTALLED && { path: { type: "string", description: "The file's full path on this computer, in place of name and base64." } }), name: { type: "string", description: "The file's name, with its extension." }, base64: { type: "string" } },
      ...(!INSTALLED && { required: ["name", "base64"] }),
    },
    writes: true,
    run: async (_s, a) => {
      const files = await import("./files.ts");
      if (INSTALLED && a.disk) {
        const scene = a.disk as DiskScene;
        if (!(await files.openFromDisk(scene, { person: false }))) throw new Error(problem.value);
        const { arrived, notFoundReport } = await import("./project/notFound.ts");
        await arrived(12_000);
        return { opened: scene.path, objects: Object.keys(model.doc.nodes).length, notFound: notFoundReport() };
      }
      const { name, base64 } = a as { name: string; base64: string };
      if (!name || !base64) throw new Error(`Give ${INSTALLED ? "path, or " : ""}name and base64.`);
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      await files.openFile(name, bytes);
      // openFile says what went wrong on the page and returns: the scene open is then still the one before.
      if (problem.value) throw new Error(problem.value);
      return { opened: name, objects: Object.keys(model.doc.nodes).length };
    },
  },
  {
    name: "merge_scene_file",
    description:
      "Merges a .3js, .max, .glb or .mtlx file given as base64 into the open scene (File > Merge), keeping what is there, and returns the objects that came in (for a .mtlx, the material it made, on the selected objects). With `under`, a Point helper of that name is made and what came in is linked to it, then the helper is put at `pos` and `rotation`: the file's whole content placed as one thing, as an assembly is built from parts saved apart." +
      (INSTALLED ? " Or give `path`, the file's full path on this computer (a .scene.json too), in place of name and base64." : ""),
    inputSchema: {
      type: "object",
      properties: {
        ...(INSTALLED && { path: { type: "string", description: "The file's full path on this computer, in place of name and base64." } }),
        name: { type: "string", description: "The file's name, with its extension." },
        base64: { type: "string" },
        under: { type: "string", description: "A name for the Point helper the merged objects are linked to." },
        pos: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3, description: "The helper's position [x, y, z], 3ds Max's axes: Z is up." },
        rotation: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3, description: "The helper's Euler angles in degrees [x, y, z]." },
      },
      ...(!INSTALLED && { required: ["name", "base64"] }),
    },
    writes: true,
    run: async (studio, a) => {
      const { base64, under, pos, rotation } = a as { base64: string; under?: string; pos?: [number, number, number]; rotation?: [number, number, number] };
      const files = await import("./files.ts");
      const disk = INSTALLED ? (a.disk as DiskScene | undefined) : undefined;
      const name = disk?.name ?? (a.name as string);
      if (!disk && (!name || !base64)) throw new Error(`Give ${INSTALLED ? "path, or " : ""}name and base64.`);
      const bytes = disk ? (await readScene(disk)).bytes : Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      if (/\.mtlx$/i.test(name)) {
        const took = files.takeMaterialXFile(name, bytes);
        if (!took) throw new Error(problem.value);
        return { merged: name, material: took.id, name: took.name, assigned: took.assigned, notRead: took.problems };
      }
      const before = new Set(Object.keys(model.doc.nodes));
      await files.mergeFile(name, bytes);
      if (problem.value) throw new Error(problem.value);
      const came = Object.keys(model.doc.nodes).filter((id) => !before.has(id));
      if (!came.length) throw new Error(`${name} brought nothing in`);
      if (under) {
        studio.step(`Place ${under}`, () => {
          const helper = studio.create("point", { name: under });
          // Linked while the helper is at the origin, so each object keeps its place in the file; then they move with it.
          for (const id of came) if (!model.doc.nodes[id]?.parent) studio.need(id).parent = helper.id;
          if (pos) helper.pos = pos;
          if (rotation) helper.rotation = rotation;
        });
      }
      return { merged: name, objects: came.map((id) => model.doc.nodes[id]?.name ?? id), ...(under && { under }) };
    },
  },
  {
    name: "project_new",
    description:
      "Makes a project at a folder's full path and puts this tab in it, as File > New Project: the folder (made if it isn't there) gets project.json, the places scenes/, assets/ (images, volumes, anything a scene uses), renders/ and exports/, and an AGENTS.md on working in it; nothing there is written over. From then on a scene names a file by its path in the project (assets/volumes/steam.####.vdb), export_vrscene writes into its exports/, and the tab keeps it through a reload. Each tab has its own project. Put files in with the file system, then name them by their path here. In the published studio (no local server) the project is made in the browser's private storage, named by the path's last folder (or name): files then come in through the person (File > Add Files or Add Folder), and a folder on the computer is theirs to pick (File > New Project in Chrome or Edge).",
    inputSchema: { type: "object", properties: { path: { type: "string", description: "The project folder's full path (in the published studio, its name)." }, name: { type: "string", description: "Its name (the folder's by default)." } }, required: ["path"] },
    writes: false,
    run: async (_s, a) => {
      const { makeProject } = await import("./project/project.ts");
      const { project, made, kept } = await makeProject(String(a.path), typeof a.name === "string" ? a.name : undefined);
      return { project, made, ...(kept.length && { keptAsTheyWere: kept }), agents: `${project.root}/AGENTS.md` };
    },
  },
  {
    name: "project_open",
    description: "Puts this tab in the project at a folder's full path (the folder holding its project.json), as File > Open Project. Each tab has its own project; the scene open stays as it is. In the published studio, a project this browser holds, by its name or its root as `project` gives it (private:<name>, folder:<id>); a folder whose permission has lapsed needs the person's click (Reopen, in the top bar).",
    inputSchema: { type: "object", properties: { path: { type: "string", description: "The project folder's full path (in the published studio, its name or root)." } }, required: ["path"] },
    writes: false,
    run: async (_s, a) => ({ project: await (await import("./project/project.ts")).openProject(String(a.path)) }),
  },
  {
    name: "project_close",
    description: "This tab leaves its project (File > Close Project); the scene stays open, and its paths in the project go unread until a project is open again.",
    inputSchema: { type: "object", properties: {} },
    writes: false,
    run: async () => {
      const { closeProject, tabProject } = await import("./project/project.ts");
      const was = tabProject.value?.root ?? null;
      closeProject();
      return { closed: was };
    },
  },
  {
    name: "project",
    description: "Which project this tab is in: its root's full path, name and places (scenes, assets, renders, exports) with their full paths; null with none (project_new or project_open).",
    inputSchema: { type: "object", properties: {} },
    writes: false,
    run: async () => {
      const { projectReady, tabProject } = await import("./project/project.ts");
      await projectReady;
      return { project: tabProject.value };
    },
  },
  {
    name: "project_files",
    description: "What a folder of this tab's project holds: files (size, when changed) and folders, by their path in the project, which is how a scene names them. `dir` a folder in the project (its root by default); `deep` everything under it. `sequences` gathers numbered files into one entry as the file dialog shows them (steam.####.vdb, its frames, first and last, missing, total size), and `kind` keeps one kind of file: volumes, images or scenes.",
    inputSchema: { type: "object", properties: { dir: { type: "string" }, deep: { type: "boolean" }, sequences: { type: "boolean" }, kind: { type: "string", enum: ["volumes", "images", "scenes"] } } },
    writes: false,
    run: async (_s, a) => {
      const { projectReady, tabProject } = await import("./project/project.ts");
      const { listProject } = await import("./project/resolver.ts");
      await projectReady;
      const dir = typeof a.dir === "string" ? a.dir : "";
      const entries = await listProject(dir, a.deep === true);
      if (a.sequences !== true && typeof a.kind !== "string") return { root: tabProject.value?.root ?? null, dir, entries };
      // As the file dialog shows them: numbered files as one sequence, only the kind asked for.
      const { dialogItems, FILE_KINDS } = await import("./project/sequences.ts");
      const kind = typeof a.kind === "string" && a.kind in FILE_KINDS ? (a.kind as keyof typeof FILE_KINDS) : null;
      if (typeof a.kind === "string" && !kind) throw new Error(`There is no kind ${a.kind}: ${Object.keys(FILE_KINDS).join(", ")}.`);
      // A deep list's files, each folder's on its own: a sequence is one folder's frames.
      const byDir = new Map<string, typeof entries>();
      for (const e of entries) {
        const at = e.path.replace(/\/$/, "").replace(/[^/]*$/, "");
        byDir.set(at, [...(byDir.get(at) ?? []), e]);
      }
      return { root: tabProject.value?.root ?? null, dir, entries: [...byDir.values()].flatMap((list) => dialogItems(list, kind, a.sequences !== false)) };
    },
  },
  {
    name: "set_file",
    description:
      "Sets an object's file setting by path, as Browse in its panel does with the file dialog: a Volume Grid's `file` (its Input, an OpenVDB .vdb). `path` is a path in the tab's project (assets/volumes/steam.####.vdb, # for the frame's digits: a sequence) or a full path; a full path inside the project is kept as its path there, one outside it is allowed and marked outside (it doesn't move with the project). `grid` sets which of the file's grids is the density (volume_grids lists them; density by default). One undo step. Answers where the file is, whether it is there, a sequence's frames, and the grids the file holds.",
    inputSchema: {
      type: "object",
      properties: {
        object: { type: "string", description: "The object's name or id." },
        path: { type: "string", description: "A path in the project or a full path; empty clears it." },
        setting: { type: "string", description: "The file setting (file by default)." },
        grid: { type: "string", description: "A Volume Grid's grid: one the file holds." },
      },
      required: ["object", "path"],
    },
    writes: true,
    run: async (_s, a) => {
      const { baseOf, updateBase } = await import("./stacks.ts");
      await (await import("./project/project.ts")).projectReady;
      const ref = String(a.object);
      const node = model.doc.nodes[ref] ?? Object.values(model.doc.nodes).find((n) => n.name === ref);
      if (!node) throw new Error(`There is no object ${ref}.`);
      const base = baseOf(node.id);
      const fileSettings = base?.spec.parameters.filter((p) => (p.kind as string) === "file") ?? [];
      const setting = typeof a.setting === "string" ? a.setting : (fileSettings[0]?.name ?? "file");
      if (!base || !fileSettings.some((p) => p.name === setting)) throw new Error(`${node.name} has no file setting ${setting}${fileSettings.length ? ` (it has ${fileSettings.map((p) => p.name).join(", ")})` : ": its kind takes no file"}.`);
      const path = await projectPath(a.path);
      const grid = base.spec.type === "volumeGrid";
      model.transact(`Set ${node.name}'s ${setting}`, () => {
        updateBase(node.id, setting, path);
        if (grid && typeof a.grid === "string" && a.grid.trim()) updateBase(node.id, "grid", a.grid.trim());
      });
      return fileAnswer(node.id, setting, path, grid);
    },
  },
  {
    name: "create_volume_grid",
    description:
      "Makes a Volume Grid (V-Ray's VRayVolumeGrid: Create > Geometry > VRay) from an OpenVDB file or sequence by path: `path` as set_file takes it (a path in the tab's project, assets/volumes/steam.####.vdb for a sequence, or a full path). Its box is the file's own, placed by the file's transform at the object's pivot (`pos`, Max's axes); the frame shown is the time slider's. `density` is Density × (the extinction a scene unit where the file's density is 1), `color` the light it scatters, `anisotropy` its Scatter Direction (-0.99 to 0.99), `scatterGI`, `grid` the file's density grid. One undo step. Answers as set_file: where the file is, a sequence's frames, the grids it holds. boa-ray renders it (frame_window with renderer boa-ray, or export_vrscene).",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        name: { type: "string" },
        pos: { type: "array", items: { type: "number" }, description: "[x, y, z], Max's axes (Z up)." },
        grid: { type: "string" },
        density: { type: "number" },
        color: { type: "string" },
        anisotropy: { type: "number" },
        scatterGI: { type: "boolean" },
      },
      required: ["path"],
    },
    writes: true,
    run: async (s, a) => {
      const path = await projectPath(a.path);
      if (!path) throw new Error("A Volume Grid needs the path of an OpenVDB file (.vdb).");
      const settings: Record<string, unknown> = { file: path };
      for (const k of ["grid", "density", "color", "anisotropy", "scatterGI"]) if (a[k] !== undefined) settings[k] = a[k];
      const made = s.step("Create Volume Grid", () => s.create("volumeGrid", { ...settings, ...(typeof a.name === "string" && a.name.trim() ? { name: a.name.trim() } : {}), ...(Array.isArray(a.pos) ? { pos: a.pos as [number, number, number] } : {}) }));
      return fileAnswer(made.id, "file", path, true);
    },
  },
  {
    name: "volume_grids",
    description:
      "The grids an OpenVDB file holds, read from its header (no values): each grid's name, value type (a density is one number a voxel: float, half or double), class, active voxels and bounds. `path` as a Volume Grid's Input takes it (a path in the tab's project or a full one; # for a sequence's frame, read at `frame`, the frame shown by default), or `object`, a Volume Grid by name, for its own file.",
    inputSchema: { type: "object", properties: { path: { type: "string" }, object: { type: "string" }, frame: { type: "number" } } },
    writes: false,
    run: async (_s, a) => {
      await (await import("./project/project.ts")).projectReady;
      let path = typeof a.path === "string" ? a.path : "";
      if (!path && typeof a.object === "string") {
        const node = model.doc.nodes[a.object] ?? Object.values(model.doc.nodes).find((n) => n.name === a.object);
        const base = node?.object ? model.doc.objects[node.object]?.base : undefined;
        if (!node) throw new Error(`There is no object ${a.object}.`);
        if (base?.kind !== "helper" || typeof base.params.file !== "string") throw new Error(`${node.name} has no file: give a path.`);
        path = base.params.file;
      }
      if (!path) throw new Error("Give a path, or an object whose file to read.");
      return volumeGridsOf(path, typeof a.frame === "number" ? a.frame : undefined);
    },
  },
  {
    name: "export_glb",
    description:
      "The scene as a .glb (File > Export glTF: metres, Y up, stacks evaluated, hidden objects and shapes left out, UVs and images as glTF lays them, materials under their names). Maps a .glb can't hold (Code Maps, procedurals, MaterialX graphs, a Bitmap with Break Up Tiling) are drawn into images for the file alone, the scene untouched: each object gets its own page (on its own UVs where they will do, else unwrapped), a height or a normal map as a normal map. A page's size follows the object's: `texelsPerMetre` (1024, about a millimetre a texel; a hand-held thing with small print wants 2048 to 4096), up to `largestPage` (2048) a side. `pages` in the answer gives each page's size and objects; `notCarried` names each material that won't look as in the views, and why (a map that reads the view's direction or time, a slot glTF lacks): read it. `drawMaps: false` leaves those maps out, and names them. Images keep their own type (a JPEG stays one, others PNG); `images: \"jpeg\"` writes every image JPEG but see-through ones, a fifth of the size, and `maxTextureSize` caps their longest side: for a web page. With `folder`, a name, the file is written to disk, into the tab's project's exports/<folder>/ (or the studio's scratch/exports without a project), and `file` in the answer is its full path: take this for anything but a small scene. Without it the answer holds the file as `base64`. It answers when the file is made or after `waitSeconds` (15), whichever comes first: `done` false then, with how far it is; the page goes on answering meanwhile. `wait: true` waits again and gives the result; `stop: true` stops it.",
    inputSchema: {
      type: "object",
      properties: {
        images: { enum: ["original", "jpeg"] },
        maxTextureSize: { type: "number" },
        nodes: { type: "array", items: { type: "string" }, description: "Only these objects (names or ids) and what is linked below them; hidden ones stay out either way." },
        drawMaps: { type: "boolean", description: "Draw maps a .glb can't hold into images (true)." },
        texelsPerMetre: { type: "number" },
        largestPage: { type: "number", description: "The longest side of a drawn page, 16 to 4096 (2048)." },
        folder: { type: "string", description: "A folder's name (letters, digits, - _ .), made in the tab's project's exports/ (the studio's scratch/exports when the tab has no project)." },
        waitSeconds: { type: "number", description: "How long to wait for the file (15); the connection waits as long." },
        wait: { type: "boolean", description: "Wait again for the export this tool started." },
        stop: { type: "boolean", description: "Stop the export this tool started, and forget its result." },
      },
    },
    writes: false,
    run: async (_studio, args) => {
      const waited = async (job: GlbJob) => {
        const seconds = typeof args.waitSeconds === "number" ? args.waitSeconds : 15;
        const made = await Promise.race([job.result, new Promise<null>((r) => setTimeout(() => r(null), 1000 * seconds))]);
        if (!made) {
          const { done = 0, of = 0, doing = "" } = glbExporting.value ?? {};
          return { done: false, pagesDrawn: Math.floor(done), of, doing, seconds: Math.round((performance.now() - job.started) / 1000), next: "export_glb with wait: true waits again; with stop: true stops it." };
        }
        if (glbJob === job) glbJob = null;
        if ("error" in made) throw made.error;
        return { done: true, ...made.value };
      };
      if (args.stop) {
        if (!glbJob) throw new Error("export_glb has nothing under way to stop.");
        if (!glbJob.settled) {
          // The agent's own: once its file is made and going to disk, the person may have started one.
          if (glbExporting.value?.by === "agent") glbExporting.value.stop();
          await glbJob.result;
        }
        glbJob = null;
        return { stopped: true };
      }
      if (args.wait) {
        if (!glbJob) throw new Error("export_glb has nothing under way to wait for: call it without wait to export.");
        return waited(glbJob);
      }
      const files = await import("./files.ts");
      const images = args.images === "jpeg" ? "jpeg" : "original";
      const max = Number(args.maxTextureSize);
      const nodes = Array.isArray(args.nodes) ? (args.nodes as string[]).map((r) => {
        const found = model.doc.nodes[r] ?? Object.values(model.doc.nodes).find((n) => n.name === r);
        if (!found) throw new Error(`There is no object ${r}.`);
        return found.id;
      }) : undefined;
      const [density, largest] = [Number(args.texelsPerMetre), Number(args.largestPage)];
      const write = typeof args.folder === "string" && args.folder ? await exportsWriter(args.folder) : null;
      const name = `${files.baseName()}.glb`;
      // Asked last, with nothing waited for between here and the start: two calls at once would both go ahead.
      if (glbJob && !glbJob.settled) throw new Error("A .glb is being exported now: export_glb with wait: true waits for it, with stop: true stops it.");
      if (glbExporting.value) throw new Error("The person is exporting a .glb in this tab: ask again once it is done.");
      const job: GlbJob = { started: performance.now(), settled: false, result: Promise.resolve({ value: {} }) };
      glbJob = job;
      job.result = makeGlb({ images, ...(max > 0 && { maxTextureSize: Math.round(max) }), ...(nodes && { nodes }), drawMaps: args.drawMaps !== false, ...(density > 0 && { texelsPerMetre: density }), ...(largest > 0 && { largestPage: Math.round(largest) }) }, "agent")
        .then(async ({ bytes, leftOut, pages, notCarried }) => {
          const told = { name, bytes: bytes.length, animatedTracksLeftOut: leftOut, notCarried, pages };
          // On disk under a name any folder takes; the answer keeps the scene's.
          if (write) return { value: { file: `${await write(`${name.slice(0, -4).replace(/[^\w.-]+/g, "-").replace(/^[-.]+/, "") || "scene"}.glb`, bytes)}`, ...told } };
          return { value: { ...told, base64: base64Of(bytes) } };
        })
        .catch((error: unknown) => ({ error }))
        .finally(() => (job.settled = true));
      return waited(job);
    },
  },
  {
    name: "export_vrscene",
    description:
      "The production render as boa-ray takes it (Render Setup's camera and size): the .vrscene and the files it names (bitmaps, the sky's .hdr, MaterialX documents, Code Maps' functions as boa-ray's own plugin), for rendering the same scene in boa-ray or V-Ray outside the page. With `folder`, a name, they are written to disk, into the tab's project's exports/<folder>/ (or the studio's scratch/exports without a project), and the answer gives the folder's and the scene's full paths: take this for anything but a small scene. Files the scene links (a Fog Volume's .vdb) are named in it by their full paths. `from` and `to` (and `every`) export a range of frames as one scene, which a renderer loads once: what stays the same is written once, what changes is keyed by frame, and a mesh that deforms goes as a .vrmesh for each version of it; it needs a folder. Where an object's frames are in files already (a simulation), `proxies` names them, { \"Water\": \"water.####.vrmesh\" }, # standing for the frame's digits, and its own mesh is left out. Nothing is read before the whole scene has arrived in the tab (a scene just opened lands over some seconds): a single frame waits up to 15 s, then refuses saying what is still on its way; a range waits as its job, saying `waitingFor`. A range answers when it is written or after `waitSeconds` (15), whichever comes first: `done` false then, with how far it is, and the same call with the folder alone waits again and gives the result; the page goes on answering meanwhile. `remove` deletes a folder this made, and stops its export. `without` in the answer names maps left out beside a Code Map, whose slots go at their own values, and `repeating` the Bitmaps whose Break Up Tiling couldn't go along. Without a folder the answer holds it all: the text, and each file as base64. `nodes` says which object each Node is; `bakeChannel` (2) also writes that map channel's UVs, for baking there.",
    inputSchema: {
      type: "object",
      properties: {
        folder: { type: "string", description: "A folder's name (letters, digits, - _ .), made in the tab's project's exports/ (the studio's scratch/exports when the tab has no project)." },
        from: { type: "number" },
        to: { type: "number" },
        every: { type: "number", description: "Every how many frames (1)." },
        proxies: { type: "object", additionalProperties: { type: "string" } },
        bakeChannel: { type: "number" },
        forVRay: { type: "boolean", description: "For V-Ray itself, which has no Code Map: each slot one is wired to goes at its own value, and `plain` in the answer names those materials. Bake them to images first (bake_material) where they matter. A Bitmap with Break Up Tiling repeats there, named in `repeating`." },
        waitSeconds: { type: "number", description: "How long to wait for a range, or for one frame's maps to be compiled (15); the connection waits as long." },
        remove: { type: "boolean", description: "Delete this folder, once its files have been used." },
      },
    },
    writes: false,
    run: async (_studio, args) => {
      const bakeChannel = typeof args.bakeChannel === "number" ? args.bakeChannel : undefined;
      const folder = typeof args.folder === "string" ? args.folder : "";
      // The tab's project, once a reload has read it back: its exports/ takes the folder.
      const { projectReady, tabProject } = await import("./project/state.ts");
      const { removeProjectExport } = await import("./project/resolver.ts");
      await projectReady;
      const project = tabProject.value;
      const ranged = typeof args.from === "number" || typeof args.to === "number";
      if (args.remove) {
        if (!folder) throw new Error("Say which folder to remove.");
        rangeExports.get(folder)?.stop.abort(new Error("The export was stopped."));
        rangeExports.delete(folder);
        if (project) {
          if (!/^[A-Za-z0-9_][\w.-]{0,120}$/.test(folder)) throw new Error("A folder's name has letters, digits, - _ and . only.");
          await removeProjectExport(`exports/${folder}`);
          return { removed: `${project.folders.exports ?? `${project.root}/exports`}/${folder}` };
        }
        const answer = await fetch(`/@exports/${encodeURIComponent(folder)}`, { method: "DELETE" });
        if (!answer.ok) throw new Error(`Couldn't remove "${folder}" (${answer.status}).`);
        return { removed: folder };
      }
      const waited = async (job: RangeExport) => {
        const left = new Promise<null>((r) => setTimeout(() => r(null), 1000 * (typeof args.waitSeconds === "number" ? args.waitSeconds : 15)));
        const made = await Promise.race([job.result, left]);
        if (!made) return { done: false, folder, frames: job.frames, of: job.of, ...(job.waitingFor.length && { waitingFor: `the whole scene, before the first frame: ${job.waitingFor.join("; ")}` }), seconds: Math.round((performance.now() - job.started) / 1000), next: "The same call with this folder alone waits again." };
        rangeExports.delete(folder);
        if ("error" in made) throw made.error;
        return { done: true, ...made.value };
      };
      const running = rangeExports.get(folder);
      if (running && !ranged) return waited(running);
      if (running) throw new Error(`"${folder}" is being exported now (${running.frames} of ${running.of} frames): call with the folder alone to wait for it, or with remove to stop it.`);
      if ([...rangeExports.values()].some((j) => !j.settled)) throw new Error("Another range is being exported in this tab: it moves the time slider, so one at a time.");
      if (ranged && !folder) throw new Error("A range of frames needs a folder: its name, such as \"shot-1\".");
      if (args.proxies && !ranged) throw new Error("proxies go with a range of frames: say from and to.");
      let where = "";
      const writeTo = await exportsWriter(folder);
      const write = async (name: string, bytes: Uint8Array) => {
        const file = await writeTo(name, bytes);
        where = file.slice(0, file.lastIndexOf("/"));
      };
      if (ranged) {
        const { writeRange } = await import("./render/vrsceneRange.ts");
        const from = Number(args.from ?? args.to);
        const job: RangeExport = { frames: 0, of: 0, waitingFor: [], started: performance.now(), settled: false, stop: new AbortController(), result: Promise.resolve({ value: {} }) };
        rangeExports.set(folder, job);
        job.result = writeRange({ signal: job.stop.signal, progress: (frames, of) => Object.assign(job, { frames, of }), waiting: (what) => (job.waitingFor = what), from, to: Number(args.to ?? from), ...(typeof args.every === "number" && { every: args.every }), ...(args.proxies ? { proxies: args.proxies as Record<string, string> } : {}), bakeChannel, forVRay: args.forVRay === true, write })
          .then((made) => ({ value: { folder: where, scene: `${where}/scene.vrscene`, ...made } }), (error: unknown) => ({ error }))
          .finally(() => (job.settled = true));
        return waited(job);
      }
      const { vrsceneForRender } = await import("./render/render.ts");
      const { materialsSettled, wholeScene } = await import("./settled.ts");
      const until = performance.now() + 1000 * (typeof args.waitSeconds === "number" ? args.waitSeconds : 15);
      await wholeScene(until - performance.now(), "nothing was exported");
      // A Code Map the compiler hasn't read yet is written plain grey, which would spoil every render made from an export right after a build.
      const { compiling, images } = await materialsSettled(until - performance.now());
      if (compiling || images)
        throw new Error(
          `Nothing was exported: ${[compiling && `${compiling} of the scene's maps and materials are still being compiled`, images && `${images} of its images are still loading`].filter(Boolean).join(", and ")}, and would be written plain grey. Ask again in a moment, or say waitSeconds.`,
        );
      const { text, files, nodes, plain, without, repeating } = await vrsceneForRender(bakeChannel, args.forVRay === true);
      const left = { ...(plain?.length && { plain }), ...(without?.length && { without }), ...(repeating?.length && { repeating }) };
      if (!folder) return { text, nodes, ...left, files: files.map((f) => ({ name: f.name, base64: base64Of(f.bytes) })) };
      for (const f of files) await write(f.name, f.bytes);
      await write("scene.vrscene", new TextEncoder().encode(text));
      return { folder: where, scene: `${where}/scene.vrscene`, nodes, ...left, files: files.map((f) => f.name) };
    },
  },
  {
    name: "reload_page",
    description:
      "Reloads the page, for when a hot update left it half-loaded (an error naming something 'before initialization'). The scene comes back from the autosave, written first so the last seconds' edits aren't lost; what was unsaved in a file stays in it. The dev server reloads a page too broken to answer.",
    inputSchema: { type: "object", properties: {} },
    writes: false,
    run: async () => {
      await (await import("./files.ts")).keepForReload();
      setTimeout(() => location.reload(), 200);
      return { reloading: true };
    },
  },
];

/** Ranges being written to a folder, by its name, kept until their result has been given. */
interface RangeExport {
  frames: number;
  of: number;
  /** What of the scene it waits for before its first frame, in words. */
  waitingFor: string[];
  started: number;
  settled: boolean;
  stop: AbortController;
  result: Promise<{ value: object } | { error: unknown }>;
}
export const rangeExports = new Map<string, RangeExport>();

/** The .glb export_glb is making, or made and not given yet. */
interface GlbJob {
  started: number;
  settled: boolean;
  result: Promise<{ value: object } | { error: unknown }>;
}
let glbJob: GlbJob | null = null;

/** The bake bake_material is making, or made and not given yet. */
type MapsJob = GlbJob;
let mapsJob: MapsJob | null = null;

/** Writes files to disk in a folder of exports, the tab's project's or without one the studio's scratch/exports; each gives its full path. */
async function exportsWriter(folder: string): Promise<(name: string, bytes: Uint8Array) => Promise<string>> {
  const { projectReady, tabProject } = await import("./project/state.ts");
  const { writeProjectFile } = await import("./project/resolver.ts");
  await projectReady;
  const project = tabProject.value;
  const plain = /^[A-Za-z0-9_][\w.-]{0,120}$/;
  // Before anything is made for it.
  if (folder && !plain.test(folder)) throw new Error(`"${folder}" can't be a folder here: its name has letters, digits, - _ and . only.`);
  return async (name, bytes) => {
    if (project) {
      if (!plain.test(folder) || !plain.test(name)) throw new Error(`Couldn't write ${name} in "${folder}": a folder's name has letters, digits, - _ and . only.`);
      return writeProjectFile(`exports/${folder}/${name}`, bytes);
    }
    const answer = await fetch(`/@exports/${encodeURIComponent(folder)}/${encodeURIComponent(name)}`, { method: "PUT", body: bytes.slice().buffer });
    if (!answer.ok || !answer.headers.get("content-type")?.startsWith("text/plain")) throw new Error(import.meta.env.DEV ? `Couldn't write ${name} in "${folder}" (${answer.status}): a folder's name has letters, digits, - _ and . only.` : INSTALLED ? "Files are written in a project's folder, and this tab has no project open (File > New Project or Open Project, the person's to do): leave folder out." : "Writing to disk needs the studio run from its repository: leave folder out.");
    return `${await answer.text()}/${name}`;
  };
}

function base64Of(bytes: Uint8Array): string {
  let text = "";
  for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(text);
}

/** The views as a PNG, for an agent to look at what it did. */
function viewsImage(view?: unknown): string | null {
  const v = viewports.value;
  const canvas = v?.renderer.domElement;
  if (!v || !canvas) return null;
  // One view alone, at the whole canvas, by its kind or its number, else all four, whichever way the person has them (put back after).
  const index = typeof view === "number" ? view : typeof view === "string" ? (view === "active" ? v.active : v.views.findIndex((w) => w.kind === view)) : -1;
  const alone = !!v.views[index];
  const was = { active: v.active, maximized: v.maximized };
  if (alone) v.activate(index);
  if (v.maximized !== alone) v.toggleMaximize();
  try {
    v.render();
    return canvas.toDataURL("image/png");
  } finally {
    if (v.maximized !== was.maximized) v.toggleMaximize();
    v.activate(was.active);
    v.render();
  }
}

/** A page tool as an agent calls it: its name, what it does, its arguments, and the answer as MCP content. */
interface OfferedTool {
  name: string;
  description: string;
  inputSchema: object;
  readOnly: boolean;
  execute: (args: Record<string, unknown>) => Promise<{ content: unknown[]; isError?: boolean }>;
}

/** How a Code Map's own inputs are named, set and read, for an agent. */
const CODE_INPUTS = `The settings after \`code\` are its function's own inputs, here the four of the one a new map has. Name yours in the function, paint: vec3f (a colour, or three numbers as they are: "0.5, 0, -1") or wear: f32, ${MOST_OWN_INPUTS} at most, and each is a setting and a map slot of the map: studio.setMap(name, { wear: 0.7 }, { paint: otherMap }). Its range is said beside it: { inputs: { wear: { label: "Wear", default: 0.5, min: 0, max: 1 } } }. studio.maps() gives each map's \`inputs\` with type, range and value. To wear one function with other values, make another map with the same code. ${MOST_WIRED_INPUTS} may be wired at once.`;

/** The code maps' function library as an agent chooses from it: each by group, its call and one line on what it gives. */
const codeLibraryList = () => ({
  use: "Call any of these by name in a code map's function; only what it calls goes in the shader. w is how wide a pixel is in the units of the point given: px times what p was scaled by (0 for full detail). script_reference \"code:<name>\" gives one's source.",
  ...Object.fromEntries([...new Set(LIBRARY.map((f) => f.group))].map((group) => [group, LIBRARY.filter((f) => f.group === group && !f.inner).map((f) => `${f.name}${f.signature}: ${f.about}`)])),
});

const BAKE_TOOL =
  "Bakes objects with a recipe: `recipe` a recipe's id (bake_recipes) or one written out whole ({ id, name, channel, outputs: [{ kind: lightmap | complete | occlusion | material, … }] }). Objects without UVs on the recipe's channel are unwrapped together there first. Returns what each output made (image asset keys, a material's name) and how long it took. Look at the result with `look` and its `bake` (baked, bakedLight, occlusion, complete), or `uv_report` for the UVs.";
const BAKE_THERE =
  " Where the person renders in their local program, path traced light (the recipe \"lightmap-traced\", or a lightmap output with engine \"traced\") is baked there, in the one line with the renders: the answer has its name (`job`) once the scene is handed over and `waitSeconds` (15) is over, and you may change the scene from then on. `job` with waitSeconds waits for it again, as often as you like; `stop` stops it. When it is `over` and `complete`, `light` says where the light is: \"on the objects\" by itself where the scene is still as it was handed over, else `waits` says what is otherwise since, and `put`: true puts it on those it still fits. The answer gives the passes, the noise reached as a share of the light, and `warnings`: what the baker left out. `image` gives the lightmap itself, at most `size` (900) texels a side, to look for seams, leaks and blotches. `here`: true bakes in this tab instead.";

/** `bake`: a recipe run on objects, and what became of the light the local program bakes. `own` as in frameWindow. */
async function bakeTool(args: Record<string, unknown>, own: boolean) {
  const text = (value: unknown) => ({ type: "text" as const, text: JSON.stringify(value) });
  const nodes = args.nodes as string[] | undefined;
  let made: Awaited<ReturnType<PageStudio["bake"]>> | null = null;
  const asked = performance.now();
  if (nodes?.length) made = await pageStudio().bake(nodes, (args.recipe as string | BakeRecipe | undefined) ?? "lightmap", { here: !own || !!args.here });
  const job = nodes?.length ? made!.made.find((m) => m.job)?.job : own && typeof args.job === "string" ? args.job : undefined;
  if (!job) {
    if (made) return { content: [text(made)] };
    throw new Error(`Say which objects to bake (nodes)${own && programOffered ? ", or which bake is meant (job)" : ""}.`);
  }
  const renders = await import("./program/agentRenders.ts");
  const bakes = await import("./program/bakes.ts");
  if (args.stop) await renders.stopOf(job);
  const seconds = typeof args.waitSeconds === "number" ? args.waitSeconds : made ? 15 : 0;
  const until = asked + 1000 * seconds;
  const state = await renders.waited(job, (until - performance.now()) / 1000);
  if (state.status === "gone") throw new Error(state.problem);
  let light: string | { waits: string } | undefined;
  if (state.complete) {
    if (args.put) await bakes.putOn(job);
    light = await bakes.lightOfJob(job, Math.max(until, performance.now() + 5000));
  }
  const shot = args.image ? await renders.pictureFor(job) : null;
  const longest = Math.min(4096, Math.max(64, typeof args.size === "number" ? args.size : 900));
  return {
    content: [
      text({ ...made, ...state, ...(light && { light }), ...(!!args.image && !shot && { warning: "There is no picture of it yet: ask again with its job and waitSeconds." }) }),
      ...(shot ? [{ type: "image" as const, mimeType: "image/png", data: base64Of(await noLonger(shot.png, longest)) }] : []),
    ],
  };
}

/** `frame_window`: the frame window's corrections and renders. `own`: for the person's own agent, whose renders may go to their local program. */
async function frameWindow(args: Record<string, unknown>, own: boolean) {
  const text = (value: unknown) => ({ content: [{ type: "text", text: JSON.stringify(value) }] });
  const r = await import("./render/render.ts");
  const { display, look, setLook } = await import("./render/grade.ts");
  const { LOOK_LAYERS } = await import("@3js-studio/scene");
  const { denoiseQuality } = await import("./render/denoise.ts");
  const patch = args.corrections as Record<string, Record<string, unknown>> | undefined;
  if (patch && typeof patch === "object") {
    for (const [k, v] of Object.entries(patch)) {
      if (!v || typeof v !== "object") continue;
      if (k === "display") display.value = { ...display.value, ...(v as object) };
      else if ((LOOK_LAYERS as readonly string[]).includes(k)) setLook(k as (typeof LOOK_LAYERS)[number], v);
    }
  }
  if (typeof args.renderer === "string") {
    const { pickChoice } = await import("./render/renderers.ts");
    r.productionRenderer.value = pickChoice(args.renderer);
  }
  if (args.denoise === "off" || args.denoise === "fast" || args.denoise === "high") denoiseQuality.value = args.denoise;
  const picture = async (state: object, png: Uint8Array | null, longest = Infinity) => {
    if (!png) return text(state);
    if (own && typeof args.size === "number") longest = Math.min(4096, Math.max(64, args.size));
    const small = longest < Infinity ? await noLonger(png, longest) : png;
    return { content: [{ type: "text", text: JSON.stringify(state) }, { type: "image", mimeType: "image/png", data: base64Of(small) }] };
  };
  const finish = () => ({ corrections: { ...look.value, display: display.value }, denoise: denoiseQuality.value });
  const waitSeconds = typeof args.waitSeconds === "number" ? args.waitSeconds : 120;
  const renders = own ? await import("./program/agentRenders.ts") : null;
  let job: string | null = null;
  if (renders) {
    if (args.jobs) return text({ line: await renders.lineNow(), jobs: await renders.rendersOf() });
    const write = typeof args.folder === "string" ? await exportsWriter(args.folder) : null;
    if (args.render) {
      const frames = args.from === undefined && args.to === undefined ? [] : renders.framesOf(args.from ?? args.to, args.to ?? args.from, args.every ?? 1);
      if (frames.length && !write && (args.here || !renders.agentsRenderThere())) throw new Error(`This tab renders the animation itself${programOffered ? ", as the person's local program isn't there or isn't the renderer," : ""} and keeps no frames: give a folder for them.`);
      job = renders.begin({ frames, write, here: !!args.here });
    } else job = typeof args.job === "string" ? args.job : await renders.lastThere();
    if (job && renders.isThere(job)) {
      if (args.debug) throw new Error("The local program renders with boa-ray, which has no debug view: render with three-gpu-pathtracer for one.");
      if (args.stop) await renders.stopOf(job);
      if (write && !args.render) await renders.writeOf(job, write);
      // Answered once the scene may change again, or in time to say that it may not yet.
      // Both within the one time asked for, or the caller has gone.
      const asked = performance.now();
      if (args.render) await renders.handedOver(job, Math.max(15, waitSeconds));
      const state = await renders.waited(job, args.render || args.waitSeconds !== undefined ? waitSeconds - (performance.now() - asked) / 1000 : 0);
      if (state.status === "gone") throw new Error(state.problem);
      const shot = args.image ? await renders.pictureFor(job, args.frame) : null;
      return await picture({ ...finish(), renderer: "boa-ray", ...state, ...(shot && { frame: shot.frame }), ...(!!args.image && !state.complete && { warning: `The render hadn't finished: ${shot ? "this is what there is of it" : "there is no image yet"}. It goes on: ask again with its job and waitSeconds.` }) }, shot?.png ?? null, 900);
    }
    if (args.frame !== undefined) throw new Error("This tab keeps only the frame it is at: an animation's others are in its folder.");
    // Asked for by name, the window must still be its own.
    if (typeof args.job === "string") renders.hereOf(args.job);
  }
  // The local program's render is the person's, maybe of another scene: neither shown to an agent nor stopped by one.
  if (r.elsewhere.value && !args.render && (args.stop || args.image || args.debug)) return text("The frame window shows a render the person sent to the local program: an agent neither sees nor stops it. With render: true this tab renders the scene itself.");
  if (args.stop && !r.elsewhere.value) r.stopRender();
  // Not awaited: it waits for images and compiles itself, and an answer later than `waitSeconds` finds nobody.
  if (args.render && !own) void r.startRender("production");
  if (args.render || typeof args.job === "string") {
    const until = Date.now() + 1000 * (args.render || args.waitSeconds !== undefined ? waitSeconds : 0);
    const under = () => (job ? renders!.hereOf(job).under : r.status.value === "preparing" || r.status.value === "rendering");
    while (Date.now() < until && under()) await new Promise((done) => setTimeout(done, 500));
  }
  const { compilingText } = await import("./render/codeMapsInRay.ts");
  const waitsFor = compilingText();
  const passes = r.frame.value?.passes ?? null;
  const at = renders && (job ??= renders.lastHere()) ? renders.hereOf(job) : null;
  const complete = r.status.value === "done" && !r.stoppedEarly.value && !at?.under && !at?.problem;
  // An image before the render finished is its early passes: grainy, and an agent judged light and materials from it.
  const unfinished = !!args.image && !complete && r.status.value !== "idle";
  const state = { ...(at && { job, in: "this tab", ...at.says }), corrections: { ...look.value, display: display.value }, renderer: r.usedRenderer.value, status: r.stoppedEarly.value ? "stopped" : r.status.value, complete, over: r.status.value !== "preparing" && r.status.value !== "rendering" && !at?.under, ...(waitsFor && { waitsFor: `${waitsFor} The render begins by itself once they are; until then a picture would take many times as long.` }), problem: at?.problem || r.problem.value, warnings: r.warnings.value, passes, ofPasses: r.productionPasses.value, denoise: denoiseQuality.value, size: r.frame.value ? [r.frame.value.width, r.frame.value.height] : null, ...(unfinished && { warning: `The render hadn't finished (${passes ?? 0} of ${r.productionPasses.value} passes): ${passes ? "this image is still grainy" : "there is no image yet"}. It goes on: call frame_window again with image: true once it has had time, or render with a longer waitSeconds.` }) };
  if (args.debug === "samples" || args.debug === "albedo" || args.debug === "normal") {
    const shown = await r.debugView(args.debug);
    if ("problem" in shown) return text({ ...state, debug: shown.problem });
    return { content: [{ type: "text", text: JSON.stringify({ ...state, debug: args.debug }) }, { type: "image", mimeType: "image/png", data: shown.url.split(",")[1]! }] };
  }
  return await picture(state, args.image ? await r.frameToPng() : null);
}

/**
 * Every page tool, ready to offer: the scripting tools, the page's own, and a picture of the views. `own`: for the person's own
 * agent in their own tab, whose renders may go to their local program; a lent tab's stay in it.
 */
function offeredTools(own = true): OfferedTool[] {
  const text = (value: unknown) => ({ content: [{ type: "text", text: JSON.stringify(value ?? { ok: true }) }] });
  // Material topics in script_reference, answered from the material specs the page has (the script package has none).
  const materialTopic = (topic: string): unknown => {
    const t = topic.trim().toLowerCase();
    // The registry (catalog.ts) as a tree of described groups: what each type is for, its tags, the default.
    const tree = (groups: ReturnType<typeof catalogTree>): unknown[] =>
      groups.map((g) => ({ group: g.name, ...(g.description && { about: g.description }), ...(g.entries.length && { types: g.entries.map((e) => ({ type: e.type, label: e.label, about: e.description, ...(e.tags.length && { tags: e.tags }), ...(e.default && { default: true }) })) }), ...(g.groups.length && { groups: tree(g.groups) }) }));
    if (t === "materials" || t === "material" || t === "maps")
      return {
        default: DEFAULT_MATERIAL,
        use: `studio.material(type, { name, params, maps: { slot: studio.map(type, { params, maps }) } }) returns an id for handle.material; with no type it makes ${DEFAULT_MATERIAL}. Settings by name or panel label, unknown ones refused. A MaterialX node (mx_*) is a map like any other: wire maps into its inputs by name, and into an OpenPBR material's slots; one output of a multi-output node as "<map>#outy" (separate3's y). MaterialX's numbers are linear: a colour given as numbers (mx_constant's value, [r, g, b]) is linear, so convert sRGB first (or give "#rrggbb", which is taken as sRGB and converted). Normals are in world space (mx_normal space "world" into geometry_normal); a height becomes a normal through mx_bump (height in scene units times scale, no UVs needed). mx_geompropvalue reads what the geometry carries: the views bake occlusion (1 open), edge (0.5 flat, toward 1 on outside edges) and height / propHeight per vertex for a material reading them, as the cooker does. Glass: OpenPBR with transmission_weight 1 (geometry_thin_walled for a pane). script_reference "<type>" for one type's settings ("map:<type>" where a modifier has the same name, as noise).`,
        tags: TAGS,
        catalog: tree(catalogTree()),
      };
    // "map:noise": the map, where a bare name would answer the modifier of that name.
    // "code:fbm3": one function of the code maps' library, whole.
    if (t.startsWith("code:")) {
      const f = LIBRARY.find((x) => x.name.toLowerCase() === t.slice(5));
      return f ? { name: f.name, group: f.group, about: f.about, signature: `${f.name}${f.signature}`, ...(f.uses.length && { calls: f.uses }), source: f.source } : undefined;
    }
    const asMap = t.startsWith("map:");
    const name = asMap ? t.slice(4) : t;
    const spec = materialSpecs.find((m) => m.type.toLowerCase() === name);
    // A name that is a modifier too (noise) is the modifier's: the catalogue answers; "map:noise" is the map.
    if (spec && !asMap && modifierCatalogueHas(name)) return undefined;
    const entry = spec && catalogOf(spec.type);
    return spec ? { type: spec.type, label: spec.label, ...(entry && { group: entry.path.join(" / "), about: entry.description, ...(entry.tags.length && { tags: entry.tags }), ...(entry.default && { default: true }) }), settings: settingsFor({ type: spec.type, params: {} }).map((x) => ({ name: x.name, label: x.label, kind: x.kind, default: x.default, ...(x.min !== undefined && { min: x.min }), ...(x.max !== undefined && { max: x.max }), ...(x.choices && { choices: x.choices }), ...(x.map && { map: true }) })), ...(spec.type === "code" && { inputs: CODE_INPUTS, guide: 'How to write one, worked through: modelling_guide { note: "code-maps" }.', library: codeLibraryList() }) } : undefined;
  };
  const modifierCatalogueHas = (t: string) => TOOLS.some((x) => x.name === "list_modifier_types") && t in (modifierParameters as Record<string, unknown>);
  const out: OfferedTool[] = [...TOOLS, ...PAGE_TOOLS, PLUGIN_TOOL, FOOTSTEPS_TOOL, ...pluginTools.value].map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
    readOnly: !tool.writes,
    execute: async (args) => {
      try {
        await sceneRestored();
        later.length = 0;
        const topic = tool.name === "script_reference" && typeof (args as { topic?: unknown })?.topic === "string" ? materialTopic((args as { topic: string }).topic) : undefined;
        if (topic) return text(topic);
        // A required argument left out (or given under another name) is said as such: object_bounds given `names`
        // answered "Cannot read properties of undefined (reading 'map')".
        const schema = tool.inputSchema as { required?: string[]; properties?: Record<string, unknown> };
        const missing = (schema.required ?? []).filter((k) => (args ?? {})[k] === undefined);
        if (missing.length) {
          const given = Object.keys(args ?? {});
          return { isError: true, content: [{ type: "text", text: `${tool.name} needs ${missing.join(" and ")}${given.length ? `; it was given ${given.join(", ")}` : ""}. It takes ${Object.keys(schema.properties ?? {}).join(", ")}.` }] };
        }
        const told = tool.writes ? cablesTold() : null;
        let result = await runTool(tool, model, args ?? {});
        const missingImages = tool.name === "list_scene" ? missingReport(model.doc) : [];
        if (missingImages.length) result = { ...(result as object), missingImages };
        // Not to a shared scene, whose agents may be anyone's.
        if (tool.name === "list_scene" && diskScene.value && !/^\/s\//.test(location.pathname)) result = { file: diskScene.value.path, unsaved: (await import("./files.ts")).unsavedChanges.value, ...(result as object) };
        // What waited for the tool's undo step to close (a selection, the time, an action) runs now.
        for (const task of later.splice(0)) task();
        const cables = await told?.(CABLES_WAIT);
        return text(cables ? { ...(result && typeof result === "object" && !Array.isArray(result) ? result : { result }), cables } : result);
      } catch (error) {
        later.length = 0;
        return { isError: true, content: [{ type: "text", text: forAgent(error) }] };
      }
    },
  }));
  out.push({
    name: "run_script",
    description: RUN_SCRIPT_DESCRIPTION,
    inputSchema: { type: "object", properties: { code: { type: "string" } }, required: ["code"] },
    readOnly: false,
    execute: async (args) => {
      // What it printed comes back after its answer (or its error), as `logs:`.
      const logs: string[] = [];
      const printed = () => (logs.length ? [{ type: "text" as const, text: `logs:\n${capped(logs.join("\n"))}` }] : []);
      try {
        await sceneRestored();
        const told = cablesTold();
        const value = await executeScript(String(args.code ?? ""), pageStudio(), logs);
        const cables = await told(CABLES_WAIT);
        return { content: [{ type: "text", text: capped(show(value)) }, ...(cables ? [{ type: "text" as const, text: `cables: ${JSON.stringify(cables)}` }] : []), ...printed()] };
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: forAgent(error) }, ...printed()] };
      }
    },
  });
  out.push({ ...GUIDE_TOOL, readOnly: true, execute: async (args) => readGuide((await import("./guideFiles.ts")).GUIDE_FILES, args.note) });
  out.push(...agentTools());
  out.push({
    name: "bake",
    description: BAKE_TOOL + (own && programOffered ? BAKE_THERE : ""),
    inputSchema: {
      type: "object",
      properties: {
        nodes: { type: "array", items: { type: "string" }, description: "The objects to bake, by name or id." },
        recipe: { type: ["string", "object"] },
        ...(own && programOffered && {
          job: { type: "string", description: "A bake of this tab's in the local program, in place of nodes." },
          waitSeconds: { type: "number" },
          stop: { type: "boolean" },
          put: { type: "boolean", description: "Puts its light on the objects it still fits, though the scene is otherwise since." },
          image: { type: "boolean", description: "The lightmap, as light on white." },
          size: { type: "number" },
          here: { type: "boolean", description: "In this tab, though the local program is there." },
        }),
      },
      ...(!(own && programOffered) && { required: ["nodes"] }),
    },
    readOnly: false,
    execute: async (args) => {
      try {
        return await bakeTool(args, own);
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: forAgent(error) }] };
      }
    },
  });
  out.push({
    name: "frame_window",
    description:
      "The Rendered Frame Window, for an agent tuning a render: reads or changes its Corrections (`corrections`, merged into what they are: { clamp: { on, max }, exposure: { on, exposure, highlightBurn, contrast }, whiteBalance: { on, temperature, tint }, hueSat: { on, hue, saturation, lightness }, colorBalance: { on, red, green, blue }, bloom: { on, threshold, strength, tint: [r, g, b], sizes: [{ sigma (px at 1080 wide), weight }] }, coolShadows: { on, strength, below, color }, toe: { on, toe, lift }, filmic: { on, type: linear | hable | ampas | hejlDawson | agx | neutral, gamma, ... }, shoulder: { on, start, range, paleFrom, paleOver, paleMost, paleTint }, vignette: { on, shape: smooth | power, size, feather, strength, power }, grain: { on, amount, size }, display: { profile: srgb | gamma22 | none, exposure } }, display.exposure being the Preview Exposure; all but display are the scene's look record, which the real-time post reads too, and an undoable edit), picks the production renderer (`renderer`: boa-ray, mutracer, three-gpu-pathtracer), and with `render` starts a production render of the active view and waits up to `waitSeconds` (default 120); `stop` stops the render under way, its last image kept and marked unfinished (status \"stopped\") for it to finish, every pass (Render Setup's passes, set_render_settings) and then the denoiser: pass it, and the connection waits as long too (without it a connection may give up after 20 s while the render goes on). `denoise` (off, fast, high) sets the denoiser first: a render without it keeps the grain of its passes, so take fast to judge light and high for a final. Returns the corrections, the render's state, its passes of the passes asked (`complete` true when it finished), and with `image` the window's image as Save Image writes it; an image taken before the render finished says so in `warning` (still grainy: call again with a longer waitSeconds, or later with image alone). `debug` (three-gpu-pathtracer's render) returns a debug view of it instead: \"samples\" the samples each pixel took as a heat map (where it converges slowly), \"albedo\" or \"normal\" what the denoiser is given (with the denoiser on)." +
      (own && programOffered
        ? " Where the person renders in their local program (`in` says which), the render goes on there by itself while you model on, one on the graphics card at a time, the person's before the agents': `render` answers with its name (`job`) once the scene is handed over and `waitSeconds` is over (0: at once then; `handedOver` false means the scene is still being written: leave it as it is), and `job` with waitSeconds waits for it, as often as you like, answering at once when it is over; `before` is how many go first. Wait for `over`: it has ended, whole (`complete`) or with a `problem`. `jobs` lists this tab's own, after a reload too, and says how the line stands: how many are `rendering` and `waiting`, and the `secondsLeft` of what renders, null while that isn't known. Look before a render that takes long: with others before it, make it smaller, wait, or go on modelling. Render from the tab you have: another holds the scene on the graphics card once more, and its render waits in the same line. The person's window doesn't show it. `image` is its picture finished with the Corrections as they are now, its longest side `size` (900 in the program, full in the tab). `from`, `to` and `every` render an animation as one job, a frame's picture by `frame`; `folder` writes the full PNGs there, finished as it was when the render began. Without the program all of it happens in this tab's window, one at a time, and an animation needs a folder. `here`: true renders in the tab although the program is there, for a scene its problem says it doesn't take."
        : own
          ? " `render` answers with its name (`job`) once `waitSeconds` is over (0: at once), and `job` with waitSeconds waits for it, as often as you like, answering at once when it is `over`: whole (`complete`) or with a `problem`. This tab renders one at a time, and a new one replaces it: wait for it first. `from`, `to` and `every` render an animation as one job, its full PNGs written to `folder`, which it needs; with one picture `folder` writes that one. `size` is the longest side of `image`."
          : ""),
    inputSchema: {
      type: "object",
      properties: {
        corrections: { type: "object" },
        renderer: { type: "string", description: "boa-ray (the GPU when the scene allows, else the CPU), boa-ray-gpu (always the GPU, a MaterialX graph that reads an image drawn plain), mutracer or three-gpu-pathtracer." },
        render: { type: "boolean" },
        waitSeconds: { type: "number" },
        image: { type: "boolean" },
        debug: { type: "string", enum: ["samples", "albedo", "normal"] },
        stop: { type: "boolean", description: "Stops the render under way (the window's Stop): its last image stays, marked unfinished, and the renderer goes, its workers ended at once." },
        denoise: { type: "string", enum: ["off", "fast", "high"], description: "The denoiser, set before the render: off keeps the grain of the passes; fast to judge light; high for a final." },
        ...(own && {
          job: { type: "string", description: "A render of this tab's, by the name `render` answered with: its state, its picture (image), its end (waitSeconds), its files (folder) or its stop. Your last one when left out." },
          jobs: { type: "boolean", description: `Lists the renders sent from this tab's tools${programOffered ? ", and how the computer's line stands" : ""}.` },
          from: { type: "number", description: "With render: an animation's first frame." },
          to: { type: "number", description: "Its last." },
          every: { type: "number", description: "Every so many frames (1)." },
          folder: { type: "string", description: "The folder under the project's exports/ (or the checkout's scratch/exports/) the full PNGs are written to, render_0001.png and on." },
          size: { type: "number", description: "The image's longest side, 64 to 4096." },
        }),
        ...(own && programOffered && {
          frame: { type: "number", description: "Which of an animation's frames `image` shows (the newest)." },
          here: { type: "boolean", description: "With render: in this tab, though the local program is there." },
        }),
      },
    },
    readOnly: false,
    execute: async (args) => {
      try {
        return await frameWindow(args, own);
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: forAgent(error) }] };
      }
    },
  });
  out.push({
    name: "capture_views",
    description:
      "A picture of the viewports: all four (also while the person has one maximized), or one view alone at the whole canvas (\"perspective\", \"top\", \"front\", \"left\", a camera's view by its kind, \"active\", or a view's number 0 to 3), put back as it was after.",
    inputSchema: { type: "object", properties: { view: { type: ["string", "number"], description: "One view alone; all four when left out." } } },
    readOnly: true,
    execute: async (args) => {
      const unready = materialsUnready(await materialsSettled(10_000));
      const missingImages = missingReport(model.doc).slice(0, 8);
      const url = sceneView.waiting.without(() => viewsImage(args.view));
      const said = { ...(unready && { warning: unready }), ...(missingImages.length && { missingImages }) };
      return url ? { content: [...(Object.keys(said).length ? [{ type: "text" as const, text: JSON.stringify(said) }] : []), { type: "image", mimeType: "image/png", data: url.split(",")[1] }] } : text({ problem: "The views aren't ready." });
    },
  });
  return out.map(wholeSceneFirst).map((tool) => (tool.readOnly || NO_REPORT.has(tool.name) ? tool : withGeometryReport(tool)));
}

/**
 * Tools that read the whole scene as the views have it (a picture, a render, a measure, an export), and when: they wait for it
 * to have arrived (settled.ts `sceneArrived`), or refuse saying what it waits for. A tab that had just opened a scene answered
 * with objects missing. export_vrscene and export_glb wait in themselves: a range and a .glb wait as their job, without holding the call.
 */
const WHOLE_SCENE: Record<string, (args: Record<string, unknown>) => boolean> = {
  look: () => true,
  note: () => true,
  capture_views: () => true,
  measure: () => true,
  mesh_check: () => true,
  object_bounds: () => true,
  summary_info: () => true,
  bake: (args) => !args.job,
  frame_window: (args) => !!args.render,
};

function wholeSceneFirst(tool: OfferedTool): OfferedTool {
  const when = WHOLE_SCENE[tool.name];
  if (!when) return tool;
  return {
    ...tool,
    execute: async (args) => {
      if (when(args ?? {})) {
        const asked = performance.now();
        await sceneRestored();
        const waits = tool.name === "look";
        const left = await sceneArrived(waits ? answerBy(args ?? {}, asked) - performance.now() : 15_000);
        // On its way as it should be: a look says so, as it does of what it compiles itself.
        if (left.length && waits) return stillCompiling(`or cooking what is new in the scene (${left.join("; ")})`);
        if (waits) args = { ...args, [ASKED_AT]: asked };
        if (left.length) return { isError: true, content: [{ type: "text" as const, text: `The scene hasn't finished arriving in this tab (${left.join("; ")}), so ${tool.name} would see part of it: nothing was done. Ask again in a moment.` }] };
      }
      return tool.execute(args);
    },
  };
}

/**
 * Waits for the tab's last scene to be back after a load, and for one being opened (at most 20 s, then refused): a tool run
 * first saw an empty scene, and what it made went as the scene landed.
 */
async function sceneRestored(): Promise<void> {
  const { sceneReady } = await import("./files.ts");
  const there = sceneReady.then(() => until(opening).toBe("")).then(() => true);
  if (!(await Promise.race([there, new Promise<false>((r) => setTimeout(() => r(false), 20_000))]))) throw new Error(STILL_OPENING);
}
/** What went wrong, as a tool's answer says it: where the page tells its person to save, what an agent can do instead. */
const forAgent = (error: unknown): string => (error instanceof Error ? error.message : String(error)).replaceAll(SAVE_IT, AGENT_SAVES);
const STILL_OPENING = "A scene is still opening in this tab, and what is made now would go as it lands: nothing was done. Try again in a moment.";

/** Writing tools whose steps aren't modelling: their answers carry no geometry report. */
const NO_REPORT = new Set(["open_scene_file", "merge_scene_file", "open_host_asset", "reload_page", "frame_window", "select_objects", "go_to_frame", "set_render_settings", "set_time_range"]);

/**
 * A writing tool whose answer also says what its step left in the geometry of the objects it touched (agentTools'
 * `geometryReport`: size, triangles, closed or not, problems, and notes such as a Boolean operand that did nothing), as a
 * second text part. The objects are those whose
 * records the step changed (a node's, its object's, its modifiers'), and those a moved Boolean operand cuts.
 */
function withGeometryReport(tool: OfferedTool): OfferedTool {
  const schema = tool.inputSchema as { properties?: Record<string, unknown> };
  return {
    ...tool,
    // `strict` on every writing tool: a step that leaves what it touched open, non-manifold or empty is taken back.
    inputSchema: { ...schema, properties: { ...schema.properties, strict: { type: "boolean", description: "Take the step back, and refuse it, when it leaves an object it touched open, non-manifold (an edge three faces share, or two faces wound against each other; two solids touching along an edge are not), drawing nothing, inside out (triangles facing in, a closed surface facing in throughout, or a Chamfer too big for a short side folding the surface), or with a modifier the engine refused (a Boolean that cut nothing), none of which it was before (a new object counts as not so before). A Boolean operand applied to no effect (a cut that misses the part, an added piece apart from it, an intersection that leaves nothing) is in the report's notes, named by the operand, and is not taken back. A script is one undo step, awaits included, so strict judges the whole run." } } },
    execute: async (args) => {
      const paths: string[] = [];
      const off = model.onChange((changes, cause) => {
        if (cause === "edit") for (const c of changes) paths.push(c.path);
      });
      let result: Awaited<ReturnType<OfferedTool["execute"]>>;
      try {
        result = await tool.execute(args);
      } finally {
        off();
      }
      if (result.isError || !paths.length) return result;
      const codeMaps = await codeMapReport(paths);
      if (codeMaps) result = { ...result, content: [...result.content, { type: "text" as const, text: JSON.stringify({ codeMaps }) }] };
      const missingImages = await missingAfter(paths);
      if (missingImages) result = { ...result, content: [...result.content, { type: "text" as const, text: JSON.stringify({ missingImages }) }] };
      /** A graph that makes a volume cooks off the page: what it makes is judged once it is drawn. Whether it was in time. */
      const allDrawn = async () => (await redrawn(), (await graphHooks.drawn?.(20_000)) ?? true);
      const judged = await allDrawn();
      if (!judged) result = { ...result, content: [...result.content, { type: "text" as const, text: JSON.stringify({ stillCooking: "A graph that makes a volume is still being cooked: the report is of what was drawn before" + (args.strict === true ? ", and strict judged nothing: the step stands. " : ". ") + "graph_stats says when it is done." }) }] };
      try {
        // One step: each mesh is checked once for all the reads below (strict reads them again before and after its undo).
        return await checkingOneStep(async () => {
          const touched = touchedNodes(paths);
          const report = geometryReport(touched);
          // Strict judges what the step changed, not what it found: an object open before it (a Plane, a Lathe's seam, a
          // Boolean's leftover) may still be moved or renamed. So the step is taken back, the same objects looked at as
          // they were, and the step made again when none of them is newly open.
          const broken = judged && args.strict === true ? touched.filter(isBroken) : [];
          if (broken.length) {
            const names = new Map(broken.map((id) => [id, model.doc.nodes[id]!.name]));
            // Read before the undo: the operands the step made are gone after it.
            const reasons = new Map(broken.map((id) => [id, brokenReasons(id)]));
            actions.run("edit.undo");
            const back = await allDrawn();
            // Newly broken: made by the step, or whole before it.
            const newly = broken.filter((id) => !model.doc.nodes[id] || (back && !isBroken(id)));
            if (!back && !newly.length) result = { ...result, content: [...result.content, { type: "text" as const, text: JSON.stringify({ strict: `couldn't be judged: a graph that makes a volume took too long to be drawn as it was before the step. It leaves ${broken.map((id) => `${names.get(id)} (${reasons.get(id)!.join("; ")})`).join(", ")}, which may have been so before` }) }] };
            if (!newly.length) {
              actions.run("edit.redo");
              await allDrawn();
            } else {
              // Each named with what is wrong: "open" said of a Boolean that cut nothing sent an agent after a hole that
              // wasn't there (the reason was in the report's errors).
              const why = newly.map((id) => `${names.get(id)} (${reasons.get(id)!.join("; ") || "open, non-manifold or empty"})`);
              return { isError: true, content: [{ type: "text" as const, text: `Taken back (strict): it left ${why.join(", ")}.` }, { type: "text" as const, text: JSON.stringify({ geometry: report }) }] };
            }
          }
          if (!report) return result;
          // What the step left almost touching a neighbour: a note, never a reason for strict.
          const almost = almostTouching(touched);
          const geometry = almost.length ? { ...report, almostTouching: almost } : report;
          return { ...result, content: [...result.content, { type: "text" as const, text: JSON.stringify({ geometry }) }] };
        });
      } catch {
        return result;
      }
    },
  };
}

type ReportObject = { empty?: boolean; closed?: boolean; errors?: string[]; notes?: string[]; problems?: { openEdges?: number; nonManifoldEdges?: number; flippedEdges?: number; insideOut?: number } };

/**
 * A note that the surface is inside out: a modifier that worked but folded it (a Chamfer bigger than a short polygon side
 * has room for, as Max's does: only its note said so, and strict passed it), or the check's own for a closed surface
 * facing in throughout (its volume negative).
 */
const foldNotes = (o: ReportObject) => (o.notes ?? []).filter((n) => /inside out/i.test(n));

/**
 * A node the geometry report finds open, non-manifold, drawing nothing, inside out (triangles against their own normals,
 * or a modifier's note that it folded the surface), or with a modifier the engine refused.
 */
function isBroken(id: string): boolean {
  const o = geometryReport([id])?.objects[0] as ReportObject | undefined;
  return !!o && (!!o.empty || (o.closed === false && !openByDesign(id)) || !!o.errors?.length || !!o.problems?.insideOut || foldNotes(o).length > 0);
}

/**
 * A Plane is open as Max makes it: a decal, a label, a backdrop. Strict doesn't call it broken for being open (an empty
 * one or an engine error still is) unless a Shell above it was meant to close it. A breadboard's 820 holes had to be
 * thin boxes to pass.
 */
function openByDesign(id: string): boolean {
  const node = model.doc.nodes[id];
  const object = node?.object ? model.doc.objects[node.object] : undefined;
  if (!object || object.base.kind !== "primitive" || object.base.type !== "plane") return false;
  return !object.modifiers.some((m) => model.doc.modifiers[m]?.type === "shell");
}

/** What the report says is wrong with a node, in words: empty, open, a modifier the engine refused (its message). */
function brokenReasons(id: string): string[] {
  // The object's own report, by id: two objects may share a name.
  const o = geometryReport([id])?.objects[0] as ReportObject | undefined;
  if (!o) return [];
  // An operand is named by its node's name, as the agent made it, rather than by id.
  const named = (e: string) => e.replace(/operand "([^"]+)"/g, (all, id: string) => (model.doc.nodes[id] ? `operand "${model.doc.nodes[id]!.name}"` : all));
  const insideOut = o.problems?.insideOut ? [`${o.problems.insideOut} triangles inside out`] : [];
  // Which way it isn't closed, as the report counts it.
  const p = o.problems ?? {};
  const open = o.closed === false ? [p.openEdges && `${p.openEdges} open edges`, p.nonManifoldEdges && `${p.nonManifoldEdges} non-manifold edges`, p.flippedEdges && `${p.flippedEdges} edges between faces wound against each other`].filter((s): s is string => !!s) : [];
  return [...(o.empty ? ["drawing nothing"] : []), ...(o.closed === false ? (open.length ? open : ["open or non-manifold"]) : []), ...insideOut, ...foldNotes(o), ...(o.errors ?? []).map(named)];
}

/** The objects a step's changed paths reach: by node, by object, by modifier, and through a Boolean's operands or a graph's volume of objects. */
function touchedNodes(paths: string[]): string[] {
  const doc = model.doc;
  const nodes = new Set<string>();
  const objects = new Set<string>();
  const modifiers = new Set<string>();
  for (const p of paths) {
    const m = /^(node|object|modifier):([^/]+)/.exec(p);
    if (!m) continue;
    (m[1] === "node" ? nodes : m[1] === "object" ? objects : modifiers).add(m[2]!);
  }
  const changed = (o: (typeof doc.objects)[string] | undefined) => !!o && (objects.has(o.id) || o.modifiers.some((id) => modifiers.has(id)));
  const pieceChanged = (ref: string) => {
    const piece = doc.nodes[ref] ?? Object.values(doc.nodes).find((x) => x.name === ref);
    return !!piece && (nodes.has(piece.id) || changed(piece.object ? doc.objects[piece.object] : undefined));
  };
  for (const n of Object.values(doc.nodes)) {
    const o = n.object ? doc.objects[n.object] : undefined;
    if (!o) continue;
    const cut = o.modifiers.some((id) => {
      const operands = doc.modifiers[id]?.params.operands;
      return Array.isArray(operands) && operands.some((x) => nodes.has((x as { id?: string }).id ?? ""));
    });
    if (objects.has(o.id) || o.modifiers.some((id) => modifiers.has(id)) || cut || (o.base.kind === "graph" && graphPieces(o.base.graph).some(pieceChanged))) nodes.add(n.id);
  }
  return [...nodes].filter((id) => doc.nodes[id]);
}

/**
 * Offers the tools to agents through the page-tools bridge (@boxofapps/page-mcp): to an agent on this machine
 * through the dev server's `/__mcp` (a call goes to the tab looked at last, over Vite's websocket) or, in the installed
 * studio, through its program (program/channel.ts), and to WebMCP in the tab (the browser's own `document.modelContext`, or
 * the lib's stand-in in development).
 */
/** The offer standing now, kept on the page across hot updates of this module so a new offer takes the old one's place. */
const OFFER = Symbol.for("3js-studio:page-tools");
type Offer = { withdraw(): void };
const standing = () => (globalThis as unknown as Record<symbol, Offer | undefined>)[OFFER];

function offerTools() {
  // One offer at a time (the lib replaces a tool by its name too, so a call is never answered twice).
  standing()?.withdraw();
  const offered = offeredTools();
  if (!import.meta.env.DEV) {
    // The shared bridge registers nothing outside development; a built studio offers WebMCP itself, where the
    // browser has it (an experimental draft, so a shape it doesn't take is passed over).
    const context = (document as Document & { modelContext?: { registerTool?(tool: object): unknown } }).modelContext ?? (navigator as Navigator & { modelContext?: { registerTool?(tool: object): unknown } }).modelContext;
    // An agent reaching the live site this way isn't the person's own console: it gets what a tab lends a shared scene's
    // agents (toolsForRoom: scripts in the sandbox, no files, actions or addresses, shown in the views, refused after
    // Stop); the dev bridge, open only to agents on this machine, has every tool as before.
    if (context?.registerTool) {
      const lent = toolsForRoom(true);
      for (const tool of lent.info)
        try {
          context.registerTool({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema, annotations: { readOnlyHint: !!tool.readOnly }, execute: (args: Record<string, unknown>) => lent.call(tool.name, args) });
        } catch {
          // A draft API: its shape may not be this one.
        }
    }
    if (!INSTALLED) return;
  }
  // The installed studio's agents are shown at work in the views, and refused after Stop, as a shared scene's are.
  const shown =
    ({ name, readOnly, execute }: OfferedTool): PageTool["execute"] =>
    async (args) => {
      try {
        agentCalled(name === "run_script" ? "script" : readOnly ? undefined : name);
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }] };
      }
      return execute(args);
    };
  const tools: PageTool[] = offered.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema as Record<string, unknown>, ...(t.readOnly && { annotations: { readOnlyHint: true } }), execute: INSTALLED ? shown(t) : t.execute }));
  (globalThis as unknown as Record<symbol, Offer>)[OFFER] = { withdraw: registerPageTools(tools) };
}

/** run_script for an agent that isn't the person's own: the script runs in the sandbox (sandbox.ts) and reaches nothing of the page. */
const sandboxed: OfferedTool["execute"] = async (args) => {
  try {
    const { runScriptSandboxed } = await import("./sandbox.ts");
    const told = cablesTold();
    const value = show(await runScriptSandboxed(String(args.code ?? "")));
    const cables = await told(CABLES_WAIT);
    return { content: [{ type: "text", text: value }, ...(cables ? [{ type: "text", text: `cables: ${JSON.stringify(cables)}` }] : [])] };
  } catch (error) {
    return { isError: true, content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }] };
  }
};

/** run_script as a sandboxed agent has it: what it can and can't reach. */
const SANDBOXED_RUN_SCRIPT =
  "Runs a script in this tab's sandbox, `studio` in hand (docs/scripting.md: studio.create, node.modifier, studio.set, studio.step …), on a copy of the scene, and returns its value: an expression's, or what the script `return`s. Its changes come back as one undo step, refused whole if they'd leave the scene broken: many edits in one call. Inside: no page, network or files; studio.selection, studio.image and menu actions are refused, studio.unwrap returns null (the UVs are laid out after), and so do studio.attach(target, ...shapes) (Max's Attach: the shapes join the target as one shape, for splineEdit weld or boolean in the next call) and studio.createShape(object, { modifier, edges, smooth, name }) (Max's Create Shape: a spline object along edges, or along a Boolean's seam with selectSeam, made after: name it to use it in the next call. For a weld bead keep it Linear, add normalizespline { length: about the bead's radius }, then the sweep: Smooth knots on a seam's uneven points overshoot into small loops that fold the bead), select, time and zoomExtents happen once the changes are in. Write only what was asked: people are watching.";

/**
 * What a tab offers a shared scene's agents (docs/scripting.md, "For agents"): the page's tools named in
 * protocol.ts' LENT_TOOLS, run_script in the sandbox. Each call shows in the views as the agent's, and Stop refuses them.
 */
/** Whether an agent has started a render in this tab (a lent frame window reads back only an agent's render). */
let agentRendered = false;

export function toolsForRoom(withTyped = false): { info: { name: string; description: string; inputSchema: unknown; readOnly?: boolean }[]; call(name: string, args: Record<string, unknown>): Promise<{ content: { type: string; text?: string; data?: string; mimeType?: string }[]; isError?: boolean }> } {
  // run_script in the sandbox, with the geometry report and `strict` every writing tool has.
  const run = withGeometryReport({ name: "run_script", description: SANDBOXED_RUN_SCRIPT, inputSchema: { type: "object", properties: { code: { type: "string" } }, required: ["code"] }, readOnly: false, execute: async (args) => (await sceneRestored(), sandboxed(args)) });
  const tools = offeredTools(false)
    // With no room to answer them (WebMCP), what a room answers itself too: the modelling guide, and the typed tools, which edit only the scene.
    .filter((t) => LENT_TOOLS.has(t.name) || (withTyped && (t.name === GUIDE_TOOL.name || TOOLS.some((x) => x.name === t.name))))
    .map((t) => (t.name === "run_script" ? run : t));
  return {
    info: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, ...(t.readOnly && { readOnly: true }) })),
    async call(name, args) {
      const tool = tools.find((t) => t.name === name);
      const refuse = (text: string) => ({ isError: true, content: [{ type: "text", text }] });
      if (!tool) return refuse(`This tab doesn't offer ${name}.`);
      // An image for `look` (its reference) or `match_camera` (its photo) from the scene or the page, never an address:
      // the tab would fetch it for the caller, from wherever the owner's browser can reach.
      const images = [(args?.reference as { image?: unknown } | undefined)?.image, name === "match_camera" ? args?.image : undefined];
      if (images.some((image) => image !== undefined && !(typeof image === "string" && (/^[0-9a-f]{64}$/.test(image) || /^data:image\//.test(image))))) return refuse("An image here is one already in the scene (its key) or a data: URL, not an address.");
      // A lent tab's frame window shows only what an agent rendered in it: until one starts a render, its picture is the
      // owner's last, possibly of a scene from before they shared.
      if (!withTyped && name === "frame_window") {
        if (args?.render) agentRendered = true;
        else if (args?.image && !agentRendered) return refuse("Start a render first (frame_window with render: true): the frame window shows only what an agent rendered in this tab.");
      }
      try {
        agentCalled(name === "run_script" ? "script" : tool.readOnly ? undefined : name);
      } catch (error) {
        return refuse(error instanceof Error ? error.message : String(error));
      }
      return (await tool.execute(args ?? {})) as never;
    },
  };
}

/** Every tool an agent has in the page, for Help and the Listener. */
export const pageToolNames = computed(() => {
  void docVersion.value;
  return [...TOOLS, ...PAGE_TOOLS, PLUGIN_TOOL, FOOTSTEPS_TOOL, ...pluginTools.value].map((t) => t.name);
});

/** Registers the action; studio.ts calls it once it has loaded (the two import each other). */
export function registerScripting(): void {
  actions.register("script.listener", () => (listenerOpen.value = !listenerOpen.value));
  // The selection laid out together for baking, as a script's studio.unwrap([…], { mode: "lightmap", channel: 2 }) does:
  // one atlas, one density, on map channel 2 beside the texturing UVs.
  actions.register("render.bakeMaterial", () => {
    const ids = [...selected.value];
    if (!ids.length) return void (problem.value = "Select the objects to bake, unwrapped together for baking first.");
    bakeMaps(pageStudio(), ids, {}).then(({ notes }) => notes.length && (problem.value = notes.join(" "))).catch((error: unknown) => (problem.value = error instanceof Error ? error.message : String(error)));
  });
  actions.register("render.unwrapForBaking", () => {
    const ids = [...selected.value];
    if (!ids.length) return void (problem.value = "Select the objects to unwrap together for baking.");
    try {
      pageStudio().unwrap(ids.length === 1 ? ids[0]! : ids, { mode: "lightmap", channel: 2 });
    } catch (error) {
      problem.value = error instanceof Error ? error.message : String(error);
    }
  });
  recordMacros();
  offerTools();
  // A plugin's tools, as it loads: offered again with them.
  onPluginTools(() => offerTools());
  // A console of one's own, as well as the window; and what an agent in the browser drives (agentFacing).
  (globalThis as unknown as { studio: PageStudio }).studio = agentFacing(pageStudio());
  listenForBrowserAgents();
}

// ---- An agent in the browser ----------------------------------------------------------------------------------------
// Claude in Chrome and the like run JavaScript in the tab: `window.studio` is the script API, `studio.tools` the page
// tools agents otherwise reach over MCP (look, measure, mesh_check, script_reference…), `studio.hello()` what it all is,
// and `studio.run(code)` a whole script as one undo step. Once an agent has said hello, its calls show in the views
// (agentLink.ts) and the person watching can stop it.

/** A page tool's answer for a script: its text parsed where it is JSON, its pictures as data URLs. */
function forScript(result: { content: { type: string; text?: string; data?: string; mimeType?: string }[]; isError?: boolean }) {
  const texts = result.content.filter((c) => c.type === "text").map((c) => {
    try {
      return JSON.parse(c.text ?? "");
    } catch {
      return c.text;
    }
  });
  const images = result.content.filter((c) => c.type === "image").map((c) => `data:${c.mimeType ?? "image/png"};base64,${c.data}`);
  if (result.isError) throw new Error(texts.map((t) => (typeof t === "string" ? t : JSON.stringify(t))).join(" "));
  return { ...(texts.length === 1 ? { result: texts[0] } : { results: texts }), ...(images.length && { images }) };
}

/** The page tools as functions: `await studio.tools.look({ view: "perspective" })`. */
function toolsForScripts(): Record<string, (args?: Record<string, unknown>) => Promise<unknown>> {
  return Object.fromEntries(
    offeredTools().map((tool) => [
      tool.name,
      async (args: Record<string, unknown> = {}) => {
        agentCalled(tool.name);
        return forScript((await tool.execute(args)) as never);
      },
    ]),
  );
}

/** What an agent learns first: what this is, how to work here, and every tool with its description. */
function hello() {
  agentCalled("connected");
  return {
    about: "3js Studio: a 3D editor in the browser that works the way 3ds Max does. The scene in this tab is the user's; they are watching it.",
    rules: [
      "Before you model, read the modelling guide once: await studio.tools.modelling_guide() is the rules and an index of notes, ({ note: \"glass\" }) one note, for a feature your model has.",
      "Work only in this tab, through window.studio. Don't open other sites or send the scene anywhere, nor another tab of the studio to render in: each holds its scene on the graphics card" + (programOffered ? ", and where the person renders in the local program, all their renders wait in one line." : "."),
      "Ask the user before deleting anything they made.",
      "Build with studio calls (studio.box({ name, … }), node.addModifier(…), studio.material(…)), or a whole script as one undo step: await studio.run(code), with studio in scope inside it.",
      "Check what you build: await studio.tools.look({ view: \"perspective\" }) (a picture), studio.tools.measure, studio.tools.mesh_check.",
      "await studio.tools.script_reference({}) is the script API in brief; ({ topic }) for one type, \"materials\", \"modifiers\".",
      "The user may press Stop to take over: your calls then fail until they press Resume.",
      "The user may draw notes on the scene for you (the Notes tab: pins, lines on a plane, arrows, measures, regions, each note with a name): await studio.tools.notes({}) lists the open ones in Max's axes, studio.tools.note({ id }) shows one as they saw it, and when you have addressed one, studio.tools.note_done({ id, what }) says what you did.",
    ],
    isolatedWorld:
      "If window.studio is undefined in your JavaScript (it runs in an isolated world): window.postMessage({ studioRun: \"<id>\", code: \"<a script with studio in scope>\" }, \"*\") and listen for a message whose data.studioResult is that id: { ok: <its return value> } or { error }.",
    tools: offeredTools().map((t) => ({ name: t.name, description: t.description, input: t.inputSchema })),
  };
}

/** `window.studio` for agents: the script API, hello, tools and run, every call marked as the agent's once it said hello. */
function agentFacing(target: PageStudio): PageStudio {
  return new Proxy(target, {
    get(t, prop) {
      if (prop === "hello") return hello;
      if (prop === "tools") return toolsForScripts();
      if (prop === "run") return async (code: string) => {
        await sceneRestored();
        agentCalled("script");
        return executeScript(String(code), agentFacing(pageStudio()));
      };
      const value = Reflect.get(t, prop, t) as unknown;
      if (typeof value !== "function") return value;
      if (opening.value && typeof prop === "string" && !READS.has(prop)) throw new Error(STILL_OPENING);
      // Bound to the API itself: its methods use private fields, which a call on the proxy can't reach.
      // Stop holds without a hello too: every call fails until Resume.
      if ((!agent.value.connected && !agent.value.stopped) || typeof prop !== "string") return (value as (...a: unknown[]) => unknown).bind(t);
      return (...args: unknown[]) => {
        agentCalled(READS.has(prop) ? undefined : stepOf(prop, args));
        return (value as (...a: unknown[]) => unknown).apply(t, args);
      };
    },
  }) as PageStudio;
}

/**
 * Scripts posted to the page by an agent whose JavaScript runs in an isolated world (a browser extension's), where the
 * page's window.studio isn't visible: run as `studio.run` would, the answer posted back by the same id. Only this
 * window's own messages: a frame or another page can't send one.
 */
let listening = false;
function listenForBrowserAgents(): void {
  if (listening) return;
  listening = true;
  window.addEventListener("message", async (event) => {
    const data = event.data as { studioRun?: unknown; code?: unknown } | null;
    if (event.source !== window || !data || typeof data.studioRun !== "string" || typeof data.code !== "string") return;
    let reply: { studioResult: string; ok?: unknown; error?: string };
    try {
      await sceneRestored();
      agentCalled("script");
      const value = await executeScript(data.code, agentFacing(pageStudio()));
      let ok: unknown;
      try {
        ok = JSON.parse(JSON.stringify(value ?? null));
      } catch {
        ok = String(value);
      }
      reply = { studioResult: data.studioRun, ok };
    } catch (error) {
      reply = { studioResult: data.studioRun, error: error instanceof Error ? error.message : String(error) };
    }
    window.postMessage(reply, "*");
  });
}

// A hot update of this module (in development): the new module's tools take the old offer's place, once the studio has
// started (an offer stands). Checking the console's `studio` instead offered twice on a fresh load, every call then
// running twice.
if (import.meta.hot && standing()) queueMicrotask(offerTools);

/** A path as an agent gives it, as the scene keeps it: a full path inside the tab's project becomes its path there. */
async function projectPath(given: unknown): Promise<string> {
  const { tabProject } = await import("./project/project.ts");
  const { insideProject, isFullPath } = await import("./project/references.ts");
  const path = String(given ?? "").trim().replaceAll("\\", "/");
  const project = tabProject.value;
  return isFullPath(path) && project ? (insideProject(path, project.root) ?? path) : path;
}

/** What set_file and create_volume_grid answer: where the file is, a sequence's frames, and for a volume the grids it holds. */
async function fileAnswer(id: string, setting: string, path: string, volume: boolean): Promise<Record<string, unknown>> {
  const { baseOf } = await import("./stacks.ts");
  const { fileStatus } = await import("./project/resolver.ts");
  const status = await fileStatus(path, Math.floor(currentTime.value));
  const out: Record<string, unknown> = { object: model.doc.nodes[id]?.name ?? id, [setting]: path, ...status };
  if (volume && path) Object.assign(out, await volumeGridsOf(path), { grid: baseOf(id)?.params.grid ?? "density" });
  return out;
}

/** A volume file's grids at a frame, from its header through the resolver, as volume_grids and set_file answer them. */
async function volumeGridsOf(path: string, frame?: number) {
  const { framePath } = await import("./project/references.ts");
  const { volumeHeaderOf } = await import("./project/resolver.ts");
  const at = framePath(path.trim(), frame ?? Math.floor(currentTime.value));
  const read = await volumeHeaderOf(at);
  if ("error" in read) return { framePath: at, gridsProblem: read.error };
  return {
    framePath: at,
    grids: read.header.grids.map((g) => ({ name: g.name, valueType: g.valueType, class: g.class, activeVoxels: g.activeVoxels, worldBounds: g.worldBounds, density: ["float", "double", "half"].includes(g.valueType) })),
  };
}
