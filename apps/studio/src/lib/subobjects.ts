// Sub-object levels, as Max's stack lists them under a row: Gizmo and Center for Bend, Twist and
// Taper; Control Points, Lattice and Set Volume for FFD; Gizmo for UVW Map and XForm; Mirror for
// Symmetry; Mirror Center for Mirror; and Vertex, Edge, Border, Polygon and Element for an Editable
// Poly base and an Edit Poly modifier (keys 1 to 5, Ctrl+B in and out). An Edit Poly picks on the
// mesh as it leaves the modifier and records each operation and move as a step (`ops`). With a modifier's row selected its gizmo is drawn in the
// views in Max's orange (each modifier family's levels are a handler in levels/); with a level on, a click or a region picks at that level (Ctrl adds, Alt
// takes away) and the transform tools act on what is picked: the centre, the gizmo, control points,
// vertices (with soft selection, their neighbours by weight). One drag is one undo step.
import { recordFor } from "@3js-studio/cook";
import { type Id, marksOf, type PolyMesh, type SubObjectSelection, type SurfaceMarks } from "@3js-studio/scene";
import { type PointerTool, type RegionSelect, segmentInRegion, type ToolHit } from "@3js-studio/viewport";
import * as THREE from "three";
import { type ModifierStack, type PolyEditStep, polyEdges, type SplineShape } from "@open-formats/three-modifiers";
import { ref, watch } from "vue";

import { dragNote, fixedKnots, isSplineLevel, knotsOf, picksAfterCopy } from "./levels/spline.ts";
import { type Frame, fromRows, type GizmoMode, HANDLERS, type Level, line, type Matrix, ORANGE, type Vec3 } from "./levels/index.ts";

import { marksAfterMove, overlayFor, pickAt, type PolyLevel, regionAt, topologyOf, vertexAt, verticesOf } from "./poly/editPoly.ts";
import { allAt, convertSelection, countAt, fromBytes, grow, invertAt, loop, ring, shrink, softWeights } from "@3js-studio/poly";
import { canRun } from "./poly/engine.ts";
import { dab, editSoftValue, lockedWeights, paintMode, paintSettings, paintedVersion, shadedFaces, softEditStage, surfaceAt } from "./poly/softEdit.ts";
import { snapProxy } from "./snaps.ts";
import { coordSystem, frameFor, setSubObjectGizmo } from "./transform.ts";
import { actions, docVersion, model, sceneView, selected, selectedRow, showEndResult, tool, viewports, world } from "./studio.ts";

import { pickedPoints, polyOptions, editPreview, softSelection, type SubLevel, subObject } from "./levelState.ts";

export { pickedPoints, polyOptions, softSelection, type SubLevel, subObject };
export const POLY_LEVEL_LIST: Level[] = [
  { id: "vertex", label: "Vertex", editable: true },
  { id: "edge", label: "Edge", editable: true },
  { id: "border", label: "Border", editable: true },
  { id: "polygon", label: "Polygon", editable: true },
  { id: "element", label: "Element", editable: true },
];
/** Each row type's levels, as Max lists them under it: the modifier families' (levels/) and the poly's. */
export const SUB_LEVELS: Record<string, Level[]> = {
  ...Object.fromEntries(Object.entries(HANDLERS).map(([type, h]) => [type, h.levels])),
  poly: POLY_LEVEL_LIST,
  editpoly: POLY_LEVEL_LIST,
  polyselect: POLY_LEVEL_LIST,
};
const POLY_LEVELS = new Set<SubLevel>(["vertex", "edge", "border", "polygon", "element"]);
export const isPolyLevel = (l: SubLevel | undefined): l is PolyLevel => !!l && POLY_LEVELS.has(l);


// What was picked at each level of each row, restored on coming back to it (Max keeps it with the object).
const remembered = new Map<string, Set<number>>();
const memoryKey = (s: { modifier: Id | "base"; level: SubLevel }, object: Id) => `${object}/${s.modifier}/${s.level}`;

const overlay = new THREE.Group();
overlay.name = "sub-object overlay";
let overlayAdded = false;
const proxy = new THREE.Object3D();
proxy.name = "sub-object gizmo";

/** The whole geometry under a modifier, measured in a frame (`toFrame` takes object space into it), as the engine measures a mod context with no box. */
function wholeBoxIn(object: Id, modifier: Id, toFrame: THREE.Matrix4): THREE.Box3 | null {
  const stack = sceneView.stackOf(object);
  const o = model.doc.objects[object];
  if (!stack || !o) return null;
  const positions = fromBytes(stack.toBytes(o.modifiers.indexOf(modifier) - 1)).positions;
  const box = new THREE.Box3();
  const p = new THREE.Vector3();
  for (let i = 0; i < positions.length; i += 3) box.expandByPoint(p.set(positions[i]!, positions[i + 1]!, positions[i + 2]!).applyMatrix4(toFrame));
  return box.isEmpty() ? null : box;
}

/** The geometry's box under a modifier, in object space. */
function boxBelow(object: Id, modifier: Id): { box: THREE.Box3; fitted: boolean } | null {
  const stack = sceneView.stackOf(object);
  const o = model.doc.objects[object];
  if (!stack || !o) return null;
  const below = o.modifiers.indexOf(modifier) - 1;
  // With a sub-object selection coming up, a deformer fits the box it reaches (any weight, so soft
  // selection widens it), as the engine does and Max does for a modifier added at a level.
  const passed = stack.selection(below);
  if (passed?.weights.some((w) => w > 0)) {
    const positions = fromBytes(stack.toBytes(below)).positions;
    const box = new THREE.Box3();
    passed.weights.forEach((w, i) => w > 0 && box.expandByPoint(new THREE.Vector3(positions[3 * i], positions[3 * i + 1], positions[3 * i + 2])));
    if (!box.isEmpty()) return { box, fitted: true };
  }
  const geometry = stack.geometry({ upTo: below });
  geometry.computeBoundingBox();
  const box = geometry.boundingBox!.clone();
  geometry.dispose();
  return { box, fitted: false };
}

let meshCache: { stack: ModifierStack; key: string; preview: unknown; mesh: PolyMesh } | null = null;
/** The mesh as a modifier of the stack leaves it (an Edit Poly's own result), with its edges in Max's numbering. */
function meshAfter(object: Id, index: number): PolyMesh | null {
  const stack = sceneView.stackOf(object);
  if (!stack) return null;
  const key = `${object}/${index}/${docVersion.value}`;
  if (meshCache?.stack === stack && meshCache.key === key && meshCache.preview === editPreview.value) return meshCache.mesh;
  const bytes = stack.toBytes(index);
  const mesh = { ...fromBytes(bytes), edges: polyEdges(bytes).flat() };
  meshCache = { stack, key, preview: editPreview.value, mesh };
  return mesh;
}

let shownCache: { stack: ModifierStack; key: string; positions: number[] | null } | null = null;
/**
 * The level's mesh where the end result shows it: when Show End Result is on and the modifiers above
 * row `index` keep its vertices and polygons, the end result's positions on the level's topology;
 * undefined when the level shows as itself (it is the top row, or something above changes the mesh).
 */
function shownAbove(object: Id, index: number, mesh: PolyMesh): PolyMesh | undefined {
  const o = model.doc.objects[object];
  const stack = sceneView.stackOf(object);
  if (!o || !stack || !showEndResult.value || index >= o.modifiers.length - 1) return undefined;
  const key = `${object}/${index}/${docVersion.value}`;
  if (!(shownCache?.stack === stack && shownCache.key === key)) {
    const end = fromBytes(stack.toBytes());
    const same = end.positions.length === mesh.positions.length && end.polygons.length === mesh.polygons.length;
    shownCache = { stack, key, positions: same ? end.positions : null };
  }
  return shownCache.positions ? { ...mesh, positions: shownCache.positions } : undefined;
}
/** What a level picks on and draws: the shown mesh, else its own. */
const seen = (f: Frame) => f.shown ?? f.mesh;

/** An Edit Poly's recorded steps. */
const stepsOf = (params: Record<string, unknown>) => (params.ops as PolyEditStep[] | undefined) ?? [];

/** The row selected in the Modify panel, for the one selected node, when it has levels. */
/**
 * With several objects selected, the shared modifier picked in the Modify panel (ModifyPanel.vue sets it): its gizmo
 * shows, as Max's does, drawn through the first selected object holding it (every holder's context leads to the one
 * gizmo).
 */
export const sharedGizmo = ref<Id | null>(null);

function currentFrame(): Frame | null {
  let id = selected.value.length === 1 ? selected.value[0]! : null;
  let sharedRow: number | null = null;
  if (!id && selected.value.length > 1 && sharedGizmo.value) {
    const mid = sharedGizmo.value;
    id = selected.value.find((n) => model.doc.objects[model.doc.nodes[n]?.object ?? ""]?.modifiers.includes(mid)) ?? null;
    const held = id ? model.doc.objects[model.doc.nodes[id]!.object!]!.modifiers : [];
    sharedRow = held.length - 1 - held.indexOf(mid);
  }
  const node = id ? model.doc.nodes[id] : undefined;
  const object = node?.object ? model.doc.objects[node.object] : undefined;
  if (!id || !object) return null;
  // Its rows are its modifiers, top first, then its base.
  const row = sharedRow ?? selectedRow.value.get(id) ?? 0;
  const space = sceneView.groupOf(id)?.children[0];
  if (!space) return null;
  space.updateMatrixWorld(true);
  if (row >= object.modifiers.length) {
    if (object.base.kind === "spline") return splineRowFrame(id, object.id, "base", "spline", {}, sceneView.stackOf(object.id)?.shape({ upTo: -1 }) ?? (object.base.shape as SplineShape), space.matrixWorld.clone());
    if (object.base.kind !== "poly") return null;
    const previewed = editPreview.value;
    const mesh = previewed?.object === object.id && previewed.modifier === "base" && previewed.mesh ? previewed.mesh : object.base.mesh;
    const box = new THREE.Box3();
    for (let i = 0; i < mesh.positions.length / 3; i++) box.expandByPoint(vertexAt(mesh, i));
    return { node: id, object: object.id, modifier: "base", type: "poly", params: {}, mesh, shown: shownAbove(object.id, -1, mesh), space: space.matrixWorld.clone(), min: box.min, max: box.max, gizmo: new THREE.Matrix4() };
  }
  const modifierId = [...object.modifiers].reverse()[row];
  const modifier = modifierId ? model.doc.modifiers[modifierId] : undefined;
  if (!modifier || !SUB_LEVELS[modifier.type]) return null;
  // A modifier shared with other objects runs in this one's own context (one gizmo over them all, SceneObject.contexts):
  // its gizmo is drawn and moved in it, as the stack runs it.
  const params = recordFor(object, modifier).params as Record<string, unknown>;
  const base = { node: id, object: object.id, modifier: modifier.id, type: modifier.type, params, mesh: null, space: space.matrixWorld.clone() };
  if (modifier.type === "editspline") {
    const shape = sceneView.stackOf(object.id)?.shape({ upTo: object.modifiers.indexOf(modifier.id) });
    return shape ? splineRowFrame(id, object.id, modifier.id, "editspline", params, shape, base.space) : null;
  }
  // An Edit Poly picks on its own result; a Poly Select on the mesh coming up to it (it changes nothing).
  if (modifier.type === "editpoly" || modifier.type === "polyselect") {
    const mesh = meshAfter(object.id, object.modifiers.indexOf(modifier.id));
    if (!mesh) return null;
    const box = new THREE.Box3();
    for (let i = 0; i < mesh.positions.length / 3; i++) box.expandByPoint(vertexAt(mesh, i));
    return { ...base, mesh, shown: shownAbove(object.id, object.modifiers.indexOf(modifier.id), mesh), min: box.min, max: box.max, gizmo: new THREE.Matrix4() };
  }
  // The modifier keeps its box (from a file, or once its lattice moved), else the geometry under it gives it.
  const handler = HANDLERS[modifier.type];
  if (!handler) return null;
  // With a mod context (fixed when the modifier was added) the levels work in its frame, where the
  // modifier's gizmo, centre, matrix and points are measured: `space` places that frame in the world,
  // and the box is the context's (or the geometry's, measured in the frame).
  const context = params.context as { frame: Matrix; box: [Vec3, Vec3] | null } | null | undefined;
  if (context) {
    const toContext = fromRows(context.frame);
    const box = context.box ? new THREE.Box3(new THREE.Vector3(...context.box[0]), new THREE.Vector3(...context.box[1])) : wholeBoxIn(object.id, modifier.id, toContext);
    if (!box) return null;
    return { ...base, space: base.space.multiply(toContext.clone().invert()), ...handler.frame(params, box, false), extent: box };
  }
  const extent = params.extent as [Vec3, Vec3] | null | undefined;
  const below = extent ? { box: new THREE.Box3(new THREE.Vector3(...extent[0]), new THREE.Vector3(...extent[1])), fitted: false } : boxBelow(object.id, modifier.id);
  if (!below) return null;
  return { ...base, ...handler.frame(params, below.box, below.fitted), extent: below.box };
}

function splineRowFrame(node: Id, object: Id, modifier: Id | "base", type: string, params: Record<string, unknown>, shape: SplineShape, space: THREE.Matrix4): Frame {
  const box = new THREE.Box3();
  for (const p of knotsOf(shape)) box.expandByPoint(new THREE.Vector3(...p.knot.point));
  return { node, object, modifier, type, params, mesh: null, shape, space, min: box.min, max: box.max, gizmo: new THREE.Matrix4() };
}

/** The Editable Spline or Edit Spline row selected, for its operations (splines.ts); null otherwise. */
export function splineFrame(): Frame | null {
  const f = currentFrame();
  return f?.shape ? f : null;
}

/** The soft-selection weights for what is picked, or null when soft selection is off (or nothing is picked). */
let weightsCache: { key: string; picked: Set<number>; polygons: number[][]; weights: Float32Array | null } | null = null;
function weightsFor(f: Frame, level: PolyLevel): Float32Array | null {
  if (!softSelection.on || !f.mesh) return null;
  // Worked out once per pick, settings and topology; a drag keeps the weights it began with, as Max does.
  const key = `${f.object}/${f.modifier}/${level}/${JSON.stringify(softSelection)}/${paintedVersion.value}`;
  const c = weightsCache;
  if (c && c.key === key && c.picked === pickedPoints.value && (editing || c.polygons === f.mesh.polygons)) return c.weights;
  const weights = computeWeights(f, level);
  weightsCache = { key, picked: pickedPoints.value, polygons: f.mesh.polygons, weights };
  return weights;
}
function computeWeights(f: Frame, level: PolyLevel): Float32Array | null {
  if (!f.mesh) return null;
  // Painted weights (Lock Soft Selection) stand in for the procedural ones.
  const locked = lockedWeights(`${f.object}/${f.modifier}`, f.mesh, level, pickedPoints.value);
  if (locked) return locked;
  if (!pickedPoints.value.size) return null;
  const world = (i: number) => vertexAt(f.mesh!, i).applyMatrix4(f.space).toArray() as Vec3;
  return softWeights(f.mesh, topologyOf(f.mesh), verticesOf(f.mesh, level, pickedPoints.value), { falloff: softSelection.falloff, pinch: softSelection.pinch, bubble: softSelection.bubble, edges: softSelection.edgeDistance ? softSelection.edges : 0 }, world);
}

/** Draws the selected row's gizmo, or the poly level's vertices and picks, in the views. */
export function drawGizmo(): void {
  if (!overlayAdded) {
    world.add(overlay);
    world.add(proxy);
    overlayAdded = true;
  }
  for (const child of [...overlay.children]) {
    overlay.remove(child);
    child.traverse((o) => {
      if (o instanceof THREE.LineSegments || o instanceof THREE.Mesh) {
        o.geometry.dispose();
        (o.material as THREE.Material).dispose();
      } else if (o instanceof THREE.Sprite) o.material.dispose(); // Its geometry is shared by all sprites.
    });
  }
  const f = currentFrame();
  const s = subObject.value;
  if (f?.mesh) {
    if (s && isPolyLevel(s.level)) for (const o of overlayFor(seen(f)!, s.level, pickedPoints.value, f.space, weightsFor(f, s.level), shadedFaces.value)) overlay.add(o);
    if (brush && paintMode.value) overlay.add(brushRing(brush));
    for (const draw of overlayAddons) for (const o of draw()) overlay.add(o);
  } else if (f) HANDLERS[f.type]?.draw(f, s?.level ?? null, pickedPoints.value, (o) => overlay.add(o), (p) => p.clone().applyMatrix4(f.space));
  viewports.value?.requestRender();
}

/** A modifier level's parts to pick, in object space (FFD's control points); none for the others. */
const partsAt = (f: Frame | null, level: SubLevel, region = false) => (f ? (HANDLERS[f.type]?.points?.(f, level, pickedPoints.value, region) ?? []) : []);

/** Takes what was found: Ctrl adds (or, when all of it is picked already, takes it away), Alt takes away, else it replaces. */
function applyPick(found: number[], event: { ctrlKey: boolean; metaKey: boolean; altKey: boolean }) {
  const adding = event.ctrlKey || event.metaKey;
  const removing = event.altKey;
  const next = new Set(adding || removing ? pickedPoints.value : []);
  if (removing || (adding && found.length && found.every((k) => next.has(k)))) for (const k of found) next.delete(k);
  else for (const k of found) next.add(k);
  setPicked(next);
}

function setPicked(next: Set<number>, store = true) {
  pickedPoints.value = next;
  const s = subObject.value;
  const f = currentFrame();
  if (store && s && f) {
    // A poly row keeps its picks in the document (what it passes up the stack; undoable, as in Max);
    // an FFD's control points are remembered for the session.
    if (isPolyLevel(s.level) && selectionPath(f)) storeSelection(f, { level: s.level, [kindOf(s.level)]: [...next].sort((a, b) => a - b) }, "Sub-object Selection");
    else remembered.set(memoryKey(s, f.object), next);
  }
  attachSubObjectGizmo();
}

/** The selection kind a level picks: Border picks edges, Element polygons. */
const kindOf = (level: PolyLevel): "vertex" | "edge" | "polygon" => (level === "vertex" ? "vertex" : level === "edge" || level === "border" ? "edge" : "polygon");

/** Where a poly row keeps its selection in the document; null for rows without one. */
function selectionPath(f: Frame): string | null {
  if (f.type === "poly") return `object:${f.object}/base/mesh/selection`;
  if (f.type === "editpoly" || f.type === "polyselect") return `modifier:${f.modifier}/params/selection`;
  return null;
}

function storedSelection(f: Frame): SubObjectSelection | undefined {
  if (f.type === "poly") {
    const base = model.doc.objects[f.object]?.base;
    return base?.kind === "poly" ? base.mesh.selection : undefined;
  }
  return f.params.selection as SubObjectSelection | undefined;
}

/**
 * Writes part of a row's selection. Not while a window previews an edit (its result is picked on a
 * mesh the document doesn't hold yet; OK writes the picks with it), and not when nothing changes.
 */
function storeSelection(f: Frame, patch: Partial<SubObjectSelection>, label: string, merge?: string) {
  const path = selectionPath(f);
  if (!path || model.session) return;
  const was = storedSelection(f);
  const next = { ...(was ?? { level: null }), ...patch };
  if (JSON.stringify(next) === JSON.stringify(was)) return;
  model.set(path, next as never, { label, merge });
}

/** The row's picks of a level's kind, without parts that are gone since. */
function storedPicks(f: Frame, level: PolyLevel): Set<number> {
  const picks = storedSelection(f)?.[kindOf(level)] ?? [];
  const count = f.mesh ? countAt(f.mesh, topologyOf(f.mesh), level) : 0;
  return new Set(picks.filter((k) => k < count));
}

let lastClick: { at: number; edge: number } | null = null;

/** Picks at the level in use (Ctrl adds, Alt takes away); true when a level took the click. */
export function pickSubObject(event: PointerEvent): boolean {
  if (!subObject.value) return false;
  const found = partsUnder(event, true);
  if (found) applyPick(found, event);
  return true;
}

/**
 * A press with Select and Move at a level, as Max's: on a part not picked, it picks that part alone, and the press drags
 * what is picked at once (no click first). True when the gizmo now sits on what the press drags.
 */
export function pressSubObject(event: PointerEvent): boolean {
  if (!subObject.value || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return false;
  const found = partsUnder(event, false);
  if (!found?.length) return false;
  if (!found.every((k) => pickedPoints.value.has(k))) applyPick(found, event);
  return !!viewports.value?.gizmo.attached;
}

/** The parts under the pointer at the level in use; null when the level takes no click there. */
export function partsUnder(event: PointerEvent, click: boolean): number[] | null {
  const s = subObject.value;
  if (!s) return null;
  const f = currentFrame();
  // As in Max, a click at a level stays with the object: only levels with parts to pick pick.
  if (!isPolyLevel(s.level) && !partsAt(f, s.level).length) return null;
  const v = viewports.value;
  if (!f || !v) return null;
  const hit = v.hitAt(event);
  if (!hit) return null;
  const view = v.views[hit.view]!;
  const rect = v.layout().find((l) => l.index === hit.view)!.rect;
  let found: number[] = [];
  if (f.mesh && isPolyLevel(s.level)) {
    found = pickAt(seen(f)!, s.level, f.space, hit, view.camera, rect, polyOptions);
    // A double click on an edge takes its loop, as in Max.
    if (click && s.level === "edge" && found.length === 1) {
      const now = performance.now();
      if (lastClick && lastClick.edge === found[0] && now - lastClick.at < 400) {
        lastClick = null;
        found = [...loop(f.mesh, topologyOf(f.mesh), new Set(found))];
      } else lastClick = { at: now, edge: found[0]! };
    }
  } else {
    let best = -1;
    let bestD = 10;
    const screen = (p: THREE.Vector3) => {
      const q = p.clone().applyMatrix4(f.space).project(view.camera);
      return new THREE.Vector2(((q.x + 1) / 2) * rect.width, ((1 - q.y) / 2) * rect.height);
    };
    const at = new THREE.Vector2(hit.x, hit.y);
    const lines = HANDLERS[f.type]?.lines?.(f, s.level);
    if (lines)
      lines.forEach((points, k) => {
        const flat = points.map(screen);
        for (let i = 0; i + 1 < flat.length; i++) {
          const along = flat[i + 1]!.clone().sub(flat[i]!);
          const u = Math.min(1, Math.max(0, at.clone().sub(flat[i]!).dot(along) / (along.lengthSq() || 1)));
          const d = flat[i]!.clone().add(along.multiplyScalar(u)).distanceTo(at);
          if (d < bestD) [best, bestD] = [k, d];
        }
      });
    else
      partsAt(f, s.level).forEach((p, k) => {
        const d = screen(p).distanceTo(at);
        if (d < bestD) [best, bestD] = [k, d];
      });
    if (best >= 0) found = [best];
  }
  return found;
}

/** A region at a level picks what it takes (with Ctrl and Alt as a click); true when a level took it. */
export function regionSubObject(region: RegionSelect, event: PointerEvent): boolean {
  const s = subObject.value;
  if (!s) return false;
  const f = currentFrame();
  if (!isPolyLevel(s.level) && !partsAt(f, s.level).length) return true;
  const v = viewports.value;
  if (!f || !v) return true;
  const view = v.views[region.view]!;
  const rect = v.layout().find((l) => l.index === region.view)!.rect;
  view.update(rect.width / rect.height);
  let found: number[] = [];
  if (f.mesh && isPolyLevel(s.level)) found = regionAt(seen(f)!, s.level, f.space, region, view.camera, rect, polyOptions);
  else {
    const inside = (p: THREE.Vector3) => {
      const q = p.clone().applyMatrix4(f.space).project(view.camera);
      return q.z > -1 && q.z < 1 && region.contains(((q.x + 1) / 2) * rect.width, ((1 - q.y) / 2) * rect.height);
    };
    const lines = HANDLERS[f.type]?.lines?.(f, s.level);
    if (lines)
      lines.forEach((points, k) => {
        // Points every few pixels along it: a straight segment is two ends, and a region can cross its middle.
        const screen = points.map((p) => {
          const q = p.clone().applyMatrix4(f.space).project(view.camera);
          return q.z > -1 && q.z < 1 ? new THREE.Vector2(((q.x + 1) / 2) * rect.width, ((1 - q.y) / 2) * rect.height) : null;
        });
        let any = false;
        let all = true;
        for (let i = 0; i + 1 < screen.length && (region.window ? all : !any); i++) {
          const [a, b] = [screen[i], screen[i + 1]];
          // Partly behind the camera: not wholly inside.
          if (!a || !b) {
            all = false;
            continue;
          }
          const hits = segmentInRegion(a, b, rect.width, rect.height, region.contains, region.window);
          any ||= hits.any;
          all &&= hits.all;
        }
        if (region.window ? any && all : any) found.push(k);
      });
    else partsAt(f, s.level, true).forEach((p, k) => inside(p) && found.push(k));
  }
  applyPick(found, event);
  return true;
}

let gizmoOverride: (() => THREE.Object3D | null) | null = null;
export const setGizmoOverride = (give: () => THREE.Object3D | null) => (gizmoOverride = give);

let dragStart: {
  proxy: THREE.Matrix4;
  /** The row as the drag began (its params copied): a modifier family's drag works from it. */
  frame: Frame;
  positions: number[];
  /** The mesh the drag moves, as it was: what its exact surfaces are carried from. */
  mesh: PolyMesh | null;
  weights: Float32Array | null;
  /** An Edit Poly's steps before the drag: the drag's move is one more. */
  steps: PolyEditStep[];
} | null = null;
let editing = false;
/**
 * What a Shift+drag does with the operations (poly/ops.ts registers it, so this module doesn't import
 * the operations): Extrude or Clone Edges made flat at the start, Smart Extrude run per frame.
 */
export interface PolyDrag {
  shiftDragStart(): boolean;
  smartExtrudeTo(height: number): void;
  smartExtrudeFinish(): void;
  smartExtrudeEnd(): void;
}
let polyDrag: PolyDrag | null = null;
export const setPolyDrag = (handlers: PolyDrag) => (polyDrag = handlers);
/** More to draw at a level (Cut's line, from poly/modes.ts), each asked on every redraw. */
const overlayAddons: (() => THREE.Object3D[])[] = [];
export const addOverlay = (draw: () => THREE.Object3D[]) => overlayAddons.push(draw);

/** A Shift+drag on polygons with Smart Extrude: the drag sets its height, along the polygons' normal (object space). */
let smartNormal: THREE.Vector3 | null = null;
// Whether Shift was down when the drag began: with Move on polygons it extrudes them, on border edges it copies them (Max).
let shiftPress = false;
let ctrlPress = false;
window.addEventListener(
  "pointerdown",
  (e) => {
    shiftPress = e.shiftKey;
    ctrlPress = e.ctrlKey || e.metaKey;
  },
  { capture: true },
);
/** A Shift+drag at a spline level, and the drag's last change, to pick the copies once it ends. */
let splineShift = false;
let lastChange: THREE.Matrix4 | null = null;

/** At an editable level, the gizmo goes on what is picked (the centre, the gizmo, points, vertices); true when a level is in use. */
export function attachSubObjectGizmo(): boolean {
  const s = subObject.value;
  const v = viewports.value;
  if (!s || !v) return false;
  // A mode's own object takes the gizmo (Slice Plane's plane).
  const over = gizmoOverride?.();
  if (over) {
    v.setTransform(tool.value === "rotate" ? "rotate" : "translate", over);
    return true;
  }
  // Mid-drag the gizmo stays where the drag has it: every write re-runs this (studio.ts attaches the
  // gizmo after each change), and re-placing it would restart the drag from here, so a rotation or
  // scale would compound frame on frame.
  if (editing) return true;
  const f = currentFrame();
  let mode = tool.value === "select" ? null : tool.value;
  const level = f && SUB_LEVELS[f.type]?.find((l) => l.id === s.level);
  // An Edit Poly records a move as a step: until the engine has the step, its levels pick but don't move.
  const still = f?.type === "editpoly" && !canRun("move", "vertex");
  if (!f || !mode || !level?.editable || still) {
    v.setTransform(null, null);
    return true;
  }
  let at: THREE.Vector3 | null = null;
  // Max's axes in the coordinate system in use (the poly levels' Local turns to the parts, below).
  let turn = frameFor(null);
  if (f.mesh && isPolyLevel(s.level)) {
    if (pickedPoints.value.size) {
      turn = levelFrame(f, s.level);
      const points = [...verticesOf(f.mesh, s.level, pickedPoints.value)].map((i) => vertexAt(seen(f)!, i));
      if (points.length) at = points.reduce((a, p) => a.add(p), new THREE.Vector3()).divideScalar(points.length);
    }
  } else {
    const placed = HANDLERS[f.type]?.gizmo(f, s.level, mode as GizmoMode, pickedPoints.value);
    if (placed) {
      at = placed.at;
      mode = placed.mode;
      if (placed.turn) turn = placed.turn;
    }
  }
  if (!at) {
    v.setTransform(null, null);
    return true;
  }
  proxy.position.copy(at.applyMatrix4(f.space));
  proxy.quaternion.copy(turn);
  proxy.scale.set(1, 1, 1);
  proxy.updateMatrixWorld(true);
  v.setTransform(mode, proxy);
  dragStart = {
    proxy: proxy.matrixWorld.clone(),
    frame: { ...f, params: structuredClone(f.params), min: f.min.clone(), max: f.max.clone(), gizmo: f.gizmo.clone() },
    positions: f.mesh ? [...f.mesh.positions] : [],
    mesh: f.mesh ? { ...f.mesh } : null,
    weights: f.mesh && isPolyLevel(s.level) ? weightsFor(f, s.level) : null,
    steps: structuredClone(stepsOf(f.params)),
  };
  return true;
}

/** An Editable Poly's exact surfaces after a drag moved its vertices: once, as the drag ends and inside its step. */
function carryMarks(): void {
  const s = subObject.value;
  const base = dragStart && s?.modifier === "base" ? model.doc.objects[dragStart.frame.object]?.base : undefined;
  const before = dragStart?.mesh;
  if (base?.kind !== "poly" || !before || !base.mesh.surfaces || marksOf(base.mesh) || base.mesh.polygons !== before.polygons) return;
  let marks: SurfaceMarks | undefined;
  try {
    marks = marksAfterMove(before, base.mesh.positions);
  } catch (error) {
    // The move stands without them: an engine that fails here mustn't leave the drag's step open.
    console.warn("The exact surfaces were dropped after a move", error);
  }
  model.set(`object:${dragStart!.frame.object}/base/mesh/surfaces`, marks);
}

/** The gizmo moved what is picked: the change goes into the modifier or the mesh, one undo step per drag. True when a level is in use. */
export function followSubObject(phase: "change" | "end"): boolean {
  const s = subObject.value;
  if (!s) return false;
  if (gizmoOverride?.()) {
    drawGizmo();
    return true;
  }
  // The end comes first: the step closes even when the object went away mid-drag (a peer deleted it).
  if (phase === "end") {
    if (smartNormal) polyDrag?.smartExtrudeFinish();
    if (!splineShift) dragNote.value = "";
    if (editing) {
      carryMarks();
      model.commit();
    }
    editing = false;
    if (splineShift && lastChange && dragStart?.frame.shape) {
      const now = currentFrame();
      if (now?.shape) setPicked(picksAfterCopy(dragStart.frame.shape, now.shape, s.level, pickedPoints.value, lastChange));
    }
    splineShift = false;
    lastChange = null;
    smartNormal = null;
    polyDrag?.smartExtrudeEnd();
    attachSubObjectGizmo();
    return true;
  }
  let f = currentFrame();
  if (!f) return true;
  const controls = viewports.value?.gizmo.controls;
  if (controls?.mode === "translate") snapProxy(proxy, controls.axis, f.shape && isSplineLevel(s.level) ? { own: fixedKnots(f, s.level, pickedPoints.value) } : { moving: movedNow(f) });
  proxy.updateMatrixWorld(true);
  if (!dragStart) return true;
  if (!editing) {
    if (model.inProgress && !model.session) return true;
    const shifting = shiftPress && controls?.mode === "translate" && f.mesh && (s.level === "polygon" || s.level === "border" || s.level === "edge");
    splineShift = shiftPress && controls?.mode === "translate" && !!f.shape && isSplineLevel(s.level);
    const splineLabel = ctrlPress || s.level === "spline" ? "Copy" : s.level === "segment" ? "Extrude Segments" : "Extrude Vertices";
    model.begin(splineShift ? splineLabel : shifting ? (s.level === "polygon" ? "Extrude" : "Clone Edges") : (HANDLERS[f.type]?.dragLabel?.(s.level) ?? `Move ${POLY_LEVEL_LIST.find((l) => l.id === s.level)?.label ?? "Sub-objects"}`));
    editing = true;
    // With Smart Extrude the drag sets the extrusion's height (pushed in, it cuts into the mesh, as Max 2021 on does).
    if (shifting && s.level === "polygon" && canRun("smartExtrude", "polygon") && f.mesh) smartNormal = averageNormal(f.mesh, pickedPoints.value);
    // Otherwise the extrusion or the copies are made flat where the parts are; the drag then moves them.
    else if (shifting && polyDrag?.shiftDragStart()) {
      const now = currentFrame();
      if (now?.mesh) {
        f = now;
        dragStart = { ...dragStart, positions: [...now.mesh.positions], mesh: { ...now.mesh }, weights: null, steps: structuredClone(stepsOf(now.params)) };
      }
    }
  }
  // The drag in the world, as a change in object space.
  const toObject = f.space.clone().invert();
  const change = toObject.clone().multiply(proxy.matrixWorld).multiply(dragStart.proxy.clone().invert()).multiply(f.space);
  const path = f.type === "spline" ? `object:${f.object}/base` : `modifier:${s.modifier}/params`;
  if (smartNormal) {
    polyDrag?.smartExtrudeTo(new THREE.Vector3().setFromMatrixPosition(change).dot(smartNormal));
    return true;
  }
  if (!(f.mesh && isPolyLevel(s.level))) {
    lastChange = change;
    HANDLERS[f.type]?.apply(dragStart.frame, s.level, change, pickedPoints.value, (key, value) => model.set(`${path}/${key}`, value as never), { shift: splineShift, ctrl: ctrlPress });
  } else if (f.mesh && isPolyLevel(s.level)) {
    const positions = [...dragStart.positions];
    const p = new THREE.Vector3();
    const q = new THREE.Vector3();
    const weights = dragStart.weights;
    if (weights) {
      // Soft selection: each vertex goes its weight's share of the way the picked ones go.
      for (let i = 0; i < weights.length; i++) {
        const w = weights[i]!;
        if (w <= 0) continue;
        p.fromArray(dragStart.positions, 3 * i);
        q.copy(p).applyMatrix4(change);
        p.lerp(q, w).toArray(positions, 3 * i);
      }
    } else
      for (const i of verticesOf(f.mesh, s.level, pickedPoints.value)) {
        p.fromArray(dragStart.positions, 3 * i).applyMatrix4(change).toArray(positions, 3 * i);
      }
    if (f.modifier === "base") model.set(`object:${f.object}/base/mesh/positions`, positions);
    else {
      // An Edit Poly: the move as one more step, each moved vertex with its offset.
      // One move after another is one step (the vertices' offsets added), so dragging doesn't pile up steps to replay.
      const last = dragStart.steps.at(-1);
      const merge = last?.op === "move" ? last : null;
      const moved = new Map<number, number[]>();
      if (merge) (merge.selection as number[]).forEach((v, k) => moved.set(v, (merge.offsets as number[]).slice(3 * k, 3 * k + 3)));
      for (let i = 0; i < positions.length / 3; i++) {
        const d = [0, 1, 2].map((k) => positions[3 * i + k]! - dragStart!.positions[3 * i + k]!);
        if (d.every((x) => x === 0)) continue;
        const was = moved.get(i) ?? [0, 0, 0];
        moved.set(i, was.map((x, k) => x + d[k]!));
      }
      const selection = [...moved.keys()];
      const offsets = selection.flatMap((v) => moved.get(v)!);
      model.set(`${path}/ops`, [...(merge ? dragStart.steps.slice(0, -1) : dragStart.steps), { op: "move", level: "vertex", selection, offsets }]);
    }
  }
  return true;
}

/**
 * The gizmo's axes at a level of picked parts, for the coordinate system in use. Local, at a poly
 * level, is Max's: Z along the picked parts' normal (the polygons using them, averaged), X across it.
 */
function levelFrame(f: Frame, level: SubLevel): THREE.Quaternion {
  if (coordSystem.value !== "local" || !f.mesh || !isPolyLevel(level)) return frameFor(null);
  const t = topologyOf(f.mesh);
  // Z: polygons and elements, their own normal; a border, the plane of its rim; edges, the polygons
  // on them; vertices, the polygons around them. (Not every polygon touching the parts: those on
  // other planes around a hole would tip a border's gizmo.)
  const polygons =
    level === "polygon" || level === "element"
      ? pickedPoints.value
      : level === "edge"
        ? new Set([...pickedPoints.value].flatMap((e) => t.edgePolygons[e] ?? []))
        : new Set([...verticesOf(f.mesh, level, pickedPoints.value)].flatMap((v) => t.vertexPolygons[v] ?? []));
  const rim = level === "border" ? rimNormal(f.mesh, t, pickedPoints.value) : null;
  const z = (rim ?? averageNormal(f.mesh, polygons)).transformDirection(f.space);
  // X: an edge's direction when one edge is picked, else across the normal from the world's up.
  const edge = (level === "edge" || level === "border") && pickedPoints.value.size === 1 ? t.edges[[...pickedPoints.value][0]!] : undefined;
  let x = edge ? vertexAt(f.mesh, edge[1]).applyMatrix4(f.space).sub(vertexAt(f.mesh, edge[0]).applyMatrix4(f.space)) : new THREE.Vector3(0, 1, 0).cross(z);
  if (x.lengthSq() < 1e-10) x = new THREE.Vector3(1, 0, 0).cross(z);
  x.sub(z.clone().multiplyScalar(x.dot(z))).normalize();
  const y = z.clone().cross(x);
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
}

/**
 * A border's plane, out of the surface: Newell's normal of its rim, each open edge taken the other
 * way from how its one polygon runs it (as a cap over the hole would run it). Null with no area.
 */
function rimNormal(mesh: PolyMesh, t: ReturnType<typeof topologyOf>, edges: Set<number>): THREE.Vector3 | null {
  const n = new THREE.Vector3();
  for (const e of edges) {
    const [a0, b0] = t.edges[e] ?? [];
    const poly = mesh.polygons[t.edgePolygons[e]?.[0] ?? -1];
    if (a0 === undefined || b0 === undefined || !poly) continue;
    const runs = poly[(poly.indexOf(a0) + 1) % poly.length] === b0;
    const [a, b] = runs ? [vertexAt(mesh, b0), vertexAt(mesh, a0)] : [vertexAt(mesh, a0), vertexAt(mesh, b0)];
    n.x += (a.y - b.y) * (a.z + b.z);
    n.y += (a.z - b.z) * (a.x + b.x);
    n.z += (a.x - b.x) * (a.y + b.y);
  }
  return n.lengthSq() > 1e-12 ? n.normalize() : null;
}

/** The picked polygons' average normal, in object space (Newell's, area-weighted). */
function averageNormal(mesh: PolyMesh, picked: Set<number>): THREE.Vector3 {
  const n = new THREE.Vector3();
  for (const p of picked) {
    const poly = mesh.polygons[p] ?? [];
    for (let k = 0; k < poly.length; k++) {
      const a = vertexAt(mesh, poly[k]!);
      const b = vertexAt(mesh, poly[(k + 1) % poly.length]!);
      n.x += (a.y - b.y) * (a.z + b.z);
      n.y += (a.z - b.z) * (a.x + b.x);
      n.z += (a.x - b.x) * (a.y + b.y);
    }
  }
  return n.lengthSq() ? n.normalize() : new THREE.Vector3(0, 0, 1);
}

/** While moving a poly's vertices, where the moving ones are now, in the world: snaps skip them. */
function movedNow(f: Frame): THREE.Vector3[] {
  const s = subObject.value;
  if (!f.mesh || !s || !isPolyLevel(s.level)) return [];
  return [...verticesOf(f.mesh, s.level, pickedPoints.value)].map((i) => vertexAt(seen(f)!, i).applyMatrix4(f.space));
}

/**
 * Enters a level (or leaves it, given the one in use). With `convert`, the selection at the level
 * in use is carried over (Max's Ctrl+click on a level: what touches it; with Shift too, what it encloses).
 */
export function setSubObject(node: Id, modifier: Id | "base", level: SubLevel, convert: "touching" | "enclosed" | null = null): void {
  // A level belongs to its row: entering one under another modifier selects that row first, as Max does.
  const owner = model.doc.nodes[node]?.object;
  const modifiers = owner ? (model.doc.objects[owner]?.modifiers ?? []) : [];
  const rowIndex = modifier === "base" ? modifiers.length : modifiers.length - 1 - modifiers.indexOf(modifier);
  if (owner && rowIndex >= 0 && (selectedRow.value.get(node) ?? 0) !== rowIndex) {
    // As stacks.ts' selectRow does (not imported: it loads studio.ts, which loads this module).
    selectedRow.value = new Map(selectedRow.value).set(node, rowIndex);
    if (!showEndResult.value) sceneView.refresh(owner);
    if (subObject.value?.modifier !== modifier) subObject.value = null;
  }
  const s = subObject.value;
  const f = currentFrame();
  if (convert && s && f?.mesh && isPolyLevel(s.level) && isPolyLevel(level) && s.modifier === modifier && s.level !== level) {
    const carried = convertSelection(f.mesh, topologyOf(f.mesh), s.level, level, pickedPoints.value, convert === "enclosed");
    subObject.value = { node, modifier, level };
    setPicked(carried);
    return;
  }
  subObject.value = s && s.modifier === modifier && s.level === level ? null : { node, modifier, level };
  const now = subObject.value;
  const object = model.doc.nodes[node]?.object;
  const row = currentFrame();
  if (row && selectionPath(row)) {
    // A poly row: its picks at the level from the document, and the level it is left at (what passes up).
    pickedPoints.value = now && isPolyLevel(now.level) ? storedPicks(row, now.level) : new Set();
    storeSelection(row, { level: now && isPolyLevel(now.level) ? now.level : null }, "Sub-object Level", `level:${selectionPath(row)}`);
    const soft = storedSelection(row)?.soft;
    if (soft) Object.assign(softSelection, soft);
  } else pickedPoints.value = now && object ? new Set(remembered.get(memoryKey(now, object)) ?? []) : new Set();
  // What was picked may name parts that are gone since (an operation at another level).
  const c = polyContext();
  if (c) {
    const count = countAt(c.mesh, c.t, c.level);
    if ([...pickedPoints.value].some((k) => k >= count)) pickedPoints.value = new Set([...pickedPoints.value].filter((k) => k < count));
  }
  const type = modifier === "base" ? "poly" : (model.doc.modifiers[modifier]?.type ?? "");
  if (now && tool.value === "select" && SUB_LEVELS[type]?.find((l) => l.id === level)?.editable && !isPolyLevel(level) && level !== "points" && !isSplineLevel(level)) tool.value = "translate";
  attachSubObjectGizmo();
}

/** Max's 1 to 5: the selected row's levels, in order (the same key again leaves the level). */
function levelKey(n: number) {
  const f = currentFrame();
  const level = f && SUB_LEVELS[f.type]?.[n - 1];
  if (f && level) setSubObject(f.node, f.modifier, level.id);
}

const lastLevel = new Map<string, SubLevel>();
/** Ctrl+B, Max's Sub-object Toggle: leaves the level, or goes back to the last one used on this row (the first, the first time). */
function toggleSubObject() {
  const s = subObject.value;
  if (s) {
    lastLevel.set(`${s.node}/${s.modifier}`, s.level);
    setSubObject(s.node, s.modifier, s.level);
    return;
  }
  const f = currentFrame();
  const levels = f && SUB_LEVELS[f.type];
  if (!f || !levels?.length) return;
  setSubObject(f.node, f.modifier, lastLevel.get(`${f.node}/${f.modifier}`) ?? levels[0]!.id);
}

/** The poly at the level in use, for the selection tools; null when no poly level is on. */
export function polyContext() {
  const s = subObject.value;
  const f = currentFrame();
  if (!s || !f?.mesh || !isPolyLevel(s.level)) return null;
  return { node: f.node, object: f.object, modifier: f.modifier, steps: stepsOf(f.params), mesh: f.mesh, t: topologyOf(f.mesh), level: s.level, space: f.space };
}

/** What is picked at the level in use, as a box in the world (Orbit Selected and Zoom Extents Selected turn about it); null with nothing picked. */
export function pickedBox(): THREE.Box3 | null {
  const s = subObject.value;
  const f = s && pickedPoints.value.size ? currentFrame() : null;
  if (!s || !f) return null;
  const points = f.mesh && isPolyLevel(s.level) ? [...verticesOf(f.mesh, s.level, pickedPoints.value)].map((i) => vertexAt(seen(f)!, i)) : [...pickedPoints.value].map((k) => partsAt(f, s.level)[k]).filter((p): p is THREE.Vector3 => !!p);
  if (!points.length) return null;
  return new THREE.Box3().setFromPoints(points.map((p) => p.applyMatrix4(f.space)));
}

/** The poly row selected with no level on (Edit Geometry at object level); null otherwise. */
export function polyRowContext() {
  const f = currentFrame();
  if (!f?.mesh || subObject.value) return null;
  return { node: f.node, object: f.object, modifier: f.modifier, steps: stepsOf(f.params), mesh: f.mesh, t: topologyOf(f.mesh), space: f.space };
}

/** Grow, Shrink, Loop and Ring at the level in use (Loop and Ring at Edge and Border). */
export function polySelect(kind: "grow" | "shrink" | "loop" | "ring"): void {
  const c = polyContext();
  if (!c) return;
  const sel = pickedPoints.value;
  if (kind === "grow") setPicked(grow(c.mesh, c.t, c.level, sel));
  else if (kind === "shrink") setPicked(shrink(c.mesh, c.t, c.level, sel));
  else if (c.level === "edge" || c.level === "border") setPicked(kind === "loop" ? loop(c.mesh, c.t, sel) : ring(c.mesh, c.t, sel));
}

/** Sets what is picked at the level in use (an operation's result). Without `store` the document isn't told: it has these picks already. */
export function setPolyPicked(level: PolyLevel, picked: number[], store = true): void {
  const s = subObject.value;
  if (!s) return;
  if (s.level !== level) subObject.value = { ...s, level };
  setPicked(new Set(picked), store);
}

/** Ctrl+A, Ctrl+D and Ctrl+I at a level act on its parts; false when no level is in use (they act on objects). */
export function subObjectSelect(kind: "all" | "none" | "invert"): boolean {
  const s = subObject.value;
  if (!s) return false;
  const f = currentFrame();
  if (!f) return true;
  const c = polyContext();
  if (c) setPicked(kind === "none" ? new Set() : kind === "all" ? allAt(c.mesh, c.t, c.level) : invertAt(c.mesh, c.t, c.level, pickedPoints.value));
  else if (s.level === "points" || isSplineLevel(s.level)) {
    const all = new Set(Object.keys(partsAt(f, s.level, true)).map(Number));
    setPicked(kind === "none" ? new Set() : kind === "all" ? all : new Set([...all].filter((k) => !pickedPoints.value.has(k))));
  }
  return true;
}

/** Whether a level with parts to pick is in use and none is picked. */
export function nothingPicked(): boolean {
  const s = subObject.value;
  return !!s && !pickedPoints.value.size && (isPolyLevel(s.level) || isSplineLevel(s.level) || s.level === "points");
}

/** How much is picked at the level in use, as Max's Selection rollout says it ("4 Polygons Selected"). */
export function pickedSummary(): string {
  const s = subObject.value;
  if (!s) return "";
  const n = pickedPoints.value.size;
  const noun = s.level === "points" ? "Control Point" : s.level === "element" ? "Polygon" : s.level === "border" ? "Edge" : (POLY_LEVEL_LIST.find((l) => l.id === s.level)?.label ?? "");
  if (!noun) return "";
  if (n === 1) return `${noun} ${[...pickedPoints.value][0]} Selected`;
  return `${n} ${noun === "Vertex" ? "Vertices" : `${noun}s`} Selected`;
}

/** Where the paint brush is over the mesh (world), for its ring. */
let brush: THREE.Vector3 | null = null;
function brushRing(at: THREE.Vector3) {
  const camera = viewports.value?.activeView?.camera;
  const turn = camera ? camera.quaternion : new THREE.Quaternion();
  const ring: THREE.Vector3[] = [];
  for (let k = 0; k < 48; k++)
    for (const j of [k, k + 1]) {
      const a = (j / 48) * Math.PI * 2;
      ring.push(new THREE.Vector3(Math.cos(a), Math.sin(a), 0).multiplyScalar(paintSettings.size).applyQuaternion(turn).add(at));
    }
  return line(ring, paintMode.value === "revert" ? 0x4f8df0 : ORANGE);
}

let softDrag: { y: number; from: number; moved: boolean } | null = null;
/**
 * Edit Soft Selection Mode and Paint Soft Selection as a pointer tool on the views (softEdit.ts):
 * while either is on it takes the left button; the middle button and Alt still navigate, and a right
 * click ends it, as in Max.
 */
const softTool: PointerTool = {
  cursor: "crosshair",
  down: (hit) => softHit("down", hit),
  move: (hit, pressed) => softHit(pressed ? "drag" : "hover", hit),
  up: (hit) => softHit("up", hit),
  cancel() {
    softEditStage.value = null;
    paintMode.value = null;
    brush = null;
    softDrag = null;
    drawGizmo();
  },
};

function softHit(phase: "down" | "drag" | "hover" | "up", hit: ToolHit) {
  const s = subObject.value;
  const f = currentFrame();
  if (!s || !f?.mesh || !isPolyLevel(s.level)) return;
  if (softEditStage.value) {
    const stage = softEditStage.value;
    if (phase === "down") softDrag = { y: hit.event.clientY, from: softSelection[stage], moved: false };
    else if (phase === "drag" && softDrag) {
      const dy = hit.event.clientY - softDrag.y;
      if (Math.abs(dy) > 2) softDrag.moved = true;
      editSoftValue(stage, softDrag.from, dy, hit.worldPerPixel);
    } else if (phase === "up" && softDrag) {
      // A click without a drag moves on: Falloff, Pinch, Bubble, Falloff again.
      if (!softDrag.moved) softEditStage.value = stage === "falloff" ? "pinch" : stage === "pinch" ? "bubble" : "falloff";
      softDrag = null;
    }
    return;
  }
  // Painting: a dab wherever the brush meets the mesh while the button is down; the ring follows the pointer.
  const at = surfaceAt(f.mesh, hit.ray.clone().applyMatrix4(f.space.clone().invert()));
  brush = at ? at.clone().applyMatrix4(f.space) : null;
  if (at && (phase === "down" || phase === "drag")) {
    softSelection.on = true;
    const key = `${f.object}/${f.modifier}`;
    // The first dab starts from the procedural weights, so painting extends them.
    const start = lockedWeights(key, f.mesh, s.level, pickedPoints.value) ? null : weightsFor(f, s.level);
    dab(key, f.mesh, f.space, at, start);
  }
  drawGizmo();
}

/** Follows the document, the selection and the stack row, and registers the level keys; studio.ts calls it once it has loaded (the two import each other). */
export function initSubObjects(): void {
  setSubObjectGizmo(attachSubObjectGizmo);
  watch([docVersion, selected, selectedRow, sharedGizmo, subObject, pickedPoints, () => ({ ...softSelection }), paintedVersion, shadedFaces, editPreview, showEndResult], () => drawGizmo());
  // The soft-selection tool is on the views while either mode is.
  watch([softEditStage, paintMode], ([edit, paint]) => {
    const v = viewports.value;
    if (!v) return;
    if (edit || paint) v.pushTool(softTool);
    else v.removeTool(softTool);
  });
  // A new document (opened, or a room's resync) drops a drag in progress with it.
  model.onChange((_changes, cause) => {
    // The note on a drag is about that drag: an undo, a redo or another's edit leaves it behind.
    if (cause !== "edit" && cause !== "animate") dragNote.value = "";
    if (cause !== "load") return;
    editing = false;
    smartNormal = null;
    softDrag = null;
  });
  // Leaving the level ends the modes.
  watch(subObject, (s, was) => {
    if (s?.node !== was?.node || s?.level !== was?.level) dragNote.value = "";
    if (s && isPolyLevel(s.level)) return;
    softEditStage.value = null;
    paintMode.value = null;
    brush = null;
  });
  watch([selected, selectedRow], () => {
    const s = subObject.value;
    if (s && (selected.value[0] !== s.node || currentFrame()?.modifier !== s.modifier)) subObject.value = null;
  });
  // Undo and redo (and someone else in a shared room) change a poly row's picks in the document: the level follows.
  watch(docVersion, () => {
    const s = subObject.value;
    const f = s && isPolyLevel(s.level) ? currentFrame() : null;
    if (!s || !f || !isPolyLevel(s.level) || !selectionPath(f) || model.session || editing) return;
    const stored = storedPicks(f, s.level);
    const same = stored.size === pickedPoints.value.size && [...stored].every((k) => pickedPoints.value.has(k));
    if (!same) {
      pickedPoints.value = stored;
      attachSubObjectGizmo();
    }
  });
  // The Soft Selection settings are the row's too (they shape what passes up), one undo step per change of a setting.
  watch(
    () => ({ ...softSelection }),
    (soft) => {
      const f = subObject.value ? currentFrame() : null;
      if (f && selectionPath(f) && !editing && !model.inProgress) storeSelection(f, { soft }, "Soft Selection", `soft:${selectionPath(f)}`);
    },
  );
  // A level's picks name parts by index: when the parts change (an operation, undo), drop picks past the end.
  watch(docVersion, () => {
    const s = subObject.value;
    if (s && isSplineLevel(s.level) && !editing) {
      const parts = partsAt(currentFrame(), s.level);
      if ([...pickedPoints.value].some((k) => !parts[k])) pickedPoints.value = new Set([...pickedPoints.value].filter((k) => parts[k]));
      return;
    }
    const c = polyContext();
    if (!c) return;
    const count = c.level === "vertex" ? c.mesh.positions.length / 3 : c.level === "edge" || c.level === "border" ? c.t.edges.length : c.mesh.polygons.length;
    if ([...pickedPoints.value].some((k) => k >= count)) pickedPoints.value = new Set([...pickedPoints.value].filter((k) => k < count));
  });
  for (const n of [1, 2, 3, 4, 5]) actions.register(`subObject.level${n}`, () => levelKey(n));
  actions.register("subObject.toggle", toggleSubObject);
  actions.register("poly.grow", () => polySelect("grow"));
  actions.register("poly.shrink", () => polySelect("shrink"));
  actions.register("poly.loop", () => polySelect("loop"));
  actions.register("poly.ring", () => polySelect("ring"));
  actions.register("poly.ignoreBackfacing", () => (polyOptions.ignoreBackfacing = !polyOptions.ignoreBackfacing));
  actions.register("poly.softSelection", () => (softSelection.on = !softSelection.on));
  actions.register("poly.editSoftSelection", () => {
    if (!polyContext()) return;
    paintMode.value = null;
    softSelection.on = true;
    softEditStage.value = softEditStage.value ? null : "falloff";
  });
}
