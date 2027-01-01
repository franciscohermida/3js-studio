// What a check reads of the scene that is open (checkScene.ts): the surfaces the views draw, copied for the worker, and what only
// the page knows: which objects show nothing, whose pictures are missing, what each material loses where. Read a few milliseconds at a
// time, so the page goes on meanwhile.
import { codeMapState, codeOf, drawnMapsOf, isPlaceholder, surfaceMapsOf } from "@3js-studio/materials";
import { TRACERS } from "@3js-studio/renderers";
import { isShown, metresPerUnit, type SceneDocument, type SceneNode, wiresProblem } from "@3js-studio/scene";
import * as THREE from "three";
import { planFor } from "../bake/forGltf.ts";
import { cookProblems } from "../generators.ts";
import { missingImagesOf, renderTwinOf } from "../materials/build.ts";
import { mapsMissing, mapsUnreadable } from "../projectFolder.ts";
import { productionRenderer } from "../render/render.ts";
import { isCopyWire } from "../sceneView.ts";
import { yieldToPage } from "../settled.ts";
import { errorOf, rowsOf } from "../stacks.ts";
import { model, sceneView } from "../studio.ts";
import type { ShapesAsk } from "./shapes.ts";

export interface CheckedObject {
  id: string;
  name: string;
  /** Triangles it draws, every copy's, and the bytes its pictures take on the graphics card. */
  triangles: number;
  pictures: number;
  /** Another scene placed here: its own parts are its file's to mend. */
  placed: boolean;
  /** What moves or reshapes it, by itself or with what it is linked under: keys or a published input, told apart by any text. */
  moves: string;
}

export interface CheckedMaterial {
  name: string;
  /** The objects wearing it, as places in `objects`. */
  on: number[];
  missing: { name: string; file: string; why: "notFound" | "unreadable" | "empty" }[];
  /** What each doesn't draw as it is set, in words. */
  views: string[];
  render: string[];
  gltf: string[];
}

export interface Snapshot {
  objects: CheckedObject[];
  /** The surfaces, `objects` in the same order. */
  shapes: ShapesAsk;
  /** Objects that should draw and don't, with why where that is known. */
  nothing: { object: number; why: string }[];
  /** Modifiers and generators that failed. */
  failed: { object: number; what: string; why: string }[];
  materials: CheckedMaterial[];
  /** Pictures an opened file names that weren't found or read: which object wears them, the file doesn't say. */
  files: { missing: string[]; unreadable: string[] };
  pictures: { name: string; width: number; height: number; bytes: number; on: number[] }[];
  renderer: string;
  /** Objects that are hidden, which are not looked at. */
  hidden: number;
}

/** What should draw a surface, and what may: a line extruded or turned into one. A light, a camera and a helper show nothing by their nature. */
const DRAWS = new Set(["primitive", "poly", "import", "reference", "generator", "output", "scene", "graph"]);
const MAY = new Set([...DRAWS, "shape", "spline"]);
/** Milliseconds of reading between two rests. */
const SLICE = 6;

export async function collect(stopped: () => boolean, progress: (share: number) => void): Promise<Snapshot> {
  const { doc } = model;
  let since = performance.now();
  const rest = async () => {
    if (performance.now() - since < SLICE) return;
    await yieldToPage();
    if (stopped()) throw new Error("stopped");
    since = performance.now();
  };

  const nodes = Object.values(doc.nodes).filter((n) => !n.note);
  const surfaces = nodes.filter((n) => MAY.has(doc.objects[n.object ?? ""]?.base.kind ?? ""));
  const shown = surfaces.filter((n) => isShown(doc, n));
  const modelOf = modelsOf(doc, surfaces);
  const movers = new Set([...(JSON.stringify([doc.animation, doc.asset]) ?? "").matchAll(/"(?:node|object|modifier):([^/"]+)/g)].map(([, id]) => id!));
  const movesOf = (node: SceneNode) => {
    const by = [node.object!, ...(doc.objects[node.object!]?.modifiers ?? [])].filter((id) => movers.has(id));
    for (let n: SceneNode | undefined = node; n; n = doc.nodes[n.parent ?? ""]) if (movers.has(n.id)) by.push(n.id);
    return by.join();
  };
  const out: Snapshot = {
    objects: [],
    shapes: { metres: metresPerUnit(doc), geometries: [], objects: [] },
    nothing: [],
    failed: [],
    materials: [],
    files: { missing: [...mapsMissing.value], unreadable: [...mapsUnreadable.value] },
    pictures: [],
    renderer: TRACERS.find((t) => t.id === productionRenderer.value)?.label ?? productionRenderer.value,
    hidden: surfaces.length - shown.length,
  };
  const geometries = new Map<THREE.BufferGeometry, number>();
  const worn = new Map<THREE.Material, Set<number>>();
  const looks = new Map<string, number>();
  for (const [k, { id }] of shown.entries()) {
    // Read again each time: the page goes on meanwhile, and an edit may have taken it out.
    const node = doc.nodes[id], base = doc.objects[node?.object ?? ""]?.base;
    if (!node || !base) continue;
    const parts: ShapesAsk["objects"][number]["parts"] = [];
    const object: CheckedObject = { id: node.id, name: node.name, triangles: 0, pictures: 0, placed: base.kind === "scene", moves: movesOf(node) };
    let lines = false, clear = false;
    for (const part of sceneView.drawnFor(node.id)) {
      const mesh = part as THREE.Mesh;
      if (!mesh.isMesh) {
        lines ||= part.visible && !!(part as THREE.Line).geometry?.getAttribute("position")?.count && !!part.userData.generated;
        continue;
      }
      const { geometry } = mesh, position = geometry?.getAttribute("position");
      const triangles = Math.floor(((geometry?.index ?? position)?.count ?? 0) / 3);
      if (isCopyWire(mesh) || !position || !triangles) continue;
      let known = geometries.get(geometry);
      if (known === undefined) {
        geometries.set(geometry, (known = out.shapes.geometries.length));
        const normal = geometry.getAttribute("normal"), index = geometry.index?.array;
        out.shapes.geometries.push({ positions: threes(position), index: index ? (index instanceof Uint16Array ? index.slice() : Uint32Array.from(index)) : null, normals: normal ? threes(normal) : null });
        await rest();
      }
      mesh.updateWorldMatrix(true, false);
      const matrices = await placesOf(mesh, rest);
      if (!matrices.length) continue;
      object.triangles += (triangles * matrices.length) / 16;
      const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of list) if (m) (worn.get(m) ?? worn.set(m, new Set()).get(m)!).add(out.objects.length);
      const look = list.map((m) => m?.uuid).join();
      clear ||= list.some((m) => m && (m.transparent || ((m as THREE.MeshPhysicalMaterial).transmission ?? 0) > 0));
      if (!looks.has(look)) looks.set(look, looks.size);
      parts.push({ geometry: known, look: looks.get(look)!, matrices });
    }
    const failed = (rowsOf(node.id) ?? []).flatMap((row) => {
      const why = errorOf(node.id, row);
      return why ? [{ what: `Its ${row.label} modifier`, why }] : [];
    });
    // A line that is only a line: a path, an outline another object reads.
    if (!parts.length && !failed.length && !DRAWS.has(base.kind)) continue;
    const at = out.objects.push(object) - 1;
    out.shapes.objects.push({ model: modelOf(node.id), parts, clear, bare: !node.material && base.kind !== "scene" });
    const cook = cookProblems.value.get(node.id);
    if (cook) out.failed.push({ object: at, what: base.kind === "scene" ? "The scene placed here" : "What makes it", why: cook });
    else if (!object.triangles && !lines && !failed.length && !drawsBelow(doc, node)) out.nothing.push({ object: at, why: base.kind === "generator" || base.kind === "graph" ? "It made nothing with its settings." : "" });
    out.failed.push(...failed.map((f) => ({ object: at, ...f })));
    progress((0.8 * k) / shown.length);
    await rest();
  }

  const pictures = new Map<string, Snapshot["pictures"][number]>();
  for (const [material, on] of worn) {
    const wears = [...on];
    const found: CheckedMaterial = { name: material.name || "A material with no name", on: wears, missing: missingImagesOf(material), views: [], render: [], gltf: [] };
    await notes(material, found, doc, rest);
    if (found.missing.length || found.views.length || found.render.length || found.gltf.length) out.materials.push(found);
    for (const t of texturesOf(material)) {
      const known = pictures.get(t.key);
      if (known) known.on.push(...wears.filter((o) => !known.on.includes(o)));
      else pictures.set(t.key, { name: t.name, width: t.width, height: t.height, bytes: t.bytes, on: [...wears] });
    }
    await rest();
  }
  out.pictures = [...pictures.values()].sort((a, b) => b.bytes - a.bytes);
  for (const p of out.pictures) for (const o of p.on) out.objects[o]!.pictures += p.bytes;
  progress(1);
  return out;
}

/** Which model an object is part of: the topmost thing it is linked or grouped under, below what all the surfaces hang from. */
function modelsOf(doc: SceneDocument, surfaces: SceneNode[]): (id: string) => number {
  // A camera or a light beside the head is no model of its own.
  const holding = new Set<SceneNode>();
  for (const s of surfaces) for (let n: SceneNode | undefined = s; n && !holding.has(n); n = doc.nodes[n.parent ?? ""]) holding.add(n);
  const under = new Map<string | null, string[]>();
  for (const n of holding) (under.get(n.parent) ?? under.set(n.parent, []).get(n.parent)!).push(n.id);
  // A scene kept under one head is as many models as what hangs from it.
  const above = new Set<string | null>([null]);
  for (let tops = under.get(null) ?? []; tops.length === 1 && !doc.nodes[tops[0]!]!.object; ) {
    const head = tops[0]!;
    if (!under.get(head)) break;
    above.add(head);
    tops = under.get(head)!;
  }
  const numbers = new Map<string, number>();
  return (id) => {
    let top = id;
    while (!above.has(doc.nodes[top]?.parent ?? null)) top = doc.nodes[top]!.parent!;
    if (!numbers.has(top)) numbers.set(top, numbers.size);
    return numbers.get(top)!;
  };
}

/** Whether what it makes is drawn by the objects linked under it (a generator's outputs). */
const drawsBelow = (doc: SceneDocument, node: SceneNode) => Object.values(doc.nodes).some((n) => n.parent === node.id && n.object && doc.objects[n.object]?.base.kind === "output");

/** An attribute's x, y and z as a list of its own. */
function threes(a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): Float32Array {
  if (a.itemSize === 3 && a.array instanceof Float32Array && !("isInterleavedBufferAttribute" in a)) return a.array.slice(0, 3 * a.count);
  const out = new Float32Array(3 * a.count);
  for (let k = 0; k < a.count; k++) (out[3 * k] = a.getX(k)), (out[3 * k + 1] = a.getY(k)), (out[3 * k + 2] = a.getZ(k));
  return out;
}

/** Where each copy a mesh draws stands. */
async function placesOf(mesh: THREE.Mesh, rest: () => Promise<void>): Promise<Float64Array> {
  const copies = mesh as THREE.InstancedMesh;
  if (!copies.isInstancedMesh) return Float64Array.from(mesh.matrixWorld.elements);
  const out = new Float64Array(16 * copies.count), m = new THREE.Matrix4();
  for (let k = 0; k < copies.count; k++) {
    m.fromArray(copies.instanceMatrix.array, 16 * k).premultiply(mesh.matrixWorld).toArray(out, 16 * k);
    if (k % 2000 === 1999) await rest();
  }
  return out;
}

const one = new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(new Float32Array(9), 3));

/** What of a material the views, a render and a .glb leave out. */
async function notes(material: THREE.Material, into: CheckedMaterial, doc: SceneDocument, rest: () => Promise<void>): Promise<void> {
  const twin = renderTwinOf(material);
  const maps = surfaceMapsOf(material);
  if (!maps) return;
  await rest();
  const data = { ...twin.userData, ...material.userData } as { codeMapsLeftOut?: string[]; materialXProblems?: string[]; brokenUp?: string[] };
  for (const name of data.codeMapsLeftOut ?? []) into.views.push(`the Code Map ${name}, which can't be drawn beside MaterialX maps`);
  into.views.push(...(data.materialXProblems ?? []));
  // The twin is what a render reads, kept as the maps are now.
  const drawn = drawnMapsOf(twin) ?? drawnMapsOf(material);
  for (const id of drawn?.codes ?? []) {
    const map = doc.maps?.[id], state = map?.type === "code" ? codeMapState(codeOf(map)) : "ready";
    if (typeof state === "object") into.views.push(`the Code Map ${map!.name}, whose function has a mistake (${state.reason})`);
    const past = map?.type === "code" && wiresProblem(map);
    if (past) into.views.push(`the Code Map ${map.name}: ${past}`);
  }
  for (const name of drawn?.without ?? []) into.render.push(name);
  if (productionRenderer.value !== "boa-ray") for (const name of data.brokenUp ?? []) into.render.push(`${name}'s Break Up Tiling: it repeats there`);
  const proxy = new THREE.Mesh(one, material);
  const head = `${material.name || "A material with no name"}: `;
  into.gltf.push(
    ...planFor([proxy], { drawnOn: () => material, nameOf: () => "it", moves: () => false, bakes: true })
      .notCarried
      // Told already, each as a fault of its own.
      .filter((n) => !/isn't here: its plain stand-in| has a mistake \(/.test(n))
      .map((n) => (n.startsWith(head) ? n.slice(head.length) : n)),
  );
}

const sized = new Set<string>(["Float32Array", "Uint32Array"]);

/** The pictures a material reads, each with what it takes on the graphics card: every pixel whole there, however small its file. */
function texturesOf(material: THREE.Material): { key: string; name: string; width: number; height: number; bytes: number }[] {
  const found = new Set<THREE.Texture>();
  for (const value of Object.values(material) as { isTexture?: boolean; isNode?: boolean; traverse?: (each: (n: { isTextureNode?: boolean; value?: unknown }) => void) => void }[]) {
    if (value?.isTexture) found.add(value as never);
    else if (value?.isNode) value.traverse?.((n) => void (n.isTextureNode && (n.value as THREE.Texture | undefined)?.isTexture && found.add(n.value as THREE.Texture)));
  }
  return [...found].flatMap((t) => {
    const image = t.image as { width?: number; height?: number; data?: ArrayBufferView } | undefined;
    const { width = 0, height = 0 } = image ?? {};
    if (!width || !height || isPlaceholder(image as never)) return [];
    const packed = (t as THREE.CompressedTexture).isCompressedTexture ? (t.mipmaps as { data: ArrayBufferView }[]).reduce((n, m) => n + m.data.byteLength, 0) : 0;
    const each = t.type === THREE.HalfFloatType ? 8 : image?.data && sized.has(image.data.constructor.name) ? 16 : 4;
    return [{ key: t.source.uuid, name: t.name, width, height, bytes: packed || Math.round(width * height * each * (t.generateMipmaps ? 4 / 3 : 1)) }];
  });
}
