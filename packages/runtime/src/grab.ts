// A part of a copy taken hold of at a point, or by a handle the scene has there, and drawn somewhere: the joints that carry
// it turn or slide, within their limits, so it follows (inverse kinematics, the scene package's ik.ts and handles.ts). A joint that
// the scene publishes is turned by setting its input, so whatever else that drives follows, and the game reads the pose from
// it as from any other hand; one it doesn't publish is turned on its own part.
import { type Axes, handleChain, HANDLE_AIM, type Id, type IkAnswer, ikChain, ikPlace, ikPoint, type InputValue, isInput, jointPath, jointPlace, jointValue, type NodeChain, type Path, type PullTo, pullTo, type Quat, solveIk, underRay, type Value, type Vec3 } from "@3js-studio/scene";
import * as THREE from "three";

import type { Asset } from "./asset.ts";

/** What a grab needs of its copy. */
export interface Held {
  asset: Asset;
  root: THREE.Object3D;
  /** Metres to one unit of the scene. */
  unit: number;
  objectOf(id: Id): THREE.Object3D;
  inputs: Record<string, any>;
  /** Moves a part whose joint no input moves. */
  write(path: Path, value: Value): void;
}
export interface GrabOptions {
  /** Only the joints the scene publishes: the others stay as they are. */
  published?: boolean;
}
export interface ReachOptions {
  /** The most any part turns in this call, in degrees: called every frame, it swings where it would have to jump. Left out, it goes there at once. */
  most?: number;
  /** A way the part should face too, in the world, and which way of its own that is (three.js's axes, its Y unless given). It gives way to reaching the point. */
  direction?: THREE.Vector3;
  facing?: THREE.Vector3;
  /** Tries other ways of bending too where this one doesn't reach: for a pose asked for once, not while dragging. */
  search?: boolean;
}
export interface Reach extends Omit<IkAnswer, "end"> {
  /** Where the point held is then, in the world, `distance` metres from where it was asked to be. */
  end: THREE.Vector3;
}

/** The joints that carry one part of a copy, read from its objects as they stand and turned there. */
class Carried {
  readonly held: Held;
  readonly chain: NodeChain;
  /** The joints' values as they were when it was taken, by input, or `node:<id>` for one that has none. */
  readonly from: Readonly<Record<string, number>>;

  constructor(held: Held, chain: NodeChain) {
    this.held = held;
    this.chain = chain;
    this.from = this.stands();
  }
  get keys(): string[] {
    return this.chain.joints.filter((j) => j.to > j.from).map((j) => j.key);
  }
  /** The joints' values now, the links put where the game, a clip or an input has them. */
  stands(): Record<string, number> {
    const { chain, held } = this;
    // A copy the game has just moved: what is asked in the world is read from where it is now.
    held.root.updateWorldMatrix(true, false);
    chain.links.forEach((link, k) => {
      const o = held.objectOf(chain.nodes[k]!);
      if (!link.slides) link.position = this.placeOf(o).position;
      link.scale = o.scale.toArray();
      if (link.joint === undefined || link.slides) link.rotation = o.quaternion.toArray() as Quat;
    });
    const pose = Object.fromEntries(
      chain.joints.map((j) => {
        const set = chain.sets[j.key]!;
        if (isInput(set)) return [j.key, Number(held.inputs[j.key])];
        const own = held.asset.doc.nodes[set.node]!.joint!;
        const angle = jointValue(own, this.placeOf(held.objectOf(set.node)));
        if (own.kind === "slide") return [j.key, Math.min(j.to, Math.max(j.from, angle))];
        // One without limits may have gone round since: less than a turn from where it was.
        return [j.key, Number.isFinite(j.to) ? Math.min(j.to, Math.max(j.from, angle)) : angle + 360 * Math.round(((chain.pose[j.key] ?? angle) - angle) / 360)];
      }),
    );
    // One that doesn't turn here is held where it stands.
    for (const j of chain.joints) if (j.from === j.to) j.from = j.to = pose[j.key]!;
    return (chain.pose = pose);
  }
  /** Where an object stands as its node says it, in the scene's own unit. */
  placeOf(o: THREE.Object3D): { position: Vec3; rotation: Quat } {
    return { position: o.position.toArray().map((v) => v / this.held.unit) as Vec3, rotation: o.quaternion.toArray() as Quat };
  }
  set(values: Readonly<Record<string, InputValue>>): void {
    const { held, chain } = this;
    for (const [key, value] of Object.entries(values)) {
      const set = chain.sets[key]!;
      const joint = chain.joints.find((j) => j.key === key)!;
      if (joint.from === joint.to) continue;
      const own = isInput(set) ? undefined : held.asset.doc.nodes[set.node]!.joint!;
      if (own && !isInput(set)) held.write(jointPath(set.node, own), jointPlace(own, value as number));
      else if (held.inputs[key] !== value) held.inputs[key] = value;
    }
  }
  into(p: THREE.Vector3): Vec3 {
    return this.held.root.worldToLocal(p.clone()).divideScalar(this.held.unit).toArray();
  }
  /** The first of those alone; null for what turns. */
  along(ray: THREE.Ray, end: Vec3): THREE.Vector3 | null {
    const pose = this.stands();
    const origin = this.into(ray.origin);
    const past = this.into(ray.at(1, new THREE.Vector3()));
    const own = underRay(this.chain, pose, { origin, direction: past.map((v, k) => v - origin[k]!) as Vec3 }, end);
    return own && this.out(own);
  }
  #facing: THREE.Plane | null = null;
  /**
   * Where a pointer's ray asks a point of the chain's end to be, in the world: the nearest to it on the line it slides along,
   * or, for what turns, on a plane facing the ray it was first asked with, at the point held.
   */
  under(ray: THREE.Ray, end: Vec3): THREE.Vector3 {
    const own = this.along(ray, end);
    if (own) return own;
    const held = this.out(ikPoint(this.chain, this.chain.pose, end));
    this.#facing ??= new THREE.Plane().setFromNormalAndCoplanarPoint(ray.direction, held);
    return ray.intersectPlane(this.#facing, new THREE.Vector3()) ?? held;
  }
  out(p: Vec3): THREE.Vector3 {
    return this.held.root.localToWorld(new THREE.Vector3(...p).multiplyScalar(this.held.unit));
  }
  answer({ end, ...rest }: IkAnswer, target: THREE.Vector3): Reach {
    const at = this.out(end);
    return { ...rest, end: at, distance: at.distanceTo(target) };
  }
}

export class Grab {
  readonly #of: Carried;
  readonly #end: Vec3;

  /** Made by `AssetCopy.grab`. */
  constructor(held: Held, node: Id, at?: THREE.Vector3, { published }: GrabOptions = {}) {
    this.#of = new Carried(held, ikChain(held.asset.doc, node, { values: held.inputs, placed: true, inputsOnly: published }));
    const p = at ? held.objectOf(node).worldToLocal(at.clone()).divideScalar(held.unit) : new THREE.Vector3();
    this.#end = p.toArray();
  }
  /** What can move it: the inputs, and `node:<id>` for each joint that has none. */
  get keys(): string[] {
    return this.#of.keys;
  }
  /** Their values as they were when it was taken. */
  get from(): Readonly<Record<string, number>> {
    return this.#of.from;
  }

  /** The values that bring the point held to a place in the world, or as near as it goes; nothing is set. */
  solve(target: THREE.Vector3, { most, direction, facing, search }: ReachOptions = {}): Reach {
    const { root } = this.#of.held;
    const pose = this.#of.stands();
    const way = direction?.clone().transformDirection(root.matrixWorld.clone().invert());
    const answer = solveIk(this.#of.chain, {
      target: this.#of.into(target),
      end: this.#end,
      pose,
      rest: this.from,
      ...(most !== undefined && { most }),
      ...(search && { search }),
      ...(way && { direction: way.toArray() as Vec3 }),
      ...(facing && { facing: facing.toArray() as Vec3 }),
    });
    return this.#of.answer(answer, target);
  }
  /** The point nearest to a pointer's ray that parts which only slide can bring the point held to; null where one turns. */
  along(ray: THREE.Ray): THREE.Vector3 | null {
    return this.#of.along(ray, this.#end);
  }
  /** Brings it there: a place in the world, or under a pointer's ray (`raycaster.ray`), which a drawer follows along its line and an arm in a plane facing it. */
  to(target: THREE.Vector3 | THREE.Ray, options?: ReachOptions): Reach {
    const answer = this.solve(target instanceof THREE.Ray ? this.#of.under(target, this.#end) : target, options);
    this.#of.set(answer.values);
    return answer;
  }
  /** Puts them back as they were when it was taken. */
  back(): void {
    this.#of.set(this.from);
  }
}

export interface HandleOptions {
  most?: number;
  search?: boolean;
}
/** Where a handle is sent, in the world: a place, or under a pointer's ray; a turn; or both. */
export interface HandleTo {
  position?: THREE.Vector3 | THREE.Ray;
  quaternion?: THREE.Quaternion;
}
/**
 * An IK handle of the scene: moved, the arm that carries it follows and it keeps its aim; turned, what is at the arm's end
 * turns and the arm stays. It stands where the joints put it, whoever turned them.
 */
export class Handle {
  readonly #of: Carried;
  /** Its object in the copy: read where it stands from that. */
  readonly object: THREE.Object3D;
  #kept: Axes;

  /** Made by `AssetCopy.handle`. */
  constructor(held: Held, node: Id) {
    this.#of = new Carried(held, handleChain(held.asset.doc, node, { values: held.inputs, placed: true }) ?? ikChain(held.asset.doc, node, { values: held.inputs, placed: true }));
    this.object = held.objectOf(node);
    this.#kept = ikPlace(this.#of.chain, this.#of.from).axes;
  }
  get keys(): string[] {
    return this.#of.keys;
  }
  /** The joints' values as they were when it was taken, or last let go. */
  get from(): Readonly<Record<string, number>> {
    return this.#of.from;
  }
  /**
   * Brings it to a place or a turn in the world, or as near as the joints go. While a handle is held, the aim it was taken with is
   * the one it keeps: take it anew (`AssetCopy.handle`) for each drag.
   */
  to({ position: asked, quaternion }: HandleTo, { most, search }: HandleOptions = {}): Reach {
    const { root } = this.#of.held;
    const position = asked instanceof THREE.Ray ? this.#of.under(asked, [0, 0, 0]) : asked;
    this.#of.stands();
    const to: PullTo = { ...(position && { at: this.#of.into(position) }) };
    if (quaternion) {
      const back = root.matrixWorld.clone().invert();
      const own = ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as const).map((v) => new THREE.Vector3(...v).applyQuaternion(quaternion).transformDirection(back).toArray());
      this.#kept = to.axes = own as Axes;
    }
    const answer = pullTo(this.#of.chain, to, { rest: this.from, kept: this.#kept, ...(most !== undefined && { most }), ...(search && { search }) });
    this.#of.set(answer.values);
    return this.#of.answer(answer, position ?? this.#of.out(answer.end));
  }
  /** The way it points, in the world. */
  aim(): THREE.Vector3 {
    this.object.updateWorldMatrix(true, false);
    return new THREE.Vector3(...HANDLE_AIM).transformDirection(this.object.matrixWorld);
  }
  /** Puts the joints back as they were when it was taken. */
  back(): void {
    this.#of.set(this.from);
  }
}
