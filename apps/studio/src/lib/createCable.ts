// The Create panel's Cable: a click for each end. Near a Point helper or a socket a placed scene hands out, the click takes it;
// on a surface it makes a Point helper there, facing out of it and linked to what it is on, so the cable goes where that goes;
// over nothing, one on the view's construction plane. One undo step, the points with the cable.
import { CABLE, cableSpec, DEFAULT_LAYER, helperDefaults, helperSpec, type Id, INSIDE, inSceneUnits, isCableNode, matrixBack, matrixTimes, matrixTurn, newId, pointMatrix, type SceneNode, type SceneObject, shapeDefaults, type Transform, worldMatrix } from "@3js-studio/scene";
import { LAYER, type PointerTool, type ToolHit } from "@3js-studio/viewport";
import * as THREE from "three";

import { createPrompt, stopCreating } from "./create.ts";
import { type PointChoice, pointChoices } from "./follows.ts";
import { placedScenes } from "./generatorTypes.ts";
import { nextName } from "./names.ts";

import { idsOf, model, selection, viewports, WIRE_COLORS } from "./studio.ts";

const sceneOf = (file: string) => placedScenes.docOf(file);
const UP = new THREE.Vector3(0, 1, 0);
/** A click this near a point (pixels) takes it. */
const REACH = 24;
export const CABLE_PROMPT = "Click where the cable starts: a socket, a Point helper or a surface.";
const NEXT = "Click where it ends. Right click takes the first end back.";

/** The points in sight of a press, the nearest first, in pixels. */
function near(hit: ToolHit, among: readonly PointChoice[]): { choice: PointChoice; off: number }[] {
  const at = viewports.value?.layout().find((l) => l.index === hit.view);
  if (!at) return [];
  const out: { choice: PointChoice; off: number }[] = [];
  for (const choice of among) {
    const m = pointMatrix(model.doc, sceneOf, choice.point);
    if (typeof m === "string") continue;
    const p = new THREE.Vector3(m[12], m[13], m[14]).project(at.view.camera);
    if (Math.abs(p.z) > 1) continue;
    out.push({ choice, off: Math.hypot(((p.x + 1) / 2) * at.rect.width - hit.x, ((1 - p.y) / 2) * at.rect.height - hit.y) });
  }
  return out.sort((a, b) => a.off - b.off);
}
/** What a press on a point's field names: the point or socket under it, of a placed scene the socket nearest to it, or the object itself. */
export function pointUnder(hit: ToolHit, but?: Id): string | null {
  const likely = near(hit, pointChoices(but).filter((c) => c.of !== "object"));
  if (likely[0] && likely[0].off < REACH) return likely[0].choice.point;
  const object = viewports.value?.objectAt(hit);
  const id = object && idsOf([object])[0];
  if (!id) return null;
  return likely.find(({ choice }) => choice.of === "socket" && choice.point.startsWith(`${id}${INSIDE}`))?.choice.point ?? id;
}

/** An end pressed: a point that is there, or where one is to be made. */
type End = { point: string; at: THREE.Vector3; name: string } | { on: Id | null; at: THREE.Vector3; turn: THREE.Quaternion };
function endAt(hit: ToolHit): End | null {
  const [first] = near(hit, pointChoices().filter((c) => c.of !== "object"));
  if (first && first.off < REACH) {
    const m = pointMatrix(model.doc, sceneOf, first.choice.point) as number[];
    return { point: first.choice.point, at: new THREE.Vector3(m[12], m[13], m[14]), name: first.choice.name };
  }
  const surface = viewports.value?.surfaceAt(hit.event, hit.view);
  const at = surface?.point ?? hit.point;
  if (!at) return null;
  const under = surface ? (idsOf([surface.object])[0]?.split(INSIDE)[0] ?? null) : null;
  // Not to another cable, which goes nowhere by itself.
  const on = under && !isCableNode(model.doc, model.doc.nodes[under]) ? under : null;
  return { on, at: at.clone(), turn: new THREE.Quaternion().setFromUnitVectors(UP, surface?.normal ?? hit.plane.normal) };
}

let from: End | null = null;
const band = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]), new THREE.LineBasicMaterial({ color: 0xe8b04a, depthTest: false }));
band.name = "cable being made";
band.renderOrder = 200;
band.frustumCulled = false;
band.layers.set(LAYER.overlay);
band.visible = false;
function stretch(to: THREE.Vector3 | null): void {
  const v = viewports.value;
  const was = band.visible;
  band.visible = !!from && !!to;
  if (!v || (!was && !band.visible)) return;
  if (band.visible) {
    if (band.parent !== v.scene) v.scene.add(band);
    const p = band.geometry.getAttribute("position");
    p.setXYZ(0, from!.at.x, from!.at.y, from!.at.z);
    p.setXYZ(1, to!.x, to!.y, to!.z);
    p.needsUpdate = true;
  }
  v.requestRender();
}

const layer = () => (model.doc.layers[model.doc.currentLayer] ? model.doc.currentLayer : DEFAULT_LAYER);
const colour = () => WIRE_COLORS[Math.floor(Math.random() * WIRE_COLORS.length)]!;
/** An end's point, made when it has none. */
function pointFor(end: End): string {
  if ("point" in end) return end.point;
  const object: SceneObject = { id: newId(), base: { kind: "helper", type: "point", params: inSceneUnits(model.doc, helperSpec("point")!.parameters, helperDefaults("point")) }, modifiers: [] };
  const world = new THREE.Matrix4().compose(end.at, end.turn, new THREE.Vector3(1, 1, 1));
  const back = end.on ? matrixBack(worldMatrix(model.doc, end.on)) : null;
  const own = back ? matrixTimes(back, world.elements) : world.elements;
  const node: SceneNode = { id: newId(), name: nextName("Point"), parent: back ? end.on : null, transform: { position: [own[12]!, own[13]!, own[14]!], rotation: matrixTurn(own), scale: [1, 1, 1] }, object: object.id, layer: layer(), wireColor: colour() };
  model.set(`object:${object.id}`, object);
  model.set(`node:${node.id}`, node);
  return node.id;
}
function make(a: End, b: End): void {
  let id = "";
  model.transact("Create Cable", () => {
    const params = { ...inSceneUnits(model.doc, cableSpec.parameters, shapeDefaults(CABLE)), from: pointFor(a), to: pointFor(b) };
    const object: SceneObject = { id: newId(), base: { kind: "shape", type: CABLE, params }, modifiers: [] };
    const transform: Transform = { position: a.at.toArray(), rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
    id = newId();
    model.set(`object:${object.id}`, object);
    model.set(`node:${id}`, { id, name: nextName(cableSpec.label), parent: null, transform, object: object.id, layer: layer(), wireColor: colour() } satisfies SceneNode);
  });
  selection.set([id]);
}

export function cancelCable(): boolean {
  if (!from) return false;
  from = null;
  stretch(null);
  return true;
}

let said = "";
const say = (end: End | null) => {
  const name = end && "point" in end ? end.name : "";
  const next = `${from ? NEXT : CABLE_PROMPT}${name ? ` Here: ${name}.` : ""}`;
  if (next !== said || createPrompt.value !== next) createPrompt.value = said = next;
};
export const cableTool: PointerTool = {
  view: null,
  cursor: "crosshair",
  down(hit) {
    const end = endAt(hit);
    if (!end) return;
    if (!from) from = end;
    else {
      const start = from;
      cancelCable();
      if (end.at.distanceTo(start.at) > hit.worldPerPixel) make(start, end);
    }
    say(end);
  },
  move(hit) {
    const end = endAt(hit);
    say(end);
    stretch(end?.at ?? null);
  },
  up() {},
  cancel() {
    if (cancelCable()) say(null);
    else stopCreating();
  },
};
