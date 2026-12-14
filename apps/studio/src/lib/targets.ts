// Target cameras and lights: a node with `lookAt` keeps aiming at that node, as Max's target objects do. An edit brings
// the turn with it, in its undo step, whichever of the two moved, or a parent of either. What comes another way is followed
// as the time's values are, drawn and neither undone nor sent: animation, and in a shared scene someone else's edit or an
// agent's, since each person's studio works the same turn out. A targeted camera's Target Distance follows too.
import { type Change, helperDefaults, helperSpec, type Id, inSceneUnits, newId, type Path, peek, type SceneNode, type SceneObject } from "@3js-studio/scene";
import * as THREE from "three";

import { model } from "./studio.ts";

/** Max's cameras and lights look down their −Z: a node turned by this (+90° about X) looks along three's −Z. */
const FRAME = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);

function worldOf(id: Id): THREE.Matrix4 {
  const m = new THREE.Matrix4();
  const doc = model.doc;
  for (let n = doc.nodes[id]; n; n = n.parent ? doc.nodes[n.parent] : undefined) {
    const t = n.transform;
    m.premultiply(new THREE.Matrix4().compose(new THREE.Vector3(...t.position), new THREE.Quaternion(...t.rotation), new THREE.Vector3(...t.scale)));
  }
  return m;
}

/** What keeps a node aimed at its target: its turn, in its parent's space, and a camera's distance. */
function aim(id: Id): { path: Path; value: number | number[] }[] {
  const doc = model.doc;
  const node = doc.nodes[id];
  const target = node?.lookAt ? doc.nodes[node.lookAt] : undefined;
  if (!node || !target) return [];
  const eye = new THREE.Vector3().setFromMatrixPosition(worldOf(id));
  const at = new THREE.Vector3().setFromMatrixPosition(worldOf(target.id));
  const along = at.clone().sub(eye);
  const distance = along.length();
  if (distance < 1e-6) return [];
  const up = Math.abs(along.clone().normalize().y) > 0.999 ? new THREE.Vector3(0, 0, -1) : new THREE.Vector3(0, 1, 0);
  // A matrix's lookAt points its −Z at the target, as a camera looks.
  const world = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(eye, at, up)).multiply(FRAME);
  const parent = new THREE.Quaternion();
  if (node.parent) worldOf(node.parent).decompose(new THREE.Vector3(), parent, new THREE.Vector3());
  const out: { path: Path; value: number | number[] }[] = [{ path: `node:${id}/transform/rotation`, value: parent.invert().multiply(world).toArray() }];
  const object = node.object ? doc.objects[node.object] : undefined;
  if (object?.base.kind === "camera") out.push({ path: `object:${object.id}/base/params/targetDistance`, value: distance });
  return out;
}

/** The nodes that aim, found again only when a node's record may have changed: every write asks. */
let aiming: Id[] | null = null;
const aimers = () => (aiming ??= Object.values(model.doc.nodes).filter((n) => n.lookAt).map((n) => n.id));

/** Whether a node is, or is under, one of the moved ones. */
function isUnder(id: Id | undefined, moved: Id): boolean {
  for (let n = id ? model.doc.nodes[id] : undefined; n; n = n.parent ? model.doc.nodes[n.parent] : undefined) if (n.id === moved) return true;
  return false;
}

type Write = { path: Path; value: unknown };

/** Whether a node is a target helper only the given node aims at: its own, which goes with it. */
function ownTarget(target: Id, owner: Id): boolean {
  const doc = model.doc;
  const node = doc.nodes[target];
  const base = node?.object ? doc.objects[node.object]?.base : undefined;
  if (!node || base?.kind !== "helper" || base.type !== "target") return false;
  return !Object.values(doc.nodes).some((n) => n.id !== owner && n.lookAt === target);
}

/** A node and its object (when nothing else shows it) taken out. */
function removal(id: Id): Write[] {
  const doc = model.doc;
  const node = doc.nodes[id];
  if (!node) return [];
  const shared = node.object && Object.values(doc.nodes).some((n) => n.id !== id && n.object === node.object);
  return [{ path: `node:${id}`, value: undefined }, ...(node.object && !shared ? [{ path: `object:${node.object}`, value: undefined }] : [])];
}

/** Targeted off: the target goes, the node keeps its turn and looks where it looked, a free camera. */
function freed(node: SceneNode): Write[] {
  if (!node.lookAt) return [];
  return [...(ownTarget(node.lookAt, node.id) ? removal(node.lookAt) : []), { path: `node:${node.id}/lookAt`, value: undefined }];
}

/** Targeted on: a target of its own where it looks, its Target Distance away, named after it, as Max makes one. */
function targeted(node: SceneNode, distance: number): Write[] {
  if (node.lookAt) return [];
  const world = worldOf(node.id);
  const eye = new THREE.Vector3();
  const turn = new THREE.Quaternion();
  world.decompose(eye, turn, new THREE.Vector3());
  // The node's turn is the view's times FRAME (aim): undone, the view looks down its −Z.
  const along = new THREE.Vector3(0, 0, -1).applyQuaternion(turn.multiply(FRAME.clone().invert()));
  const at = eye.add(along.multiplyScalar(distance > 0 ? distance : 1));
  const object: SceneObject = { id: newId(), base: { kind: "helper", type: "target", params: inSceneUnits(model.doc, helperSpec("target")?.parameters ?? [], helperDefaults("target")) as never }, modifiers: [] };
  const target: SceneNode = { id: newId(), name: `${node.name}.Target`, parent: null, transform: { position: at.toArray(), rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, object: object.id, layer: node.layer, wireColor: node.wireColor };
  return [{ path: `object:${object.id}`, value: object }, { path: `node:${target.id}`, value: target }, { path: `node:${node.id}/lookAt`, value: target.id }];
}

/**
 * A target's life as in Max: Targeted switched off takes the target away and leaves a free camera looking where it
 * looked; switched on makes one where it looks; a deleted camera or light takes its own target with it; a deleted target
 * frees what aimed at it (a camera's Targeted then off). All in the edit's own undo step.
 */
function targetLife(change: Change): Write[] {
  const doc = model.doc;
  const switched = /^object:([^/]+)\/base\/params\/targeted$/.exec(change.path);
  if (switched) {
    const object = doc.objects[switched[1]!];
    const distance = Number((object?.base as { params?: Record<string, unknown> } | undefined)?.params?.targetDistance) || 0;
    return Object.values(doc.nodes)
      .filter((n) => n.object === switched[1])
      .flatMap((n) => (change.after === false ? freed(n) : targeted(n, distance)));
  }
  const deleted = /^node:([^/]+)$/.exec(change.path);
  if (!deleted || change.after !== undefined || !change.before) return [];
  const gone = change.before as SceneNode;
  const out: Write[] = [];
  if (gone.lookAt && ownTarget(gone.lookAt, gone.id)) out.push(...removal(gone.lookAt));
  for (const n of Object.values(doc.nodes)) {
    if (n.lookAt !== gone.id) continue;
    out.push({ path: `node:${n.id}/lookAt`, value: undefined });
    const base = n.object ? doc.objects[n.object]?.base : undefined;
    if (base?.kind === "camera") out.push({ path: `object:${n.object}/base/params/targeted`, value: false });
  }
  return out;
}

export function registerTargets(): void {
  model.companions.push((change: Change) => targetLife(change) as { path: Path; value: never }[]);
  model.companions.push((change: Change) => {
    if (/^node:[^/]+(\/lookAt)?$/.test(change.path)) aiming = null;
    const moved = /^node:([^/]+)\/(transform|parent|lookAt)(\/|$)/.exec(change.path)?.[1];
    if (!moved) return [];
    return aimers().filter((id) => isUnder(id, moved) || isUnder(model.doc.nodes[id]?.lookAt, moved)).flatMap(aim);
  });
  let following = false;
  model.onChange((changes, cause) => {
    if (cause === "undo" || cause === "redo" || cause === "remote" || cause === "load") aiming = null;
    if (following || (cause !== "animate" && cause !== "remote" && cause !== "load")) return;
    if (!aimers().length) return;
    const writes = aimers().flatMap(aim).filter((w) => JSON.stringify(w.value) !== JSON.stringify(peekValue(w.path)));
    if (!writes.length) return;
    following = true;
    try {
      model.applyAnimated(writes);
    } finally {
      following = false;
    }
  });
}

function peekValue(path: Path): unknown {
  return peek(model.doc, path);
}
