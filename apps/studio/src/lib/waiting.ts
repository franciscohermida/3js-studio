// What the views draw in place of a part that isn't ready, as a scene opens: its box in wire while a worker still cooks it
// (roughBox.ts), then its shape in one plain material while its own compiles. Only the views' draws see any of it: it is in the
// scene for the length of a draw and no longer, so picking, snaps, renders, bakes, exports and counts never meet it; framing asks for
// the boxes (`boxOf`). (Kept there
// hidden, its meshes were found by the geometry they share with their parts, and the vertex bakes baked those twice.)
//
// The plain material is compiled once, before a scene asks for it. Its light is its own (from the eye and from above), since a
// scene's lights are part of every lit material's shader and would have it compiled again; a part's colour is a value read for each
// object. The boxes are one draw.
import type { DisplayFlags, Id } from "@3js-studio/scene";
import { renderTwinOf } from "@3js-studio/materials";
import { LAYER } from "@3js-studio/viewport";
import * as THREE from "three";
import { normalView, normalWorld, uniform, vec4 } from "three/tsl";
import { LineBasicNodeMaterial, MeshBasicNodeMaterial } from "three/webgpu";

import type { Drawable } from "./merges.ts";

/** How long an opening goes on before any of this shows: one done sooner never flickers through it. */
const SOON = 200;
const LATER = 1500;
/** How much there is to do before an opening counts as long from its start: an object is 1, a Boolean or a placed scene more. */
const LONG = 40;

/** A part that isn't there yet, as the views could show it. */
export interface WaitingBox {
  /** The node's space (Max's, Z up) in the world, kept up to date by whoever holds it; undefined when the node is gone. */
  space: () => THREE.Matrix4 | undefined;
  /** Its box in that space: null for none, undefined when it can't be told yet. Asked once it is about to show. */
  box: () => THREE.Box3 | null | undefined;
  /** Whether it is still waited for. */
  still: () => boolean;
  shows: () => boolean;
  color: () => THREE.ColorRepresentation;
}
export interface WaitingPart {
  flags: () => DisplayFlags;
  /** What it will draw, as it stands: hidden itself, and what its stand-ins copy at each draw. */
  drawables: () => readonly Drawable[];
  still: () => boolean;
  shows: () => boolean;
  /** Its lines' colour, where they don't say it themselves. */
  color?: () => THREE.ColorRepresentation;
  /** Nothing of `drawables` is drawn any more. */
  done?: () => void;
}

const grey = new THREE.Color(0x9a9a9a);
const lookOf = (drawn: THREE.Material | undefined): { color: THREE.Color; clear: boolean; side: THREE.Side } => {
  if (!drawn) return { color: grey, clear: false, side: THREE.DoubleSide };
  const m = drawn as THREE.MeshPhysicalMaterial & { colorNode?: unknown; opacityNode?: unknown; transmissionNode?: unknown };
  const twin = renderTwinOf(m) as THREE.MeshPhysicalMaterial;
  const clear = [m, twin].some((o) => o.transparent || o.opacity < 1 || (o.transmission ?? 0) > 0 || o.alphaTest > 0 || !!o.alphaMap) || !!m.opacityNode || !!m.transmissionNode;
  // A map's colour isn't known without its image: neither the white it is multiplied by nor the one it left.
  return { color: m.map || twin.map || m.colorNode || !twin.color ? grey : twin.color, clear, side: m.side };
};

interface Piece {
  geometry: THREE.BufferGeometry;
  space?: THREE.Matrix4;
  /** The part of its triangles meant, as a geometry's group says it; all of them when left out. */
  range?: { start: number; count: number };
}
const indicesOf = ({ geometry: g, range }: Piece): [number, number] => {
  const all = g.index?.count ?? g.getAttribute("position").count;
  const start = Math.min(range?.start ?? 0, all);
  return [start, Math.min(range?.count ?? Infinity, all - start)];
};

/** Several geometries as one, with only what the plain material reads. */
function joined(pieces: readonly Piece[]): THREE.BufferGeometry {
  let [vertices, indices] = [0, 0];
  for (const p of pieces) {
    vertices += p.geometry.getAttribute("position").count;
    indices += indicesOf(p)[1];
  }
  const out = new THREE.BufferGeometry();
  const index = new Uint32Array(indices);
  const v = new THREE.Vector3();
  for (const name of ["position", "normal"]) {
    if (!pieces.every((p) => p.geometry.hasAttribute(name))) continue;
    const to = new Float32Array(vertices * 3);
    let at = 0;
    for (const { geometry, space } of pieces) {
      const from = geometry.getAttribute(name);
      if (!space && from.array instanceof Float32Array && from.itemSize === 3 && !(from as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute) to.set(from.array.length === from.count * 3 ? from.array : from.array.subarray(0, from.count * 3), at);
      else {
        const turn = space && name === "normal" ? new THREE.Matrix3().getNormalMatrix(space) : null;
        for (let k = 0; k < from.count; k++) {
          v.fromBufferAttribute(from, k);
          if (turn) v.applyNormalMatrix(turn);
          else if (space) v.applyMatrix4(space);
          v.toArray(to, at + 3 * k);
        }
      }
      at += from.count * 3;
    }
    out.setAttribute(name, new THREE.BufferAttribute(to, 3));
  }
  let [at, base] = [0, 0];
  for (const p of pieces) {
    const { geometry: g, space } = p;
    const from = g.index;
    const [start, n] = indicesOf(p);
    for (let k = 0; k < n; k++) index[at + k] = base + (from ? from.array[start + k]! : start + k);
    // A mirrored piece's faces turn the other way.
    if (g.hasAttribute("normal") && space && space.determinant() < 0) for (let k = at; k + 2 < at + n; k += 3) [index[k], index[k + 1]] = [index[k + 1]!, index[k]!];
    at += n;
    base += g.getAttribute("position").count;
  }
  out.setIndex(new THREE.BufferAttribute(index, 1));
  out.computeBoundingSphere();
  return out;
}

/**
 * What draws a placed scene plain: a mesh for each colour it wears and one for its lines, joined. One of a room's holds hundreds of
 * meshes, and a stand-in for each took the page's thread longer than all the opening's own draws.
 */
export function joinedParts(pieces: readonly { geometry: THREE.BufferGeometry; material: THREE.Material | THREE.Material[]; edges?: THREE.BufferGeometry | null; space?: THREE.Matrix4 }[], wire: THREE.LineBasicMaterial): Drawable[] {
  const looks = new Map<string, { material: THREE.Material; alike: Piece[] }>();
  const add = (piece: Piece, material: THREE.Material | undefined) => {
    if (!material) return;
    const { color, clear, side } = lookOf(material);
    const key = `${color.getHex()}/${clear}/${side}`;
    const look = looks.get(key);
    if (look) look.alike.push(piece);
    else looks.set(key, { material, alike: [piece] });
  };
  for (const { geometry, material, space } of pieces) {
    if (!geometry.getAttribute("position")?.count) continue;
    if (!Array.isArray(material)) add({ geometry, space }, material);
    else for (const range of geometry.groups) add({ geometry, space, range }, material[range.materialIndex ?? 0]);
  }
  const out: Drawable[] = [...looks.values()].map(({ material, alike }) => {
    const mesh = new THREE.Mesh(joined(alike), material);
    mesh.layers.set(LAYER.content);
    return mesh;
  });
  const lines = pieces.flatMap(({ edges, space }) => (edges?.getAttribute("position")?.count ? [{ geometry: edges, space }] : []));
  if (lines.length) {
    const all = new THREE.LineSegments(joined(lines), wire);
    all.layers.set(LAYER.edges);
    out.push(all);
  }
  return out;
}

/** The twelve edges of a box, by its corners (one bit an axis). */
const EDGES = [0, 1, 2, 3, 4, 5, 6, 7].flatMap((a) => [1, 2, 4].flatMap((bit) => (a & bit ? [] : [a, a | bit])));

interface HeldBox extends WaitingBox {
  corners?: THREE.Vector3[] | null;
}
interface HeldPart extends WaitingPart {
  stands: Map<Drawable, THREE.Mesh | THREE.LineSegments>;
}

export class Waiting {
  readonly group = new THREE.Group();
  #boxes = new Map<Id, HeldBox>();
  #parts = new Map<Id, HeldPart>();
  #redraw: () => void;
  /** When the opening under way began, how much it has to do, and the draw asked for when it has gone on long enough. */
  #since = 0;
  #weight = 0;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #asked = false;
  /** Whether the plain materials are compiled: the frame that drew them first would stop for it. */
  #ready = false;
  #lines: THREE.LineSegments | null = null;
  #shown = { boxes: 0, plain: 0 };
  #materials: ReturnType<typeof plainMaterials> | null = null;
  #off = false;

  constructor(redraw: () => void) {
    this.#redraw = redraw;
    this.group.name = "still being prepared";
  }

  /** What `probes` gave is compiled. */
  ready(): void {
    this.#ready = true;
    if (this.#boxes.size || this.#parts.size) this.#drawAgain();
  }

  /** Boxes and plain parts in the last draw. */
  shown(): { boxes: number; plain: number } {
    return { ...this.#shown };
  }

  has(id: Id): boolean {
    return this.#boxes.has(id) || this.#parts.has(id);
  }

  addBox(id: Id, box: WaitingBox, weight = 1): void {
    this.#begin(weight);
    this.#boxes.set(id, box);
  }

  /** A part takes its box's place until it is no longer waited for. */
  addPart(id: Id, part: WaitingPart): void {
    this.#begin(0);
    this.#release(this.#parts.get(id));
    this.#parts.set(id, { ...part, stands: new Map() });
  }

  #dropPart(id: Id): void {
    this.#release(this.#parts.get(id));
    this.#parts.delete(id);
  }

  clear(): void {
    for (const id of [...this.#parts.keys()]) this.#dropPart(id);
    this.#boxes.clear();
    this.#stopTimer();
  }

  #stopTimer(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
  }

  /** Once the draw under way, if any, is over: the views drop a draw asked for during one. */
  #drawAgain(): void {
    if (this.#asked) return;
    this.#asked = true;
    setTimeout(() => {
      this.#asked = false;
      this.#redraw();
    });
  }

  /** The box, in the world, around those that show of the ones that count, as far as their sizes can be told now; null with none. */
  boxOf(counts: (id: Id) => boolean): THREE.Box3 | null {
    const all = new THREE.Box3();
    const p = new THREE.Vector3();
    for (const [id, b] of this.#boxes) {
      if (!counts(id) || !b.still() || !b.shows()) continue;
      const space = b.space();
      if (space) for (const corner of this.#cornersOf(b) ?? []) all.expandByPoint(p.copy(corner).applyMatrix4(space));
    }
    return all.isEmpty() ? null : all;
  }

  /** A box's corners, worked out once; null for none, undefined when it can't be told yet. */
  #cornersOf(b: HeldBox): THREE.Vector3[] | null | undefined {
    if (b.corners !== undefined) return b.corners;
    let box: ReturnType<WaitingBox["box"]> = null;
    try {
      box = b.box();
    } catch {
      // Settings nobody could cook either, which says so itself: no box.
    }
    if (box !== undefined) b.corners = box && EDGES.map((k) => new THREE.Vector3(k & 1 ? box.max.x : box.min.x, k & 2 ? box.max.y : box.min.y, k & 4 ? box.max.z : box.min.z));
    return b.corners;
  }

  /** The views drawn by `draw` for a picture: with nothing that only waits in it. */
  without<T>(draw: () => T): T {
    this.#off = true;
    try {
      return draw();
    } finally {
      this.#off = false;
      // The canvas shows what the picture did.
      if (this.#boxes.size || this.#parts.size) this.#drawAgain();
    }
  }

  /** What is compiled ahead of the first of it: one of each kind of draw, kept, since what nothing uses three lets go. */
  readonly probes = (): THREE.Object3D => {
    const { solid, front, clear, line, boxes } = this.#plain();
    const group = new THREE.Group();
    // Made as a cooked part's geometry is. With Float32BufferAttribute and `clone()` instead, Chrome ran the page's ray casts a tenth
    // slower from then on: 2 s more of vertex bakes in a heavy opening.
    const geometry = (of: Record<string, number[]>) => {
      const g = new THREE.BufferGeometry();
      for (const [name, values] of Object.entries(of)) g.setAttribute(name, new THREE.BufferAttribute(new Float32Array(values), 3));
      return g;
    };
    const flat = geometry({ position: [0, 0, 0, 1, 0, 0, 0, 1, 0], normal: [0, 0, 1, 0, 0, 1, 0, 0, 1] });
    flat.setIndex(new THREE.BufferAttribute(new Uint32Array([0, 1, 2]), 1));
    for (const material of [solid, front, clear])
      for (const mirrored of [1, -1]) {
        const mesh = new THREE.Mesh(flat, material);
        // A mirrored object is drawn by a pipeline of its own.
        mesh.scale.x = mirrored;
        group.add(mesh);
      }
    group.add(new THREE.LineSegments(geometry({ position: [0, 0, 0, 1, 0, 0] }), line));
    group.add(new THREE.LineSegments(geometry({ position: [0, 0, 0, 1, 0, 0], color: [1, 1, 1, 1, 1, 1] }), boxes));
    group.traverse((o) => {
      o.layers.enableAll();
      // As those drawn are, which take no shadows: that is part of a shader.
      o.userData.helper = true;
    });
    this.#probes = group;
    return group;
  };
  #probes: THREE.Object3D | null = null;

  /** The views are about to draw, the scene's world matrices up to date: what is waited for as it stands now, under `scene` until `end`. */
  begin(scene: THREE.Object3D): void {
    this.#shown = { boxes: 0, plain: 0 };
    for (const [id, b] of this.#boxes) if (!b.still()) this.#boxes.delete(id);
    for (const [id, p] of this.#parts) if (!p.still()) this.#dropPart(id);
    const any = this.#boxes.size + this.#parts.size > 0;
    if (!any) this.#weight = 0;
    const due = this.#ready && any && performance.now() - this.#since >= this.#delay();
    if (this.#lines) this.#lines.visible = false;
    if (!due || this.#off) return;
    scene.add(this.group);
    const until = performance.now() + 6;
    let later = false;
    for (const p of this.#parts.values()) {
      // New ones a few milliseconds a draw, their boxes until then.
      if (p.stands.size || performance.now() < until) this.#drawPart(p);
      else later = true;
    }
    this.#drawBoxes(until);
    if (later) this.#drawAgain();
  }

  end(): void {
    this.group.removeFromParent();
  }

  #delay(): number {
    return this.#weight >= LONG ? SOON : LATER;
  }

  #begin(weight: number): void {
    if (!this.#boxes.size && !this.#parts.size) {
      this.#since = performance.now();
      this.#weight = 0;
      this.#stopTimer();
    }
    const before = this.#delay();
    this.#weight += weight;
    const now = this.#delay();
    if (this.#timer && now === before) return;
    this.#stopTimer();
    const left = this.#since + now - performance.now();
    if (left <= 0) this.#drawAgain();
    else
      this.#timer = setTimeout(() => {
        this.#timer = null;
        this.#redraw();
      }, left + 1);
  }

  #plain() {
    return (this.#materials ??= plainMaterials());
  }

  #drawBoxes(until: number): void {
    const drawn: [THREE.Vector3[], THREE.Matrix4, THREE.Color][] = [];
    let later = false;
    for (const [id, b] of this.#boxes) {
      if (this.#parts.get(id)?.stands.size || !b.shows()) continue;
      const space = b.space();
      if (!space) continue;
      // The rest at the next draw.
      if (b.corners === undefined && performance.now() > until) {
        later = true;
        continue;
      }
      const corners = this.#cornersOf(b);
      if (corners) drawn.push([corners, space, new THREE.Color(b.color())]);
    }
    if (later) this.#drawAgain();
    this.#shown.boxes = drawn.length;
    if (!drawn.length) return;
    const count = drawn.length * EDGES.length;
    let lines = this.#lines;
    if (!lines || lines.geometry.getAttribute("position").count < count) {
      lines?.removeFromParent();
      lines?.geometry.dispose();
      lines?.dispose();
      const geometry = new THREE.BufferGeometry();
      for (const name of ["position", "color"]) geometry.setAttribute(name, new THREE.BufferAttribute(new Float32Array(count * 3), 3));
      this.#lines = lines = standIn(new THREE.LineSegments(geometry, this.#plain().boxes));
      // Every view's: shaded or wireframe.
      lines.layers.set(LAYER.content);
      lines.layers.enable(LAYER.edges);
      this.group.add(lines);
    }
    const position = lines.geometry.getAttribute("position") as THREE.BufferAttribute;
    const color = lines.geometry.getAttribute("color") as THREE.BufferAttribute;
    const p = new THREE.Vector3();
    let at = 0;
    let changed = false;
    const write = (into: Float32Array, k: number, value: number) => {
      const v = Math.fround(value);
      if (into[k] === v) return;
      into[k] = v;
      changed = true;
    };
    for (const [corners, space, c] of drawn)
      for (const corner of corners) {
        p.copy(corner).applyMatrix4(space);
        for (let k = 0; k < 3; k++) {
          write(position.array as Float32Array, at + k, p.getComponent(k));
          write(color.array as Float32Array, at + k, k === 0 ? c.r : k === 1 ? c.g : c.b);
        }
        at += 3;
      }
    lines.geometry.setDrawRange(0, count);
    lines.visible = true;
    if (changed) position.needsUpdate = color.needsUpdate = true;
  }

  #drawPart(p: HeldPart): void {
    const shows = p.shows();
    const { solid, front, clear, line } = this.#plain();
    const flags = p.flags();
    const now = new Set<Drawable>();
    for (const source of shows ? p.drawables() : []) {
      if (!source.visible || !source.geometry.getAttribute("position")?.count) continue;
      now.add(source);
      const mesh = (source as THREE.Mesh).isMesh;
      let stand = p.stands.get(source);
      if (!stand) {
        stand = standIn(mesh ? new THREE.Mesh(source.geometry, solid) : new THREE.LineSegments(source.geometry, line));
        stand.userData.color = new THREE.Color();
        p.stands.set(source, stand);
        this.group.add(stand);
      }
      stand.visible = true;
      stand.geometry = source.geometry;
      stand.layers.mask = source.layers.mask;
      stand.matrixWorld.copy(source.matrixWorld);
      const color = stand.userData.color as THREE.Color;
      if (mesh) {
        const looks = [source.material].flat().map((m) => lookOf(m));
        color.copy((looks.find((l) => !l.clear) ?? looks[0])?.color ?? grey);
        // See-through as it will be, or with its back faces left out: never a block that hides what is behind it or in it.
        const plain = looks.map((l) => (l.clear || flags.seeThrough ? clear : l.side !== THREE.DoubleSide || flags.backfaceCull ? front : solid));
        stand.material = Array.isArray(source.material) ? plain : plain[0]!;
      } else color.set(p.color?.() ?? (source.material as THREE.LineBasicMaterial).color);
    }
    for (const [source, stand] of p.stands) if (!now.has(source)) stand.visible = false;
    if (now.size) this.#shown.plain++;
  }

  #release(p: HeldPart | undefined): void {
    for (const stand of p?.stands.values() ?? []) {
      stand.removeFromParent();
      // three holds what it made to draw an object for as long as the material lives, and this one always does.
      stand.dispose();
    }
    p?.stands.clear();
    p?.done?.();
  }
}

/** An object that only the views' draws meet, placed by its world matrix alone. */
function standIn<T extends THREE.Object3D>(o: T): T {
  o.userData.helper = true;
  o.raycast = () => {};
  o.matrixAutoUpdate = false;
  o.matrixWorldAutoUpdate = false;
  o.frustumCulled = (o as unknown as THREE.Mesh).isMesh === true;
  return o;
}

function plainMaterials() {
  const color = uniform(new THREE.Color()).onObjectUpdate(({ object }: { object?: THREE.Object3D | null }) => object?.userData.color as THREE.Color | undefined);
  const light = normalView.z.abs().mul(0.5).add(normalWorld.y.mul(0.2)).add(0.5);
  const surface = (settings: object) => {
    const m = new MeshBasicNodeMaterial({ polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1, ...settings });
    m.colorNode = vec4(color.mul(light), 1);
    m.lights = false;
    return m;
  };
  const line = new LineBasicNodeMaterial();
  line.colorNode = vec4(color, 1);
  return {
    solid: surface({ side: THREE.DoubleSide }),
    front: surface({ side: THREE.FrontSide }),
    clear: surface({ side: THREE.DoubleSide, transparent: true, opacity: 0.1, depthWrite: false }),
    line,
    boxes: new THREE.LineBasicMaterial({ vertexColors: true }),
  };
}
