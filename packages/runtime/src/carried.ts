// What goes with a point in a game: the nodes that stand on one, and the cables whose ends it holds, wherever an input, a clip, a
// handle or the game itself takes it. A scene where nothing moves costs a few comparisons a frame.
//
// A cable is drawn from the line it was laid by, as it was cooked, until one of its ends or something it lies on moves. From then
// its mesh is a copy of this copy's own, carried along the line as that falls and slides over the real shapes, by as many steps as
// a frame has time for, and left alone once it hangs still. What it may touch is read a few milliseconds a frame: until that is
// done its ends are brought along and the rest of it follows.
import { CarriedTube } from "@3js-studio/cook";
import { Body, cableNow, type CableAsk, cableParams, cableRadius, cablesOf, cableSpace, exposedAs, followers, type Id, INSIDE, laidOf, layAmong, leanTo, lineInWorld, LiveCable, metresPerUnit, nodeBodies, reachOf, type SceneDocument, type SceneNode, Solids, tubeOf } from "@3js-studio/scene";
import * as THREE from "three";

import type { AssetCopy } from "./asset.ts";

/** What of a frame the cables that move may take, all together, in milliseconds. */
const BUDGET = 3;
/** Steps in a second: what makes one fall as fast in a game as in the studio. */
const PACE = 600;
const FEWEST = 3, MOST = 20;
/** Frames one goes on for once nothing moves it any more. */
const COAST = 90;
/** Moved by less than this in a frame, for so many in a row, it has come to rest. */
const STILL = 1e-4, CALM = 8;
/** Room round what a cable can reach, so an end can go some way before what is there is read again. */
const AROUND = 0.5;

const pointsOf = (doc: SceneDocument, id: Id): string[] => {
  const { from, to } = cableParams(doc, id);
  return [from, to].flatMap((p) => (typeof p === "string" && p ? [p] : []));
};
/** The nodes a copy has to have an object for: what follows, and the points it all hangs on. */
export function carriedNodes(doc: SceneDocument): Id[] {
  const first = (point: string) => point.split(INSIDE, 1)[0]!;
  return [...followers(doc).flatMap((n) => [n.id, first(n.follows!.point)]), ...cablesOf(doc).flatMap(({ id }) => pointsOf(doc, id).map(first))].filter((id) => Object.hasOwn(doc.nodes, id));
}

/** What of a copy this works on. */
export interface Carrying {
  copy: AssetCopy;
  /** Whether the game has taken a node for itself. */
  taken(id: Id): boolean;
}

const alike = (a: ArrayLike<number>, b: ArrayLike<number>, by = 1e-7) => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i]! - b[i]!) > by) return false;
  return true;
};

/** Everything of one copy that goes with a point. */
export class Carried {
  readonly #of: Carrying;
  readonly #followers: { node: SceneNode; object: THREE.Object3D; on: THREE.Object3D; off: THREE.Matrix4 }[] = [];
  readonly #cables: GameCable[] = [];
  readonly #place = new Place();

  constructor(of: Carrying) {
    this.#of = of;
    const { copy } = of;
    const doc = copy.asset.laid;
    const k = metresPerUnit(doc);
    for (const node of inOrder(doc)) {
      const object = copy.objectOf(node.id), on = pointIn(copy, node.follows!.point);
      if (!object || !on) continue;
      const off = new THREE.Matrix4();
      const { offset } = node.follows!;
      if (offset) off.compose(new THREE.Vector3(...offset.position).multiplyScalar(k), new THREE.Quaternion(...offset.rotation), new THREE.Vector3(1, 1, 1));
      this.#followers.push({ node, object, on, off });
    }
    for (const { id } of cablesOf(doc)) {
      const [from, to] = [cableParams(doc, id).from, cableParams(doc, id).to].map((p) => (typeof p === "string" ? pointIn(copy, p) : null));
      const now = cableNow(doc, copy.asset.options.host?.sceneOf, id), laid = laidOf(cableParams(doc, id));
      if ((from || to) && now && laid) this.#cables.push(new GameCable(of, id, now.ask, laid, [from ?? null, to ?? null]));
    }
  }
  /** Whether nothing here goes with a point. */
  get empty(): boolean {
    return !this.#followers.length && !this.#cables.length;
  }

  /** Whether a cable hasn't come to rest. */
  get moving(): boolean {
    return this.#cables.some((c) => c.awake);
  }

  /** Stands what follows on its point, and the cables where that takes them, `dt` seconds on. */
  update(dt: number): void {
    const { copy, taken } = this.#of;
    if (this.empty) return;
    const place = this.#place.in(copy.object);
    for (const { node, object, on, off } of this.#followers) {
      if (taken(node.id)) continue;
      const world = place.of(on);
      world.decompose(P, Q, S);
      M.compose(P, Q, ONE).multiply(off);
      const parent = object.parent!;
      const back = parent === copy.object ? null : place.of(parent).clone();
      M.decompose(P, Q, S);
      if (back) {
        back.decompose(P2, Q2, S);
        P.applyMatrix4(back.invert());
        Q.premultiply(Q2.invert());
      }
      // Left as it is where it stands already: its own numbers, to the last digit.
      if (object.position.distanceToSquared(P) > 1e-14) object.position.copy(P);
      if (1 - Math.abs(object.quaternion.dot(Q)) > 1e-13) object.quaternion.copy(Q);
    }
    let awake = 0;
    const rests = new Map(this.#cables.map((c) => [c.id, c.rests]));
    for (const cable of this.#cables) if (cable.look(place, rests)) awake++;
    if (!awake) return;
    const lines = new Map(this.#cables.map((c) => [c.id, c.line]));
    for (const cable of this.#cables) cable.step(place, dt, BUDGET / awake, lines);
  }
  /** Its meshes were cooked again: a cable that has moved is brought to where it lies. */
  remade(): void {
    for (const cable of this.#cables) cable.remade();
  }
  dispose(): void {
    for (const cable of this.#cables) cable.dispose();
  }
}

const [P, P2, S] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
const ONE = new THREE.Vector3(1, 1, 1);
const [Q, Q2] = [new THREE.Quaternion(), new THREE.Quaternion()];
const M = new THREE.Matrix4();

/** Where objects stand in a copy, whatever the game has done with the copy itself. */
class Place {
  #root!: THREE.Object3D;
  readonly #m = new THREE.Matrix4();
  in(root: THREE.Object3D): this {
    this.#root = root;
    return this;
  }
  /** An object's place in the copy, in metres; the matrix is this one's own, to be read before the next is asked for. */
  of(object: THREE.Object3D): THREE.Matrix4 {
    const m = this.#m.identity();
    for (let o: THREE.Object3D | null = object; o && o !== this.#root; o = o.parent) {
      if (o.matrixAutoUpdate) o.updateMatrix();
      m.premultiply(o.matrix);
    }
    return m;
  }
}

/** What follows, each after what it stands on and what it hangs from. */
function inOrder(doc: SceneDocument): SceneNode[] {
  const out: SceneNode[] = [];
  const seen = new Set<Id>();
  const put = (id: Id | null) => {
    if (!id || seen.has(id) || !Object.hasOwn(doc.nodes, id)) return;
    seen.add(id);
    const n = doc.nodes[id]!;
    put(n.parent);
    if (!n.follows) return;
    put(n.follows.point.split(INSIDE, 1)[0]!);
    out.push(n);
  };
  for (const n of followers(doc)) put(n.id);
  return out;
}
/** A point's object in a copy, or in one of a scene placed inside it. */
function pointIn(copy: AssetCopy, point: string): THREE.Object3D | null {
  const [first, ...rest] = point.split(INSIDE);
  let at = copy, id = first!;
  for (const key of rest) {
    const inside = at.placed.get(id);
    const node = inside && exposedAs(inside.asset.doc, key)?.node;
    if (!node) return null;
    [at, id] = [inside, node];
  }
  return at.objectOf(id) ?? null;
}

/** One surface a cable can lie on: what draws it, or one of its packed copies. */
interface Part {
  mesh: THREE.Mesh;
  copy: number;
}
function partsOf(copy: AssetCopy, id: Id): Part[] {
  const own = copy.meshesOf(id).flatMap(({ mesh }): Part[] => (mesh instanceof THREE.InstancedMesh ? Array.from({ length: mesh.count }, (_, k) => ({ mesh, copy: k })) : [{ mesh, copy: -1 }]));
  const inside = copy.placed.get(id);
  return inside ? [...own, ...inside.asset.nodes.flatMap((n) => (inside.shows(n.id) ? partsOf(inside, n.id) : []))] : own;
}
const placeOf = (place: Place, { mesh, copy }: Part): Float64Array => {
  const m = place.of(mesh);
  if (copy >= 0) {
    (mesh as THREE.InstancedMesh).getMatrixAt(copy, M);
    m.multiply(M);
  }
  return Float64Array.from(m.elements);
};

/** What a cable that moves is worked out among. */
interface Taken {
  live: LiveCable;
  /** The parts that move, in the order the solver lists them. */
  loose: Part[];
  /** Every part near it that stood still when it was taken up, and where. */
  still: { node: Id; part: Part; at: Float64Array }[];
  /** The box it was read in. */
  reach: THREE.Box3;
}

class GameCable {
  readonly id: Id;
  readonly #of: Carrying;
  readonly #ask: CableAsk;
  readonly #laid: { length: number; holds: [number, number]; on: Id[] };
  readonly #ends: readonly (THREE.Object3D | null)[];
  /** Where it lies, in the copy, in metres. */
  line: Float64Array;
  /** The ends it was last worked out by, and those it has now: a place and the way out of it, each. */
  #at: number[];
  #now: number[];
  /** Where what it lies on stood when it was last looked at. */
  #on: { node: Id; part: Part; at: Float64Array }[] | null = null;
  /** The nodes that have moved under it, or near it. */
  readonly #moving = new Set<Id>();
  awake = false;
  /** How often it has come to rest, and those it lies over had when it was last looked at. */
  rests = 0;
  #others = 0;
  #taken: Taken | null = null;
  #reading: Generator<undefined, Taken> | null = null;
  /** Frames since anything moved it, and since it moved to be seen. */
  #coast = 0;
  #calm = 0;
  /** How long a step of it takes, in milliseconds. */
  #cost = 0.3;
  readonly #tubes = new Map<THREE.Mesh, CarriedTube>();

  constructor(of: Carrying, id: Id, ask: CableAsk, laid: { line: number[]; length: number; holds: [number, number]; on: { node: Id }[]; ends: number[] }, ends: readonly (THREE.Object3D | null)[]) {
    const doc = of.copy.asset.laid;
    const k = metresPerUnit(doc), space = cableSpace(doc, id);
    this.id = id;
    this.#rest = new THREE.Matrix4().fromArray(space).scale(P.setScalar(1 / k)).multiply(of.copy.asset.objectIn(id).invert());
    this.#of = of;
    this.#ends = ends;
    this.#laid = { length: laid.length * k, holds: [laid.holds[0] * k, laid.holds[1] * k], on: laid.on.map((r) => r.node) };
    this.line = lineInWorld(laid.line, space);
    // Its ends as it was laid, which is where the document has them or where they were before the document was changed by hand.
    this.#at = [0, 6].flatMap((o) => {
      const [x, y, z] = [0, 1, 2].map((r) => space[r]! * laid.ends[o + 3]! + space[r + 4]! * laid.ends[o + 4]! + space[r + 8]! * laid.ends[o + 5]!);
      const way = P.set(x!, y!, z!).normalize();
      return [...(o ? this.line.slice(-3) : this.line.slice(0, 3)), way.x, way.y, way.z];
    });
    this.#now = [...this.#at];
    const { slack: _, ...own } = ask;
    this.#ask = { ...own, length: this.#laid.length, ...endsOf(this.#at) };
  }

  /** Whether it has to be worked out this frame: an end or what it lies on has moved, or it hasn't come to rest. */
  look(place: Place, rests: ReadonlyMap<Id, number>): boolean {
    const now = this.#ends.flatMap((o, i) => {
      if (!o) return this.#at.slice(i * 6, i * 6 + 6);
      const { elements: e } = place.of(o);
      // A point's direction is its object's own Y (Max's Z).
      const way = P.set(e[4]!, e[5]!, e[6]!).normalize();
      return [e[12]!, e[13]!, e[14]!, way.x, way.y, way.z];
    });
    // What a scene keeps is rounded; from there on, smaller steps than are looked at add up.
    const moved = !alike(now, this.#now, this.#on ? 1e-6 : 1e-4);
    if (moved || !this.#on) this.#now = now;
    this.#on ??= this.#laid.on.flatMap((node) => partsOf(this.#of.copy, node).map((part) => ({ node, part, at: placeOf(place, part) })));
    let under = false;
    for (const rest of this.awake && this.#taken ? this.#taken.still : this.#on) {
      const at = placeOf(place, rest.part);
      if (alike(at, rest.at, 1e-6)) continue;
      under = true;
      this.#moving.add(rest.node);
      rest.at = at;
    }
    // One it lies over has come to rest somewhere else.
    const others = this.#laid.on.reduce((sum, id) => sum + (rests.get(id) ?? 0), 0);
    if (others !== this.#others) under = !!(this.#others = others);
    if (under) this.#taken = this.#reading = null;
    const loose = this.#taken?.loose.some((part, i) => !alike(placeOf(place, part), this.#loose[i]!, 1e-6)) ?? false;
    if (moved || under || loose) {
      this.awake = true;
      this.#coast = this.#calm = 0;
    }
    return this.awake;
  }
  #loose: Float64Array[] = [];
  /** From its node to the copy, in metres, as the scene has it: where its mesh was cooked. */
  readonly #rest: THREE.Matrix4;

  step(place: Place, dt: number, budget: number, lines: ReadonlyMap<Id, Float64Array>): void {
    if (!this.awake) return;
    const { from, to } = endsOf(this.#now);
    // No time has gone by: brought along by its ends, and nothing falls.
    if (!dt) return alike(this.#now, this.#drawn) ? undefined : this.#draw(place, leanTo(this.line, from.at, to.at));
    const started = performance.now();
    // Its mesh made ready is a frame's work of its own.
    if (!this.#tubes.size) return this.#draw(place, leanTo(this.line, from.at, to.at));
    if (!this.#taken || !inside(this.#taken.reach, reachOf({ ...this.#ask, from, to }))) {
      this.#taken = null;
      this.#reading ??= this.#read(place, lines);
      let next = this.#reading.next();
      while (!next.done && performance.now() - started < budget) next = this.#reading.next();
      if (!next.done) return this.#draw(place, leanTo(this.line, from.at, to.at));
      this.#taken = next.value;
      this.#reading = null;
      this.#loose = next.value.loose.map((part) => placeOf(place, part));
    }
    const { live, loose } = this.#taken;
    this.#loose = loose.map((part) => placeOf(place, part));
    // As many steps as the time that went by asks for and the frame has room for; an end put far off at once is brought there in more.
    const jump = Math.max(...[0, 6].map((o) => Math.hypot(this.#now[o]! - this.#at[o]!, this.#now[o + 1]! - this.#at[o + 1]!, this.#now[o + 2]! - this.#at[o + 2]!)));
    const steps = Math.max(FEWEST, Math.ceil(jump / 0.02), Math.min(MOST, Math.round(dt * PACE), Math.floor(budget / this.#cost)));
    const before = performance.now();
    const line = live.follow(from, to, Math.min(120, steps), this.#loose, Math.min(1, this.#coast / COAST) * 0.6).slice();
    this.#cost += ((performance.now() - before) / steps - this.#cost) * 0.3;
    let moved = line.length === this.line.length ? 0 : Infinity;
    for (let i = 0; i < line.length && moved < Infinity; i++) moved = Math.max(moved, Math.abs(line[i]! - this.line[i]!));
    this.#at = this.#now;
    this.#coast = jump < 1e-6 ? this.#coast + 1 : 0;
    this.#calm = moved < STILL ? this.#calm + 1 : 0;
    if (this.#calm > CALM || this.#coast > COAST) {
      this.awake = false;
      this.rests++;
      this.#taken = null;
      this.#on = null;
    }
    this.line = line;
    this.#draw(place, line);
  }

  /** Reads what is near, a surface at a time, and takes the cable up among it from where it lies. */
  *#read(place: Place, lines: ReadonlyMap<Id, Float64Array>): Generator<undefined, Taken> {
    const { copy } = this.#of;
    const doc = copy.asset.laid;
    const reach = reachOf({ ...this.#ask, ...endsOf(this.#now) });
    const box = new THREE.Box3(new THREE.Vector3(...reach.min), new THREE.Vector3(...reach.max)).expandByScalar(AROUND);
    const { solids, cables } = layAmong(doc, this.id);
    const bodies: Body[] = [], loose: Part[] = [];
    const still: Taken["still"] = [];
    for (const node of solids) {
      if (!copy.shows(node) && !this.#laid.on.includes(node)) continue;
      const near: { part: Part; at: Float64Array }[] = [];
      for (const part of partsOf(copy, node)) {
        const { geometry } = part.mesh;
        if (!geometry.getAttribute("position")?.count) continue;
        if (!geometry.boundingBox) geometry.computeBoundingBox();
        const at = placeOf(place, part);
        if (B.copy(geometry.boundingBox!).applyMatrix4(M.fromArray(at)).intersectsBox(box) || this.#moving.has(node)) near.push({ part, at });
      }
      if (!near.length) continue;
      const moves = this.#moving.has(node);
      const o = copy.objectOf(node)!;
      const space = place.of(o).clone().multiply(copy.asset.objectIn(node)).elements;
      for (const { part, at } of near) {
        const { geometry } = part.mesh;
        const position = geometry.getAttribute("position");
        const positions = position instanceof THREE.BufferAttribute && position.itemSize === 3 ? (position.array as Float32Array) : Float32Array.from({ length: position.count * 3 }, (_, i) => position.getComponent(Math.floor(i / 3), i % 3));
        const made = nodeBodies(node, [{ positions, index: geometry.index?.array ?? null, matrix: at }], space);
        bodies.push(...made);
        if (moves) for (const _ of made) loose.push(part);
        else still.push({ node, part, at });
        yield;
      }
    }
    for (const id of cables) {
      const line = lines.get(id) ?? this.#lineOf(id);
      const radius = cableRadius(doc, id);
      if (line && radius > 0) bodies.push(new Body(tubeOf(id, line, radius)));
    }
    yield;
    const all = new Solids(bodies, { min: box.min.toArray(), max: box.max.toArray() }, (id) => this.#moving.has(id));
    const { from, to } = endsOf(this.#at);
    return { live: new LiveCable({ ...this.#ask, from, to }, { line: this.line, length: this.#laid.length, holds: this.#laid.holds }, all), loose, still, reach: box };
  }
  /** Another cable's line, for one that no point moves here. */
  #lineOf(id: Id): Float64Array | null {
    const doc = this.#of.copy.asset.laid;
    const laid = laidOf(cableParams(doc, id));
    return laid && lineInWorld(laid.line, cableSpace(doc, id));
  }

  /** The ends it was last drawn with. */
  #drawn: number[] = [];
  #draw(place: Place, line: Float64Array): void {
    const meshes = this.#of.copy.meshesOf(this.id);
    if (meshes.length) this.#drawn = this.#now;
    for (const { mesh } of meshes) {
      let tube = this.#tubes.get(mesh);
      // Cooked again meanwhile: carried from the new one.
      if (!tube || mesh.geometry !== tube.geometry) {
        tube?.geometry.dispose();
        this.#tubes.set(mesh, (tube = new CarriedTube(mesh.geometry, this.#lineOf(this.id)!, this.#rest.clone().multiply(mesh.matrix))));
        mesh.geometry = tube.geometry;
      }
      tube.along(line, place.of(mesh));
    }
  }
  remade(): void {
    this.#drawn = [];
    if (this.#tubes.size) this.awake = true;
  }
  dispose(): void {
    for (const { geometry } of this.#tubes.values()) geometry.dispose();
  }
}
const B = new THREE.Box3();
const endsOf = (e: readonly number[]) => ({ from: { at: e.slice(0, 3), out: e.slice(3, 6) }, to: { at: e.slice(6, 9), out: e.slice(9, 12) } });
const inside = (box: THREE.Box3, { min, max }: { min: number[]; max: number[] }) => [0, 1, 2].every((c) => min[c]! >= box.min.getComponent(c) && max[c]! <= box.max.getComponent(c));
