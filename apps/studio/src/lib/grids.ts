// Max's construction planes: a Grid helper activated as the plane every view builds on
// (Tools > Activate Grid, Max's Activate Grid Object), the home grid back (Activate Home Grid), and the active grid
// turned to face the view (Align Grid to View). The views take the grid's plane for every click (Viewports.setActiveGrid
// and planeOf): creating objects, drawing lines, notes. The grid follows its object as it moves; deleting it goes back
// to the home grid. The scene keeps which grid is active (`activeGrid`), as a Max file does.
import { nodeWorld } from "@3js-studio/cook";
import { type Id } from "@3js-studio/scene";
import * as THREE from "three";
import { watch } from "vue";
import { actions, docVersion, drawnListeners, model, problem, sceneView, selected, viewports } from "./studio.ts";

const isGrid = (id: Id | undefined | null): boolean => {
  const node = id ? model.doc.nodes[id] : undefined;
  const object = node?.object ? model.doc.objects[node.object] : undefined;
  return object?.base.kind === "helper" && object.base.type === "grid";
};

/** A grid's plane is its local XY (Max's), its normal +Z; the views take a frame whose local XZ is the plane (three's Y up). */
const MAX_TO_FRAME = new THREE.Matrix4().makeRotationX(Math.PI / 2);

/** Where a Grid helper stands as the views take it, with its extent and spacing; null when it isn't drawn yet. */
export function gridFrame(id: Id): { frame: THREE.Matrix4; length: number; width: number; spacing: number } | null {
  const node = model.doc.nodes[id];
  const object = node?.object ? model.doc.objects[node.object] : undefined;
  if (!object || object.base.kind !== "helper") return null;
  // The node's object space (Max's axes), as the views draw its icon.
  const space = sceneView.groupOf(id)?.children[0];
  if (!space) return null;
  space.updateWorldMatrix(true, false);
  const p = object.base.params as Record<string, unknown>;
  const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);
  return { frame: space.matrixWorld.clone().multiply(MAX_TO_FRAME), length: num(p.length, 100), width: num(p.width, 100), spacing: num(p.spacing, 10) };
}

let shown = "";
/** The views brought to the scene's active grid (or the home grid), when it or its place changed. */
function sync() {
  const v = viewports.value;
  if (!v) return;
  const id = model.doc.activeGrid;
  const grid = id && isGrid(id) ? gridFrame(id) : null;
  const key = grid ? `${grid.frame.elements.map((e) => e.toFixed(6)).join(",")}/${grid.length}/${grid.width}/${grid.spacing}` : "home";
  if (key === shown) return;
  shown = key;
  v.setActiveGrid(grid);
}

/** Makes this Grid helper the active grid, or the home grid back (null). One undo step. */
export function activateGrid(id: Id | null): void {
  if (id && !isGrid(id)) throw new Error(`${model.doc.nodes[id]?.name ?? id} isn't a Grid helper.`);
  if ((model.doc.activeGrid ?? null) === id) return;
  model.set("scene/activeGrid", id ?? undefined, { label: id ? "Activate Grid" : "Activate Home Grid" });
}

/**
 * Max's Align Grid to View: the active grid turned to face the active view, through the point the view orbits about,
 * its X along the view's right. Without an active grid, nothing (Max aligns only a grid object).
 */
export function alignGridToView(): void {
  const v = viewports.value;
  const id = model.doc.activeGrid;
  if (!v || !id || !isGrid(id)) return void (problem.value = "Activate a Grid helper first: Align Grid to View turns the active grid.");
  const view = v.views[v.active];
  if (!view) return;
  view.camera.updateMatrixWorld(true);
  // The grid faces the viewer: its normal (the node's +Y, Max's Z) along the camera's +Z, its X along the camera's right,
  // through the point the view orbits about. A grid linked to a parent takes that as its place in the parent's frame.
  const turn = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(view.camera.matrixWorld)).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2));
  const world = new THREE.Matrix4().compose(view.target.clone(), turn, new THREE.Vector3(1, 1, 1));
  const parent = model.doc.nodes[id]?.parent;
  const local = parent ? nodeWorld(model.doc, parent).invert().multiply(world) : world;
  const position = new THREE.Vector3(), rotation = new THREE.Quaternion(), scale = new THREE.Vector3();
  local.decompose(position, rotation, scale);
  model.transact("Align Grid to View", () => {
    model.set(`node:${id}/transform/rotation`, rotation.toArray() as never);
    model.set(`node:${id}/transform/position`, position.toArray() as never);
  });
}

/** The actions and the views kept on the active grid; studio.ts calls it once everything has loaded. */
export function registerGrids(): void {
  watch(docVersion, sync);
  watch(viewports, () => {
    shown = "";
    sync();
  });
  // The grid's object drawn (or moved by a parent): the views follow it.
  drawnListeners.push(sync);
  actions.register("grid.activate", () => {
    const id = selected.value.find(isGrid);
    if (!id) return void (problem.value = "Select a Grid helper to activate (Create > Helpers > Grid).");
    activateGrid(id);
  });
  actions.register("grid.home", () => activateGrid(null));
  actions.register("grid.alignToView", alignGridToView);
}
