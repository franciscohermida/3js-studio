// Max's Create tools: with a primitive's button down, objects are made with the mouse in any view,
// step by step (a box: drag its base, release, move for its height, click), on the view's
// construction plane. Each object is one undo step; a right click mid-way takes it back, a right
// click between objects puts the tool down. The new object is selected, and the tool stays ready
// for the next one, as in Max.
//
// AutoGrid: with it on, the first click on a surface makes a temporary construction plane there,
// tangent to the face, and the object is made on it, its Z along the face's normal; the cursor
// shows that plane as an X, Y, Z tripod. Over empty space the view's own plane is used.
import {
  CABLE,
  type CreationStep,
  DEFAULT_LAYER,
  cameraDefaults,
  cameraSpec,
  helperDefaults,
  helperSpec,
  isHelperType,
  isLightType,
  isShapeType,
  lightTypeOf,
  lightDefaults,
  inSceneUnits,
  newId,
  objectSpec,
  primitiveDefaults,
  shapeDefaults,
  type SceneNode,
  type SceneObject,
  type Transform,
} from "@3js-studio/scene";
import { LAYER, type PointerTool, type ToolHit } from "@3js-studio/viewport";
import * as THREE from "three";
import { ref, watch } from "vue";

import { CABLE_PROMPT, cableTool, cancelCable } from "./createCable.ts";
import { cancelLine, LINE_PROMPT, lineTool } from "./createLine.ts";
import { endDragMode } from "./dragMode.ts";
import { nextName } from "./names.ts";
import { snapPoint } from "./snaps.ts";
import { attachGizmo, model, onToolChange, selection, viewports, WIRE_COLORS } from "./studio.ts";

/** The primitive whose button is down, or null. */
export const creating = ref<string | null>(null);
/** What the mouse does next, for the status bar's prompt. */
export const createPrompt = ref("");
/** Max's AutoGrid checkbox, in the Object Type rollout. */
export const autoGrid = ref(false);

const UP = new THREE.Vector3(0, 1, 0);
/** A drag shorter than this (pixels) makes nothing, as a plain click makes nothing in Max. */
const MIN_DRAG = 3;
/** Steps made by dragging (the rest by moving, then a click). */
const DRAG_STEPS = new Set<CreationStep>(["base", "radius", "aim"]);
/** What dragging sets on a shape. */
const SHAPE_SIZES = new Set(["length", "width", "radius", "radius1", "radius2", "height"]);
const LIGHT_COLOR = "#f0d870";
const CAMERA_COLOR = "#8fc0f0";
/** Max's cameras look down their −Z: a node turned by this (+90° about X) looks along three's −Z. */
const CAMERA_FRAME = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);
/** Max's names for new lights (Omni001, Spot001); area lights are named for their shape. */
const LIGHT_NAMES: Record<string, string> = {
  targetSpot: "Spot",
  targetDirect: "Direct",
  iesLight: "PhotometricLight",
  planeLight: "PlaneLight",
  discLight: "DiscLight",
  sphereLight: "SphereLight",
  domeLight: "DomeLight",
  omniLight: "Omni",
  spotLight: "Spot",
  directLight: "Direct",
  sunLight: "Sun",
};

interface InProgress {
  node: string;
  /** The target made with it, for a target camera or light. */
  target: string | null;
  object: string;
  steps: readonly CreationStep[];
  step: number;
  view: number;
  /** The construction frame: the plane's normal is the object's up. */
  rotation: THREE.Quaternion;
  normal: THREE.Vector3;
  /** The construction plane: the view's, or AutoGrid's on the surface clicked. */
  plane: THREE.Plane;
  /** Where the first press landed. */
  start: THREE.Vector3;
  /** The base's centre, on the plane. */
  center: THREE.Vector3;
  /** Where the pointer was when the current step began (for height by screen movement). */
  stepY: number;
  /** The first radius, for steps after it. */
  radius: number;
  /**
   * What `heightAt` gave when the height step began: the height is measured from there, so it
   * starts at zero when the base is released and follows the mouse from that point, as in Max.
   */
  heightFrom: number;
  pressedAt: { x: number; y: number };
}

let current: InProgress | null = null;

const PROMPTS: Record<CreationStep, string> = {
  base: "Drag to draw the base.",
  radius: "Drag out the radius.",
  height: "Move up or down to set the height, then click.",
  radius2: "Move to set the second radius, then click.",
  point: "Click to place it.",
  aim: "Drag from where the camera stands to what it looks at.",
  // Read when asked: createLine.ts and this module import each other.
  get line() {
    return LINE_PROMPT;
  },
};

/** Sets the object's parameters as the steps so far define them. */
function setParams(params: Record<string, number>) {
  if (!current) return;
  for (const [name, value] of Object.entries(params))
    model.set(`object:${current.object}/base/params/${name}`, value);
}

function setPosition(p: THREE.Vector3) {
  if (current) model.set(`node:${current.node}/transform/position`, p.toArray());
}

/** Where a pointer meets the object's construction plane. */
function pointOn(hit: ToolHit): THREE.Vector3 | null {
  const p = hit.ray.intersectPlane(current!.plane, new THREE.Vector3());
  // With snaps on, a corner or radius lands on the grid, a vertex or a pivot (kept in the plane).
  const snapped = p && snapPoint(p, new Set([current!.node]));
  return snapped ? current!.plane.projectPoint(snapped, new THREE.Vector3()) : p;
}

/** The AutoGrid frame at a surface: Z along its normal, X as near the world's X as the plane allows. */
function surfaceFrame(normal: THREE.Vector3): THREE.Quaternion {
  // Our objects stand along three's +Y (their Max Z); turn that onto the normal, then twist it so
  // the object's X lies along the world's X projected into the plane, as Max's tripod does.
  const toNormal = new THREE.Quaternion().setFromUnitVectors(UP, normal);
  const along = new THREE.Vector3(1, 0, 0).projectOnPlane(normal);
  if (along.lengthSq() < 1e-6) along.set(0, 0, 1).projectOnPlane(normal);
  along.normalize();
  const x = new THREE.Vector3(1, 0, 0).applyQuaternion(toNormal);
  const angle = Math.atan2(new THREE.Vector3().crossVectors(x, along).dot(normal), x.dot(along));
  return new THREE.Quaternion().setFromAxisAngle(normal, angle).multiply(toNormal);
}

// The AutoGrid tripod at the cursor: Max's X, Y and Z in our objects' frame, which is X, then −Z
// (Max's Y), then Y (Max's Z, along the normal).
const tripod = new THREE.Group();
tripod.name = "autogrid tripod";
for (const [axis, color] of [
  [new THREE.Vector3(1, 0, 0), 0xe5484d],
  [new THREE.Vector3(0, 0, -1), 0x46a758],
  [new THREE.Vector3(0, 1, 0), 0x3e7bfa],
] as const) {
  const line = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), axis]),
    new THREE.LineBasicMaterial({ color, depthTest: false }),
  );
  line.renderOrder = 200;
  line.layers.set(LAYER.overlay);
  tripod.add(line);
}
tripod.visible = false;

function showTripod(hit: ToolHit | null) {
  const v = viewports.value;
  if (!v) return;
  if (tripod.parent !== v.scene) v.scene.add(tripod);
  const surface =
    hit && autoGrid.value && creating.value && !current ? v.surfaceAt(hit.event, hit.view) : null;
  const was = tripod.visible;
  tripod.visible = !!surface;
  if (surface) {
    tripod.position.copy(surface.point);
    tripod.quaternion.copy(surfaceFrame(surface.normal));
    tripod.scale.setScalar(hit!.worldPerPixel * 36);
  }
  if (tripod.visible || was) v.requestRender();
}
watch([autoGrid, creating], () => showTripod(null));

/** The point's offset from the base's centre in the construction frame: x and z in the plane. */
function local(p: THREE.Vector3): THREE.Vector3 {
  return p.clone().sub(current!.center).applyQuaternion(current!.rotation.clone().invert());
}

/**
 * The height for a pointer: along the plane's normal at the point nearest the ray, or, where the
 * view looks straight along the normal (an axis view), from moving up and down the screen.
 */
function heightAt(hit: ToolHit): number {
  const c = current!;
  const d = hit.ray.direction;
  if (Math.abs(d.dot(c.normal)) > 0.9) return (c.stepY - hit.y) * hit.worldPerPixel;
  // Closest points between the ray and the line through the centre along the normal.
  const w = hit.ray.origin.clone().sub(c.center);
  const b = d.dot(c.normal);
  const denominator = 1 - b * b;
  return (c.normal.dot(w) - b * d.dot(w)) / denominator;
}

function begin(type: string, hit: ToolHit) {
  const spec = objectSpec(type);
  if (!spec) return;
  const surface = autoGrid.value ? viewports.value?.surfaceAt(hit.event, hit.view) : null;
  // On an active grid seen face on, the object takes the grid's own axes, as Max builds on its grid (its Z the grid's,
  // whichever side the view is on); seen edge on, the plane the view builds on (the grid's facing one) as before.
  const active = !surface ? viewports.value?.activeGrid : null;
  const gridTurn = active ? new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(active.frame)) : null;
  const gridUp = gridTurn ? UP.clone().applyQuaternion(gridTurn) : null;
  const onGrid = !!gridUp && Math.abs(gridUp.dot(hit.plane.normal)) > 0.99;
  const normal = surface ? surface.normal.clone() : onGrid ? gridUp!.clone() : hit.plane.normal.clone();
  const plane = surface
    ? new THREE.Plane().setFromNormalAndCoplanarPoint(normal, surface.point)
    : hit.plane.clone();
  const unsnapped = surface ? surface.point.clone() : hit.point;
  const snapped = unsnapped && !surface ? snapPoint(unsnapped) : null;
  const start = snapped ? hit.plane.projectPoint(snapped, new THREE.Vector3()) : unsnapped;
  if (!start) return;
  const rotation = surface
    ? surfaceFrame(normal)
    : onGrid
      ? gridTurn!.clone()
      : new THREE.Quaternion().setFromUnitVectors(UP, normal);
  showTripod(null);
  const light = isLightType(type);
  const camera = !!cameraSpec(type);
  const shape = isShapeType(type);
  const helper = isHelperType(type);
  const params = inSceneUnits(model.doc, spec.parameters, light ? lightDefaults(type) : camera ? cameraDefaults(type) : shape ? shapeDefaults(type) : helper ? helperDefaults(type) : primitiveDefaults(type));
  // The sizes the mouse sets start at zero; a shape's or a light's others (a wall's thickness, a Direct light's cone) keep their defaults.
  for (const p of spec.parameters) if (p.unit === "length" && !helper && ((!shape && !light) || SHAPE_SIZES.has(p.name))) params[p.name] = 0;
  const object: SceneObject = {
    id: newId(),
    base: light ? { kind: "light", type: lightTypeOf(type), params } : camera ? { kind: "camera", type, params } : shape ? { kind: "shape", type, params } : helper ? { kind: "helper", type, params } : { kind: "primitive", type, params },
    modifiers: [],
  };
  const transform: Transform = {
    position: start.toArray(),
    rotation: rotation.toArray() as Transform["rotation"],
    scale: [1, 1, 1],
  };
  const node: SceneNode = {
    id: newId(),
    name: nextName(light ? (LIGHT_NAMES[type] ?? spec.label) : camera ? "PhysCamera" : spec.label),
    parent: null,
    transform,
    object: object.id,
    layer: model.doc.layers[model.doc.currentLayer] ? model.doc.currentLayer : DEFAULT_LAYER,
    // Max draws lights in a pale yellow of their own.
    wireColor: light ? LIGHT_COLOR : camera ? CAMERA_COLOR : WIRE_COLORS[Math.floor(Math.random() * WIRE_COLORS.length)]!,
  };
  model.begin(`Create ${spec.label}`);
  model.set(`object:${object.id}`, object);
  // What it aims with: a target of its own, made with it and named after it, as in Max.
  let target: string | null = null;
  if (spec.steps[0] === "aim") {
    const targetObject: SceneObject = { id: newId(), base: { kind: "helper", type: "target", params: inSceneUnits(model.doc, helperSpec("target")?.parameters ?? [], helperDefaults("target")) as never }, modifiers: [] };
    target = newId();
    node.lookAt = target;
    model.set(`object:${targetObject.id}`, targetObject);
    model.set(`node:${target}`, { id: target, name: `${node.name}.Target`, parent: null, transform: { position: start.toArray(), rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, object: targetObject.id, layer: node.layer, wireColor: node.wireColor } satisfies SceneNode);
  }
  model.set(`node:${node.id}`, node);
  current = {
    node: node.id,
    object: object.id,
    steps: spec.steps,
    step: 0,
    view: hit.view,
    rotation,
    normal,
    plane,
    target,
    start: start.clone(),
    center: start.clone(),
    stepY: hit.y,
    radius: 0,
    heightFrom: 0,
    pressedAt: { x: hit.x, y: hit.y },
  };
  tool.view = hit.view;
  selection.set([node.id]);
  // A light without a size is made by the click itself.
  if (spec.steps[0] === "point") finish();
}

/** Follows the pointer for the current step. */
function track(hit: ToolHit) {
  const c = current;
  if (!c) return;
  const step = c.steps[c.step];
  if (step === "base") {
    const p = pointOn(hit);
    if (!p) return;
    const offset = p.clone().sub(c.start).applyQuaternion(c.rotation.clone().invert());
    c.center.copy(c.start).add(p).multiplyScalar(0.5);
    setPosition(c.center);
    const type = model.doc.objects[c.object]?.base;
    const [w, l] = [Math.abs(offset.x), Math.abs(offset.z)];
    if (type?.kind === "primitive" && type.type === "pyramid") setParams({ width: w, depth: l });
    else setParams({ width: w, length: l });
  } else if (step === "radius") {
    const p = pointOn(hit);
    if (!p) return;
    const r = local(p).setY(0).length();
    c.radius = r;
    const base = model.doc.objects[c.object]?.base;
    const name = (base?.kind === "primitive" && ["cone", "tube", "torus"].includes(base.type)) || (base?.kind === "shape" && ["donut", "star", "helix"].includes(base.type)) ? "radius1" : "radius";
    setParams({ [name]: r });
  } else if (step === "aim") {
    const p = pointOn(hit);
    if (!p) return;
    const along = p.clone().sub(c.start);
    const distance = along.length();
    if (distance < 1e-6) return;
    // The target goes where the drag is; the turn and a camera's distance follow it (targets.ts).
    if (c.target) model.set(`node:${c.target}/transform/position`, p.toArray());
  } else if (step === "height") {
    setParams({ height: heightAt(hit) - c.heightFrom });
  } else if (step === "radius2") {
    const p = pointOn(hit);
    if (!p) return;
    setParams({ radius2: local(p).setY(0).length() });
  }
}

/** Moves to the next step, or finishes the object. */
function advance(hit: ToolHit) {
  const c = current;
  if (!c) return;
  c.step++;
  c.stepY = hit.y;
  if (c.step < c.steps.length) {
    const next = c.steps[c.step]!;
    createPrompt.value = PROMPTS[next];
    // A height starts flat and grows as the mouse moves; a second radius follows the cursor at once.
    if (next === "height") c.heightFrom = heightAt(hit);
    else track(hit);
    return;
  }
  finish();
}

function finish() {
  model.commit();
  current = null;
  tool.view = null;
  createPrompt.value = creating.value ? PROMPTS[objectSpec(creating.value)!.steps[0]!] : "";
}

function cancelObject() {
  if (!current) return false;
  model.cancel();
  current = null;
  tool.view = null;
  createPrompt.value = creating.value ? PROMPTS[objectSpec(creating.value)!.steps[0]!] : "";
  return true;
}

const tool: PointerTool = {
  view: null,
  cursor: "crosshair",
  down(hit) {
    if (!creating.value) return;
    if (!current) return begin(creating.value, hit);
    // A click ends a step made by moving (height, a second radius).
    advance(hit);
  },
  move(hit, pressed) {
    if (!current) {
      // Before the first press the snap marker shows where a click would start, as in Max.
      if (hit.point && !autoGrid.value) snapPoint(hit.point);
      return showTripod(hit);
    }
    const dragStep = DRAG_STEPS.has(current.steps[current.step]!);
    if (dragStep === pressed) track(hit);
  },
  up(hit) {
    const c = current;
    if (!c) return;
    const step = c.steps[c.step];
    if (!DRAG_STEPS.has(step!)) return;
    if (Math.hypot(hit.x - c.pressedAt.x, hit.y - c.pressedAt.y) < MIN_DRAG) {
      cancelObject();
      selection.clear();
      return;
    }
    advance(hit);
  },
  cancel() {
    if (cancelObject()) {
      selection.clear();
      return;
    }
    stopCreating();
  },
};

/** What is drawn point by point has a tool of its own. */
const ownTool = (type: string): PointerTool | null => (type === "line" ? lineTool : type === CABLE ? cableTool : null);

/** Presses a primitive's button: the views make that primitive until another tool is chosen. */
export function startCreating(type: string): void {
  if (current) cancelObject();
  cancelLine();
  cancelCable();
  endDragMode();
  creating.value = type;
  const v = viewports.value;
  if (v) v.pointerTool = ownTool(type) ?? tool;
  attachGizmo();
  createPrompt.value = type === CABLE ? CABLE_PROMPT : PROMPTS[objectSpec(type)!.steps[0]!];
}

export function stopCreating(): void {
  if (current) cancelObject();
  cancelLine();
  cancelCable();
  creating.value = null;
  createPrompt.value = "";
  const v = viewports.value;
  if (v && (v.pointerTool === tool || v.pointerTool === lineTool || v.pointerTool === cableTool)) v.pointerTool = null;
  attachGizmo();
}

onToolChange(stopCreating);
