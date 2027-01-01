// A part brought to a point by the joints that carry it, asked for once: an agent's `reach` (scene's ik.ts finds the pose). For
// any point of any part, and a way to face, where no handle stands; a handle is moved as any object.
import { angleAt, type Id, ikChain, ikPoint, interfaceOf, isInput, jointPath, jointPlace, metresPerUnit, type NodeChain, type SceneDocument, solveIk, type Vec3, writeHeld, writerOf } from "@3js-studio/scene";
import * as THREE from "three";

import { controlsOf, setInputs } from "./controls.ts";
import { model, objectOf } from "./studio.ts";

const places = (node: Id) => model.doc.objects[model.doc.nodes[node]!.object ?? ""]?.base.kind === "scene";

/** Turns the open scene's joints, in the edit under way: those an input turns through it, the others on their parts. */
function turnJoints(sets: NodeChain["sets"], values: Record<string, number>): void {
  const inputs = Object.fromEntries(Object.entries(values).filter(([key]) => isInput(sets[key]!)));
  if (Object.keys(inputs).length) setInputs(null, inputs);
  for (const [key, v] of Object.entries(values)) {
    const to = sets[key]!;
    const joint = isInput(to) ? undefined : model.doc.nodes[to.node]?.joint;
    if (joint && !isInput(to)) model.set(jointPath(to.node, joint), jointPlace(joint, v));
  }
}

export interface ReachFor {
  /** Where to bring it, in the world. */
  to: THREE.Vector3;
  /** The point of the part to bring there, where it is now in the world; its pivot unless given. */
  at?: THREE.Vector3;
  /** A way to face too, in the world, and which of the part's own that is. */
  direction?: THREE.Vector3;
  facing?: Vec3;
  /** Of a placed scene, the part in it, by name or id. */
  part?: string;
}
/** A placed scene's document as its inputs pose it. */
function posedDoc(doc: SceneDocument, values: Record<string, unknown>): SceneDocument {
  const posed = { ...doc, nodes: structuredClone(doc.nodes) };
  for (const input of interfaceOf(doc).inputs) {
    const drives = input.drives?.filter((d) => "path" in d && d.path.startsWith("node:"));
    if (drives?.length) writerOf(doc, { ...input, drives })(values[input.key] as never, (path, v) => void writeHeld(posed, path, v));
  }
  return posed;
}
/** A point of the chain's space in the last part's own, as it stands. */
function partPoint(chain: NodeChain, p: THREE.Vector3): Vec3 {
  const at = (v: Vec3) => new THREE.Vector3(...ikPoint(chain, chain.pose, v));
  const o = at([0, 0, 0]);
  const own = new THREE.Matrix4().makeBasis(at([1, 0, 0]).sub(o), at([0, 1, 0]).sub(o), at([0, 0, 1]).sub(o)).setPosition(o);
  return p.applyMatrix4(own.invert()).toArray() as Vec3;
}
/**
 * Brings a part to a point by the joints that carry it, or as near as they go: one undo step, over the open scene's joints and
 * inputs or a placed scene's values. Answers the angle of each joint, or how far it has slid (`distance`), which are at a limit, and the distance left in the scene's units.
 */
export function reachFor(node: Id, ask: ReachFor) {
  const { doc } = model;
  const group = objectOf(node)!;
  group.updateWorldMatrix(true, false);
  const controls = controlsOf(places(node) ? node : null);
  if (!controls) throw new Error(`The scene ${doc.nodes[node]!.name} places can't be read here.`);
  let of = doc, part = node;
  // From the world to the space the chain stands in.
  const inward = new THREE.Matrix4();
  if (places(node)) {
    of = posedDoc(controls.doc, controls.values);
    const found = of.nodes[ask.part ?? ""] ?? Object.values(of.nodes).find((n) => n.name === ask.part);
    if (!found) throw new Error(`${doc.nodes[node]!.name} places a scene: name the \`part\` of it to bring there${ask.part ? `; it has no ${ask.part}` : ""}.`);
    part = found.id;
    inward.copy(group.matrixWorld).multiply(new THREE.Matrix4().makeScale(...(new Array(3).fill(metresPerUnit(of) / metresPerUnit(doc)) as Vec3))).invert();
  } else if (ask.part) throw new Error(`${doc.nodes[node]!.name} places no scene: \`part\` is for one that does.`);
  const chain = of === doc ? ikChain(doc, part) : ikChain(of, part, { values: controls.values, inputsOnly: true });
  const name = of.nodes[part]!.name;
  if (!chain.joints.some((j) => j.to > j.from)) throw new Error(`Nothing that carries ${name} has a joint that can move${of === doc ? ": `joint` gives a part one" : ": the scene it is in publishes none"}.`);
  const target = ask.to.clone().applyMatrix4(inward);
  const end = ask.at ? partPoint(chain, ask.at.clone().applyMatrix4(inward)) : ([0, 0, 0] as Vec3);
  const out = solveIk(chain, {
    target: target.toArray() as Vec3,
    end,
    pose: chain.pose,
    search: true,
    ...(ask.direction && { direction: ask.direction.clone().transformDirection(inward).toArray() as Vec3 }),
    ...(ask.facing && { facing: ask.facing }),
  });
  model.transact(`Reach with ${name}`, () => (of === doc ? turnJoints(chain.sets, out.values) : setInputs(node, out.values, `Reach with ${name}`, { apart: true })));
  const reached = new THREE.Vector3(...out.end).applyMatrix4(inward.invert());
  return {
    reached: out.reached,
    distance: reached.distanceTo(ask.to),
    end: reached,
    ...(out.off !== undefined && { off: out.off }),
    // The first part each turns; one it turns back, to stay level, is told by that.
    joints: chain.joints.map(({ key }, j) => {
      const k = chain.links.findIndex((l) => l.joint === j), link = chain.links[k]!, value = out.values[key]!, set = chain.sets[key]!;
      return { part: of.nodes[chain.nodes[k]!]!.name, ...{ [link.slides ? "distance" : "angle"]: link.table ? angleAt(link.table, value) : value } as { angle?: number; distance?: number }, ...(isInput(set) && { input: key, value }), ...(out.atLimit.includes(key) && { atLimit: true }) };
    }),
  };
}
