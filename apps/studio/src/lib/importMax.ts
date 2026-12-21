// An opened .max file as a scene document: every node a document node (id `max:<index>`), with
// Max's organisation (layers, the current layer, hidden, frozen, wire colour, groups, selection
// sets), and nodes that show the same object under the same modifiers sharing one object record
// (Max's instances), each object's modifiers as records. What draws each node, its meshes, splines
// and materials, is open-formats' loader's own, handed over by node id and placed inside the node; a
// stack runs here only once it is edited (studio.ts' importedBaseOf gives it the base under it).
//
// Not yet in the document: lights and cameras (left out by the loader for now).
import { DEFAULT_LAYER, DISPLAY_DEFAULTS, emptyDocument, type Layer, type LengthUnit, METRES_PER, type Params, RENDER_DEFAULTS, type SceneDocument, type SceneNode, type SceneObject, type SplineData, stackState, type Value } from "@3js-studio/scene";
import type { MaterialGraphNode, MaterialInfo, MaxFile } from "@open-formats/max";
import { specOf } from "@3js-studio/materials";
import * as THREE from "three";

import { materialState } from "./materials/build.ts";

export const maxId = (index: number) => `max:${index}`;
const layerId = (index: number, first: boolean) => (first ? DEFAULT_LAYER : `max-layer:${index}`);

/** Max's world turned into three's: what the loader's root does, and the inside of every document node. */
const R = new THREE.Matrix4().makeRotationX(-Math.PI / 2);
const R_INVERSE = R.clone().invert();

const hex = ([r, g, b]: [number, number, number]) => `#${[r, g, b].map((c) => Math.round(Math.min(Math.max(c, 0), 255)).toString(16).padStart(2, "0")).join("")}`;

/** A group of flags as a node record keeps it: only those that differ from the defaults, or nothing. */
function flagsDiffering<K extends "render" | "display">(key: K, flags: object, defaults: object): Partial<SceneNode> {
  const own = Object.fromEntries(Object.entries(flags).filter(([k, v]) => (defaults as Record<string, unknown>)[k] !== v));
  return Object.keys(own).length ? ({ [key]: own } as Partial<SceneNode>) : {};
}

const toHex = (color: [number, number, number]) => hex(color.map((c) => c * 255) as [number, number, number]);

/** The catalogue's type for a class as Max's class directory names it (@3js-studio/materials, specs.ts); undefined for one it lacks. */
const CLASS_TYPES: Record<string, string> = {
  vraymtl: "vrayMtl",
  physicalmaterial: "physical",
  "multi/sub-object": "multi",
  bitmap: "bitmap",
  checker: "checker",
  noise: "noise",
  gradient: "gradient",
  falloff: "falloff",
  mix: "mix",
  colorcorrection: "colorCorrection",
  output: "output",
  rgbtint: "rgbTint",
  cellular: "cellular",
  smoke: "smoke",
  gradientramp: "gradientRamp",
  normalbump: "normalBump",
  vertexcolor: "vertexColor",
  vraycolor: "vrayColor",
  vraydirt: "vrayDirt",
  vraynormalmap: "vrayNormalMap",
  vrayusercolor: "vrayUserColor",
  vrayuserscalar: "vrayUserScalar",
  vraybitmap: "vrayBitmap",
  // MAXScript's names where they differ from the directory's.
  multimaterial: "multi",
  bitmaptexture: "bitmap",
};
const classKey = (c: string) => c.toLowerCase().replace(/[\s_]/g, "");
const MATERIAL_SUPER = 0xc00;

/**
 * A file's material read as its own graph (open-formats' `materialGraph`): each material and map a record of its own
 * family, by class, with its settings under MAXScript's names and its maps wired as Max wires them (shared where Max
 * shares them). A class the catalogue lacks is kept as it was read (`max:<class>`, its values and wiring), drawn as
 * nothing and written back by nothing yet; a material class it lacks takes the old reading (OpenPBR onto Physical).
 * Null when the file gives no graph.
 */
function importMaterialGraph(file: MaxFile, info: MaterialInfo, doc: SceneDocument): string | null {
  const graph = (file as unknown as { materialGraph?: (i: number) => { nodes: MaterialGraphNode[] } | null }).materialGraph?.(info.index);
  if (!graph?.nodes.length) return null;
  doc.materials ??= {};
  doc.maps ??= {};
  const nodes = graph.nodes;
  const lower = (r: Record<string, unknown>) => new Map(Object.entries(r).map(([k, v]) => [k.toLowerCase(), v]));
  /** The file's own reading of a material (its MaterialInfo), where one is known for it: a root Multi's subs. */
  const recordOf = (pos: number, depth: number, own?: MaterialInfo): string | null => {
    const node = nodes[pos];
    if (!node || depth > 32) return null;
    // By the directory's name, else MAXScript's (`scriptClass`, which tells apart classes sharing a directory name).
    const type = CLASS_TYPES[classKey(node.class)] ?? (node.scriptClass ? CLASS_TYPES[classKey(node.scriptClass)] : undefined);
    const isMaterial = node.superClass === MATERIAL_SUPER;
    const id = `${isMaterial ? "max-material" : "max-map"}:${node.index}`;
    if (doc.materials![id] ?? doc.maps![id]) return id;
    const spec = type ? specOf(type) : undefined;
    const raw = lower(node.params);
    const rawMaps = lower(node.maps);
    let params: Record<string, Value> = {};
    const maps: Record<string, string> = {};
    if (type === "multi") {
      const slotIds = node.slots.map((s) => s.id + 1);
      for (const s of node.slots) {
        const ownSub = pos === 0 ? info.slots.find((x) => x.id === s.id)?.material ?? undefined : undefined;
        const sub = s.material !== null && s.enabled ? recordOf(s.material, depth + 1, ownSub) : null;
        if (sub) maps[`slot${s.id + 1}`] = sub;
      }
      params = { count: Math.max(1, ...slotIds), slotIds };
    } else if (spec) {
      for (const s of spec.settings) {
        if (s.kind === "slot" || s.kind === "asset") continue;
        const prop = (s.maxProp ?? s.name).toLowerCase();
        // A property of a sub-object (an Output's `output.RGB_Level`): its own node's.
        const dot = prop.indexOf(".");
        // The reader gives a map's own output settings as `output` (a StandardTextureOutput), not among its maps.
        const subAt = (name: string) => (rawMaps.get(name) as number | undefined) ?? (name === "output" ? (node.output ?? undefined) : undefined);
        const sub = dot > 0 ? subAt(prop.slice(0, dot)) : undefined;
        const v = dot > 0 ? lower((sub !== undefined ? nodes[sub] : undefined)?.params ?? {}).get(prop.slice(dot + 1)) : raw.get(prop);
        if (v === undefined) continue;
        if (s.kind === "color" && Array.isArray(v)) params[s.name] = toHex(v as [number, number, number]);
        else if (s.kind === "choice" && typeof v === "number") params[s.name] = s.choices?.[v] ?? s.default;
        else if (s.kind === "boolean") params[s.name] = v === true || v === 1 ? 1 : 0;
        else if (typeof v === "number") params[s.name] = v;
      }
      // Physical Material's roughness may be stored as glossiness.
      if (type === "physical" && raw.get("roughness_inv") === true && typeof params.roughness === "number") params.roughness = 1 - params.roughness;
      if (type === "gradient" && typeof raw.get("gradienttype") === "number") params.gradientType = raw.get("gradienttype") === 1 ? "Radial" : "Linear";
      for (const s of spec.settings) {
        if (!s.map) continue;
        const prop = (s.maxMap ?? `${s.maxProp ?? s.name}_map`).toLowerCase();
        const child = rawMaps.get(prop);
        const made = typeof child === "number" ? recordOf(child, depth + 1) : null;
        if (made) maps[s.name] = made;
      }
      if (node.file) params.path = node.file.resolved || node.file.path;
      if (node.file) params.asset = "";
      const coords = node.coords !== null ? lower(nodes[node.coords]?.params ?? {}) : null;
      if (coords) {
        const n = (k: string, d: number) => (typeof coords.get(k) === "number" ? (coords.get(k) as number) : d);
        Object.assign(params, { uTiling: n("u_tiling", 1), vTiling: n("v_tiling", 1), uOffset: n("u_offset", 0), vOffset: n("v_offset", 0), angle: n("w_angle", 0) });
      }
    } else if (isMaterial && pos === 0) {
      return null;
    } else if (isMaterial && own) {
      // A sub-material of a class the catalogue lacks (Standard, Arch & Design, Corona): the old reading (OpenPBR onto
      // Physical, its bitmap kept), not a record that draws as nothing.
      return importMaterial(own, doc, file);
    } else {
      // Kept as read: a class the catalogue lacks.
      params = Object.fromEntries(Object.entries(node.params).map(([k, v]) => [k, (Array.isArray(v) ? [...v] : v) as Value]));
      for (const [prop, child] of Object.entries(node.maps)) {
        const made = recordOf(child, depth + 1);
        if (made) maps[prop] = made;
      }
    }
    const record = { id, name: node.name ?? spec?.label ?? node.class, type: type ?? `max:${node.class}`, params, maps };
    if (isMaterial) doc.materials![id] = record;
    else doc.maps![id] = record;
    return id;
  };
  const id = recordOf(0, 0);
  if (!id || !doc.materials[id]) return null;
  // No `file` state: the loader's own material (OpenPBR and bitmaps) holds less than the graph (a Falloff, a Mix, a
  // Noise), so the record draws from the start.
  return id;
}

/** A file's material as records the Slate editor edits; each once, however many nodes show it. */
function importMaterial(info: MaterialInfo, doc: SceneDocument, file?: MaxFile): string {
  const id = `max-material:${info.index}`;
  if (doc.materials?.[id]) return id;
  // As its own graph where the file gives one: each family's material and maps as themselves.
  const asGraph = file ? importMaterialGraph(file, info, doc) : null;
  if (asGraph) return asGraph;
  doc.materials ??= {};
  doc.maps ??= {};
  if (info.slots.length) {
    const maps: Record<string, string> = {};
    // A slot's id counts from 0 where Max's panel says ID 1.
    const slotIds = info.slots.map((s) => s.id + 1);
    for (const slot of info.slots) if (slot.material && slot.enabled) maps[`slot${slot.id + 1}`] = importMaterial(slot.material, doc);
    doc.materials[id] = { id, name: info.name ?? "Multi/Sub-Object", type: "multi", params: { count: Math.max(...slotIds), slotIds }, maps };
  } else {
    const maps: Record<string, string> = {};
    const p = info.openpbr;
    if (info.colorMap) {
      const mapId = `max-map:${info.index}:base`;
      const c = info.colorMap;
      doc.maps[mapId] = { id: mapId, name: c.name ?? "Bitmap", type: "bitmap", params: { asset: "", path: c.resolved ?? c.path ?? "", uTiling: c.tiling[0], vTiling: c.tiling[1], uOffset: c.offset[0], vOffset: c.offset[1], angle: THREE.MathUtils.radToDeg(c.angle) }, maps: {} };
      maps.baseColor = mapId;
    }
    const emissive = Math.max(...info.emissive) > 0;
    doc.materials[id] = {
      id,
      name: info.name ?? info.class,
      type: "physical",
      params: {
        baseColor: toHex(info.color),
        baseWeight: 1,
        roughness: info.roughness,
        metalness: info.metalness,
        ior: p?.specularIor ?? 1.52,
        transparency: Math.max(1 - info.opacity, p?.transmissionWeight ?? 0),
        emission: emissive ? 1 : 0,
        emitColor: emissive ? toHex(info.emissive) : "#ffffff",
      },
      maps,
    };
  }
  doc.materials[id]!.file = { state: materialState(doc, id) };
  return id;
}

function shapeOf(file: MaxFile, index: number): SplineData | null {
  try {
    return file.shape<SplineData>(index);
  } catch {
    return null;
  }
}

function stackOf(file: MaxFile, index: number) {
  try {
    return file.stack(index);
  } catch {
    return null;
  }
}

export interface ImportedScene {
  doc: SceneDocument;
  /** What draws each node, by node id: the loader's groups for its mesh, splines, light or camera. */
  parts: Map<string, THREE.Object3D[]>;
}

/**
 * Builds the document from the file and the loader's scene (`buildScene(file, { up: "y" })`),
 * taking the loader's drawing out of its node objects.
 */
export function importMax(file: MaxFile, root: THREE.Object3D, source: string): ImportedScene {
  const doc = emptyDocument();
  doc.units = unitOf(file);
  const organisation = file.organisation();
  organisation.layers.forEach((l, k) => {
    const id = layerId(l.index, k === 0);
    const layer: Layer = { id, name: l.name, parent: null, hidden: l.hidden, frozen: l.frozen, renderable: l.render.renderable };
    doc.layers[id] = layer;
  });
  const firstLayer = organisation.layers[0]?.index;
  const layerOf = (index: number | null) => (index === null ? DEFAULT_LAYER : layerId(index, index === firstLayer));
  organisation.layers.forEach((l) => {
    if (l.parent !== null) doc.layers[layerOf(l.index)]!.parent = layerOf(l.parent);
  });
  if (organisation.currentLayer !== null) doc.currentLayer = layerOf(organisation.currentLayer);
  // The default layer keeps the studio's label.
  if (doc.layers[DEFAULT_LAYER]) doc.layers[DEFAULT_LAYER].name = doc.layers[DEFAULT_LAYER].name === "0" ? "0 (default)" : doc.layers[DEFAULT_LAYER].name;

  const info = new Map(file.nodes().map((n) => [n.index, n]));
  const parts = new Map<string, THREE.Object3D[]>();
  const objects = new Map<string, SceneObject>();
  const local = new THREE.Matrix4();
  const position = new THREE.Vector3();
  const rotation = new THREE.Quaternion();
  const scale = new THREE.Vector3();

  root.traverse((o) => {
    if (o.userData.maxModifiers === undefined) return;
    const index = o.userData.maxIndex as number;
    const node = info.get(index);
    if (!node) return;
    const id = maxId(index);
    const parentIndex = o.parent?.userData.maxModifiers !== undefined ? (o.parent.userData.maxIndex as number) : null;
    // The loader's node matrix is Max's local transform; a document node holds it in three's axes,
    // its contents turned back into Max's: R · M · R⁻¹, then R inside.
    local.copy(R).multiply(o.matrix).multiply(R_INVERSE);
    local.decompose(position, rotation, scale);

    let object: SceneObject | null = null;
    if (node.geometry || node.lines?.length) {
      // Instances: the same object under the same modifiers.
      const key = `${node.object?.index ?? `n${index}`}:${node.modifiers.map((m) => m.index).join(",")}`;
      object = objects.get(key) ?? null;
      if (!object) {
        // A shape still lines at the top of its stack comes across as its knots, for Editable Spline's levels and the engine. One a modifier made a mesh of keeps that mesh (Max's Extrude and Sweep read as folded in).
        const shape = node.geometry ? null : shapeOf(file, index);
        object = { id: `max-object:${key}`, base: shape ? { kind: "spline", shape, label: node.object?.class ?? "Editable Spline" } : { kind: "import", source, index }, modifiers: [] };
        // What the engine runs becomes modifier records, bottom of the stack first; the rest stands by the base.
        const stack = node.geometry || shape ? stackOf(file, index) : null;
        if (stack) {
          for (const m of [...stack.modifiers].reverse()) {
            if (m.inBase || !m.modifier) continue;
            const { type, ...params } = m.modifier as { type: string } & Params;
            const mid = `max-modifier:${object.id}:${m.index}`;
            doc.modifiers[mid] = { id: mid, type, params: params as Params, enabled: m.applied };
            object.modifiers.push(mid);
          }
          object.imported = {
            label: node.object?.class ?? "Object",
            rows: stack.modifiers.filter((m) => m.inBase || !m.modifier).map((m) => ({ label: m.class, inBase: m.inBase, note: m.inBase ? "Folded into the base: its settings can't be edited yet." : (m.reason ?? "Leaves the geometry as it is here.") })),
            ...(stack.selection && { selection: stack.selection as unknown as Value }),
            // Taken once the operands' names are ids (below).
            state: "",
          };
        }
        objects.set(key, object);
        doc.objects[object.id] = object;
      }
    }
    const display = node.display;
    const record: SceneNode = {
      id,
      name: node.name,
      parent: parentIndex === null ? null : maxId(parentIndex),
      transform: { position: position.toArray(), rotation: rotation.toArray() as [number, number, number, number], scale: scale.toArray() },
      object: object?.id ?? null,
      layer: layerOf(display.layer),
      wireColor: hex(display.resolved.wireColor),
      ...(display.hidden && { hidden: true }),
      ...(display.frozen && { frozen: true }),
      ...(display.group?.role === "head" && { group: { open: display.group.open } }),
      // Object Properties: the node's render flags, or By Layer the layer's as Max resolves them, less
      // Renderable (the layer keeps its own, which renders check, so turning it back on renders the
      // node); and the display ones. Each kept only where it differs from the default.
      ...flagsDiffering("render", display.byLayer.render ? { ...display.resolved.render, renderable: true } : display.render, RENDER_DEFAULTS),
      ...flagsDiffering("display", { seeThrough: display.seeThrough, boxMode: display.boxMode, backfaceCull: false }, DISPLAY_DEFAULTS),
    };
    if (node.material) record.material = importMaterial(node.material, doc, file);
    doc.nodes[id] = record;
    // The loader's drawing for this node: its children that are not nodes themselves. A shape draws from its knots here.
    const drawing = o.children.filter((c) => c.userData.maxModifiers === undefined);
    if (object?.base.kind === "spline") for (const c of drawing) c.removeFromParent();
    else parts.set(id, drawing);
  });
  for (const list of parts.values()) for (const p of list) p.removeFromParent();
  doc.selectionSets = organisation.selectionSets.map((s) => ({ name: s.name, nodes: s.nodes.map(maxId).filter((id) => doc.nodes[id]) }));
  // A Boolean's operands and a Conform's targets come named by node, as Max names them (the reader refuses a name
  // that isn't unique): here, the nodes the document gave them. One no node has stays, and the stack says it's missing.
  const byName = new Map(Object.values(doc.nodes).map((n) => [n.name, n.id]));
  for (const m of Object.values(doc.modifiers)) {
    if (m.type === "boolean" && Array.isArray(m.params.operands))
      m.params.operands = (m.params.operands as { id: string; op: string }[]).map((o) => ({ id: byName.get(o.id) ?? o.id, operation: o.op })) as unknown as Value;
    if (m.type === "conform" && Array.isArray(m.params.targets)) m.params.targets = (m.params.targets as string[]).map((t) => byName.get(t) ?? t);
    // Array's spline and Path Deform's path, picked from a node in Max and kept live there: the pick, as the studio
    // makes one (picks.ts), where the reader names the node and it is here; the shape the file keeps where not.
    for (const [named, setting] of PICKED_BY_NAME) {
      const name = m.params[named];
      if (typeof name !== "string") continue;
      delete m.params[named];
      const id = byName.get(name);
      if (id && doc.nodes[id]?.object && ["spline", "shape"].includes(doc.objects[doc.nodes[id]!.object!]?.base.kind ?? "")) m.params[setting] = { node: id };
    }
  }
  // Each file object's stack as it came, after the names above are ids: what tells an edit from the file's own.
  for (const o of Object.values(doc.objects)) if (o.imported) o.imported.state = stackState(doc, o);
  return { doc, parts };
}

/** The reader's name for the node a setting was picked from, and the setting it fills: Array's spline, Path Deform's path. */
const PICKED_BY_NAME: [string, string][] = [
  ["referenceSplineNode", "referenceSpline"],
  ["pathNode", "path"],
];

/**
 * The file's System Unit (open-formats' `units()`): Max reads a file that keeps none as inches. A unit with a scale of
 * its own (1 unit = 2.5 cm, a mile) is kept as the nearest the document names, said in the console.
 */
function unitOf(file: MaxFile): LengthUnit {
  const u = file.units();
  if (!u) return "in";
  const exact = (Object.keys(METRES_PER) as LengthUnit[]).find((k) => Math.abs(METRES_PER[k] / u.metres - 1) < 1e-9);
  if (exact) return exact;
  const nearest = (Object.keys(METRES_PER) as LengthUnit[]).reduce((a, b) => (Math.abs(Math.log(METRES_PER[b] / u.metres)) < Math.abs(Math.log(METRES_PER[a] / u.metres)) ? b : a));
  console.warn(`3js Studio: the file's System Unit (1 unit = ${u.scale} ${u.type}) is read as ${nearest}; lights and exports are off by ${(u.metres / METRES_PER[nearest]).toFixed(3)}`);
  return nearest;
}
