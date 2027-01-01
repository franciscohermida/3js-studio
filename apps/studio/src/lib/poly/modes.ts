// The Editable Poly buttons that put Max into a mode of clicks in the views, each running an
// open-formats operation (its shape agreed with open-formats) once the clicks say where:
//
// - Target Weld (vertex, edge): click a part, then the one to weld it to; the mode stays on.
// - Insert Vertex (edge: where the click falls along the edge; polygon: the point clicked).
// - Cut: click points across the surface, each segment cut as it is clicked, as Max does; a right click ends.
// - Swift Loop: a click on an edge connects the ring around it: a new loop of edges, at the ring's middle.
// - Slice Plane: a plane to place with Move and Rotate; Slice cuts along it, and the plane stays for the next.
// - QuickSlice: two clicks in a view make a plane through both, edge on to the view; it slices
//   what is picked (the whole mesh with nothing picked). The mode stays on.
// - Hinge From Edge's pick: a click on an edge sets the caddy's hinge.
// - Attach: click another object; its mesh joins this one, placed where it was, and its node goes.
//
// A right click ends a mode, as in Max. A button is live only once the engine lists its operation.
import * as THREE from "three";
import type { PointerTool, ToolHit } from "@3js-studio/viewport";
import { computed, ref, watch } from "vue";

import { deleteNodes, model, sceneView, viewports, world } from "../studio.ts";
import { line } from "../levels/index.ts";
import { addOverlay, attachSubObjectGizmo, drawGizmo, pickedPoints, polyContext, polyRowContext, setGizmoOverride, setPolyPicked } from "../subobjects.ts";
import { endDragMode } from "../dragMode.ts";
import { cancelPicking, pickingTarget, pickPrompt } from "../picking.ts";
import { toggleOpDrag } from "./drags.ts";
import { marksPlaced, pickAt, vertexAt } from "./editPoly.ts";
import { fromBytes, ring, toBytes } from "@3js-studio/poly";
import { caddy, canRun, preview, runOperation, setModeHooks } from "./ops.ts";
import { surfaceAt } from "./softEdit.ts";

export type ClickModeKind = "targetWeld" | "insertVertex" | "cut" | "quickSlice" | "hingePick" | "swiftLoop" | "slicePlane";
type Vec3 = [number, number, number];

/** The mode in use, with what its clicks have gathered so far. */
export const clickMode = ref<{ kind: ClickModeKind; first?: number; points: { polygon: number; point: Vec3 }[]; last?: ToolHit; rubber?: Vec3; slice?: { origin: THREE.Vector3; direction: THREE.Vector3 } } | null>(null);

const LABELS: Record<ClickModeKind, string> = { targetWeld: "Target Weld", insertVertex: "Insert Vertex", cut: "Cut", quickSlice: "QuickSlice", hingePick: "Pick Hinge", swiftLoop: "Swift Loop", slicePlane: "Slice Plane" };
const OPS: Record<ClickModeKind, string> = { targetWeld: "targetWeld", insertVertex: "insertVertex", cut: "cut", quickSlice: "slice", hingePick: "hinge", swiftLoop: "swiftLoop", slicePlane: "slicePlane" };

/** What the status bar says while a mode is on. */
export const modePrompt = computed(() => {
  const m = clickMode.value;
  if (!m) return "";
  if (m.kind === "targetWeld") return m.first === undefined ? "Target Weld: click the part to weld; right-click to stop." : "Target Weld: click the part to weld it to.";
  if (m.kind === "insertVertex") return "Insert Vertex: click where the new vertex goes; right-click to stop.";
  if (m.kind === "cut") return "Cut: click points across the surface; right-click stops.";
  if (m.kind === "swiftLoop") return "Swift Loop: click an edge; right-click stops.";
  if (m.kind === "slicePlane") return "Slice Plane: place the plane with Move and Rotate, then press Slice.";
  if (m.kind === "quickSlice") return m.slice ? "QuickSlice: click the slice line's other end." : "QuickSlice: click where the slice line starts; right-click to stop.";
  return "Hinge From Edge: click the edge to hinge on.";
});

export const modeLabel = (kind: ClickModeKind) => LABELS[kind];
/** Whether a mode can start at the level in use (the engine runs its operation there). */
export const modeReady = (kind: ClickModeKind) => {
  const c = contextFor(kind);
  return !!c && canRun(OPS[kind], c.level);
};
/** The level in use, or for Cut and QuickSlice the whole object when no level is on, as in Max. */
function contextFor(kind: ClickModeKind) {
  const c = polyContext();
  if (c) return c;
  const r = kind === "cut" || kind === "quickSlice" ? polyRowContext() : null;
  return r ? { ...r, level: "polygon" as const } : null;
}

/** Turns a mode on (or off, when it is the one on). */
export function toggleClickMode(kind: ClickModeKind): void {
  if (clickMode.value?.kind === kind) return void endClickMode(false);
  if (!modeReady(kind)) return;
  endDragMode();
  clickMode.value = { kind, points: [] };
  if (kind === "slicePlane") placeSlicePlane();
}

/** Ends the mode in use (Cut has cut as it went). True when one was on. */
export function endClickMode(_cancel = false): boolean {
  const m = clickMode.value;
  if (!m) return false;
  clickMode.value = null;
  if (m.kind === "slicePlane") attachSubObjectGizmo();
  drawGizmo();
  return true;
}

function viewOf(hit: ToolHit) {
  const v = viewports.value;
  const rect = v?.layout().find((l) => l.index === hit.view)?.rect;
  if (!v || !rect) return null;
  return { hit, camera: v.views[hit.view]!.camera, rect };
}

/** The modes as a pointer tool on the views: a click goes to the mode in use; a right click ends it (Cut cuts first). */
const modeTool: PointerTool = {
  cursor: "crosshair",
  down: (hit) => void modeClick(hit),
  move(hit) {
    // Cut's line follows the pointer from the last point.
    const m = clickMode.value;
    const c = m?.kind === "cut" && m.last ? contextFor(m.kind) : null;
    if (!m || !c) return;
    const on = surfaceAt(c.mesh, hit.ray.clone().applyMatrix4(c.space.clone().invert()));
    m.rubber = on?.toArray() as Vec3 | undefined;
    drawGizmo();
  },
  cancel: () => void endClickMode(),
};

/** A click while a mode is on; true when the mode took it. */
function modeClick(clicked: ToolHit): boolean {
  const m = clickMode.value;
  const c = m ? contextFor(m.kind) : null;
  if (!m || !c) return false;
  const at = viewOf(clicked);
  if (!at) return true;
  const { hit, camera, rect } = at;
  const toObject = c.space.clone().invert();
  const surface = () => surfaceAt(c.mesh, hit.ray.clone().applyMatrix4(toObject));
  const polygonUnder = () => pickAt(c.mesh, "polygon", c.space, hit, camera, rect)[0];

  if (m.kind === "targetWeld") {
    const found = pickAt(c.mesh, c.level === "edge" ? "edge" : "vertex", c.space, hit, camera, rect)[0];
    if (found === undefined) return true;
    if (m.first === undefined || m.first === found) {
      m.first = found;
      setPolyPicked(c.level, [found]);
    } else {
      setPolyPicked(c.level, [m.first]);
      runOperation("targetWeld", "Target Weld", { target: found });
      m.first = undefined;
    }
    return true;
  }
  if (m.kind === "insertVertex") {
    if (c.level === "edge" || c.level === "border") {
      const e = pickAt(c.mesh, "edge", c.space, hit, camera, rect)[0];
      const ends = e === undefined ? undefined : c.t.edges[e];
      if (e === undefined || !ends) return true;
      // Where the click's ray passes nearest the edge, as a fraction from the edge's first vertex (in 3D, so it holds in perspective).
      const a = vertexAt(c.mesh, ends[0]);
      const b = vertexAt(c.mesh, ends[1]);
      const on = new THREE.Vector3();
      hit.ray.clone().applyMatrix4(toObject).distanceSqToSegment(a, b, undefined, on);
      const t = Math.min(1, Math.max(0, on.distanceTo(a) / Math.max(a.distanceTo(b), 1e-9)));
      setPolyPicked(c.level, [e]);
      // The engine leaves the new vertex picked at Vertex; the mode stays at this level, as Max's does.
      if (runOperation("insertVertex", "Insert Vertex", { t })) setPolyPicked(c.level, [e]);
    } else {
      const p = polygonUnder();
      const point = surface();
      if (p === undefined || !point) return true;
      setPolyPicked(c.level, [p]);
      if (runOperation("insertVertex", "Insert Vertex", { point: point.toArray() })) setPolyPicked(c.level, [p]);
    }
    return true;
  }
  if (m.kind === "cut") {
    const point = surface();
    if (polygonUnder() === undefined || !point) return true;
    const from = m.points.at(-1);
    if (from && m.last) {
      // The polygons are numbered anew by every cut: both ends are found again on the mesh as it stands.
      const start = pickAt(c.mesh, "polygon", c.space, m.last, camera, rect)[0];
      if (start !== undefined) runOperation("cut", "Cut", { points: [{ polygon: start, point: from.point }, { polygon: polygonUnder()!, point: point.toArray() }] });
    }
    m.points = [{ polygon: 0, point: point.toArray() as Vec3 }];
    m.last = clicked;
    return true;
  }
  if (m.kind === "swiftLoop") {
    const e = pickAt(c.mesh, "edge", c.space, hit, camera, rect)[0];
    if (e === undefined) return true;
    setPolyPicked("edge", [...ring(c.mesh, c.t, new Set([e]))]);
    runOperation("connect", "Swift Loop", { segments: 1, pinch: 0, slide: 0 });
    return true;
  }
  if (m.kind === "quickSlice") {
    if (!m.slice) {
      m.slice = { origin: hit.ray.origin.clone(), direction: hit.ray.direction.clone() };
      return true;
    }
    // The plane holding both clicks' rays: through the eye in perspective, along the view in an axis view.
    const first = m.slice;
    m.slice = undefined;
    const perspective = (camera as THREE.PerspectiveCamera).isPerspectiveCamera;
    const normal = perspective ? first.direction.clone().cross(hit.ray.direction) : hit.ray.origin.clone().sub(first.origin).cross(hit.ray.direction);
    if (normal.lengthSq() < 1e-12) return true;
    const point = first.origin.clone().applyMatrix4(toObject);
    const inObject = normal.applyMatrix3(new THREE.Matrix3().getNormalMatrix(toObject)).normalize();
    // With nothing picked at Polygon or Element the whole mesh is sliced, as Max does.
    const atLevel = !!polyContext();
    const all = (c.level === "polygon" || c.level === "element") && !pickedPoints.value.size ? { selection: c.mesh.polygons.map((_, k) => k) } : {};
    if (runOperation("slice", "QuickSlice", { ...all, plane: { point: point.toArray(), normal: inObject.toArray() } }) && "selection" in all && atLevel) setPolyPicked(c.level, []);
    return true;
  }
  // Hinge From Edge: the caddy's hinge, then its preview again.
  const e = pickAt(c.mesh, "edge", c.space, hit, camera, rect)[0];
  if (e !== undefined && caddy.value?.op.op === "hinge") {
    caddy.value.settings.hinge = e;
    preview();
  }
  clickMode.value = null;
  return true;
}

/** Hooks the modes into the operations' buttons and the level's drawing; studio.ts calls it once it has loaded. */
export function registerModes(): void {
  watch(clickMode, (m) => {
    const v = viewports.value;
    if (!v) return;
    // Slice Plane moves its plane with the gizmo; clicks stay with the level.
    if (m && m.kind !== "slicePlane") v.pushTool(modeTool);
    else v.removeTool(modeTool);
  });
  setModeHooks({
    start: (mode) => (mode === "attach" ? startAttach() : toggleClickMode(mode)),
    drag(op) {
      endClickMode();
      cancelPicking();
      toggleOpDrag(op);
    },
    end() {
      endClickMode(true);
      endDragMode();
    },
  });
  world.add(slicePlane);
  setGizmoOverride(() => (clickMode.value?.kind === "slicePlane" ? slicePlane : null));
  addOverlay(() => {
    const points = cutLine();
    return points.length ? [line(points, 0xf0d35e)] : [];
  });
  addOverlay(() => {
    if (clickMode.value?.kind !== "slicePlane") return [];
    const r = sliceSize;
    slicePlane.updateMatrixWorld(true);
    const c = [[-r, -r], [r, -r], [r, r], [-r, r]].map(([x, y]) => new THREE.Vector3(x, y, 0).applyMatrix4(slicePlane.matrixWorld));
    return [line(c.flatMap((p, k) => [p, c[(k + 1) % 4]!]), 0xf0d35e)];
  });
}

/** Cut's line from its last point to the pointer, in the world, for drawing. */
export function cutLine(): THREE.Vector3[] {
  const m = clickMode.value;
  const c = m ? contextFor(m.kind) : null;
  const from = m?.points.at(-1);
  if (m?.kind !== "cut" || !c || !from || !m.rubber) return [];
  return [new THREE.Vector3(...from.point).applyMatrix4(c.space), new THREE.Vector3(...m.rubber).applyMatrix4(c.space)];
}

// Slice Plane: the plane the gizmo holds, in the world; its Z is the plane's normal.
const slicePlane = new THREE.Object3D();
slicePlane.name = "slice plane";
let sliceSize = 50;

/** Puts the plane through the mesh's middle, level, its size to match. Max's Reset Plane. */
export function placeSlicePlane(): void {
  const c = polyContext();
  if (!c) return;
  const box = new THREE.Box3();
  for (let i = 0; i < c.mesh.positions.length / 3; i++) box.expandByPoint(vertexAt(c.mesh, i).applyMatrix4(c.space));
  box.getCenter(slicePlane.position);
  slicePlane.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 1, 0));
  sliceSize = Math.max(box.getSize(new THREE.Vector3()).length() * 0.6, 1);
  slicePlane.updateMatrixWorld(true);
  attachSubObjectGizmo();
  drawGizmo();
}

/** Max's Slice: cuts along the plane where it stands; what is picked at Polygon, else the whole mesh. */
export function sliceNow(): void {
  const c = polyContext();
  if (!c) return;
  slicePlane.updateMatrixWorld(true);
  const toObject = c.space.clone().invert();
  const point = new THREE.Vector3().setFromMatrixPosition(slicePlane.matrixWorld).applyMatrix4(toObject);
  const normal = new THREE.Vector3(0, 0, 1).transformDirection(slicePlane.matrixWorld).applyMatrix3(new THREE.Matrix3().getNormalMatrix(toObject)).normalize();
  const all = (c.level === "polygon" || c.level === "element") && !pickedPoints.value.size ? { selection: c.mesh.polygons.map((_, k) => k) } : {};
  if (runOperation("slice", "Slice", { ...all, plane: { point: point.toArray(), normal: normal.toArray() } }) && "selection" in all) setPolyPicked(c.level, []);
  attachSubObjectGizmo();
}

/**
 * Attach (Edit Geometry): click another object; its mesh, as its stack leaves it, joins this one
 * where it stands (moved into this object's space), as one step, and its node is deleted, as Max does.
 */
export function startAttach(): void {
  const c = polyContext();
  if (!c || !canRun("attach", c.level)) return;
  endDragMode();
  pickPrompt.value = "Attach: click the object to attach (right click or Esc to stop)";
  pickingTarget.value = (id) => {
    pickingTarget.value = null;
    pickPrompt.value = "";
    const node = id ? model.doc.nodes[id] : undefined;
    const object = node?.object;
    const stack = object ? sceneView.stackOf(object) : undefined;
    const theirs = id ? sceneView.groupOf(id)?.children[0] : undefined;
    if (!id || !node || !object || !stack || !theirs || node.id === c.node) return;
    theirs.updateMatrixWorld(true);
    const bytes = stack.toBytes();
    const mesh = fromBytes(bytes);
    const into = c.space.clone().invert().multiply(theirs.matrixWorld);
    const p = new THREE.Vector3();
    for (let i = 0; i < mesh.positions.length / 3; i++) p.fromArray(mesh.positions, 3 * i).applyMatrix4(into).toArray(mesh.positions, 3 * i);
    // A mirrored placement turns the polygons inside out: wind them back.
    if (into.determinant() < 0) mesh.polygons = mesh.polygons.map((poly) => [...poly].reverse());
    // An Edit Poly keeps these bytes in its step, in the document, where a studio whose engine can't read marks may open them.
    mesh.surfaces = c.modifier === "base" && mesh.surfaces ? marksPlaced(bytes, into, mesh) : undefined;
    model.transact("Attach", () => {
      if (!runOperation("attach", "Attach", { mesh: base64(toBytes(mesh)) })) throw new Error("Attach was refused");
      deleteNodes([id]);
    });
  };
}

function base64(bytes: Uint8Array): string {
  let text = "";
  for (let k = 0; k < bytes.length; k += 0x8000) text += String.fromCharCode(...bytes.subarray(k, k + 0x8000));
  return btoa(text);
}
